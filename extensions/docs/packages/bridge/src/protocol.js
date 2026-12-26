// @ts-check
import { exactObject } from "../../core/src/validate.js";
import { invariant } from "../../core/src/errors.js";
import { compatibleBridgePeer } from "../../core/src/version.js";
import { timingSafeEqual } from "node:crypto";

/** @param {unknown} value */
export function validBridgeError(value) {
  if (!value || typeof value !== "object") return false;
  const { code, message } = /** @type {Record<string, unknown>} */ (value);
  return typeof code === "string" && code.length > 0 && typeof message === "string";
}

/** @param {unknown} value */
export function validBridgeResponse(value) {
  if (!value || typeof value !== "object") return false;
  const reply = /** @type {Record<string, unknown>} */ (value);
  if (typeof reply.id !== "string" || Object.hasOwn(reply, "type")) return false;
  // Some Zotero commands acknowledge success with an explicit null result.
  return reply.ok === true
    ? Object.hasOwn(reply, "result") && !Object.hasOwn(reply, "error")
    : reply.ok === false && !Object.hasOwn(reply, "result") && validBridgeError(reply.error);
}

/** @param {unknown} input @param {string} capability @param {string[]} allowedOrigins */
export function validateHandshake(input, capability, allowedOrigins) {
  const message = exactObject(input, ["type", "role", "token", "protocolVersion", "productVersion", "capabilities", "origin"], "handshake");
  invariant(
    message.type === "hello"
      && compatibleBridgePeer(message),
    "VERSION_MISMATCH",
    "Kosaji extension, bridge, and MCP versions are incompatible.",
  );
  invariant(matchesCapability(message.token, capability), "UNAUTHENTICATED", "Bridge authentication failed.");
  invariant((message.role === "client" || message.role === "extension"), "INVALID_HANDSHAKE", "Unknown bridge role.");
  if (message.role === "extension") {
    invariant(
      typeof message.origin === "string" && allowedOrigins.includes(message.origin),
      "INVALID_ORIGIN",
      "The extension origin is not allowed.",
    );
  } else {
    invariant(message.origin === undefined, "INVALID_HANDSHAKE", "Client handshakes cannot claim an extension origin.");
  }
  return message.role;
}

/** @param {unknown} provided @param {unknown} expected */
function matchesCapability(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const providedBytes = new TextEncoder().encode(provided);
  const expectedBytes = new TextEncoder().encode(expected);
  return providedBytes.length === expectedBytes.length && timingSafeEqual(providedBytes, expectedBytes);
}

/** @param {unknown} input */
export function sanitizeDocumentList(input) {
  const value = exactObject(input, ["documents", "nextPageToken", "incompleteSearch"], "extension document list");
  invariant(Array.isArray(value.documents) && value.documents.length <= 100
    && typeof value.incompleteSearch === "boolean"
    && (value.nextPageToken === undefined || (typeof value.nextPageToken === "string"
      && value.nextPageToken.length > 0 && value.nextPageToken.length <= 4096)),
    "INVALID_EXTENSION_RESULT", "The extension returned an invalid document list.");
  const identities = new Set();
  for (const raw of value.documents) {
    const entry = exactObject(raw, ["documentId", "title", "canEdit", "open", "active"], "document list entry");
    invariant(typeof entry.documentId === "string" && /^[A-Za-z0-9_-]{10,256}$/.test(entry.documentId)
      && !identities.has(entry.documentId) && typeof entry.title === "string" && entry.title.length <= 1024
      && typeof entry.canEdit === "boolean" && typeof entry.open === "boolean" && typeof entry.active === "boolean"
      && (!entry.active || entry.open), "INVALID_EXTENSION_RESULT", "The extension returned invalid document metadata.");
    identities.add(entry.documentId);
  }
  return value;
}

