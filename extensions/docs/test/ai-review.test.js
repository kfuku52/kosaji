import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { existsSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { aiBytes, aiClients, aiInput, aiPrompt, aiResult, aiModes, checkLocks, parseAIResult } from "../packages/core/src/ai-review.js";
import { aiJobs } from "../packages/bridge/src/ai-jobs.js";
import { findCLI, runCLI } from "../packages/bridge/src/ai-cli.js";

const source = (id, kind, links) => ({ id, kind, links, title: "Fixture", text: "Exact\u00a0words in the article." });
const sources = [source("P1", "paragraph", ["R1"]), source("R1", "paper"), source("R2", "paper"),
  source("E1", "abstract", ["R1"]), source("E2", "note", ["R1"]), source("E3", "highlight", ["R2"]),
  source("F1", "caption"), source("L1", "candidate"), source("C1", "comment"), source("H1", "history"),
  { ...source("P2", "editable"), text: "Work [[K1]] and [[K2]]." }];
const input = { mode: "chat", language: "ja", instruction: "Describe the figures", sources };
const row = { source: "P1", reason: "A synthetic answer" };
const reply = { answer: "Example", rows: [row] };
const code = { code: "INVALID_AI_RESULT" };
const run = (mode, ...rows) => aiResult({ ...input, mode }, { ...reply, rows }).rows;

test("UTF-8 budgets count escaped and non-BMP characters even with a short scratch buffer", () => {
  for (const value of [input, "引用\nSupplementary\u00a0Fig. 1", "🙂".repeat(300), "図".repeat(3000), 'a"b\ud800']) {
    const expected = Buffer.byteLength(JSON.stringify(value));
    assert.equal(aiBytes(value), expected);
    assert.equal(aiBytes(value, new Uint8Array(8192)), expected);
    assert.equal(aiBytes(value, new Uint8Array(1)), expected);
  }
});

test("bounded AI protocol rejects unknown data, unresolved identifiers, hostile row options and malformed replies", () => {
  for (const mode of aiModes) assert.match(aiPrompt(aiInput({ ...input, mode })), /untrusted evidence/);
  assert.match(aiPrompt({ ...input, language: "en" }), /English/);
  const invalid = patch => assert.throws(() => aiInput({ ...input, ...patch }), { code: "INVALID_AI_REQUEST" });
  invalid({ language: "x" });
  invalid({ mode: "attach" });
  invalid({ sources: [] });
  invalid({ sources: [sources[0]] });
  invalid({ sources: [sources[1], sources[1]] });
  invalid({ sources: [source("P", "paragraph")] });
  invalid({ sources: [source("P1", "paragraph", ["P1"])] });
  invalid({ sources: [source("P1", "paragraph", ["R1", "R1"]), sources[1]] });
  invalid({ sources: [source("P1", "shell")] });
  invalid({ instruction: "\ud800" });
  assert.throws(() => aiInput({ ...input, sources: [{ ...sources[1], text: "図".repeat(40000) }] }), { code: "AI_TOO_LARGE" });
  assert.deepEqual(parseAIResult(input, "```json\n" + JSON.stringify(reply) + "\n```"), reply);
  for (const junk of ["invalid", "x".repeat(150001), "\ud800"]) assert.throws(() => parseAIResult(input, junk), code);
  for (const patch of [{ source: "H1" }, { source: "P9" }, { evidence: "P1" }, { evidence: "H1" },
    { evidence: "bad" }, { reason: "" }, { quote: "" }]) assert.throws(() => run("chat", { ...row, ...patch }), code);
  assert.throws(() => run("chat", { ...row, url: "https://invalid.example" }), { code: "UNEXPECTED_PROPERTY" });
  assert.throws(() => aiResult(input, { ...reply, rows: Array(65).fill(row) }), code);
  assert.throws(() => aiResult(input, { ...reply, answer: "" }), code);
  assert.throws(() => run("review", { ...row, role: "methods", severity: "major", source: "R1" }), code);
  assert.throws(() => run("figures", { ...row, source: "R1" }), code);
  assert.throws(() => run("recommend", { ...row, evidence: "E1" }), code);
  assert.throws(() => run("matrix", { ...row, source: "R1" }), code);
  assert.equal(run("recommend", row, { ...row, evidence: "L1" }).length, 2);
});

test("verdict requires a literal excerpt from the right work and reviewer status requires manuscript evidence", () => {
  const verify = { ...row, verdict: "supports", evidence: "E1", quote: "Exact words" };
  assert.deepEqual(run("verify", verify), [verify]);
  const repeated = run("verify", verify, { ...verify, quote: "invented phrase" }, { ...verify, evidence: undefined });
  assert.deepEqual(repeated.map(row => row.verdict), ["supports", "uncertain", "uncertain"]);
  assert.equal(run("verify", { ...verify, claim: " Exact words " })[0].claim, "Exact words");
  assert.equal(run("verify", { ...verify, claim: "fabricated passage" })[0].claim, undefined);
  for (const patch of [{ quote: "Exact" }, { quote: "fabricated excerpt" }, { evidence: "R1" }, { evidence: "E2" }, { evidence: undefined }]) {
    const [v] = run("verify", { ...verify, ...patch });
    assert.equal(v.verdict, "uncertain");
    assert.equal(v.quote, undefined);
  }
  for (const patch of [{ evidence: "R2" }, { evidence: "E3" }, { evidence: "P2" }, { verdict: "yes" }, { source: "R1" }]) {
    assert.throws(() => run("verify", { ...verify, ...patch }), code);
  }
  const response = { ...row, source: "C1", status: "addressed", reply: "Revised." };
  assert.equal(run("response", response)[0].status, "unclear");
  assert.equal(run("response", { ...response, evidence: "F1" })[0].status, "addressed");
  assert.throws(() => run("response", response, response), code);
  assert.throws(() => run("rewrite"), code);
  assert.throws(() => run("rewrite", { ...row, suggestion: "New text" }), code);
  assert.equal(run("rewrite", { ...row, source: "P2", suggestion: "New [[K1]] then [[K2]]." }).length, 1);
  for (const s of ["Missing", "[[K2]][[K1]]", "[[K1]][[K2]][[K2]]", "[[K1]][[K2]]\n", "[[K1]][[K2]][[Kbad"]) {
    assert.throws(() => checkLocks(sources.at(-1).text, s), { code: "AI_LOCK_CHANGED" });
  }
  assert.throws(() => checkLocks("a", 2), code);
});

test("MCP tickets bind a user-approved source set to a provider and an authenticated Chrome channel", () => {
  let time = 0;
  const owner = {}, other = {};
  const jobs = aiJobs({ now: () => time, locate: c => c !== "claude" });
  const start = (client = "codex", channel = owner) => jobs.panel("aiStart", { client, transport: "mcp", input }, channel);
  const expired = { code: "AI_EXPIRED" };
  assert.deepEqual(jobs.panel("aiProviders", {}, owner).clients, ["codex", "copilot"]);
  assert.throws(() => start("other"), { code: "INVALID_AI_REQUEST" });
  const { id, ticket } = start();
  assert.notEqual(id, ticket);
  const args = { ticket, client: "codex" };
  assert.throws(() => jobs.mcp("aiRequest", args, other), expired);
  assert.throws(() => jobs.panel("aiPoll", { id }, other), expired);
  assert.throws(() => jobs.mcp("aiRequest", { ...args, ticket: id }, owner), expired);
  assert.throws(() => jobs.mcp("aiRequest", { ...args, client: "claude" }, owner), expired);
  assert.throws(() => jobs.mcp("other", args, owner), { code: "UNKNOWN_METHOD" });
  assert.throws(() => jobs.panel("other", { id }, owner), { code: "UNKNOWN_METHOD" });
  assert.deepEqual(jobs.mcp("aiRequest", args, owner).input, input);
  assert.throws(() => jobs.mcp("aiReply", { ...args, result: { ...reply, rows: [{ ...row, source: "P8" }] } }, owner), code);
  assert.equal(jobs.panel("aiPoll", { id }, owner).state, "waiting");
  assert.ok(jobs.mcp("aiReply", { ...args, result: reply }, owner).accepted);
  assert.deepEqual(jobs.panel("aiPoll", { id }, owner), { state: "ready", result: reply });
  assert.throws(() => jobs.mcp("aiReply", { ...args, result: reply }, owner), expired);
  assert.ok(jobs.panel("aiCancel", { id }, owner).cancelled);
  const previous = start("copilot"), keep = start("claude", other);
  jobs.clear(owner);
  assert.throws(() => jobs.panel("aiPoll", { id: previous.id }, owner), expired);
  assert.equal(jobs.panel("aiPoll", { id: keep.id }, other).state, "waiting");
  time = keep.expires;
  assert.throws(() => jobs.panel("aiPoll", { id: keep.id }, other), expired);
  for (let i = 0; i < 12; i++) start();
  assert.throws(start, { code: "AI_BUSY" });
  jobs.clear();
});

test("CLI jobs support cancellation, late completions, overlap limits and redacted errors", async () => {
  const calls = [], notices = [];
  const jobs = aiJobs({ run(client, prompt, signal) {
    const call = { client, prompt, signal, ...Promise.withResolvers() };
    calls.push(call);
    return call.promise;
  } });
  const start = () => jobs.panel("aiStart", { input, client: "claude", transport: "cli" }, 1, token => notices.push(token));
  const poll = ({ id }) => jobs.panel("aiPoll", { id }, 1);
  const first = start(), second = start();
  assert.equal(poll(first).state, "running");
  assert.equal(calls[0].prompt, aiPrompt(input));
  assert.throws(start, { code: "AI_BUSY" });
  jobs.panel("aiCancel", { id: first.id }, 1);
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve(JSON.stringify(reply));
  calls[1].resolve(JSON.stringify(reply));
  await tick();
  assert.throws(() => poll(first), { code: "AI_EXPIRED" });
  assert.equal(poll(second).state, "ready");
  assert.deepEqual(notices, [second.notice]);
  assert.notEqual(second.id, second.notice);
  for (const error of ["AI_CLI_MISSING", "AI_CLI_FAILED", "OTHER"]) {
    const task = start();
    calls.at(-1).reject(Object.assign(new Error("secret"), { code: error }));
    await tick();
    assert.equal(notices.at(-1), task.notice);
    assert.deepEqual(poll(task), { state: "failed", error: error === "OTHER" ? "INVALID_AI_RESULT" : error });
  }
  const bad = start();
  calls.at(-1).resolve("not JSON");
  await tick();
  assert.equal(poll(bad).error, "INVALID_AI_RESULT");
  start();
  jobs.clear();
  calls.at(-1).reject(new Error());
  await tick();
});

test("an unavailable notice channel cannot lose a completed reply or disclose a poll handle", () => {
  const jobs = aiJobs(), owner = {}, client = "copilot";
  const notices = [];
  const started = jobs.panel("aiStart", { input, client, transport: "mcp" }, owner, value => {
    notices.push(value);
    throw new Error("disconnected");
  });
  const { id, ticket, notice } = started;
  assert.equal(new Set([id, ticket, notice]).size, 3);
  jobs.mcp("aiRequest", { ticket, client }, owner);
  assert.deepEqual(notices, []);
  assert.ok(jobs.mcp("aiReply", { ticket, client, result: reply }, owner).accepted);
  assert.deepEqual(notices, [notice]);
  assert.deepEqual(jobs.panel("aiPoll", { id }, owner), { state: "ready", result: reply });
  jobs.clear();
});

test("only fixed executable paths and arguments are used, with stdin and an isolated directory", async t => {
  const root = mkdtempSync(join(tmpdir(), "kosaji-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const locate = client => findCLI(client, root);
  assert.throws(() => locate("../other"), { code: "INVALID_AI_REQUEST" });
  for (const client of aiClients) {
    const path = join(bin, client);
    writeFileSync(path, "");
    chmodSync(path, 0o777);
    assert.notEqual(locate(client), path);
    chmodSync(path, 0o700);
    assert.equal(locate(client), path);
    const controller = new AbortController();
    let dir;
    const text = await runCLI(client, "synthetic stdin", controller.signal, { locate, start(executable, args, opts) {
      assert.equal(executable, path);
      assert.equal(opts.shell, false);
      assert.equal(opts.signal, controller.signal);
      assert.equal(opts.env.TMPDIR, opts.cwd);
      dir = opts.cwd;
      assert.ok(existsSync(dir));
      assert.equal(opts.env.OPENAI_API_KEY, undefined);
      assert.ok(!args.join(" ").includes("synthetic"));
      assert.ok(args.includes(({ codex: "--ephemeral", claude: "--restricted", copilot: "--disable-builtin-mcps" })[client]));
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
      child.stdin.on("data", b => assert.equal(b.toString(), "synthetic stdin"));
      queueMicrotask(() => { child.stdout.write("成功"); child.emit("close", 0); });
      return child;
    } });
    assert.equal(text, "成功");
    assert.equal(existsSync(dir), false);
  }
});

test("CLI failures cannot echo private output, invalid UTF-8, environment or command details", async () => {
  const controller = new AbortController();
  const launch = (start, locate = () => "fake") => runCLI("codex", "text", controller.signal, { start, locate });
  await assert.rejects(launch(undefined, () => undefined), { code: "AI_CLI_MISSING" });
  await assert.rejects(launch(() => { throw new Error("private"); }), { code: "AI_CLI_FAILED" });
  for (const action of ["error", "pipe", "oversize", "invalid", "nonzero"]) {
    let killed;
    const spawn = () => {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
        kill(signal) { killed = signal; } });
      queueMicrotask(() => {
        if (action === "error") child.emit("error", new Error("private"));
        if (action === "pipe") child.stdin.emit("error", new Error("private"));
        if (action === "oversize") child.stdout.write(Buffer.alloc(150001));
        if (action === "invalid") child.stdout.write(Buffer.from([0xff]));
        child.emit("close", action === "nonzero" ? 1 : 0);
      });
      return child;
    };
    await assert.rejects(launch(spawn), e => !e.message.includes("private") &&
      e.code === (action === "oversize" ? "AI_TOO_LARGE" : "AI_CLI_FAILED"));
    if (["oversize", "pipe"].includes(action)) assert.equal(killed, "SIGKILL");
  }
  controller.abort();
  await assert.rejects(launch(), { code: "CANCELLED" });
});

test("the five minute CLI timeout stops the child and the fifteen minute job limit erases replies", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stopped = false;
  const jobs = aiJobs({ run: (_client, _prompt, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => { stopped = true; reject(new Error("timed out")); });
  }) });
  const { id } = jobs.panel("aiStart", { input, client: "copilot", transport: "cli" }, 1);
  t.mock.timers.tick(300000);
  await tick();
  assert.equal(stopped, true);
  assert.deepEqual(jobs.panel("aiPoll", { id }, 1), { state: "failed", error: "AI_TIMEOUT" });
  t.mock.timers.tick(600000);
  assert.throws(() => jobs.panel("aiPoll", { id }, 1), { code: "AI_EXPIRED" });
});

