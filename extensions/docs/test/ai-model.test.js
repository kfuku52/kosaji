import test from "node:test";
import assert from "node:assert/strict";
import {
  candidateUrl, changedText, changesSince, checkedReview, mcpRequest, prepareAI, reviewCSV, reviewerComments,
} from "../packages/extension/src/ai-model.js";
import { referenceDocument, referenceProject, literalMatches } from "../packages/extension/src/reference-index.js";
import { maskedPassage } from "../packages/extension/src/ai-rewrite.js";
import { aiBytes, AI_INPUT_BYTES } from "../packages/core/src/ai-review.js";
import { documentFixture, exampleLines, exampleUri, otherUri, supplement } from "./fixtures/reference-documents.js";

const main = documentFixture(exampleLines), extra = supplement();
const project = referenceProject([main, extra].map(doc => referenceDocument(doc)));
const base = { mode: "chat", instruction: "Compare the evidence.", language: "en", scope: "project" };
const prepare = (options, call) => prepareAI(project, { ...base, ...options }, undefined, call);
const payload = async opts => (await prepare(opts)).inputs[0];
const selection = { scope: "selection", loc: literalMatches(project, "identified a pattern")[0] };
const reply = rows => ({ answer: "Test", rows: rows.map(row => ({ reason: "Test", ...row })) });
const empty = { code: "AI_NO_SOURCES" };

