import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCitationField,
  decodeNamedRanges,
  encodeNamedRanges,
  existingDocumentData,
  existingDocumentDataString,
  stableProcessorId,
} from "../packages/core/src/index.js";

const item = {
  itemKey: "HVG8QRU8",
  itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
  localItemId: 4321,
  zoteroVersion: "9.0.6",
  itemData: {
    type: "article-journal",
    title: "Kosaji disposable fixture",
    author: [{ family: "Kosaji", given: "Test" }],
    issued: { "date-parts": [[2026]] },
  },
  options: { locator: "7", label: "page", prefix: "see ", suffix: ", emphasis", suppressAuthor: true },
};

test("builds an exact-identity active field without title lookup", () => {
  const field = buildCitationField([item], {
    fieldId: "Ab3xY9",
    citationId: "Cite123456",
    renderedText: "1",
    documentData: { style: { styleID: "http://www.zotero.org/styles/nature" }, prefs: {}, dataVersion: 4 },
  });
  assert.equal(field.linkUrl, "https://www.zotero.org/google-docs/?Ab3xY9");
  assert.match(field.fieldCode, /^ITEM CSL_CITATION /);
  const citation = JSON.parse(field.fieldCode.slice("ITEM CSL_CITATION ".length));
  assert.deepEqual(citation.citationItems[0].uris, [item.itemUri]);
  assert.equal(citation.citationItems[0].id, 4321);
  assert.equal(citation.citationItems[0].itemData.id, 4321);
  assert.equal(citation.citationItems[0].locator, "7");
  assert.equal(citation.citationItems[0]["suppress-author"], true);
  assert.equal(decodeNamedRanges("Z_FAb3xY9", field.fieldRangeNames), field.fieldCode);
});

test("named-range chunks are ordered, lossless, and bounded in UTF-16 code units", () => {
  const value = `${"α".repeat(240)}😀${"β".repeat(800)}`;
  const names = encodeNamedRanges("Z_FAb3xY9", value);
  assert.ok(names.length > 1);
  assert.ok(names.every((name) => name.length <= 255));
  assert.ok(names.every((name) => !/[\uD800-\uDBFF]$/.test(name)));
  assert.ok(names.every((name) => !/^[\uDC00-\uDFFF]/.test(name.slice("Z_FAb3xY9000".length))));
  assert.equal(decodeNamedRanges("Z_FAb3xY9", names), value);
});

test("empty payload still produces a numbered chunk", () => {
  assert.deepEqual(encodeNamedRanges("Z_D", ""), ["Z_D000"]);
});

test("decoding reorders chunks and rejects duplicates, gaps and invalid indices", () => {
  const names = ["Z_D002last", "unrelated", "Z_D000first", "Z_D001"];
  assert.equal(decodeNamedRanges("Z_D", names), "firstlast");
  for (const invalid of [
    ["Z_D000", "Z_D000second"],
    ["Z_D000", "unrelated", "Z_D002last"],
    ["Z_D001only"],
    ["Z_D"],
    ["Z_D00"],
    ["Z_D 00payload"],
    ["Z_D+00payload"],
    ["Z_D0e0payload"],
    ["Z_D0.0payload"],
    ["Z_D0x0payload"],
    ["Z_D000\ud83e"],
    ["Z_Dxxxinvalid"],
    ["Z_D9e9invalid"]
  ]) {
    assert.throws(() => decodeNamedRanges("Z_D", invalid), { code: "INVALID_FIELD_DATA" });
  }
});

test("named ranges reject incomplete characters while reading legacy pairs across chunks", () => {
  assert.throws(() => encodeNamedRanges("Z_D", "bad\ud83e"), { code: "INVALID_FIELD_DATA" });
  assert.equal(decodeNamedRanges("Z_D", ["Z_D000\ud83e", "Z_D001\uddea"]), "🧪");
  assert.throws(() => existingDocumentDataString({ namedRanges: {
    'Z_D0e0{"dataVersion":4}': { namedRanges: [] },
  } }), { code: "INVALID_FIELD_DATA" });
});

test("keeps formatted field metadata aligned with non-superscript rendering", () => {
  const field = buildCitationField([item], {
    fieldId: "Ab3xY9",
    citationId: "Cite123456",
    renderedText: "1",
    superscript: false,
  });
  const citation = JSON.parse(field.fieldCode.slice("ITEM CSL_CITATION ".length));
  assert.equal(citation.properties.formattedCitation, "1");
});

test("derives a stable high processor ID from exact item identity", () => {
  const first = stableProcessorId("http://zotero.org/users/123456/items/HVG8QRU8");
  const second = stableProcessorId("http://zotero.org/users/123456/items/HVG8QRU8");
  assert.equal(first, second);
  assert.ok(first >= 500_000_000 && first < 1_000_000_000);
});

test("embeds a numeric stable processor ID when the Local API exposes only the exact URI", () => {
  const uriOnlyItem = { ...item, localItemId: undefined };
  const field = buildCitationField([uriOnlyItem], {
    fieldId: "Ab3xY9",
    citationId: "Cite123456",
    renderedText: "1",
  });
  const citation = JSON.parse(field.fieldCode.slice("ITEM CSL_CITATION ".length));
  const expected = stableProcessorId(item.itemUri);
  assert.equal(citation.citationItems[0].id, expected);
  assert.equal(citation.citationItems[0].itemData.id, expected);
  const documentData = JSON.parse(field.documentData);
  assert.equal(documentData.zoteroVersion, "9.0.6");
  assert.match(documentData.sessionID, /^[A-Za-z0-9]{8}$/);
});

