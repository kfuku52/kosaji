import test from "node:test";
import assert from "node:assert/strict";
import { listActiveFields } from "../packages/core/src/active-fields.js";
import { prepareReferenceChange, referenceChanges, verifyReferenceChange } from "../packages/extension/src/reference-changes.js";
import { applyBatch, documentFixture, exampleLines, exampleUri, otherUri, data } from "./fixtures/reference-documents.js";

const thirdUri = "http://zotero.org/users/12/items/BCDEA234";
const resolve = async ({ libraryUri, itemKey }) => ({ itemKey, itemUri: libraryUri + "/items/" + itemKey,
  itemData: { type: "book", title: "Replacement", id: 871 } });
const example = () => documentFixture(exampleLines);
const target = { documentId: example().documentId, revisionId: example().revisionId };
const replace = { ...target, fromUri: exampleUri, itemUri: thirdUri, mode: "all" };
const edit = { ...replace, mode: "edit", fieldId: "BBBBBB", itemUri: exampleUri };
const parse = code => JSON.parse(code.slice("ITEM CSL_CITATION ".length));
const citation = (doc, id) => parse(listActiveFields(doc).find(f => f.fieldId === id).code);

test("bulk change previews exact occurrences and uses one guarded, code-only batch preserving other items and rendering", async () => {
  const doc = example(), before = structuredClone(doc);
  const plan = await prepareReferenceChange(doc, replace, resolve);
  assert.deepEqual(doc, before);
  assert.equal(plan.preview.title, "Replacement");
  assert.equal(plan.preview.count, 2);
  assert.equal(plan.preview.examples[0].match, "(Lee et al., 2022)");
  assert.equal(plan.preview.fromUri, exampleUri);
  assert.throws(() => verifyReferenceChange(doc, plan.changes, thirdUri), { code: "CHANGE_UNVERIFIED" });
  applyBatch(doc, plan.batch);
  verifyReferenceChange(doc, plan.changes, thirdUri);
  assert.deepEqual(doc.tabs[0].documentTab.body, before.tabs[0].documentTab.body);
  for (const id of ["AAAAAA", "BBBBBB"]) {
    const previous = citation(before, id), changed = citation(doc, id);
    assert.deepEqual(changed.citationItems[0].uris, [thirdUri]);
    assert.equal(changed.citationItems[0].locator, previous.citationItems[0].locator);
    assert.equal(changed.citationItems[0].label, previous.citationItems[0].label);
    assert.deepEqual(changed.citationItems.slice(1), previous.citationItems.slice(1));
    assert.deepEqual(previous.properties, changed.properties);
    assert.equal(previous.citationID, changed.citationID);
  }
});

test("editing a locator is scoped to one field, reuse needs no local lookup and preserves the target's exact identity", async () => {
  const doc = example(), before = citation(doc, "AAAAAA");
  const options = { locator: "25", label: "page", prefix: "see ", suffix: " ff.", suppressAuthor: true };
  const plan = await prepareReferenceChange(doc, { ...edit, options }, assert.fail);
  assert.equal(plan.changes.length, 1);
  const [item] = parse(plan.changes[0].code).citationItems;
  assert.equal(item.locator, "25");
  assert.equal(item["suppress-author"], true);
  assert.equal(item.prefix, options.prefix);
  assert.equal(item.suffix, options.suffix);
  applyBatch(doc, plan.batch);
  assert.deepEqual(citation(doc, "AAAAAA"), before);
  const reuse = await prepareReferenceChange(example(), { ...edit, fieldId: "AAAAAA", itemUri: otherUri }, assert.fail);
  const reused = parse(reuse.changes[0].code).citationItems[0];
  assert.deepEqual(reused, citation(example(), "BBBBBB").citationItems[1]);
  const ins = await prepareReferenceChange(example(), { ...target, mode: "cite", itemUri: exampleUri }, assert.fail);
  assert.deepEqual(ins.insertion.items[0].uris, [exampleUri]);
  assert.equal(ins.insertion.items[0].itemData.title, data.title);
  assert.equal(ins.insertion.reuseDocumentItems, false);
});

