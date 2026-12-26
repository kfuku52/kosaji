import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeDoi, resolveDocumentCitationItems, auditDuplicateDocumentItems,
  buildCitationField, stableProcessorId, documentCitationItems, encodeNamedRanges,
  citationSelection, reuseDocumentItems, listActiveFields, safeFieldSummary,
} from "../packages/core/src/index.js";

const localUri = "http://zotero.org/users/123456/items/HVG8QRU8";
const documentUri = "http://zotero.org/users/654321/items/ABCDEFGH";
const thirdUri = "http://zotero.org/groups/111/items/BCDEFGHJ";
const requested = { itemUri: localUri, itemKey: "HVG8QRU8", options: { locator: "4", label: "page" },
  itemData: { id: 99, type: "article-journal", DOI: "doi:10.1234/Fixture", title: "Local fixture" } };
const record = { fieldId: "First1", itemUri: documentUri, uris: [documentUri], processorId: 42,
  itemData: { id: 42, type: "article-journal", DOI: "https://doi.org/10.1234/FIXTURE", title: "Embedded fixture" } };

test("DOI normalization matches only an exact valid DOI, with documented prefixes", () => {
  for (const doi of ["10.1234/FiXtUrE", " DOI: 10.1234/fixture ", "HTTPS://DOI.ORG/10.1234/FIXTURE", "http://dx.doi.org/10.1234/Fixture"]) {
    assert.equal(normalizeDoi(doi), "10.1234/fixture");
  }
  for (const doi of [undefined, 3, "", "not-a-doi", "https://other.example/10.1234/fixture", "10.1234/with space"]) assert.equal(normalizeDoi(doi), undefined);
});

test("malformed DOI text cannot pair two items for automatic reuse or a duplicate report", () => {
  for (const DOI of ["10.1234/a\u0000b", "10.1234/\u007f", "10.1234/\u0080", "10.1234/bad\udfff"]) {
    const local = { ...requested, itemData: { ...requested.itemData, DOI } };
    const embedded = { ...record, itemData: { ...record.itemData, DOI } };
    assert.equal(normalizeDoi(DOI), undefined);
    const resolved = resolveDocumentCitationItems([local], [embedded]);
    assert.equal(resolved.reusedItems[0].reason, "noDoi");
    assert.equal(resolved.items[0].itemUri, localUri);
    assert.deepEqual(auditDuplicateDocumentItems([embedded, { ...embedded, itemUri: thirdUri }]), []);
  }
  assert.equal(normalizeDoi("\n DOI: 10.1234/文献-01\t"), "10.1234/文献-01");
});

test("default reuse retains embedded data, processor ID and requested citation options", () => {
  const result = resolveDocumentCitationItems([requested], [record]);
  assert.equal(result.items[0].itemUri, documentUri);
  assert.deepEqual(result.items[0].itemData, record.itemData);
  assert.deepEqual(result.items[0].options, requested.options);
  const citation = JSON.parse(buildCitationField(result.items).fieldCode.slice("ITEM CSL_CITATION ".length));
  assert.equal(citation.citationItems[0].id, 42);
  assert.deepEqual(citation.citationItems[0].itemData, record.itemData);
  assert.equal(citation.citationItems[0].locator, "4");
  assert.equal(result.reusedItems[0].reason, "doiMatch");
  assert.doesNotMatch(JSON.stringify(result.reusedItems), /Fixture|10\.1234|title|itemData|processorId/);
});

test("missing DOI, different DOI and explicit opt-out never use metadata guesses", () => {
  for (const [item, reuse, reason] of [[{ ...requested, itemData: { type: "book", ISBN: "synthetic" } }, true, "noDoi"],
    [{ ...requested, itemData: { ...requested.itemData, DOI: "10.1234/different" } }, true, "noDocumentMatch"], [requested, false, "reuseDisabled"]]) {
    const result = resolveDocumentCitationItems([item], [record], reuse);
    assert.equal(result.items[0].itemUri, localUri);
    assert.equal(result.reusedItems[0].reason, reason);
  }
});

test("multiple document identities for one DOI stop unless the exact document item is selected", () => {
  const records = [record, { ...record, itemUri: localUri, uris: [localUri], fieldId: "Second" }];
  assert.throws(() => resolveDocumentCitationItems([requested], records), { code: "AMBIGUOUS_DOCUMENT_ITEM" });
  const explicit = { itemUri: documentUri, source: "document", options: { prefix: "See " } };
  const result = resolveDocumentCitationItems([explicit], records, false);
  assert.equal(result.items[0].itemUri, documentUri);
  assert.equal(result.reusedItems[0].reason, "documentSelection");
  assert.throws(() => resolveDocumentCitationItems([{ ...explicit, itemUri: thirdUri }], records), { code: "DOCUMENT_ITEM_NOT_FOUND" });
});