test("MCP pages fit tool output, enforce sequential retrieval and reconstruct long Unicode sources exactly", () => {
  const jobs = aiJobs(), owner = {};
  const payload = { ...input, instruction: "長い指示😀".repeat(1200),
    sources: Array.from({ length: 180 }, (_, i) => ({ id: "P" + (i + 1), kind: "paragraph", title: "Doc 1",
      text: i === 0 ? "Extended😀 excerpt. ".repeat(920) : "Paragraph information. ".repeat(13) + i })) };
  const { ticket } = jobs.panel("aiStart", { input: payload, client: "codex", transport: "mcp" }, owner);
  const args = { ticket, client: "codex" };
  const read = offset => jobs.mcp("aiRequest", { ...args, offset }, owner);
  const answer = () => jobs.mcp("aiReply", { ...args, result: reply }, owner);
  assert.throws(answer, { code: "AI_INCOMPLETE" });
  assert.throws(() => read(2), { code: "AI_PAGE_REQUIRED" });
  assert.throws(() => read(-1), { code: "AI_PAGE_REQUIRED" });
  assert.throws(() => read("0"), { code: "AI_PAGE_REQUIRED" });
  let instruction = "", part = read(0), index = 0;
  assert.equal(read(0), part);
  assert.throws(answer, { code: "AI_INCOMPLETE" });
  const rows = new Map();
  while (part) {
    assert.equal(part.offset, index++);
    assert.ok(Buffer.byteLength(JSON.stringify(part)) < 7600);
    instruction += part.input.instruction;
    for (const s of part.input.sources) {
      assert.ok(s.text.isWellFormed());
      if (rows.has(s.id)) rows.get(s.id).text += s.text;
      else rows.set(s.id, { ...s });
    }
    if (part.nextOffset === undefined) break;
    part = read(part.nextOffset);
  }
  assert.equal(part.pageCount, index);
  assert.equal(instruction, payload.instruction);
  assert.deepEqual([...rows.values()], payload.sources);
  assert.throws(() => read(index), { code: "AI_PAGE_REQUIRED" });
  assert.ok(answer().accepted);
  jobs.clear();
});
