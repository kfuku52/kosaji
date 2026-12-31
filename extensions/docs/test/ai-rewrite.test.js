import test from "node:test";
import assert from "node:assert/strict";
import { maskedPassage, prepareRewrite, verifyRewrite } from "../packages/extension/src/ai-rewrite.js";
import { paragraphAt, referenceDocument } from "../packages/extension/src/reference-index.js";
import { applyTextBatch, documentFixture, exampleLines } from "./fixtures/reference-documents.js";

const target = (doc, p = 0, from = 0, to = paragraphAt(doc, p).text.length) =>
  ({ documentId: doc.documentId, revisionId: doc.revisionId, p, from, to, expected: paragraphAt(doc, p).text.slice(from, to) });
const edit = (doc, params, suggestion) => prepareRewrite(doc, { mode: "rewrite", ...params, suggestion });
const unsafe = { code: "AI_PROTECTED" };
const failed = { code: "CHANGE_UNVERIFIED" };

test("a passage is masked locally, applied around anchors and verified against exact link identity", () => {
  const doc = documentFixture(exampleLines);
  const params = target(doc, 1);
  const masked = maskedPassage(doc, params);
  assert.deepEqual(masked.locks, ["(Lee et al., 2022)", "Fig.\u00a01"]);
  assert.doesNotMatch(masked.text, /Lee|Fig|zotero|#fig/);
  const suggestion = "The study [[K1]] showed the pattern illustrated in [[K2]]a–c.";
  const plan = edit(doc, params, suggestion);
  assert.equal(plan.preview.before, params.expected);
  assert.equal(plan.preview.after, "The study (Lee et al., 2022) showed the pattern illustrated in Fig.\u00a01a–c.");
  assert.ok(plan.batch.requests.every(r => r.insertText || r.deleteContentRange || r.updateTextStyle));
  assert.throws(() => verifyRewrite(doc, plan.rewrite), failed);
  applyTextBatch(doc, plan.batch);
  verifyRewrite(doc, plan.rewrite);
  assert.equal(referenceDocument(doc).fields[0].editable, true);
  const ref = paragraphAt(doc, 1).paragraph.elements.find(el => el.textRun.textStyle?.link?.url === "#fig_flow");
  ref.textRun.textStyle.link.url = "#different";
  assert.throws(() => verifyRewrite(doc, plan.rewrite), failed);
  doc.tabs[0].documentTab.body.content = [];
  assert.throws(() => verifyRewrite(doc, plan.rewrite), failed);
});

test("honors the same paragraph order inside tables and segment-scoped text, without shifting UTF-16 boundaries", () => {
  const doc = documentFixture(["", "Hello"]);
  const tab = doc.tabs[0].documentTab;
  tab.footnotes = { foot: { content: [{ table: { tableRows: [{ tableCells: [{ content:
    documentFixture([["😀 X ", { text: "taxon", bold: true }, " in one group."]]).tabs[0].documentTab.body.content }] }] } }] } };
  tab.namedRanges = { other: { namedRanges: [{ ranges: [{ startIndex: 1, endIndex: 2 }] }] } };
  const params = target(doc, 1);
  assert.equal(params.expected, referenceDocument(doc).paragraphs[1].text);
  const plan = edit(doc, params, "First [[K1]] in one group.");
  const insert = plan.batch.requests[0].insertText;
  assert.deepEqual(insert.location, { tabId: "t.0", segmentId: "foot", index: 3 });
  assert.throws(() => maskedPassage(doc, target(doc, 1, 1)), unsafe);
  assert.throws(() => maskedPassage(doc, { ...params, p: 2 }), unsafe);
});

test("single characters, deleted prefixes, mid-paragraph selections and named ranges keep outside text intact", () => {
  const link = { text: "protected", link: "#custom" };
  for (const [line, suggestion, expected] of [
    [["X", link, "."], "Longer [[K1]]!", "Longer protected!"],
    [["Before ", link, "."], "[[K1]].", "protected."],
    [[link, " after."], "[[K1]]", "protected"],
    [["😀 one."], "A different sentence.", "A different sentence."],
  ]) {
    const doc = documentFixture([line]);
    const plan = edit(doc, target(doc), suggestion);
    applyTextBatch(doc, plan.batch);
    assert.equal(paragraphAt(doc, 0).text, expected);
    verifyRewrite(doc, plan.rewrite);
  }
  const doc = documentFixture(["First old parameter, last."]);
  const tab = doc.tabs[0].documentTab;
  tab.namedRanges.test = { namedRanges: [{ ranges: [{ startIndex: 11, endIndex: 20 }] }] };
  const params = target(doc, 0, 6, 19);
  assert.equal(maskedPassage(doc, params).text, "old [[K1]]");
  const plan = edit(doc, params, "revised [[K1]]");
  applyTextBatch(doc, plan.batch);
  verifyRewrite(doc, plan.rewrite);
  assert.equal(paragraphAt(doc, 0).text, "First revised parameter, last.");
});

test("fail closed on stale, partial, ambiguous, suggested, non-text and malformed ranges", () => {
  const doc = documentFixture(exampleLines);
  const params = target(doc, 1);
  const stale = { code: "STALE_PREVIEW" };
  for (const patch of [{ documentId: "OtherDocumentId" }, { revisionId: "stale" }, { expected: params.expected.toUpperCase() }]) {
    assert.throws(() => maskedPassage(doc, { ...params, ...patch }), stale);
  }
  assert.throws(() => maskedPassage(doc, { ...params, raw: "bad" }), { code: "UNEXPECTED_PROPERTY" });
  assert.throws(() => maskedPassage(doc, target(doc, 1, 0, 14)), unsafe);
  assert.throws(() => maskedPassage(doc, target(doc, 1, 11, 29)), unsafe);
  assert.throws(() => edit(doc, params, "Lost citation."), { code: "AI_LOCK_CHANGED" });
  assert.throws(() => edit(doc, params, maskedPassage(doc, params).text), { code: "NO_CHANGE" });
  assert.throws(() => edit(doc, params, "Abrupt [[K1]][[K2]]"), unsafe);
  assert.throws(() => edit(doc, params, "Bad \ue000 [[K1]] and [[K2]]"), unsafe);
  const link = { text: "ref", link: "#id" };
  for (const line of [[link, " ", link, " end"], [link, link, " conclusion"]]) {
    const data = documentFixture([line]);
    assert.throws(() => edit(data, target(data), "Extra " + maskedPassage(data, target(data)).text), unsafe);
  }
  const gap = documentFixture([["See ", link, " ", link, "."]]);
  assert.throws(() => edit(gap, target(gap), "See [[K1]], [[K2]]."), unsafe);
  for (const mutate of [
    el => { el.suggestedInsertionIds = ["1"]; },
    el => { el.textRun.suggestedDeletionIds = ["1"]; },
    el => { el.textRun.suggestedTextStyleChanges = { pending: {} }; },
    el => { el.endIndex++; },
    el => { delete el.textRun; },
  ]) {
    const data = documentFixture(["Text"]);
    const selection = target(data);
    mutate(data.tabs[0].documentTab.body.content[0].paragraph.elements[0]);
    assert.throws(() => maskedPassage(data, selection), unsafe);
  }
  const data = documentFixture(["Plain"]);
  const selection = target(data);
  for (const group of [{}, { namedRanges: [{}] }, { namedRanges: [{ ranges: [{ startIndex: 3, endIndex: 2 }] }] }]) {
    data.tabs[0].documentTab.namedRanges.bad = group;
    assert.throws(() => maskedPassage(data, selection), unsafe);
  }
});

test("adjacent links retain individual boundaries even if Docs splits and merges the surrounding text runs", () => {
  const doc = documentFixture([["Original ", { text: "AB", link: "#first" }, { text: "CD", link: "#second" }, "."]]);
  const plan = edit(doc, target(doc), "Revised [[K1]].");
  applyTextBatch(doc, plan.batch);
  const runs = paragraphAt(doc, 0).paragraph.elements;
  const i = runs.findIndex(el => el.textRun.content === "AB");
  const { startIndex, endIndex, textRun } = runs[i];
  runs.splice(i, 1,
    { startIndex, endIndex: startIndex + 1, textRun: { ...textRun, content: "A" } },
    { startIndex: startIndex + 1, endIndex, textRun: { ...textRun, content: "B" } });
  verifyRewrite(doc, plan.rewrite);
  runs[i + 1].textRun.textStyle = runs[i + 2].textRun.textStyle;
  assert.equal(paragraphAt(doc, 0).text, plan.preview.after);
  assert.throws(() => verifyRewrite(doc, plan.rewrite), failed);
});
