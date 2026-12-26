import test from "node:test";
import assert from "node:assert/strict";
import {
  auditItemKeys,
  sanitizeCitationList,
  sanitizeInsertionResult,
  sanitizePreviewResult,
  sanitizeDuplicateAudit,
  sanitizeDocumentList,
  sanitizeDocumentMetadata,
  validateHandshake,
  validBridgeResponse,
} from "../packages/bridge/src/protocol.js";
import { ANCHOR_TEXT_CAPABILITY, BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY, DOCUMENT_METADATA_CAPABILITY, BRIDGE_PROTOCOL_VERSION, PRODUCT_VERSION, BRIDGE_CAPABILITIES, UNMANAGED_CITATION_COUNT_CAPABILITY, compatibleBridgePeer } from "../packages/core/src/version.js";

const capability = "test-capability";
const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";

test("bridge replies distinguish explicit falsy Zotero results from absent or conflicting outcomes", () => {
  const id = "synthetic", error = { code: "EXAMPLE", message: "Example." };
  for (const result of [null, 0, false, "", [], {}]) assert.equal(validBridgeResponse({ id, ok: true, result }), true);
  assert.equal(validBridgeResponse({ id, ok: false, error }), true);
  for (const invalid of [null, [], { ok: true, result: null }, { id, ok: false, result: null, error },
    { id, ok: false }, { id, ok: true }, { id, ok: true, result: 1, error }, { id, ok: 1, result: 1 },
    { id, ok: false, error: { code: "", message: "" } }, { id, type: "ready", ok: true, result: 1 }]) {
    assert.equal(validBridgeResponse(invalid), false);
  }
});

test("document discovery accepts only bounded, exact metadata and rejects duplicate identities", () => {
  const entry = { documentId: "1Abcdefghijklmnop", title: "Fixture", canEdit: true, open: true, active: false };
  const page = { documents: [entry], incompleteSearch: false, nextPageToken: "opaque-token" };
  assert.deepEqual(sanitizeDocumentList(page), page);
  const escapedPage = { incompleteSearch: false, nextPageToken: "\u0000".repeat(4096),
    documents: Array.from({ length: 100 }, (_, index) => ({ ...entry,
      documentId: `FixtureDocument${index}`, title: "\u0000".repeat(1024) })) };
  assert.deepEqual(sanitizeDocumentList(escapedPage), escapedPage);
  assert.ok(Buffer.byteLength(JSON.stringify(escapedPage)) < 1024 * 1024);
  for (const extra of [{ manuscript: "private" }, { token: "private" }, { url: "https://example.com" }]) {
    assert.throws(() => sanitizeDocumentList({ ...page, documents: [{ ...entry, ...extra }] }), { code: "UNEXPECTED_PROPERTY" });
  }
  for (const bad of [{ ...page, documents: [entry, entry] }, { ...page, documents: Array(101).fill(entry) },
    { ...page, documents: [{ ...entry, documentId: "../bad" }] },
    { ...page, documents: [{ ...entry, active: true, open: false }] },
    { ...page, documents: [{ ...entry, active: true }, { ...entry, documentId: "SecondFixture", active: true }] },
    { ...page, documents: [{ ...entry, title: "broken\ud800" }] }, { ...page, nextPageToken: "\udfff" },
    { ...page, documents: [{ ...entry, canEdit: "yes" }] }, { ...page, nextPageToken: "" },
    { ...page, documents: [{ ...entry, title: "\u0000".repeat(1025) }] },
    { ...page, nextPageToken: "x".repeat(4097) }, { ...page, incompleteSearch: "yes" }]) {
    assert.throws(() => sanitizeDocumentList(bad), { code: "INVALID_EXTENSION_RESULT" });
  }
});