test("an explicitly selected secondary Zotero URI remains the selected identity after a field round trip", () => {
  const localAlias = "http://zotero.org/users/local/7/items/ABCDEFGH";
  const fieldDocument = code => {
    const namedRanges = Object.fromEntries(encodeNamedRanges("Z_FAlias1", code).map((name, i) => [name,
      { namedRanges: [{ name, namedRangeId: `part-${i}`, ranges: [{ startIndex: 2, endIndex: 3 }] }] }]));
    return { namedRanges };
  };
  const uris = [localAlias, documentUri, thirdUri];
  const original = fieldDocument("ITEM CSL_CITATION " + JSON.stringify({ citationItems: [
    { id: 42, uris, itemData: record.itemData }
  ] }));
  const records = documentCitationItems(original);
  assert.throws(() => resolveDocumentCitationItems([requested], records), { code: "AMBIGUOUS_DOCUMENT_ITEM" });
  for (const itemUri of [documentUri, thirdUri]) {
    const { items, reusedItems } = resolveDocumentCitationItems([{ itemUri, source: "document", options: {} }], records);
    const field = buildCitationField(items);
    const [copied] = listActiveFields(fieldDocument(field.fieldCode));
    assert.deepEqual(safeFieldSummary(copied).selections, [reusedItems[0].used]);
    assert.deepEqual(items[0].uris, itemUri === documentUri ? uris : [localAlias, thirdUri, documentUri]);
    assert.deepEqual(items[0].itemData, record.itemData);
  }
  assert.deepEqual(records.map(item => item.uris), [uris, uris]);
  assert.equal(safeFieldSummary(listActiveFields(original)[0]).itemKeys[0], "ABCDEFGH");
});

test("two aliases of one embedded item cannot appear twice in a citation, even without processor IDs", () => {
  const select = itemUri => ({ itemUri, source: "document", options: {} });
  const aliases = [documentUri, thirdUri];
  const records = aliases.map(itemUri => ({ ...record, itemUri, processorId: undefined, uris: aliases }));
  const individual = aliases.map(uri => resolveDocumentCitationItems([select(uri)], records).items[0]);
  assert.notEqual(individual[0].processorId, individual[1].processorId);
  assert.throws(() => resolveDocumentCitationItems(aliases.map(select), records), { code: "DUPLICATE_ITEM" });
  assert.throws(() => buildCitationField(individual), { code: "DUPLICATE_ITEM" });
  const local = { ...requested, itemUri: thirdUri, itemKey: "BCDEFGHJ" };
  for (const pair of [[select(documentUri), local], [local, select(documentUri)]]) {
    assert.throws(() => resolveDocumentCitationItems(pair, records, false), { code: "DUPLICATE_ITEM" });
  }
  const repeated = { ...record, uris: [documentUri, documentUri] };
  assert.equal(resolveDocumentCitationItems([select(documentUri), requested], [repeated], false).items.length, 2);
});

test("a malformed alias list cannot silently substitute a different document item", () => {
  for (const uris of [undefined, documentUri, [], [thirdUri], [null, documentUri], [documentUri, "broken\ud800"]]) {
    assert.throws(() => resolveDocumentCitationItems([requested], [{ ...record, uris }]), { code: "INCONSISTENT_DOCUMENT_ITEM" });
  }
  assert.throws(() => resolveDocumentCitationItems([{ ...requested, itemUri: [localUri] }], []), { code: "INVALID_ITEM_DATA" });
});

test("same-URI inconsistent data or processor IDs fail without selecting an arbitrary field", () => {
  for (const changed of [{ ...record, itemData: { ...record.itemData, title: "Other fixture" } },
    { ...record, processorId: 43 }, { ...record, itemData: undefined }, { ...record, processorId: -1 }]) {
    assert.throws(() => resolveDocumentCitationItems([requested], [record, changed]), { code: "INCONSISTENT_DOCUMENT_ITEM" });
  }
  const reordered = { ...record, itemData: Object.fromEntries(Object.entries(record.itemData).reverse()) };
  assert.equal(resolveDocumentCitationItems([requested], [record, reordered]).items[0].processorId, 42);
});

