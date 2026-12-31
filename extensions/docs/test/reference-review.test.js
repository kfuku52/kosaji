import test from "node:test";
import assert from "node:assert/strict";
import { mapReferenceReads, reviewPage, reviewRequest } from "../packages/core/src/reference-review.js";
import { readReferenceReport } from "../packages/extension/src/reference-report.js";
import { data, exampleUri, otherUri, documentFixture, exampleLines, supplement } from "./fixtures/reference-documents.js";

const main = documentFixture(exampleLines);
const docs = [main, supplement()];
const documentIds = docs.map(d => d.documentId);
const opts = { deadlineAt: Date.now() + 60000 };
const run = (method, args, documents = docs) => readReferenceReport(method,
  { documentIds: documents.map(d => d.documentId), ...args }, async id => documents.find(d => d.documentId === id), opts);

test("independent document reads are bounded and commit in the selected order", async () => {
  const docs = Array.from({ length: 5 }, (_, i) => documentFixture(["See Fig. 2."], "example-document-" + i));
  const ids = docs.map(d => d.documentId), pending = docs.map(() => Promise.withResolvers());
  const calls = [];
  const result = readReferenceReport("findReferences", { documentIds: ids, query: "Fig. 2" }, id => {
    calls.push(id);
    return pending[ids.indexOf(id)].promise;
  }, opts);
  assert.deepEqual(calls, ids.slice(0, 3));
  for (const i of [2, 3, 1, 0, 4]) {
    pending[i].resolve(docs[i]);
    await new Promise(resolve => setImmediate(resolve));
    if (i === 2) assert.deepEqual(calls, ids.slice(0, 4));
  }
  assert.deepEqual((await result).rows.map(r => r.documentId), ids);
  assert.deepEqual(calls, ids);
});

test("parallel reads stop scheduling on failure and reject expired responses without partial results", async () => {
  const calls = [], pending = Promise.withResolvers();
  const reads = mapReferenceReads([1, 2, 3, 4, 5], async n => {
    calls.push(n);
    if (n === 1) return pending.promise;
    throw new Error("failed read " + n);
  });
  await new Promise(resolve => setImmediate(resolve));
  pending.resolve(1);
  await assert.rejects(reads, /failed read 2/);
  assert.deepEqual(calls, [1, 2, 3]);
  const controller = new AbortController();
  await assert.rejects(readReferenceReport("citationEvidence", { documentIds: [main.documentId] },
    async () => { controller.abort(); return main; }, { ...opts, signal: controller.signal }), { code: "CANCELLED" });
  await assert.rejects(readReferenceReport("findReferences", { documentIds, query: "not numbered" },
    assert.fail, opts), { code: "INVALID_REQUEST" });
});

test("MCP review resolves cross-document captions, fields, ranges and contexts only on request", async () => {
  const smart = await run("findReferences", { query: "Fig. 2" });
  assert.equal(smart.total, 2);
  assert.ok(smart.rows.every(row => row.reference === "Fig. 2" && !row.caption && !row.context));
  assert.doesNotMatch(JSON.stringify(smart), /Flow diagram|Introduction|example|Supplementary|author|token/i);
  const both = await run("findReferences", { query: "Supplementary Fig. 1", includeCaptions: true, includeContext: true });
  assert.deepEqual(both.rows.map(row => row.documentId), documentIds);
  assert.ok(both.rows[1].caption && both.rows[1].linked);
  assert.match(both.rows[1].context, /Sampling locations/);
  await assert.rejects(run("findReferences", { query: "Fig. .*" }), { code: "INVALID_REQUEST" });
  const checks = await run("checkReferences", { issue: "uncited" });
  assert.equal(checks.total, 1);
  assert.equal(checks.rows[0].reference, "Table 1");
  assert.equal((await run("checkReferences", { issue: "missingCaption" })).total, 0);
  const damaged = documentFixture([
    [{ text: "1", fieldId: "ONE123", items: [{}] }],
    [{ text: "2", fieldId: "TWO123", items: [{ uri: otherUri, itemData: { DOI: data.DOI } }] }],
    [{ text: "3", fieldId: "BAD123", items: [{}], corrupted: true, link: "" }],
  ]);
  const page = await run("checkReferences", {}, [damaged]);
  assert.equal(page.rows.find(row => row.issue === "duplicateDoi").other, exampleUri);
  assert.equal(page.rows.find(row => row.issue === "brokenField").paragraph, undefined);
  assert.ok(page.rows.find(row => row.issue === "metadata").missing.includes("year"));
});