test("reuse and duplicate results reject bibliographic metadata and unexpected nested properties", () => {
  const identity = { libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8" };
  const result = { itemCount: 1, activeField: true, fallback: "none", replacement: false, existingItemKeys: [],
    reusedItems: [{ requested: identity, used: identity, reason: "doiMatch" }] };
  for (const reusedItems of [[], [{ ...result.reusedItems[0], DOI: "10.1234/private" }],
    [{ ...result.reusedItems[0], used: { ...identity, title: "Private title" } }],
    [{ ...result.reusedItems[0], reason: "Private title" }]]) {
    assert.throws(() => sanitizePreviewResult({ ...result, reusedItems }, 1));
  }
  const audit = { document: { source: "activeGoogleDocsTab", idHash: "a".repeat(64) }, duplicateGroups: [
    { group: 1, items: [{ ...identity, fieldIds: ["First1"] }, { ...identity, libraryUri: "http://zotero.org/groups/111", fieldIds: ["Other1"] }] },
  ] };
  assert.deepEqual(sanitizeDuplicateAudit(audit), audit);
  for (const group of [{ ...audit.duplicateGroups[0], DOI: "10.1234/private" },
    { ...audit.duplicateGroups[0], items: [{ ...identity, fieldIds: ["First1"], title: "Private" }, audit.duplicateGroups[0].items[1]] }]) {
    assert.throws(() => sanitizeDuplicateAudit({ ...audit, duplicateGroups: [group] }), { code: "UNEXPECTED_PROPERTY" });
  }
});

test("only a DOI match may substitute another library item and resolved identities must stay distinct", () => {
  const requested = { libraryUri: "http://zotero.org/users/123", itemKey: "HVG8QRU8" };
  const used = { ...requested, libraryUri: "http://zotero.org/groups/123" };
  const preview = reusedItems => ({ itemCount: reusedItems.length, activeField: true, fallback: "none",
    replacement: false, existingItemKeys: [], reusedItems });
  const match = { requested, used, reason: "doiMatch" };
  const exact = { requested, used: requested, reason: "noDoi" };
  assert.deepEqual(sanitizePreviewResult(preview([match, exact]), 2), preview([match, exact]));
  for (const reason of ["documentSelection", "noDoi", "noDocumentMatch", "reuseDisabled"]) {
    assert.throws(() => sanitizePreviewResult(preview([{ ...match, reason }]), 1), { code: "INVALID_EXTENSION_RESULT" });
  }
  assert.throws(() => sanitizePreviewResult(preview([match, { requested: used, used, reason: "documentSelection" }]), 2),
    { code: "INVALID_EXTENSION_RESULT" });
});

test("duplicate groups count distinct Zotero identities and list each affected field once", () => {
  const document = { source: "activeGoogleDocsTab", idHash: "a".repeat(64) };
  const first = { libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8", fieldIds: ["First1"] };
  const second = { ...first, libraryUri: "http://zotero.org/groups/123456", fieldIds: ["First1", "Other2"] };
  const report = items => ({ document, duplicateGroups: [{ group: 1, items }] });
  assert.deepEqual(sanitizeDuplicateAudit(report([first, second])), report([first, second]));
  for (const items of [
    [first, { ...first, fieldIds: ["Other2"] }],
    [first, { ...second, fieldIds: ["First1", "First1"] }],
  ]) {
    assert.throws(() => sanitizeDuplicateAudit(report(items)), { code: "INVALID_EXTENSION_RESULT" });
  }
});

test("document inspection exposes only bounded counts, syntax and field validity", () => {
  const result = { documentData: { syntax: "json", chunkCount: 2, rangeCount: 4,
    duplicateChunkCount: 2, conflictingChunkCount: 0 },
  fields: { citationCount: 2, bibliographyCount: 1, unmanagedCitationCount: 0, valid: true } };
  for (const syntax of ["missing", "json", "xml", "invalid"]) {
    assert.deepEqual(sanitizeDocumentMetadata({ ...result, documentData: { ...result.documentData, syntax } }),
      { ...result, documentData: { ...result.documentData, syntax } });
  }
  for (const privateResult of [
    { ...result, documentId: "PrivateDocumentId" }, { ...result, idHash: "a".repeat(64) },
    { ...result, documentData: { ...result.documentData, names: ["private"] } },
    { ...result, documentData: { ...result.documentData, data: "private settings" } },
    { ...result, fields: { ...result.fields, citations: ["private citation"] } },
  ]) assert.throws(() => sanitizeDocumentMetadata(privateResult), { code: "UNEXPECTED_PROPERTY" });
  for (const category of ["documentData", "fields"]) {
    const countKeys = Object.keys(result[category]).filter(key => key.endsWith("Count"));
    for (const key of countKeys) {
      for (const count of [-1, 0.5, 100_001, Number.MAX_SAFE_INTEGER + 1, "1", null]) {
        assert.throws(() => sanitizeDocumentMetadata({ ...result, [category]: { ...result[category], [key]: count } }),
          { code: "INVALID_EXTENSION_RESULT" });
      }
      for (const count of [0, 100_000]) {
        assert.doesNotThrow(() => sanitizeDocumentMetadata({ ...result, [category]: { ...result[category], [key]: count } }));
      }
      const missing = { ...result[category] };
      delete missing[key];
      assert.throws(() => sanitizeDocumentMetadata({ ...result, [category]: missing }), { code: "INVALID_EXTENSION_RESULT" });
    }
  }
  assert.throws(() => sanitizeDocumentMetadata({ ...result, documentData: { ...result.documentData, syntax: "private content" } }),
    { code: "INVALID_EXTENSION_RESULT" });
  assert.throws(() => sanitizeDocumentMetadata({ ...result, fields: { ...result.fields, valid: "true" } }),
    { code: "INVALID_EXTENSION_RESULT" });
});

test("patch versions interoperate only within the explicitly supported protocol and capability contract", () => {
  const peer = { productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES };
  assert.equal(compatibleBridgePeer(null), false);
  assert.equal(compatibleBridgePeer({ ...peer, capabilities: [...BRIDGE_CAPABILITIES, "a b"] }), false);
  assert.equal(compatibleBridgePeer({ ...peer, capabilities: [...BRIDGE_CAPABILITIES, null] }), false);
  for (const productVersion of ["0.1.0", "0.1.1", "0.1.100"]) {
    assert.equal(compatibleBridgePeer({ ...peer, productVersion }), true);
  }
  for (const productVersion of [null, "0.1.9007199254740992", "0.2.5", "0.3.0", "1.2.6", "garbage", "0.1.0-extra"]) {
    assert.equal(compatibleBridgePeer({ ...peer, productVersion }), false);
  }
  assert.equal(compatibleBridgePeer({ ...peer, protocolVersion: BRIDGE_PROTOCOL_VERSION - 1 }), false);
  assert.equal(compatibleBridgePeer({ ...peer, capabilities: BRIDGE_CAPABILITIES.slice(1) }), false);
  assert.equal(compatibleBridgePeer({ ...peer, capabilities: BRIDGE_CAPABILITIES.filter((entry) => entry !== "zotero-long-deadline-v1") }), false);
  assert.equal(compatibleBridgePeer({ ...peer, capabilities: BRIDGE_CAPABILITIES.filter((entry) => entry !== UNMANAGED_CITATION_COUNT_CAPABILITY) }), true);
  assert.equal(compatibleBridgePeer({ ...peer, capabilities: BRIDGE_CAPABILITIES.filter((entry) => entry !== ANCHOR_TEXT_CAPABILITY) }), true);
  assert.equal(compatibleBridgePeer({ ...peer, capabilities: BRIDGE_CAPABILITIES.filter((entry) => entry !== BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY) }), true);
  assert.equal(compatibleBridgePeer({ ...peer, capabilities: BRIDGE_CAPABILITIES.filter((entry) => entry !== DOCUMENT_METADATA_CAPABILITY) }), true);
  assert.equal(compatibleBridgePeer({ ...peer, capabilities: [...BRIDGE_CAPABILITIES, BRIDGE_CAPABILITIES[0]] }), false);
});

test("accepts only authenticated clients and the configured exact extension origin", () => {
  assert.equal(validateHandshake({
    type: "hello",
    role: "client",
    token: capability,
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    productVersion: PRODUCT_VERSION,
    capabilities: BRIDGE_CAPABILITIES,
  }, capability, [origin]), "client");
  assert.equal(validateHandshake({
    type: "hello",
    role: "extension",
    token: capability,
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    productVersion: PRODUCT_VERSION,
    capabilities: BRIDGE_CAPABILITIES,
    origin,
  }, capability, [origin]), "extension");
});

test("rejects invalid capabilities, origins, roles, and properties", () => {
  assert.throws(() => validateHandshake({
    type: "hello",
    role: "client",
    token: "wrong",
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    productVersion: PRODUCT_VERSION,
    capabilities: BRIDGE_CAPABILITIES,
  }, capability, [origin]), { code: "UNAUTHENTICATED" });
  assert.throws(() => validateHandshake({
    type: "hello",
    role: "extension",
    token: capability,
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    productVersion: PRODUCT_VERSION,
    capabilities: BRIDGE_CAPABILITIES,
    origin: "chrome-extension://pppppppppppppppppppppppppppppppp/",
  }, capability, [origin]), { code: "INVALID_ORIGIN" });
  assert.throws(() => validateHandshake({
    type: "hello",
    role: "client",
    token: capability,
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    productVersion: PRODUCT_VERSION,
    capabilities: BRIDGE_CAPABILITIES,
    origin,
  }, capability, [origin]), { code: "INVALID_HANDSHAKE" });
  assert.throws(() => validateHandshake({
    type: "hello",
    role: "admin",
    token: capability,
    protocolVersion: 1,
    shell: true,
  }, capability, [origin]), { code: "UNEXPECTED_PROPERTY" });
});

test("allows only validated exact item keys into the audit record", () => {
  assert.deepEqual(auditItemKeys([
    { itemKey: "HVG8QRU8" },
    { itemKey: "manuscript text must not be logged" },
    { itemKey: 123 },
  ]), ["HVG8QRU8"]);
  assert.deepEqual(auditItemKeys("not an array"), []);
});

test("accepts the narrow extension result contract and rejects added content", () => {
  assert.deepEqual(sanitizePreviewResult({
    itemCount: 1,
    activeField: true,
    fallback: "none",
    replacement: false,
    existingItemKeys: [],
    reusedItems: [{ requested: { libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8" }, used: { libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8" }, reason: "noDoi" }],
  }, 1), {
    itemCount: 1,
    activeField: true,
    fallback: "none",
    replacement: false,
    existingItemKeys: [],
    reusedItems: [{ requested: { libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8" }, used: { libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8" }, reason: "noDoi" }],
  });
  const result = {
    document: { source: "activeGoogleDocsTab", idHash: "a".repeat(64) },
    anchor: { source: "currentCursor", shortLived: true },
    renderedCitation: "1",
    activeFieldId: "Ab3xY9",
    compatibility: { officialConnectorChecksPassed: false, state: "pending" },
    warnings: [],
    bibliographyUpdated: false,
    writeControl: null,
  };
  assert.equal(sanitizeInsertionResult(result), result);
  const textReplacement = { ...result, anchor: { source: "existingDocumentText", shortLived: false } };
  assert.equal(sanitizeInsertionResult(textReplacement), textReplacement);
  assert.throws(() => sanitizeInsertionResult({ ...result, anchor: { source: "existingDocumentText", shortLived: true } }), { code: "INVALID_EXTENSION_RESULT" });
  assert.throws(
    () => sanitizeInsertionResult({
      ...result,
      document: { ...result.document, manuscriptText: "must not persist" },
    }),
    { code: "UNEXPECTED_PROPERTY" },
  );
  const citationList = {
    document: { source: "activeGoogleDocsTab", idHash: "a".repeat(64) },
    citations: [], bibliographies: [], unmanagedCitationCount: 2,
  };
  assert.equal(sanitizeCitationList(citationList), citationList);
  assert.throws(() => sanitizeCitationList({ ...citationList, unmanagedCitationCount: -1 }), { code: "INVALID_EXTENSION_RESULT" });
  assert.throws(() => sanitizeCitationList({ ...citationList, unmanagedCitationCount: "2" }), { code: "INVALID_EXTENSION_RESULT" });
  assert.throws(() => sanitizeCitationList({ ...citationList, itemTitle: "private" }), { code: "UNEXPECTED_PROPERTY" });
});

test("active-field lists preserve unique string identities and ordered item selections", () => {
  const selection = { libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8" };
  const citation = { fieldId: "Ab3xY9", kind: "citation", noteIndex: 0, documentTabId: "t.0",
    itemKeys: [selection.itemKey, "BBBB2222"], selections: [selection, { ...selection, itemKey: "BBBB2222" }] };
  const bibliography = { fieldId: "Biblio", documentTabId: "t.1" };
  const result = { document: { source: "activeGoogleDocsTab", idHash: "a".repeat(64) },
    citations: [citation], bibliographies: [bibliography] };
  assert.equal(sanitizeCitationList(result), result);
  for (const patch of [
    { fieldId: 123456 }, { fieldId: [citation.fieldId] }, { documentTabId: 3 }, { documentTabId: null },
    { selections: [{ ...selection, libraryUri: [selection.libraryUri] }, citation.selections[1]] },
    { selections: citation.selections.toReversed() },
  ]) {
    assert.throws(() => sanitizeCitationList({ ...result, citations: [{ ...citation, ...patch }] }),
      { code: "INVALID_EXTENSION_RESULT" });
  }
  for (const patch of [
    { fieldId: 123456 }, { fieldId: citation.fieldId }, { documentTabId: ["t.1"] }, { documentTabId: null },
  ]) {
    assert.throws(() => sanitizeCitationList({ ...result, bibliographies: [{ ...bibliography, ...patch }] }),
      { code: "INVALID_EXTENSION_RESULT" });
  }
  for (const key of ["citations", "bibliographies"]) {
    assert.throws(() => sanitizeCitationList({ ...result, [key]: [...result[key], ...result[key]] }),
      { code: "INVALID_EXTENSION_RESULT" });
  }
});

test("listed citation options must round-trip through exact selection validation", () => {
  const list = options => ({
    document: { source: "activeGoogleDocsTab", idHash: "a".repeat(64) }, bibliographies: [],
    citations: [{ fieldId: "Ab3xY9", kind: "citation", noteIndex: 0, itemKeys: ["HVG8QRU8"],
      selections: [{ libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8", options }] }],
  });
  const valid = list({ prefix: "参照 🐧", locator: "7", suppressAuthor: false });
  assert.equal(sanitizeCitationList(valid), valid);
  for (const options of [{ label: "broken\ud800" }, { suffix: "\udfff" }, { locator: ["7"] },
    { prefix: "x".repeat(257) }, { suppressAuthor: 1 }, { other: true }, null]) {
    assert.throws(() => sanitizeCitationList(list(options)), { code: "INVALID_EXTENSION_RESULT" });
  }
});

test("IPC rejects coerced document hashes and unknown roles while accepting replacement results", () => {
  const handshake = { type: "hello", token: capability, protocolVersion: BRIDGE_PROTOCOL_VERSION,
    productVersion: PRODUCT_VERSION, capabilities: BRIDGE_CAPABILITIES };
  assert.throws(() => validateHandshake({ ...handshake, role: "admin" }, capability, [origin]), { code: "INVALID_HANDSHAKE" });
  assert.throws(() => validateHandshake({ ...handshake, role: "extension" }, capability, [origin]), { code: "INVALID_ORIGIN" });
  const result = {
    document: { source: "activeGoogleDocsTab", idHash: "a".repeat(64) },
    anchor: { source: "existingActiveField", shortLived: false },
    renderedCitation: "1", activeFieldId: "Ab3xY9",
    compatibility: { officialConnectorChecksPassed: true, state: "verified" },
    warnings: [], bibliographyUpdated: false, writeControl: { requiredRevisionId: "revision" }
  };
  assert.equal(sanitizeInsertionResult(result), result);
  assert.throws(() => sanitizeInsertionResult({ ...result, document: { ...result.document, idHash: null } }), { code: "INVALID_EXTENSION_RESULT" });
  assert.throws(() => sanitizeInsertionResult({ ...result, compatibility: { ...result.compatibility, state: "unknown" } }), { code: "INVALID_EXTENSION_RESULT" });
});