test("invalid embedded metadata never becomes reusable through serialization or a duplicate field", () => {
  const explicit = { itemUri: documentUri, source: "document", options: {} };
  const deep = JSON.parse("[".repeat(12000) + "0" + "]".repeat(12000));
  for (const extra of [
    { title: "Private\ud800" }, { author: [{ family: "Private\udfff" }] }, { ["Private\udfff"]: "bad" },
    { issued: { "date-parts": [[Infinity]] } }, { extra: deep }, { type: "   " }
  ]) {
    const invalid = { ...record, itemData: { ...record.itemData, ...extra } };
    for (const records of [[invalid], [record, invalid]]) {
      for (const selection of [requested, explicit]) {
        assert.throws(() => resolveDocumentCitationItems([selection], records), error => {
          assert.equal(error.code, "INCONSISTENT_DOCUMENT_ITEM");
          assert.doesNotMatch(error.message, /Private|10\.1234|ABCDEFGH/);
          return true;
        });
      }
    }
  }
  const valid = { ...record, itemData: { ...record.itemData, author: [{ family: "文献 🐧" }], note: null } };
  assert.deepEqual(resolveDocumentCitationItems([requested], [valid]).items[0].itemData, valid.itemData);
  const unrelated = { ...record, itemUri: thirdUri, itemData: { extra: deep } };
  assert.deepEqual(resolveDocumentCitationItems([requested], [unrelated, valid]).items[0].itemData, valid.itemData);
});

test("consistency failures distinguish technical IDs from metadata without exposing values", () => {
  for (const [change, expected] of [
    [{ itemData: { ...record.itemData, id: 43 } }, "Embedded CSL item IDs differ for the same exact document identity."],
    [{ processorId: 43 }, "Document processor IDs differ for the same exact document identity."],
    [{ processorId: 43, itemData: { ...record.itemData, id: 43 } }, "Embedded CSL item IDs and document processor IDs differ for the same exact identity."],
    [{ itemData: { ...record.itemData, title: "Private alternate fixture" } }, "Embedded CSL metadata differs for the same exact document identity."],
    [{ processorId: 43, itemData: { ...record.itemData, title: "Private alternate fixture" } }, "Embedded CSL metadata and document processor IDs differ for the same exact identity."],
  ]) {
    assert.throws(() => resolveDocumentCitationItems([requested], [record, { ...record, ...change }]), error => {
      assert.equal(error.code, "INCONSISTENT_DOCUMENT_ITEM");
      assert.equal(error.message, expected);
      assert.doesNotMatch(error.message, /Private|fixture|ABCDEFGH|654321|10\.1234|title|43/);
      return true;
    });
  }
});

test("missing processor ID uses the exact-URI fallback and document-owned CSL IDs are preserved", () => {
  const result = resolveDocumentCitationItems([requested], [{ ...record, processorId: undefined }]);
  assert.equal(result.items[0].processorId, stableProcessorId(documentUri));
  for (const id of ["42", "opaque-document-item", documentUri, 1_000_000_000, 0, -1, 1.5]) {
    const reused = resolveDocumentCitationItems([requested], [{ ...record, processorId: id }]);
    const citation = JSON.parse(buildCitationField(reused.items).fieldCode.slice(18));
    assert.equal(citation.citationItems[0].id, id);
    assert.deepEqual(citation.citationItems[0].itemData, record.itemData);
  }
  for (const id of ["", "x".repeat(1024 * 1024 + 1), true, null, {}, [], NaN, Infinity]) {
    assert.throws(() => resolveDocumentCitationItems([requested], [{ ...record, processorId: id }]), { code: "INCONSISTENT_DOCUMENT_ITEM" });
  }
  assert.throws(() => buildCitationField([{ ...requested, processorId: "42" }]), { code: "INVALID_ITEM_DATA" });
});

test("document identities are validated before serialization and keep string and number IDs distinct", () => {
  const deep = JSON.parse("[".repeat(12000) + "0" + "]".repeat(12000));
  for (const id of [deep, {}, false, null, "", "broken\udfff", "\ud800", Infinity]) {
    for (const malformed of [{ ...record, processorId: id }, { ...record, itemData: { ...record.itemData, id } }]) {
      for (const records of [[malformed], [record, malformed]]) {
        assert.throws(() => resolveDocumentCitationItems([requested], records), { code: "INCONSISTENT_DOCUMENT_ITEM" });
      }
    }
  }
  for (const id of ["文献 🐧", "42", 42, -1, 1.25, 0]) {
    const itemData = { ...record.itemData, id };
    const { items } = resolveDocumentCitationItems([requested], [{ ...record, processorId: id, itemData }]);
    assert.equal(items[0].processorId, id);
    assert.deepEqual(items[0].itemData, itemData);
  }
  const { id, ...withoutId } = record.itemData;
  const resolved = resolveDocumentCitationItems([requested], [{ ...record, itemData: withoutId }]);
  assert.deepEqual(resolved.items[0].itemData, withoutId);
});

