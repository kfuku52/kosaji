// Offline comparison with a trusted Git revision. No profile, network or user data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { data, documentFixture, exampleUri, otherUri } from "../test/fixtures/reference-documents.js";

const root = resolve(import.meta.dirname, "..");
const git = args => execFileSync("git", args, { cwd: root });
const ref = process.argv[2] ?? "HEAD";
const revision = git(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]).toString().trim();
const warmups = 2, rounds = 7;
const temp = mkdtempSync(join(tmpdir(), "kosaji-references-"));

async function load(directory) {
  const module = name => import(pathToFileURL(join(directory, "packages/extension/src", name + ".js")));
  return { ...await module("reference-index"), ...await module("panel-model"),
    ...await module("reference-report"), ...await module("reference-changes") };
}

function fixture(paragraphs, citations, figureCount) {
  const lines = ["Introduction"], captions = [];
  const number = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  function item(i) {
    if (!(i % 5)) return { uri: exampleUri, id: 123, itemData: data };
    // Repeated and distinct works, with stable metadata for each identity.
    const k = i % 500;
    const key = "DEFGHJ" + number[k >> 5] + number[k % 32];
    return { uri: "http://zotero.org/users/12/items/" + key, id: 1000 + k, itemData: {
      ...data, title: "Regional measurements in sample population " + k,
      author: [{ family: "Researcher" + k }], DOI: "10.1234/example-" + k,
      abstract: "Synthetic study using field observations. ".repeat(8),
    } };
  }
  for (let n = 1; n <= figureCount; n++) {
    captions.push([{ text: "Figure " + n, link: "#figur_x" + n }, ". Distribution of observations by sampling site " + n + "."]);
    captions.push([{ text: "Supplementary Fig.\u00a0" + n, link: "#sfigu_y" + n }, ". Secondary observations by site " + n + "."]);
  }
  let field = 0;
  for (let i = 0; i < paragraphs; i++) {
    if (i === Math.floor(paragraphs / 2)) lines.push("Results");
    const n = i % figureCount + 1;
    const line = ["Sample " + i + ". The relationship between groups was robust to variation in the distribution of independent measurements."];
    if (i % 3 === 0) line.push(" See ", { text: "Fig.\u00a0" + n, link: "#fig_x" + n }, "a–c.");
    if (i % 7 === 0) line.push(" Also ", { text: "Supplementary Fig. " + n, link: "#sfi_y" + n }, ".");
    if (i % 11 === 0) line.push(" See Figs. 1–3 and 5.");
    if (field < citations && i === Math.floor(field * paragraphs / citations)) {
      const items = [item(field)];
      if (field % 11 === 0) items.push({ uri: otherUri, id: 456, locator: "3", label: "page",
        itemData: { type: "book", title: "Field manual" } });
      line.push(" Evidence ", { text: "[" + (field + 1) + (items.length > 1 ? ", 901" : "") + "]",
        fieldId: "C" + String(field).padStart(5, "0"), items }, ".");
      field++;
    }
    lines.push(line);
  }
  assert.equal(field, citations);
  return [documentFixture(lines), documentFixture(captions, "example-doc-legends", "Legends")];
}

const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const round = n => Number(n.toFixed(3));
async function compare(label, tasks, cycles = 1) {
  // Compare the actual complete results, including list order, UTF-16 locations,
  // preview examples, named-range requests and revision guards.
  assert.deepEqual(await tasks[1](), await tasks[0](), label);
  const samples = [[], []];
  for (let r = -warmups; r < rounds; r++) {
    for (const side of r % 2 ? [1, 0] : [0, 1]) {
      const run = tasks[side];
      const start = performance.now();
      for (let i = 0; i < cycles; i++) await run();
      if (r >= 0) samples[side].push((performance.now() - start) / cycles);
    }
  }
  const [before, after] = samples.map(median);
  return { label, cycles, before: round(before), after: round(after), speedup: round(before / after),
    samples: samples.map(series => series.map(round)) };
}

