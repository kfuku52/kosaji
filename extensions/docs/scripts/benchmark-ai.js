// Compare to a trusted Git revision containing the AI panel. No external
// services, accounts, browser profiles or actual documents are used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const git = args => execFileSync("git", args, { cwd: root, maxBuffer: 8 * 1024 * 1024 });
const ref = process.argv[2] ?? "HEAD";
const revision = git(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]).toString().trim();
const warmups = 3, rounds = 9;
const base = { language: "ja", scope: "project", instruction: "Check the field observations and manuscript results." };
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const median = seq => [...seq].sort((a, b) => a - b)[Math.floor(seq.length / 2)];
const round = n => Number(n.toFixed(3));

async function load(dir) {
  const module = name => import(pathToFileURL(join(dir, "packages", name + ".js")));
  return { ...await module("extension/src/ai-model"), ...await module("extension/src/reference-index"),
    ...await module("bridge/src/request-dispatcher"), ...await module("bridge/src/ai-jobs"),
    ...await module("bridge/src/request-queue"), ...await module("core/src/zotero-reading") };
}

function fixture(api, count, papers) {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const items = range(papers, i => ({
    uri: "http://zotero.org/users/12/items/ABCD23" + alphabet[i >> 5] + alphabet[i % 32],
    title: "Regional measurements in sample population " + i, authors: "Researcher " + i, year: "2026",
    abstract: range(12, j => "We compared " + (i % 4 ? "traits" : "field observations") +
      " among sites " + (i + j) + " and " + (i + j + 1) + " using historical measurements of species distribution.").join(" "),
    missing: [],
  }));
  const paragraphs = range(count, i => ({
    text: "Sample " + i + ". Sampling across sites revealed an association with temperature. " +
      "We compared patterns among populations (Supplementary Fig.\u00a0" + (1 + i % 10) + "). " +
      (i % 12 ? "Historical observations support this interpretation." : "追加資料と照合した。"),
    tabId: "t.0", segmentId: "", section: i < count / 2 ? "Results" : "Discussion",
  }));
  const fields = range(Math.floor(count / 2), i => ({
    p: 2 * i, from: 0, to: 6, uris: [items[i % papers].uri], fieldId: "F" + String(i).padStart(5, "0"),
  }));
  return api.referenceProject([{ documentId: "fixture-manuscript", paragraphs, fields, items, issues: [], figures: [] }]);
}

async function compare(label, tasks, cycles = 1) {
  // Check complete request, block and row ordering, private navigation
  // targets, evidence associations, coverage counts and output values.
  assert.deepEqual(await tasks[1](), await tasks[0](), label);
  const samples = [[], []];
  for (let i = -warmups; i < rounds; i++) {
    for (const side of i % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      for (let n = 0; n < cycles; n++) await tasks[side]();
      if (i >= 0) samples[side].push((performance.now() - start) / cycles);
    }
  }
  const [before, after] = samples.map(median);
  return { label, cycles, before: round(before), after: round(after), speedup: round(before / after),
    samples: samples.map(seq => seq.map(round)) };
}

function pages(api, input) {
  const jobs = api.aiJobs(), owner = {}, client = "codex";
  const { ticket } = jobs.panel("aiStart", { input, client, transport: "mcp" }, owner);
  const result = [];
  try {
    let offset = 0;
    do {
      const page = jobs.mcp("aiRequest", { client, ticket, offset }, owner);
      result.push(page);
      offset = page.nextOffset;
    } while (offset !== undefined);
    assert.ok(result.length > 10);
    return result;
  } finally { jobs.clear(); }
}

// Drive both the sidebar scheduler and the actual bridge dispatcher.
// Replace only Zotero's HTTP endpoint, with deterministic local latency.
async function evidence(api, project) {
  const channel = new EventEmitter(), responses = new Map();
  const readQueue = api.createBoundedQueue?.(9, 3);
  channel.send = ({ response }) => responses.set(response.id, response);
  const paths = [];
  const dispatch = api.createRequestDispatcher((method, params, { signal }) => {
    assert.equal(method, "aiEvidence");
    return api.readAIEvidence(params, { signal, readQueue, fetch: async url => {
      paths.push(url);
      await wait(12);
      const key = url.split("/").at(-1);
      return Response.json({ key, library: { type: "user", id: 12 }, data: { key, abstractNote: "Article " + key } },
        { headers: { "X-Zotero-Version": "7.0" } });
    } });
  });
  const packet = await api.prepareAI(project, { ...base, mode: "verify", abstract: true }, undefined, async (method, params) => {
    const id = params.itemUri;
    await dispatch(channel, { id, method, params, deadlineAt: Date.now() + 30000 }, channel);
    const response = responses.get(id);
    if (!response?.ok) throw new Error("Read was not accepted.");
    return response.result;
  });
  assert.equal(new Set(paths).size, 16);
  assert.equal(paths.length, 16);
  assert.equal(packet.summary.incomplete + packet.summary.missing, 0);
  return { paths, packet };
}

