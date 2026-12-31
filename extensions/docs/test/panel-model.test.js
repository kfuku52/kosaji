import test from "node:test";
import assert from "node:assert/strict";
import { citePrompt, doiUrl, jumpTarget, savedProjects, saveProject, zoteroUrl } from "../packages/extension/src/panel-model.js";
import { referenceProject, referenceDocument, literalMatches } from "../packages/extension/src/reference-index.js";
import { documentFixture, exampleLines, supplement, otherUri, exampleUri } from "./fixtures/reference-documents.js";

const p = referenceProject([documentFixture(exampleLines), supplement()].map(referenceDocument));

test("only named, ordered selections are saved and an invalid stored selection is never auto-opened", () => {
  let value;
  const store = { getItem() { return value; }, setItem(_key, stored) { value = stored; }, removeItem() { value = undefined; } };
  const ids = p.documents.map(d => d.documentId);
  assert.deepEqual(savedProjects(store), []);
  saveProject(store, " Work ", ids);
  assert.deepEqual(savedProjects(store), [{ name: "Work", ids }]);
  assert.doesNotMatch(value, /abstract|Lee|Chapter|manuscript/i);
  saveProject(store, "Work", ids.slice().reverse());
  assert.deepEqual(savedProjects(store), [{ name: "Work", ids: ids.slice().reverse() }]);
  saveProject(store, "Work");
  assert.equal(value, undefined);
  assert.throws(() => saveProject(store, "X", []));
  assert.throws(() => saveProject(store, " ", ids));
  for (value of ["{}", "not JSON", '[{"name":"private","ids":[1]}]', '[{"ids":[]}]']) assert.deepEqual(savedProjects(store), []);
});

test("Zotero deep links are constructed only from validated library and attachment identities", () => {
  assert.equal(zoteroUrl(exampleUri), "zotero://select/library/items/ABCD2345");
  assert.equal(zoteroUrl(otherUri), "zotero://select/groups/34/items/BCDE6789");
  assert.equal(zoteroUrl(otherUri, "ABCD3456", "EFGH2345"), "zotero://open-pdf/groups/34/items/ABCD3456?annotation=EFGH2345");
  assert.equal(zoteroUrl(exampleUri, "23456789"), "zotero://open-pdf/library/items/23456789");
  assert.equal(zoteroUrl("javascript:bad"), undefined);
  assert.throws(() => zoteroUrl(exampleUri, "../file"));
  assert.equal(doiUrl("10.1234/Demo?x#fragment"), "https://doi.org/10.1234/demo%3Fx%23fragment");
  assert.equal(doiUrl("https://example.org"), undefined);
  assert.equal(doiUrl("10.1234/../other"), undefined);
});

test("jumps disambiguate repeated text with the surrounding words and count earlier occurrences only within the selected tab", () => {
  const target = jumpTarget(p, p.figures.get("suppFigure:1").captions[0], 8);
  assert.equal(target.documentId, p.documents[1].documentId);
  assert.equal(target.occurrence, 1);
  assert.equal(target.windowId, 8);
  assert.match(target.needle, /Sampling locations/);
  const dup = documentFixture(["See Fig. 1", "See Fig. 1"]);
  const child = documentFixture(["See Fig. 1"]).tabs[0];
  child.tabProperties.tabId = "t.1";
  dup.tabs[0].childTabs = [child];
  const project = referenceProject([referenceDocument(dup)]);
  const hits = literalMatches(project, "Fig. 1");
  assert.deepEqual(hits.map(loc => jumpTarget(project, loc, 8).occurrence), [1, 2, 1]);
  const mixed = referenceProject([referenceDocument(documentFixture(["See Fig. 1", "See Fig.\u00a01", "See Fig. 1"]))]);
  const targets = literalMatches(mixed, "Fig. 1").map(loc => jumpTarget(mixed, loc, 8));
  assert.deepEqual(targets.map(t => t.occurrence), [1, 1, 2]);
  assert.deepEqual(targets.map(t => t.spaceOccurrence), [1, 2, 3]);
});

test("Codex requests include explicit document order, opt in selectively and contain no extracted manuscript, notes or author data", () => {
  for (const name of ["unused", "order", "mentions", "support", "abstracts"]) {
    const prompt = citePrompt(p, name, name === "mentions" ? "Fig. 2" : "Introduction", "Review");
    assert.doesNotMatch(prompt, /Lee|Example abstract|private|Flow diagram/);
    const params = JSON.parse(prompt.slice(prompt.indexOf("{")));
    assert.deepEqual(params.documentIds, p.documents.map(d => d.documentId));
    assert.equal(!!params.includeContext, ["support", "mentions"].includes(name));
    assert.equal(!!params.includeAbstracts, ["support", "abstracts"].includes(name));
    if (name === "order") assert.equal(params.issue, "outOfOrder");
    if (name === "mentions") assert.equal(params.query, "Fig. 2");
  }
});