/** @param {unknown} input */
export function sanitizeDocumentMetadata(input) {
  const value = exactObject(input, ["documentData", "fields"], "extension document inspection");
  const data = exactObject(value.documentData,
    ["syntax", "chunkCount", "rangeCount", "duplicateChunkCount", "conflictingChunkCount"],
    "document settings inspection");
  const fields = exactObject(value.fields,
    ["citationCount", "bibliographyCount", "unmanagedCitationCount", "valid"],
    "document field inspection");
  /** @param {unknown} count */
  const boundedCount = (count) => typeof count === "number" && Number.isSafeInteger(count)
    && count >= 0 && count <= 100_000;
  invariant(typeof data.syntax === "string" && ["missing", "json", "xml", "invalid"].includes(data.syntax)
    && [data.chunkCount, data.rangeCount, data.duplicateChunkCount, data.conflictingChunkCount,
      fields.citationCount, fields.bibliographyCount, fields.unmanagedCitationCount].every(boundedCount)
    && typeof fields.valid === "boolean",
  "INVALID_EXTENSION_RESULT", "The extension returned invalid document inspection counts.");
  return value;
}

/** @param {unknown} selections */
export function auditItemKeys(selections) {
  if (!Array.isArray(selections)) return [];
  return selections
    .map((entry) => entry?.itemKey)
    .filter((key) => typeof key === "string" && /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/.test(key))
    .slice(0, 32);
}

/** @param {unknown} input @param {number} expectedItemCount */
export function sanitizePreviewResult(input, expectedItemCount) {
  const value = exactObject(
    input,
    ["itemCount", "activeField", "fallback", "replacement", "existingItemKeys", "reusedItems"],
    "extension preview result",
  );
  invariant(
    value.itemCount === expectedItemCount
      && value.activeField === true
      && value.fallback === "none"
      && typeof value.replacement === "boolean"
      && Array.isArray(value.existingItemKeys)
      && value.existingItemKeys.length <= 32
      && value.existingItemKeys.every(validItemKey),
    "INVALID_EXTENSION_RESULT",
    "The extension returned an invalid citation preview.",
  );
  sanitizeReusedItems(value.reusedItems, expectedItemCount);
  return value;
}

/** @param {unknown} input */
export function sanitizeCitationList(input) {
  const value = exactObject(input, ["document", "citations", "bibliographies", "unmanagedCitationCount"], "extension citation list");
  validateDocumentResult(value.document);
  invariant(
    Array.isArray(value.citations)
      && value.citations.length <= 1000
      && Array.isArray(value.bibliographies)
      && value.bibliographies.length <= 64
      && (value.unmanagedCitationCount === undefined
        || (typeof value.unmanagedCitationCount === "number"
          && Number.isSafeInteger(value.unmanagedCitationCount)
          && value.unmanagedCitationCount >= 0)),
    "INVALID_EXTENSION_RESULT",
    "The extension returned an invalid active-field list.",
  );
  const seen = new Set();
  /** @param {unknown} fieldId @param {unknown} tabId */
  function checkField(fieldId, tabId) {
    invariant(typeof fieldId === "string" && /^[A-Za-z0-9]{6}$/.test(fieldId) && !seen.has(fieldId)
      && (tabId === undefined || (typeof tabId === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(tabId))),
    "INVALID_EXTENSION_RESULT", "The extension returned an invalid or repeated field identity.");
    seen.add(fieldId);
  }
  for (const citation of value.citations) {
    exactObject(
      citation,
      ["fieldId", "kind", "documentTabId", "noteIndex", "itemKeys", "selections"],
      "citation list entry",
    );
    checkField(citation.fieldId, citation.documentTabId);
    invariant(
      citation.kind === "citation"
        && citation.noteIndex === 0
        && Array.isArray(citation.itemKeys)
        && citation.itemKeys.length > 0
        && citation.itemKeys.length <= 32
        && citation.itemKeys.every(validItemKey)
        && Array.isArray(citation.selections)
        && citation.selections.length === citation.itemKeys.length,
      "INVALID_EXTENSION_RESULT",
      "The extension returned an invalid citation list entry.",
    );
    for (const [index, selection] of citation.selections.entries()) {
      exactObject(selection, ["libraryUri", "itemKey", "options"], "citation selection");
      validateItemIdentity({ libraryUri: selection.libraryUri, itemKey: selection.itemKey });
      invariant(
        selection.itemKey === citation.itemKeys[index]
          && (selection.options === undefined || validCitationOptions(selection.options)),
        "INVALID_EXTENSION_RESULT",
        "The extension returned an invalid exact citation identity.",
      );
    }
  }
  for (const bibliography of value.bibliographies) {
    exactObject(bibliography, ["fieldId", "documentTabId"], "bibliography list entry");
    checkField(bibliography.fieldId, bibliography.documentTabId);
  }
  return value;
}

