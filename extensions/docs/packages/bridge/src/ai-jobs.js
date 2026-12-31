import { randomUUID } from "node:crypto";
import { aiClients, aiInput, aiInstructions, aiPrompt, aiResult, parseAIResult } from "../../core/src/ai-review.js";
import { exactObject } from "../../core/src/validate.js";
import { invariant } from "../../core/src/errors.js";
import { findCLI, runCLI } from "./ai-cli.js";

// Keep each tool result below the client's output truncation threshold.
// Preserve whole rows where possible. Split unusually long passages only
// between code points, retaining their original source ID and all links.
const PAGE_BYTES = 7400;
const aiBytes = value => Buffer.byteLength(JSON.stringify(value));
function* fragments(value, limit) {
  if (aiBytes(value) <= limit) { yield value; return; }
  let split = Math.floor(value.length / 2);
  if (!value.slice(0, split).isWellFormed()) split++;
  yield* fragments(value.slice(0, split), limit);
  yield* fragments(value.slice(split), limit);
}
function requestPages(input) {
  const instructions = aiInstructions(input);
  if (aiBytes({ instructions, input }) <= PAGE_BYTES) return [{ instructions, input }];
  const { mode, language } = input;
  const pages = [];
  const addPage = (instruction = "") => {
    const page = { input: { mode, language, instruction, sources: [] } };
    pages.push(page);
    return page;
  };
  let page = addPage();
  page.instructions = instructions + "\nRead every page via nextOffset before replying. " +
    "Join instruction fragments and repeated source IDs in page order without adding separators.";
  for (const text of fragments(input.instruction, PAGE_BYTES - aiBytes(page))) {
    if (page.input.instruction) page = addPage();
    page.input.instruction = text;
  }
  let bytes = aiBytes(page);
  function append(part, cost) {
    if (bytes + cost > PAGE_BYTES) {
      page = addPage();
      bytes = aiBytes(page);
    }
    page.input.sources.push(part);
    bytes += cost;
  }
  for (const source of input.sources) {
    // The fragment limit counts the two JSON quotes around the text too.
    // Whole sources only need one measurement and no intermediate copies.
    const size = aiBytes(source);
    if (size + 2 <= PAGE_BYTES - 150) {
      append(source, size + 1);
      continue;
    }
    const limit = PAGE_BYTES - 150 - aiBytes({ ...source, text: "" });
    for (const text of fragments(source.text, limit)) {
      const part = { ...source, text };
      append(part, aiBytes(part) + 1);
    }
  }
  return pages.map((p, offset) => ({ offset, pageCount: pages.length,
    ...(offset + 1 < pages.length ? { nextOffset: offset + 1 } : {}), ...p }));
}

// Only Chrome creates jobs. A user can hand an MCP client a single-use reply
// ticket, distinct from the panel's poll/cancel handle. Keep no transcript on disk.
export function aiJobs({ run = runCLI, locate = findCLI, now = Date.now } = {}) {
  const jobs = new Map();
  function drop(job) {
    jobs.delete(job.id);
    clearTimeout(job.timer);
    job.controller.abort();
  }
  function clear(channel) {
    for (const job of jobs.values()) if (!channel || job.owner === channel) drop(job);
  }
  function check(job, owner) {
    if (job && now() >= job.expires) drop(job);
    invariant(job && jobs.has(job.id) && job.owner === owner, "AI_EXPIRED",
      "The review expired or was cancelled. Return to the sidebar for a new request.");
  }
  function complete(job, result) {
    job.result = result;
    job.state = "ready";
    job.input = undefined;
    job.pages = undefined;
    job.ticket = undefined;
  }
  function signalPanel(job) {
    // A notice is only a wake-up hint, never a poll handle or MCP ticket.
    // Delivery failure must leave an accepted result available for polling.
    try { job.notify?.(job.notice); } catch { /* The panel also polls. */ }
  }
  async function launch(job) {
    const { controller } = job;
    const stop = setTimeout(() => controller.abort(), 300000);
    stop.unref?.();
    try {
      const text = await run(job.client, aiPrompt(job.input), controller.signal);
      if (jobs.has(job.id) && !controller.signal.aborted) complete(job, parseAIResult(job.input, text));
    } catch (error) {
      if (jobs.has(job.id)) {
        job.state = "failed";
        job.error = ["AI_CLI_MISSING", "AI_CLI_FAILED", "AI_TOO_LARGE", "AI_LOCK_CHANGED"].includes(error?.code)
          ? error.code : "INVALID_AI_RESULT";
        job.input = undefined;
      }
    } finally {
      if (controller.signal.aborted && jobs.has(job.id)) {
        job.state = "failed";
        job.error = "AI_TIMEOUT";
        job.input = undefined;
      }
      clearTimeout(stop);
      if (jobs.has(job.id)) signalPanel(job);
    }
  }
  function panel(method, params, owner, notify) {
    if (method === "aiProviders") {
      exactObject(params, []);
      return { clients: aiClients.filter(client => locate(client)) };
    }
    if (method === "aiStart") {
      exactObject(params, ["client", "transport", "input"]);
      const { client, transport } = params;
      invariant(aiClients.includes(client) && ["cli", "mcp"].includes(transport),
        "INVALID_AI_REQUEST", "Select an AI client and transport.");
      const input = aiInput(params.input);
      invariant(jobs.size < 12 && (transport !== "cli" ||
        [...jobs.values()].filter(job => job.state === "running").length < 2),
      "AI_BUSY", "Finish or cancel another review first.");
      const id = randomUUID(), ticket = transport === "mcp" ? randomUUID() : undefined;
      const notice = notify ? randomUUID() : undefined;
      const job = { id, ticket, client, owner, input, notify, notice, controller: new AbortController(),
        state: ticket ? "waiting" : "running", expires: now() + 900000 };
      jobs.set(id, job);
      job.timer = setTimeout(() => drop(job), 900000);
      job.timer.unref?.();
      if (!ticket) void launch(job);
      return { id, expires: job.expires, ...(ticket ? { ticket } : {}), ...(notice ? { notice } : {}) };
    }
    exactObject(params, ["id"]);
    const job = jobs.get(params.id);
    check(job, owner);
    if (method === "aiCancel") {
      drop(job);
      return { cancelled: true };
    }
    invariant(method === "aiPoll", "UNKNOWN_METHOD", "Unknown AI request.");
    const { state, result, error } = job;
    return { state, ...(result ? { result } : {}), ...(error ? { error } : {}) };
  }
  function mcp(method, params, owner) {
    const read = method === "aiRequest";
    exactObject(params, read ? ["ticket", "client", "offset"] : ["ticket", "client", "result"]);
    const job = [...jobs.values()].find(j => j.state === "waiting" && j.ticket === params.ticket && j.client === params.client);
    check(job, owner);
    if (read) {
      const { offset = 0 } = params;
      job.pages ??= requestPages(job.input);
      job.read ??= 0;
      invariant(Number.isSafeInteger(offset) && offset >= 0 && offset <= job.read && offset < job.pages.length,
        "AI_PAGE_REQUIRED", "Read the nextOffset returned by the previous request.");
      job.read = Math.max(job.read, offset + 1);
      return job.pages[offset];
    }
    invariant(method === "aiReply", "UNKNOWN_METHOD", "Unknown AI method.");
    invariant(job.pages && job.read === job.pages.length, "AI_INCOMPLETE", "Read every page with kosaji_docs_ai_request before replying.");
    complete(job, aiResult(job.input, params.result));
    signalPanel(job);
    return { accepted: true };
  }
  return { panel, mcp, clear };
}