async function measure(variants) {
  const results = [];
  const bench = async (label, run, cycles) =>
    results.push(await compare(label, variants.map(api => () => run(api)), cycles));
  const selection = { scope: "selection", loc: { d: 0, p: 0, from: 0, to: 71 } };
  for (const [count, papers] of [[360, 40], [6000, 600]]) {
    for (const api of variants) {
      api.project = fixture(api, count, papers);
      api.draft = { ...base, mode: "recommend", ...selection };
      const next = structuredClone(api.project.documents);
      next[0].paragraphs.unshift({ text: "New heading", tabId: "t.0", segmentId: "" });
      for (let i = 5; i < count; i += 100) next[0].paragraphs[i].text += " Revised.";
      api.reloaded = { documents: next };
    }
    const comments = range(30, i => (i + 1) + ". Explain sampling choice " + i + ".").join("\n");
    const preview = (api, mode, form = {}) => api.prepareAI(api.project, { ...base, mode, ...form });
    const label = count + " paragraphs, " + papers + " papers / ";
    const cycles = count < 1000 ? 8 : 1;
    await bench(label + "chat", api => preview(api, "chat"), cycles);
    await bench(label + "verify with abstracts", api => preview(api, "verify", { abstract: true }), cycles);
    await bench(label + "response to 30 comments", api => preview(api, "response", { comments }), cycles);
    await bench(label + "matrix", api => preview(api, "matrix", { abstract: true }), cycles);
    await bench(label + "recommend, new project", api => {
      const project = api.referenceProject(api.project.documents);
      return api.prepareAI(project, { ...base, mode: "recommend", ...selection });
    }, cycles);
    await bench(label + "recommend, same draft", api => api.prepareAI(api.project, api.draft), cycles);
    await bench(label + "reload diff", api => api.changesSince(api.project, api.reloaded), cycles);
  }
  const input = (await variants[0].prepareAI(variants[0].project, { ...base, mode: "chat" })).inputs[0];
  await bench("MCP create job and read all pages", api => pages(api, input), 8);
  const linked = { mode: "verify", sources: [
    { id: "R1", kind: "paper", title: "Study", text: "Regional survey" },
    { id: "E1", links: ["R1"], kind: "abstract", title: "Survey abstract",
      text: "Survey results for the sampling\u00a0sites. ".repeat(300) },
    ...range(60, i => ({ id: "P" + i, kind: "paragraph", title: "Finding", text: "Survey result " + i, links: ["R1"] })),
  ] };
  const reply = { answer: "Synthetic answer", rows: range(60, i => ({
    source: "P" + i, reason: "Related passage", evidence: "E1", verdict: "partial", quote: "sampling sites.",
  })) };
  await bench("verify 60 quotes from one abstract", api => api.checkedReview(linked, reply), 5);
  for (const api of variants) {
    api.project = fixture(api, 64, 16);
    for (const paper of api.project.papers.values()) paper.abstract = "";
  }
  await bench("16 Zotero abstracts, 12 ms simulated HTTP latency each", api => evidence(api, api.project));
  return results;
}

const temp = mkdtempSync(join(tmpdir(), "kosaji-ai-benchmark-"));
try {
  const archive = git(["archive", "--format=tar", revision, "package.json", "packages/core/src",
    "packages/extension/src", "packages/bridge/src"]);
  execFileSync("tar", ["-xf", "-", "-C", temp], { input: archive });
  const results = await measure([await load(temp), await load(root)]);
  console.log(JSON.stringify({ revision, node: process.version, cpu: cpus()[0].model, platform: process.platform,
    arch: process.arch, warmups, rounds, units: "median ms", results, equivalent: true }, null, 2));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