/** @param {unknown} input @param {number} [expectedItemCount] */
export function sanitizeInsertionResult(input, expectedItemCount) {
  const value = exactObject(
    input,
    [
      "document",
      "anchor",
      "renderedCitation",
      "activeFieldId",
      "compatibility",
      "warnings",
      "bibliographyUpdated",
      "writeControl",
      "reusedItems",
    ],
    "extension insertion result",
  );
  if (expectedItemCount !== undefined || value.reusedItems !== undefined) sanitizeReusedItems(value.reusedItems, expectedItemCount);
  validateDocumentResult(value.document);
  const anchor = exactObject(value.anchor, ["source", "shortLived"], "extension anchor result");
  invariant(
    (
      anchor.source === "currentCursor"
      && anchor.shortLived === true
    ) || (
      anchor.source === "existingActiveField"
      && anchor.shortLived === false
    ) || (
      anchor.source === "existingDocumentText"
      && anchor.shortLived === false
    ),
    "INVALID_EXTENSION_RESULT",
    "The extension returned invalid anchor identity.",
  );
  invariant(
    typeof value.renderedCitation === "string" && value.renderedCitation.length > 0 && value.renderedCitation.length <= 512,
    "INVALID_EXTENSION_RESULT",
    "The extension returned invalid rendered citation text.",
  );
  invariant(
    typeof value.activeFieldId === "string" && /^[A-Za-z0-9]{6}$/.test(value.activeFieldId),
    "INVALID_EXTENSION_RESULT",
    "The extension returned an invalid active field ID.",
  );
  const compatibility = exactObject(value.compatibility, ["officialConnectorChecksPassed", "state"], "extension compatibility result");
  invariant(
    typeof compatibility.officialConnectorChecksPassed === "boolean"
      && (compatibility.state === "pending" || compatibility.state === "verified"),
    "INVALID_EXTENSION_RESULT",
    "The extension returned invalid compatibility state.",
  );
  invariant(
    Array.isArray(value.warnings)
      && value.warnings.length <= 10
      && value.warnings.every((warning) => typeof warning === "string" && warning.length <= 256),
    "INVALID_EXTENSION_RESULT",
    "The extension returned invalid warnings.",
  );
  invariant(
    typeof value.bibliographyUpdated === "boolean",
    "INVALID_EXTENSION_RESULT",
    "The extension returned invalid bibliography state.",
  );
  if (value.writeControl !== null) {
    const writeControl = exactObject(value.writeControl, ["requiredRevisionId", "targetRevisionId"], "extension write control");
    invariant(
      Object.values(writeControl).every((entry) => typeof entry === "string" && entry.length <= 256),
      "INVALID_EXTENSION_RESULT",
      "The extension returned invalid write control.",
    );
  }
  return value;
}

