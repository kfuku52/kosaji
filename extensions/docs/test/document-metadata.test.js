import test from "node:test";
import assert from "node:assert/strict";
import { buildCitationField, encodeNamedRanges, inspectDocumentMetadata } from "../packages/core/src/index.js";

const raw = ' { "style": {}, "private": "synthetic secret", "dataVersion": 4 } ';
function carriers(value, copies = 1) {
  return Object.fromEntries(encodeNamedRanges("Z_D", value).map((name, index) => [name, {
    namedRanges: Array.from({ length: copies }, (_, copy) => ({ name, namedRangeId: `data-${index}-${copy}`,
      ranges: [{ startIndex: 1, endIndex: 2 }] })),
  }]));
}

test("metadata inspection counts duplicate carriers across nested tabs without returning private values", () => {
  const field = buildCitationField([{ itemUri: "http://zotero.org/users/123/items/HVG8QRU8", itemKey: "HVG8QRU8",
    itemData: { type: "article-journal", title: "Synthetic private title" }, options: {} }], { fieldId: "Cite01" });
  const namedRanges = { ...carriers(raw, 2), ...Object.fromEntries(field.fieldRangeNames.map((name, index) => [name, {
    namedRanges: [{ name, namedRangeId: `field-${index}`, ranges: [{ startIndex: 2, endIndex: 3 }] }],
  }])) };
  const doc = { tabs: [{ childTabs: [{ tabProperties: { tabId: "child" }, documentTab: { namedRanges } }] }] };
  const result = inspectDocumentMetadata(doc);
  assert.deepEqual(result, { documentData: { syntax: "json", chunkCount: 1, rangeCount: 2,
    duplicateChunkCount: 1, conflictingChunkCount: 0 },
  fields: { citationCount: 1, bibliographyCount: 0, unmanagedCitationCount: 0, valid: true } });
  assert.doesNotMatch(JSON.stringify(result), /synthetic secret|Synthetic private title|HVG8QRU8|users\/123|Z_D|Cite01|child/);
  assert.deepEqual(inspectDocumentMetadata({ namedRanges, tabs: [{ documentTab: { namedRanges } }] }), result,
    "alias representations of the same namedRangeIds must not inflate counts");
});

test("inspection distinguishes missing, XML, conflicting, incomplete, and malformed preferences", () => {
  assert.equal(inspectDocumentMetadata({}).documentData.syntax, "missing");
  assert.equal(inspectDocumentMetadata({ namedRanges: carriers(' <data test="synthetic"/> ') }).documentData.syntax, "xml");
  const conflict = { ...carriers(raw), ...carriers('{"different":true}') };
  const result = inspectDocumentMetadata({ namedRanges: conflict });
  assert.equal(result.documentData.syntax, "invalid");
  assert.equal(result.documentData.conflictingChunkCount, 1);
  const chunks = carriers(JSON.stringify({ text: "x".repeat(600) }));
  delete chunks[Object.keys(chunks)[1]];
  assert.equal(inspectDocumentMetadata({ namedRanges: chunks }).documentData.syntax, "invalid");
  for (const namedRanges of [carriers("unparseable private value"), { Z_Dbad: { namedRanges: [] } },
    { Z_D000: { namedRanges: [null] } }, { Z_D000: { namedRanges: {} } }, { Z_D000: {} }]) {
    assert.equal(inspectDocumentMetadata({ namedRanges }).documentData.syntax, "invalid");
  }
});

test("invalid fields report unavailable counts instead of leaking their error or hiding validation failure", () => {
  const name = "Z_FBad001000ITEM CSL_CITATION private invalid fixture";
  const result = inspectDocumentMetadata({ namedRanges: { [name]: { namedRanges: [{ name,
    namedRangeId: "broken", ranges: [{ startIndex: 1, endIndex: 2 }] }] } } });
  assert.deepEqual(result.fields, { citationCount: 0, bibliographyCount: 0, unmanagedCitationCount: 0, valid: false });
  assert.doesNotMatch(JSON.stringify(result), /private|fixture|Bad001/);
});

test("counts bibliography and unmanaged fields without exposing opaque field contents", () => {
  const codes = { Bib001: "BIBL {}", Local1: 'ITEM CSL_CITATION {"citationItems":[{"uris":["http://zotero.org/users/local/synthetic/items/HVG8QRU8"]}]}' };
  const namedRanges = {};
  for (const [id, code] of Object.entries(codes)) {
    for (const [index, name] of encodeNamedRanges(`Z_F${id}`, code).entries()) {
      namedRanges[name] = { namedRanges: [{ name, namedRangeId: `${id}-${index}`,
        ranges: [{ startIndex: 1, endIndex: 2 }] }] };
    }
  }
  assert.deepEqual(inspectDocumentMetadata({ namedRanges }).fields,
    { citationCount: 0, bibliographyCount: 1, unmanagedCitationCount: 1, valid: true });
});

test("inspection identifies unusable preference ranges without disclosing their contents", () => {
  for (const change of [group => { group.name = "unrelated"; },
    group => { group.namedRanges[0].namedRangeId = ""; },
    group => { group.namedRanges[0].ranges[0].tabId = false; },
    group => { group.namedRanges[0].ranges[0].segmentId = 4; }]) {
    const namedRanges = carriers(raw);
    change(Object.values(namedRanges)[0]);
    const result = inspectDocumentMetadata({ namedRanges });
    assert.equal(result.documentData.syntax, "invalid");
    assert.equal(result.fields.valid, true);
    assert.doesNotMatch(JSON.stringify(result), /synthetic|private|unrelated/);
  }
});

test("inspection refuses oversized carriers and marks invalid coordinates without echoing values", () => {
  const data = carriers(raw);
  data[Object.keys(data)[0]].namedRanges[0].ranges = Array(100001).fill({ startIndex: 1, endIndex: 2 });
  assert.throws(() => inspectDocumentMetadata({ namedRanges: data }), { code: "DOCUMENT_METADATA_TOO_LARGE" });
  const invalid = carriers(raw);
  invalid[Object.keys(invalid)[0]].namedRanges[0].ranges = [{ startIndex: 2, endIndex: 1 }];
  assert.equal(inspectDocumentMetadata({ namedRanges: invalid }).documentData.syntax, "invalid");
});