test("preserves existing document-level citation preferences from tabbed Docs data", () => {
  const value = {
    style: { styleID: "http://www.zotero.org/styles/apa" },
    prefs: { fieldType: "Http", noteType: 0 },
    sessionID: "Ab3xY9Cd",
    zoteroVersion: "9.0.6",
    dataVersion: 4,
  };
  const names = encodeNamedRanges("Z_D", JSON.stringify(value));
  const namedRanges = Object.fromEntries(names.map((name) => [name, { namedRanges: [] }]));
  const document = {
    tabs: [{
      tabProperties: { tabId: "t.0" },
      documentTab: { namedRanges },
    }],
  };
  assert.deepEqual(existingDocumentData(document), value);
  assert.equal(existingDocumentData({ tabs: [] }), undefined);
});

test("preserves citation preferences stored in a nested child tab", () => {
  const value = {
    style: { styleID: "http://www.zotero.org/styles/nature" },
    prefs: { fieldType: "Http" },
    sessionID: "Ab3xY9Cd",
    zoteroVersion: "9.0.6",
    dataVersion: 4,
  };
  const names = encodeNamedRanges("Z_D", JSON.stringify(value));
  const namedRanges = Object.fromEntries(names.map((name) => [name, { namedRanges: [] }]));
  const document = {
    tabs: [{
      tabProperties: { tabId: "parent" },
      childTabs: [{
        tabProperties: { tabId: "child" },
        documentTab: { namedRanges },
      }],
    }],
  };
  assert.deepEqual(existingDocumentData(document), value);
});

test("preserves Zotero XML document preferences byte-for-byte when creating a citation", () => {
  const value = '<data data-version="3"><session id="Fixture01"/></data>';
  const names = encodeNamedRanges("Z_D", value);
  const document = { tabs: [{
    tabProperties: { tabId: "t.0" },
    documentTab: { namedRanges: Object.fromEntries(names.map((name) => [name, { namedRanges: [] }])) },
  }] };
  assert.equal(existingDocumentData(document), value);
  assert.equal(existingDocumentDataString(document), value);
  const field = buildCitationField([item], { documentData: existingDocumentData(document) });
  assert.equal(field.documentData, value);
  assert.equal(decodeNamedRanges("Z_D", field.documentRangeNames), value);
});

test("opaque JSON preferences survive reading and citation creation without reserialization", () => {
  const value = ` \n{\n  "prefs" : { "fieldType" : "Http" },\n  "unknown" : [1e1, -0, "😀", "${"α".repeat(600)}"]\n}\t`;
  const names = encodeNamedRanges("Z_D", value);
  const namedRanges = Object.fromEntries(names.toReversed().map((name) => [name, { namedRanges: [] }]));
  const document = { tabs: [{ childTabs: [{ documentTab: { namedRanges } }] }] };
  assert.ok(names.length > 1);
  const raw = existingDocumentDataString(document);
  assert.equal(raw, value);
  const field = buildCitationField([item], { documentData: raw });
  assert.equal(field.documentData, value);
  assert.equal(decodeNamedRanges("Z_D", field.documentRangeNames), value);
  // The established reader keeps its JSON-object return type.
  assert.deepEqual(existingDocumentData(document), JSON.parse(value));
  assert.notEqual(JSON.stringify(existingDocumentData(document)), value);
});

test("opaque XML whitespace survives the raw preferences reader", () => {
  const value = ' \r\n<data data-version="3" unknown="preserved"><session id="Fixture02"/></data>\t';
  const document = { namedRanges: Object.fromEntries(
    encodeNamedRanges("Z_D", value).map((name) => [name, { namedRanges: [] }]),
  ) };
  assert.equal(existingDocumentDataString(document), value);
  assert.equal(existingDocumentData(document), value);
});

test("raw preference reads retain validation and reject malformed or incomplete chunks", () => {
  assert.equal(existingDocumentDataString({ tabs: [] }), undefined);
  for (const value of ["{broken", "[]", "plain text"]) {
    const document = { namedRanges: Object.fromEntries(
      encodeNamedRanges("Z_D", value).map((name) => [name, { namedRanges: [] }]),
    ) };
    assert.throws(() => existingDocumentDataString(document), { code: "INVALID_DOCUMENT_DATA" });
  }
  assert.throws(() => existingDocumentDataString({ namedRanges: {
    'Z_D001{"dataVersion":4}': { namedRanges: [] },
  } }), { code: "INVALID_FIELD_DATA" });
});

test("rejects duplicate exact items and processor IDs outside the verified range", () => {
  assert.throws(
    () => buildCitationField([item, item]),
    { code: "DUPLICATE_ITEM" },
  );
  assert.throws(
    () => buildCitationField([{ ...item, localItemId: undefined, processorId: 1_000_000_000 }]),
    { code: "INVALID_ITEM_DATA" },
  );
});