test("citation evidence is paged, section filtered, cluster expanded and abstract access is separate from prose", async () => {
  const first = await run("citationEvidence", { limit: 1 });
  assert.equal(first.nextOffset, 1);
  assert.equal(first.total, 3);
  assert.equal(first.rows[0].title, data.title);
  assert.doesNotMatch(JSON.stringify(first), /abstract|context|section|Early work|locator|Sampling/);
  const last = await run("citationEvidence", { offset: 1, includeAbstracts: true });
  assert.equal(last.rows.length, 2);
  assert.equal(last.rows[0].abstractSource, "document");
  assert.equal(last.rows[0].abstract, data.abstract);
  assert.equal(last.rows[1].abstract, undefined);
  assert.equal(last.nextOffset, undefined);
  const section = await run("citationEvidence", { section: "introduction", includeContext: true });
  assert.equal(section.total, 1);
  assert.match(section.rows[0].context, /Early work/);
  assert.equal(section.rows[0].section, "Introduction");
  assert.equal((await run("citationEvidence", { documentIds: [main.documentId], fieldId: "BBBBBB", itemUri: otherUri })).total, 1);
  assert.equal((await run("citationEvidence", { offset: 1000 })).rows.length, 0);
});

test("a single paragraph request follows the selected field and includes other citations only in its paragraph", async () => {
  const query = { sameParagraphAs: "BBBBBB", includeContext: true };
  const target = documentFixture(["Inserted before review", exampleLines[1], [
    ...exampleLines[5], " Compare ", { text: "(Lee et al., 2022)", fieldId: "CCCCCC", items: [{}] },
  ]]);
  const result = await run("citationEvidence", query, [target]);
  assert.deepEqual(result.rows.map(row => row.fieldId), ["BBBBBB", "BBBBBB", "CCCCCC"]);
  assert.ok(result.rows.every(row => row.paragraph === 3 && row.context.includes("Compare")));
  await assert.rejects(run("citationEvidence", query, [documentFixture(["Rewritten"])]), { code: "FIELD_NOT_FOUND" });
  await assert.rejects(run("citationEvidence", query), { code: "INVALID_REQUEST" });
  await assert.rejects(run("citationEvidence", { ...query, fieldId: "CCCCCC" }, [target]), { code: "INVALID_REQUEST" });
});

test("the whitelist rejects unrelated documents, unrequested data, invalid result shapes and oversized input", async () => {
  for (const args of [
    { documentIds: [] }, { documentIds: [main.documentId, main.documentId] }, { includeContext: "yes" },
    { section: "" }, { limit: 11 }, { offset: -1 }, { fieldId: "AAAAAA" }, { itemUri: "bad" }, { unexpected: true },
  ]) assert.throws(() => reviewRequest("citationEvidence", { documentIds, ...args }));
  assert.throws(() => reviewRequest("other", {}));
  assert.throws(() => reviewRequest("checkReferences", { documentIds, issue: "oops" }));
  assert.throws(() => reviewRequest("findReferences", { documentIds, query: "a".repeat(150) }));
  const options = reviewRequest("citationEvidence", { documentIds });
  const result = await run("citationEvidence", {});
  for (const bad of [{ context: "secret" }, { abstract: "secret" }, { documentId: "unrelated-document" },
    { fieldId: 3 }, { paragraph: -1 }, { itemUri: "other" }, { title: "x".repeat(513) }]) {
    const altered = structuredClone(result);
    Object.assign(altered.rows[0], bad);
    assert.throws(() => reviewPage("citationEvidence", options, altered));
  }
  assert.throws(() => reviewPage("citationEvidence", options, { ...result, nextOffset: 2 }));
  const extras = reviewRequest("citationEvidence", { documentIds, includeContext: true, includeAbstracts: true, section: "Results" });
  for (const bad of [{ abstractSource: "secret" }, { section: "unpaired" }, { context: "text", section: "Introduction" }]) {
    const modified = structuredClone(result);
    Object.assign(modified.rows[0], bad);
    assert.throws(() => reviewPage("citationEvidence", extras, modified));
  }
  const broken = { documentId: main.documentId, fieldId: "AAAAAA", issue: "brokenField" };
  for (const bad of [{ from: "secret" }, { tabId: "t.1" }, { reference: ["Fig. 1"] }]) {
    assert.throws(() => reviewPage("checkReferences", reviewRequest("checkReferences", { documentIds }),
      { total: 1, rows: [{ ...broken, ...bad }] }));
  }
  await assert.rejects(readReferenceReport("citationEvidence", { documentIds }, async () => supplement(), opts),
    { code: "DOCUMENT_MISMATCH" });
  await assert.rejects(readReferenceReport("citationEvidence", { documentIds }, () => assert.fail("expired load"), { deadlineAt: 1 }),
    { code: "REQUEST_EXPIRED" });
});