test("opaque document IDs reject collisions without coercion or metadata changes", () => {
  const opaque = { ...record, processorId: "opaque-document-item" };
  const reused = resolveDocumentCitationItems([requested], [opaque]).items[0];
  const second = { ...reused, itemUri: thirdUri, uris: [thirdUri] };
  assert.throws(() => buildCitationField([reused, second]), { code: "INCONSISTENT_DOCUMENT_ITEM" });
  assert.throws(() => resolveDocumentCitationItems([requested], [record, { ...record, processorId: "42" }]),
    { code: "INCONSISTENT_DOCUMENT_ITEM" });
  const citation = JSON.parse(buildCitationField([requested, reused]).fieldCode.slice(18));
  assert.equal(citation.citationItems[1].id, "opaque-document-item");
  assert.deepEqual(citation.citationItems[1].itemData, record.itemData);
  const numericString = { ...reused, processorId: String(stableProcessorId(localUri)) };
  const collision = JSON.parse(buildCitationField([requested, numericString]).fieldCode.slice(18));
  assert.equal(collision.citationItems[1].id, numericString.processorId);
  assert.notEqual(String(collision.citationItems[0].id), numericString.processorId);
});

test("document-owned IDs are reserved before local fallback assignment", () => {
  const reused = resolveDocumentCitationItems([requested], [{ ...record, processorId: stableProcessorId(localUri) }]).items[0];
  const citation = JSON.parse(buildCitationField([requested, reused]).fieldCode.slice(18));
  assert.equal(citation.citationItems[1].id, stableProcessorId(localUri));
  assert.notEqual(citation.citationItems[0].id, citation.citationItems[1].id);
  assert.throws(() => resolveDocumentCitationItems([requested, { ...requested }], [record]), { code: "DUPLICATE_ITEM" });
});

test("duplicate audit returns only numbered exact identities and their unique field IDs", () => {
  const groups = auditDuplicateDocumentItems([record, { ...record, fieldId: "Other1" },
    { ...record, itemUri: localUri, fieldId: "Second" }, { ...record, itemUri: thirdUri, itemData: { type: "book" } }]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].items[0].fieldIds, ["First1", "Other1"]);
  assert.equal(groups[0].items.length, 2);
  assert.doesNotMatch(JSON.stringify(groups), /DOI|10\.1234|title|Embedded|itemData/);
  assert.deepEqual(auditDuplicateDocumentItems([record]), []);
});

test("document extraction includes exact items in opaque mixed-identity fields and child tabs", () => {
  const code = `ITEM CSL_CITATION ${JSON.stringify({ citationItems: [{ id: 42, uris: [documentUri], itemData: record.itemData },
    { uris: ["http://zotero.org/users/local/7/items/HVG8QRU8"] }] })}`;
  const name = encodeNamedRanges("Z_FFirst1", code)[0];
  // Encode every chunk, including data longer than one named-range name.
  const namedRanges = Object.fromEntries(encodeNamedRanges("Z_FFirst1", code).map((n, i) => [n, { namedRanges: [{ name: n,
    namedRangeId: `range-${i}`, ranges: [{ startIndex: 1, endIndex: 2 }] }] }]));
  assert.ok(name);
  const document = { tabs: [{ tabProperties: { tabId: "t.z" }, childTabs: [{ tabProperties: { tabId: "t.a" }, documentTab: { namedRanges } }] }] };
  const items = documentCitationItems(document);
  assert.equal(items.length, 1);
  assert.equal(items[0].itemUri, documentUri);
  assert.deepEqual(items[0].itemData, record.itemData);
});

test("selection and reuse validation are exact and default-on", () => {
  assert.equal(reuseDocumentItems(undefined), true);
  assert.equal(reuseDocumentItems(false), false);
  for (const value of [null, 1, "false"]) assert.throws(() => reuseDocumentItems(value), { code: "INVALID_REQUEST" });
  assert.equal(citationSelection({ libraryUri: "http://zotero.org/users/654321", itemKey: "ABCDEFGH", source: "document" }).source, "document");
  assert.throws(() => citationSelection({ libraryUri: "http://zotero.org/users/654321", itemKey: "ABCDEFGH", source: "web" }), { code: "INVALID_REQUEST" });
});