async function measure(variants, paragraphs, citations, figures) {
  const docs = fixture(paragraphs, citations, figures);
  const params = { documentId: docs[0].documentId, revisionId: docs[0].revisionId, mode: "all",
    fromUri: exampleUri, itemUri: "http://zotero.org/users/12/items/HHHH2345" };
  const resolveItem = async ({ libraryUri, itemKey }) => ({ itemKey, itemUri: libraryUri + "/items/" + itemKey,
    itemData: { type: "book", title: "Replacement", id: 9999 } });
  const read = api => api.referenceProject(docs.map(doc => api.referenceDocument(doc)));
  const project = variants.map(read);
  assert.equal(project[0].documents[0].fields.length, citations);
  assert.equal(project[0].groups.length, figures * 2);
  assert.equal(project[0].papers.get(exampleUri).mentions.length, citations / 5);
  assert.equal(project[0].papers.get(otherUri).mentions.length, Math.ceil(citations / 11));
  const timings = [];
  const bench = async (label, run, cycles) =>
    timings.push(await compare(label, variants.map((api, i) => () => run(api, project[i])), cycles));
  await bench("index + checks", read);
  const figuresToFind = ["Fig. 1", "Fig. 2", "Fig. 1b", "Fig. 10", "Supplementary Fig. 1", "Table 3"];
  await bench("number search x6", (api, p) => figuresToFind.map(q => api.searchFigures(p, q)), 12);
  const keywords = ["R", "Re", "Rese", "Researcher37", "2022", "Lin", "population", "10.1234/example-47", "absent"];
  await bench("Zotero filter x9", (api, p) => keywords.map(q => api.searchPapers(p, q)), 8);
  const terms = ["Fig. 1", "Supplementary Fig. 1", "Supplementary\u00a0Fig. 1", "not present"];
  await bench("literal search x4", (api, p) => terms.map(q => api.literalMatches(p, q)), 3);
  await bench("jump selection x10", (api, p) =>
    p.documents[0].fields.slice(-10).map(loc => api.jumpTarget(p, { ...loc, d: 0 }, 1)), 2);
  await bench("replace preview", api => api.prepareReferenceChange(docs[0], params, resolveItem));
  const byId = new Map(docs.map(doc => [doc.documentId, doc]));
  const report = (api, method, args) => api.readReferenceReport(method, {
    documentIds: [...byId.keys()], includeContext: true, ...args,
  }, async id => byId.get(id), { deadlineAt: Date.now() + 5000 });
  await bench("MCP figure scan", api => report(api, "findReferences", { query: "Supplementary Fig. 1", includeCaptions: true }));
  await bench("MCP citation evidence", api => report(api, "citationEvidence", { itemUri: exampleUri, includeAbstracts: true }));
  return { paragraphs, citations, labels: figures * 2, timings };
}

// Fixed simulated read latency makes batching observable separately from CPU.
async function review(api) {
  const docs = Array.from({ length: 6 }, (_, n) => documentFixture(["See Fig. " + (n + 1) + "."], "test-document-" + n));
  const ids = docs.map(doc => doc.documentId);
  const reads = [];
  const report = await api.readReferenceReport("findReferences", { documentIds: ids, query: "Figs. 1–6" }, async id => {
    reads.push(id);
    await wait(12);
    return docs[ids.indexOf(id)];
  }, { deadlineAt: Date.now() + 5000 });
  assert.equal(report.total, ids.length);
  assert.deepEqual(reads, ids);
  return report;
}

try {
  const archive = git(["archive", "--format=tar", revision, "packages/core/src", "packages/extension/src"]);
  execFileSync("tar", ["-xf", "-", "-C", temp], { input: archive });
  writeFileSync(join(temp, "package.json"), JSON.stringify({ type: "module" }));
  const variants = [await load(temp), await load(root)];
  const sizes = [[1800, 150, 53], [10000, 900, 163]];
  const results = [];
  for (const size of sizes) results.push(await measure(variants, ...size));
  const simulated = await compare("MCP review (6 Docs, 12 ms per read)", variants.map(api => () => review(api)));
  console.log(JSON.stringify({ revision, node: process.version, cpu: cpus()[0].model, platform: process.platform,
    arch: process.arch, warmups, rounds, units: "median ms", results, simulated, equivalent: true }, null, 2));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