/** @param {unknown} input @param {number} [expectedItemCount] */
function sanitizeReusedItems(input, expectedItemCount) {
  invariant(Array.isArray(input) && input.length > 0 && input.length <= 32
    && (expectedItemCount === undefined || input.length === expectedItemCount), "INVALID_EXTENSION_RESULT", "The extension returned invalid reuse decisions.");
  const resolved = new Set();
  for (const entry of input) {
    const value = exactObject(entry, ["requested", "used", "reason"], "reuse decision");
    const requested = validateItemIdentity(value.requested);
    const used = validateItemIdentity(value.used);
    invariant(["doiMatch", "documentSelection", "noDoi", "noDocumentMatch", "reuseDisabled"].includes(/** @type {string} */ (value.reason)),
      "INVALID_EXTENSION_RESULT", "The extension returned an invalid reuse reason.");
    invariant((requested === used || value.reason === "doiMatch") && !resolved.has(used),
      "INVALID_EXTENSION_RESULT", "The extension returned inconsistent resolved citation items.");
    resolved.add(used);
  }
}

/** @param {unknown} input */
function validateItemIdentity(input) {
  const value = exactObject(input, ["libraryUri", "itemKey"], "item identity");
  invariant(typeof value.libraryUri === "string" && /^http:\/\/zotero\.org\/(users|groups)\/[1-9][0-9]*$/.test(value.libraryUri) && validItemKey(value.itemKey),
    "INVALID_EXTENSION_RESULT", "The extension returned an invalid exact item identity.");
  return `${value.libraryUri}/items/${value.itemKey}`;
}

/** @param {unknown} input */
export function sanitizeDuplicateAudit(input) {
  const value = exactObject(input, ["document", "duplicateGroups"], "duplicate audit");
  validateDocumentResult(value.document);
  invariant(Array.isArray(value.duplicateGroups) && value.duplicateGroups.length <= 1000, "INVALID_EXTENSION_RESULT", "The extension returned invalid duplicate groups.");
  for (const [index, raw] of value.duplicateGroups.entries()) {
    const group = exactObject(raw, ["group", "items"], "duplicate group");
    invariant(group.group === index + 1 && Array.isArray(group.items) && group.items.length >= 2 && group.items.length <= 1000,
      "INVALID_EXTENSION_RESULT", "The extension returned invalid duplicate items.");
    const identities = new Set();
    for (const rawItem of group.items) {
      const item = exactObject(rawItem, ["libraryUri", "itemKey", "fieldIds"], "duplicate item");
      const identity = validateItemIdentity({ libraryUri: item.libraryUri, itemKey: item.itemKey });
      invariant(!identities.has(identity), "INVALID_EXTENSION_RESULT", "A duplicate group repeats the same item.");
      identities.add(identity);
      invariant(Array.isArray(item.fieldIds) && item.fieldIds.length > 0 && item.fieldIds.length <= 1000
        && new Set(item.fieldIds).size === item.fieldIds.length
        && item.fieldIds.every(id => typeof id === "string" && /^[A-Za-z0-9]{6}$/.test(id)), "INVALID_EXTENSION_RESULT", "Duplicate field identities are invalid.");
    }
  }
  return value;
}

/** @param {unknown} input */
function validateDocumentResult(input) {
  const value = exactObject(input, ["source", "idHash"], "extension document result");
  invariant(
    value.source === "activeGoogleDocsTab" && typeof value.idHash === "string" && /^[a-f0-9]{64}$/.test(value.idHash),
    "INVALID_EXTENSION_RESULT",
    "The extension returned invalid document identity.",
  );
}

/** @param {unknown} value */
function validItemKey(value) {
  return typeof value === "string" && /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/.test(value);
}

/** @param {unknown} input */
function validCitationOptions(input) {
  try {
    const value = exactObject(input, ["locator", "label", "prefix", "suffix", "suppressAuthor"], "citation options");
    return (value.locator === undefined || (typeof value.locator === "string" && value.locator.length <= 128))
      && (value.label === undefined || (typeof value.label === "string" && value.label.length <= 64))
      && (value.prefix === undefined || (typeof value.prefix === "string" && value.prefix.length <= 256))
      && (value.suffix === undefined || (typeof value.suffix === "string" && value.suffix.length <= 256))
      && (value.suppressAuthor === undefined || typeof value.suppressAuthor === "boolean");
  } catch {
    return false;
  }
}