test("project, section, changed and selected scopes retain local navigation and omit document identifiers and field codes", async () => {
  const { inputs: [input], targets } = await prepare({ history: "Previous question" });
  assert.ok(input.sources.some(s => s.kind === "history"));
  assert.ok(input.sources.some(s => targets.get(s.id).loc?.d === 1));
  assert.doesNotMatch(JSON.stringify(input), /test-doc|revision-1|fieldId|zotero\.org|#fig|AAAAAA|Example abstract|ABCD2345/);
  const doc = await payload({ scope: "document", docIndex: 1 });
  assert.equal(doc.sources.length, 2);
  const section = await payload({ scope: "section", docIndex: 0, section: "Results" });
  assert.ok(section.sources.every(s => s.kind === "paper" || s.title.includes("Results")));
  const part = await payload(selection);
  assert.deepEqual(part.sources.map(s => s.text), ["identified a pattern"]);
  await assert.rejects(prepare({ scope: "selection" }), empty);
  await assert.rejects(prepare({ instruction: " " }), empty);
  await assert.rejects(prepare({ scope: "changes" }), empty);
  assert.equal(changesSince(undefined, project), undefined);
  assert.equal(changesSince(project, referenceProject([project.documents[1]])), undefined);
  const previous = referenceProject([referenceDocument(documentFixture(["A", "B", "C", "B"]))]);
  const current = referenceProject([referenceDocument(documentFixture(["New", "A", "B", "D", "B", "B"]))]);
  const changed = changesSince(previous, current);
  const result = await prepareAI(current, { ...base, scope: "changes" }, changed);
  assert.deepEqual(result.inputs[0].sources.map(s => s.text), ["New", "D", "B"]);
  assert.equal(changesSince(project, referenceProject([...project.documents].reverse())), undefined);
});

test("cross-document figure scopes include associated captions, distinguish 1 vs 10 and never include image data", async () => {
  const figures = await payload({ mode: "figures", figure: "Supplementary Fig. 1" });
  assert.deepEqual(figures.sources.map(s => s.kind), ["caption", "paragraph"]);
  assert.match(figures.sources[0].text, /Sampling locations/);
  const all = await payload({ mode: "figures" });
  assert.ok(all.sources.some(s => s.text === "Table 1. Measurements."));
  await assert.rejects(prepare({ mode: "figures", figure: "Fig. 999" }), empty);
  await assert.rejects(prepare({ mode: "figures", ...selection }), empty);
  const limited = await payload({ mode: "figures", scope: "document", docIndex: 1 });
  assert.equal(limited.sources.length, 2);
});

test("verification follows each exact paper rather than the whole citation, and flags uncovered paper pairs", async () => {
  const requests = [];
  const result = await prepare({ mode: "verify", pdf: true, abstract: true, annotations: true }, async (action, params) => {
    requests.push(params);
    assert.equal(action, "aiEvidence");
    if (params.itemUri === otherUri) throw new Error();
    return { itemUri: exampleUri, sources: [{ kind: "fulltext", page: "10", key: "EXAMPLE1", text: "PDF text excerpt" }] };
  });
  assert.deepEqual(requests.map(r => [r.itemUri, r.abstract, r.pdf]), [[exampleUri, false, true], [otherUri, true, true]]);
  assert.equal(result.summary.incomplete, 1);
  assert.equal(result.summary.missing, 1);
  const [input] = result.inputs;
  const evidence = input.sources.find(s => s.kind === "fulltext");
  assert.ok(evidence.title.startsWith("fulltext · p. 10"));
  assert.equal(result.targets.get(evidence.id).attachment.key, "EXAMPLE1");
  assert.doesNotMatch(JSON.stringify(input), /EXAMPLE1|ABCD2345/);
  const paragraphs = input.sources.filter(s => s.kind === "paragraph");
  assert.deepEqual(paragraphs.map(s => s.links), [["R1"], ["R1", "R2"]]);
  const review = checkedReview(input, reply([
    { source: "P1", evidence: evidence.id, quote: "PDF text excerpt", verdict: "supports" },
    { source: "P2", evidence: "R1", verdict: "uncertain" }, { source: "P2", verdict: "uncertain" },
  ]));
  assert.deepEqual(review.pending, ["P2 → R2"]);
  assert.equal(review.rows[0].verdict, "supports");
  const without = await prepare({ mode: "verify" });
  assert.equal(without.summary.missing, 2);
  assert.equal(without.summary.reads, 0);
  const mismatch = await prepare({ mode: "matrix", pdf: true }, async () => ({ itemUri: "mismatched", sources: [] }));
  assert.equal(mismatch.summary.incomplete, 2);
});

test("Zotero and catalog candidates stay connected to the original item; unsafe provider identifiers never become links", async () => {
  const local = { uri: "http://zotero.org/users/1/items/ABCD2345", title: "Other local", date: "2000", author: "C", abstract: "Summary" };
  const pubmed = { provider: "pubmed", id: "21", title: "Article" };
  const { inputs: [input], targets } = await prepare({ mode: "recommend", ...selection, abstract: true, candidates: [local, pubmed, local] });
  assert.doesNotMatch(JSON.stringify(await payload({ mode: "recommend", ...selection, candidates: [local] })), /Summary/);
  assert.equal(input.sources.filter(s => s.kind === "candidate").length, 2);
  assert.equal(targets.get("L1").candidate.uri, local.uri);
  assert.equal(input.sources.filter(s => s.kind === "paper").length, 2);
  assert.match(targets.get("L1").source.text, /Summary/);
  assert.doesNotMatch(JSON.stringify(input), /zotero\.org/);
  assert.equal(candidateUrl(pubmed), "https://pubmed.ncbi.nlm.nih.gov/21/");
  assert.equal(candidateUrl({ provider: "openalex", id: "W213" }), "https://openalex.org/W213");
  assert.equal(candidateUrl({ provider: "crossref", doi: "10.1234/test" }), "https://doi.org/10.1234/test");
  assert.equal(candidateUrl({ provider: "openalex", id: "W123?secret" }), undefined);
  assert.equal(candidateUrl({ provider: "pubmed", id: "../path" }), undefined);
  const other = await payload({ mode: "recommend" });
  assert.equal(other.sources.filter(s => s.kind === "paper").length, 2);
  assert.equal(checkedReview(input, reply([{ source: "P1", evidence: "L1" }])).rows.length, 1);
});

test("matrix and response detect missing rows, escape spreadsheets, associate comments and preserve unknown status", async () => {
  const matrix = await prepare({ mode: "matrix", abstract: true }, async (_action, { itemUri }) => ({ itemUri, sources: [], incomplete: true }));
  const matrixRows = [{ source: "R1", organism: "Example", methods: "=x(1)", finding: "@risk", relation: 'A, "B"' }];
  const response = checkedReview(matrix.inputs[0], reply(matrixRows));
  assert.deepEqual(response.pending, ["R2"]);
  const csv = reviewCSV("matrix", response.rows, matrix.targets);
  assert.ok(csv.startsWith("\ufeff"));
  assert.match(csv, /"'=x\(1\)","'@risk","A, ""B"""/);
  const comments = "1. First issue\ncontinued\n2. Second issue\n\nThird";
  assert.equal(reviewerComments(comments).length, 3);
  assert.deepEqual(reviewerComments("A\r\n\r\nB"), ["A", "B"]);
  assert.throws(() => reviewerComments("  "), empty);
  assert.throws(() => reviewerComments(Array(61).fill("A").join("\n\n")), { code: "AI_TOO_LARGE" });
  const res = await prepare({ mode: "response", comments });
  const reviewed = checkedReview(res.inputs[0], reply([{ source: "C1", evidence: "P1", reply: "言及しました。", status: "partial" }]));
  assert.deepEqual(reviewed.pending, ["C2", "C3"]);
  assert.match(reviewCSV("response", reviewed.rows, res.targets), /言及しました。/);
  const review = await payload({ mode: "review" });
  assert.deepEqual(checkedReview(review, reply([{ source: "P1", role: "novelty", severity: "major" }])).pending,
    ["methods", "interpretation", "editor"]);
});

test("rewrite packets contain only a masked selection. Common text is compared on code point boundaries", async () => {
  const loc = { d: 0, p: 1, from: 0, to: project.documents[0].paragraphs[1].text.length };
  const draft = await prepare({ mode: "rewrite", scope: "selection", loc }, async (action, params) => {
    assert.equal(action, "aiPassage");
    return maskedPassage(main, params);
  });
  assert.doesNotMatch(JSON.stringify(draft.inputs), /Lee|Fig|test-doc|#fig/);
  assert.ok(draft.targets.get("P1").selection.revisionId);
  await assert.rejects(prepare({ mode: "rewrite" }), empty);
  assert.deepEqual(changedText("A 😀 Z", "A 😆 Z"), ["A ", "😀", "😆", " Z"]);
  assert.deepEqual(changedText("a", "ab"), ["a", "", "b", ""]);
  const command = mcpRequest("fixture-ticket", "codex");
  assert.match(command, /kosaji_docs_ai_request.*fixture-ticket.*kosaji_docs_ai_reply/);
  assert.doesNotMatch(command, /test-doc|Lee/);
});

test("long projects are split within the UTF-8 budget with no orphaned rows; library reads are bounded", async () => {
  const small = referenceProject([referenceDocument(documentFixture(Array.from({ length: 110 }, (_, i) => "Line " + i)))]);
  assert.equal((await prepareAI(small, base)).inputs.length, 1);
  const lines = Array.from({ length: 63 }, (_, i) => "長い段落".repeat(260) + i);
  const long = referenceProject([referenceDocument(documentFixture(lines))]);
  const output = await prepareAI(long, base);
  assert.ok(output.inputs.length > 1);
  assert.ok(output.inputs.every(input => aiBytes(input) <= AI_INPUT_BYTES));
  assert.deepEqual(output.inputs.flatMap(input => input.sources.map(s => s.text)), lines);
  const ph = Array.from({ length: 25 }, (_, i) => ["Example ", { text: "Study " + i,
    fieldId: String(i).padStart(6, "0"), items: [{ uri: exampleUri.replace("/12/", "/" + (i + 1) + "/") }] }]);
  const papers = referenceProject([referenceDocument(documentFixture(["Seeking examples", ...ph]))]);
  const pending = Promise.withResolvers(), requested = [];
  let active = 0, peak = 0;
  const work = prepareAI(papers, { ...base, mode: "verify", pdf: true }, undefined, async (_action, { itemUri, query }) => {
    const index = requested.length;
    requested.push({ itemUri, query });
    peak = Math.max(++active, peak);
    if (!index) await pending.promise;
    else await Promise.resolve();
    active--;
    return { itemUri, sources: [{ kind: "fulltext", text: "Excerpt " + index }] };
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(peak, 3);
  assert.deepEqual(requested.map(row => row.itemUri), [...papers.papers.keys()].slice(0, 16));
  assert.equal(requested[0].query, "Example Study 0");
  pending.resolve();
  const evidence = await work;
  assert.deepEqual(evidence.inputs[0].sources.filter(s => s.kind === "fulltext").map(s => s.text),
    requested.map((_, i) => "Excerpt " + i));
  assert.equal(evidence.summary.reads, 16);
  assert.equal(evidence.summary.limited, 9);
  const ranked = await prepareAI(papers, { ...base, mode: "recommend", scope: "selection", loc: { d: 0, p: 0, from: 0, to: 7 } });
  assert.equal(ranked.summary.omitted, 5);
});

test("matrix PDF queries use the first three distinct paragraphs and non-PDF lookups omit manuscript text", async () => {
  const doc = documentFixture(Array.from({ length: 5 }, (_, i) => ["Finding " + i + " ", {
    text: "Study", fieldId: "M0000" + i, items: [{ uri: exampleUri }],
  }]));
  const p = referenceProject([referenceDocument(doc)]);
  const requests = [];
  const lookup = async (_, request) => {
    requests.push(request);
    return { itemUri: request.itemUri, sources: [] };
  };
  const packet = await prepareAI(p, { ...base, mode: "matrix", pdf: true }, undefined, lookup);
  assert.equal(requests[0].query, "Finding 0 Study Finding 1 Study Finding 2 Study");
  assert.equal(packet.targets.get("P1").loc.p, 0);
  await prepareAI(p, { ...base, mode: "verify", annotations: true }, undefined, lookup);
  assert.equal(requests[1].query, "");
  assert.equal(requests.length, 2);
});

test("cached rankings respect changing instructions, candidate exclusions and project reloads", async () => {
  const p = referenceProject([referenceDocument(main)]);
  const [a, b] = p.papers.values();
  const draft = { ...base, mode: "recommend", ...selection };
  const rank = async (instruction, candidates = [], current = p) => {
    Object.assign(draft, { instruction, candidates });
    const packet = await prepareAI(current, draft);
    return [...packet.targets.values()].filter(t => t.paper).map(t => t.paper.uri);
  };
  a.title = "Alpha"; b.title = "Beta";
  assert.deepEqual(await rank("Beta"), [b.uri, a.uri]);
  assert.deepEqual(await rank("Beta", [b]), [a.uri]);
  assert.deepEqual(await rank("Alpha"), [a.uri, b.uri]);
  const reload = referenceProject([referenceDocument(main)]);
  reload.papers.get(b.uri).title = "Alpha";
  assert.deepEqual(await rank("Alpha", [], reload), [b.uri, a.uri]);
});

test("changes keep duplicate occurrences independent across tabs and segments", () => {
  const rows = values => ({ documents: [{ documentId: "fixture", paragraphs: values.map(([tabId, segmentId]) =>
    ({ tabId, segmentId, text: "Repeated" })) }] });
  const before = rows([["a", "head"], ["a", "body"], ["b", "body"]]);
  const after = rows([["b", "body"], ["a", "body"], ["a", "body"], ["a", "foot"], ["c", "body"]]);
  assert.deepEqual([...changesSince(before, after)], ["0:2", "0:3", "0:4"]);
});