test("preview fails closed on conflicts, stale revisions, copied text, missing records or untrusted data", async () => {
  const refuse = (params, code, doc = example(), lookup = resolve) =>
    assert.rejects(prepareReferenceChange(doc, params, lookup), { code });
  await refuse({ ...replace, itemUri: otherUri }, "DUPLICATE_ITEM");
  await refuse({ ...edit, options: { locator: "4", label: "page", suppressAuthor: false } }, "NO_CHANGE");
  await refuse({ ...replace, revisionId: "another" }, "STALE_PREVIEW");
  await refuse({ ...replace, itemUri: exampleUri }, "INVALID_REQUEST");
  await refuse({ ...replace, itemUri: "http://example.invalid" }, "INVALID_REQUEST");
  await refuse({ ...replace, extra: "x" }, "UNEXPECTED_PROPERTY");
  await refuse({ ...edit, fieldId: "NOT123" }, "FIELD_NOT_FOUND");
  await refuse({ ...edit, options: { locator: { value: 1 } } }, "INVALID_REQUEST");
  await refuse(replace, "INVALID_ITEM_DATA", example(), () => ({ itemUri: otherUri }));
  await refuse(replace, "INVALID_FIELD_RANGE", documentFixture([[{ text: "1", fieldId: "AAAAAA", items: [{}], link: "" }]]));
  await refuse(replace, "AMBIGUOUS_DOCUMENT_ITEM", documentFixture([[{ text: "1", fieldId: "AAAAAA", items: [{}, {}] }]]));
});

test("the optimized preview still checks duplicate links, unselected ranges and all field chunks", async () => {
  const linked = { text: "1", fieldId: "AAAAAA", items: [{}] };
  const duplicate = documentFixture([[linked], ["Also ", { text: "1", fieldId: "AAAAAA" }]]);
  const invalid = doc => assert.rejects(prepareReferenceChange(doc, replace, resolve), { code: "INVALID_FIELD_RANGE" });
  await invalid(duplicate);
  const otherTab = documentFixture([[linked]]);
  const child = documentFixture([[{ text: "1", fieldId: "AAAAAA" }]]).tabs[0];
  child.tabProperties.tabId = "t.1";
  otherTab.tabs[0].childTabs = [child];
  await invalid(otherTab);
  await invalid(documentFixture([[linked], [{ text: "2", fieldId: "CCCCCC", items: [{ uri: otherUri }], corrupted: true }]]));
  const overlapping = example();
  const fields = listActiveFields(overlapping);
  const { namedRanges } = overlapping.tabs[0].documentTab;
  const name = "Z_FCCCCCC000BIBL";
  namedRanges[name] = { name, namedRanges: [{ name, namedRangeId: "overlap", ranges: [fields[0].range] }] };
  assert.equal(listActiveFields(overlapping).length, 3);
  await invalid(overlapping);
  const decoded = listActiveFields(example(), { includeCitation: true });
  assert.deepEqual(decoded.map(f => f.citation), fields.map(f => parse(f.code)));
  assert.ok(fields.every(f => !Object.hasOwn(f, "citation")));
});

test("a confirmation belongs to one Chrome tab, expires, is single-use and is verified after the write", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 5000 });
  let tab = { documentId: target.documentId, chromeTabId: 23 }, doc = example(), ticket;
  let writes = 0, inserts = 0, fail = false;
  const service = referenceChanges({
    resolve, context: async () => tab, read: async () => doc,
    async write(id, batch) { assert.equal(id, tab.documentId); writes++; if (!fail) applyBatch(doc, batch); },
    async native(action, params) {
      assert.equal(action, "apply");
      return service.apply(params);
    },
    async insert(params, _opts, context) {
      assert.equal(context.chromeTabId, 23);
      assert.equal(params.items[0].itemUri, exampleUri);
      inserts++;
      return { activeFieldId: "AAAAAA" };
    },
  });
  const prepare = async (params = replace) => { ticket = (await service.prepare(params)).ticket; };
  const confirm = () => service.confirm({ documentId: target.documentId, ticket });
  const stale = () => assert.rejects(confirm(), { code: "STALE_PREVIEW" });
  await prepare();
  tab = { ...tab, chromeTabId: 25 };
  await stale();
  tab = { ...tab, chromeTabId: 23 };
  t.mock.timers.tick(120001);
  await stale();
  await prepare();
  doc.revisionId = "stale";
  await stale();
  doc = example();
  await prepare();
  service.clear();
  await stale();
  const old = (await service.prepare(replace)).ticket;
  await prepare();
  await assert.rejects(service.apply({ ticket: old }), { code: "STALE_PREVIEW" });
  assert.equal(writes, 0);
  assert.deepEqual(await confirm(), { documentId: target.documentId, changed: 2 });
  await stale();
  assert.equal(writes, 1);
  doc = example();
  await prepare({ ...target, itemUri: exampleUri, mode: "cite" });
  await confirm();
  assert.equal(inserts, 1);
  fail = true;
  await prepare();
  await assert.rejects(confirm(), { code: "CHANGE_UNVERIFIED" });
  await stale();
  service.clear();
});
