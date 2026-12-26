import { invariant } from "./errors.js";
import { MAX_CITATION_ITEMS, isUnicodeText, matchExactItemUri, validCslValue, validateDocsInsertText } from "./validate.js";

const MAX_NAMED_RANGE_NAME = 255;
const MAX_DOCUMENT_DATA = 1024 * 1024;
const FIELD_ID_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const PROCESSOR_ID_MINIMUM = 500_000_000;
const PROCESSOR_ID_LIMIT = 1_000_000_000;

// Zotero's document data is opaque in the integration protocol. Documents may
// contain JSON or XML; preserve either serialization exactly as received.
export function validateDocumentDataString(data) {
  invariant(
    typeof data === "string" && data.length > 0 && data.length <= MAX_DOCUMENT_DATA,
    "INVALID_DOCUMENT_DATA",
    `Citation document data is invalid (received ${typeof data === "string" ? documentDataShape(data) : typeof data}).`,
  );
  const trimmed = data.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(data);
      invariant(parsed && typeof parsed === "object" && !Array.isArray(parsed), "INVALID_DOCUMENT_DATA",
        `Citation document data is invalid (received ${documentDataShape(data)}).`);
      return data;
    } catch (error) {
      if (error?.code === "INVALID_DOCUMENT_DATA") throw error;
    }
  }
  if (/^<data(?:\s|>)/.test(trimmed) && /<\/data\s*>$/.test(trimmed)) return data;
  if (/^<data\s[^>]*\/\s*>$/.test(trimmed)) return data;
  invariant(false, "INVALID_DOCUMENT_DATA", `Citation document data is invalid (received ${documentDataShape(data)}).`);
}

// Classifies rejected document data by syntax and size only, never its content.
export function documentDataShape(value) {
  const trimmed = value.trimStart();
  let syntax = "other text";
  if (trimmed.length === 0) syntax = "empty text";
  else if (trimmed.startsWith("<")) syntax = "markup";
  else if (trimmed.startsWith("{")) syntax = "unparsable JSON-like text";
  else if (trimmed.startsWith("[")) syntax = "a JSON array";
  return `${syntax} of length ${value.length}`;
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function randomIdentifier(length, alphabet = FIELD_ID_ALPHABET) {
  return Array.from(randomBytes(length), (byte) => alphabet[byte % alphabet.length]).join("");
}

export function utf16Chunks(value, prefixLength, limit = MAX_NAMED_RANGE_NAME) {
  invariant(isUnicodeText(value), "INVALID_FIELD_DATA", "Field data must be valid Unicode text.");
  const maximum = limit - prefixLength;
  invariant(maximum > 0, "INVALID_FIELD_DATA", "Named-range prefix is too long.");
  const chunks = [];
  for (let index = 0; index < value.length;) {
    let end = Math.min(index + maximum, value.length);
    if (
      end < value.length
      && value.charCodeAt(end - 1) >= 0xd800
      && value.charCodeAt(end - 1) <= 0xdbff
      && value.charCodeAt(end) >= 0xdc00
      && value.charCodeAt(end) <= 0xdfff
    ) {
      end -= 1;
    }
    invariant(end > index, "INVALID_FIELD_DATA", "Named-range limit cannot contain one Unicode character.");
    chunks.push(value.slice(index, end));
    index = end;
  }
  return chunks.length > 0 ? chunks : [""];
}

export function encodeNamedRanges(prefix, value) {
  const fixedLength = prefix.length + 3;
  const chunks = utf16Chunks(value, fixedLength);
  invariant(chunks.length <= 1000, "FIELD_DATA_TOO_LARGE", "Field data requires too many named ranges.");
  return chunks.map((chunk, index) => `${prefix}${String(index).padStart(3, "0")}${chunk}`);
}

export function decodeNamedRanges(prefix, names) {
  const chunks = [];
  let count = 0;
  const offset = prefix.length + 3;
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const digits = name.slice(prefix.length, offset);
    invariant(/^[0-9]{3}$/.test(digits), "INVALID_FIELD_DATA", "Invalid named-range chunk index.");
    const index = Number(digits);
    invariant(
      index < names.length && chunks[index] === undefined,
      "INVALID_FIELD_DATA",
      "Named-range chunks are incomplete.",
    );
    chunks[index] = name.slice(offset);
    count++;
  }
  // Unique indices fill every slot from zero exactly when there are no gaps.
  invariant(chunks.length === count, "INVALID_FIELD_DATA", "Named-range chunks are incomplete.");
  const value = chunks.join("");
  invariant(isUnicodeText(value), "INVALID_FIELD_DATA", "Named-range chunks contain an incomplete character.");
  return value;
}

export function stableProcessorId(itemUri) {
  invariant(typeof itemUri === "string" && itemUri.length > 0, "INVALID_ITEM_DATA", "An exact item URI is required.");
  let hash = 2166136261;
  for (let index = 0; index < itemUri.length; index += 1) {
    hash ^= itemUri.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return PROCESSOR_ID_MINIMUM + (hash % (PROCESSOR_ID_LIMIT - PROCESSOR_ID_MINIMUM));
}

function citationItem(item, usedIds) {
  let processorId = item.processorId ?? item.localItemId ?? stableProcessorId(item.itemUri);
  invariant(
    validProcessorId(processorId, item.source === "document"),
    "INVALID_ITEM_DATA",
    item.source === "document"
      ? "The document processor item ID is invalid."
      : "A positive processor item ID below one billion is required.",
  );
  invariant(item.source !== "document" || !usedIds.has(String(processorId)), "INCONSISTENT_DOCUMENT_ITEM", "Document processor identities conflict in this citation.");
  while (usedIds.has(String(processorId))) {
    processorId += 1;
    if (processorId === PROCESSOR_ID_LIMIT) processorId = PROCESSOR_ID_MINIMUM;
  }
  invariant(
    item.source === "document" || Number.isSafeInteger(processorId),
    "INVALID_ITEM_DATA",
    "CSL processor item ID collision could not be resolved.",
  );
  usedIds.add(String(processorId));
  const result = {
    id: processorId,
    uris: item.source === "document" ? [...item.uris] : [item.itemUri],
    itemData: item.source === "document" ? structuredClone(item.itemData) : { ...item.itemData, id: processorId },
  };
  if (item.options.locator) result.locator = item.options.locator;
  if (item.options.label) result.label = item.options.label;
  if (item.options.prefix) result.prefix = item.options.prefix;
  if (item.options.suffix) result.suffix = item.options.suffix;
  if (item.options.suppressAuthor !== undefined) result["suppress-author"] = item.options.suppressAuthor;
  return result;
}

function validProcessorId(value, documentOwned) {
  // Published CSL citation IDs are opaque strings or numbers. The conservative
  // numeric namespace applies only to IDs Kosaji assigns, not IDs already
  // owned by a document and accepted by its citation processor.
  if (documentOwned) return (isUnicodeText(value) && value.length > 0 && value.length <= MAX_DOCUMENT_DATA)
    || (typeof value === "number" && Number.isFinite(value));
  return Number.isSafeInteger(value) && value > 0 && value < PROCESSOR_ID_LIMIT;
}

export function normalizeDoi(value) {
  if (!isUnicodeText(value)) return undefined;
  const doi = value.trim().replace(/^doi:\s*/i, "").replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").trim().toLowerCase();
  return /^10\.[0-9]{4,9}\/[^\s\p{Cc}]+$/u.test(doi) ? doi : undefined;
}

function exactIdentity(itemUri) {
  const match = matchExactItemUri(itemUri);
  invariant(match, "INVALID_ITEM_DATA", "An exact item identity is required.");
  return { libraryUri: match[1], itemKey: match[2] };
}

function canonicalItemData(value) {
  if (Array.isArray(value)) return value.map(canonicalItemData);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalItemData(value[key])]));
  return value;
}

function embeddedItem(records, itemUri, options) {
  const matches = records.filter(item => item.itemUri === itemUri);
  invariant(matches.length > 0, "DOCUMENT_ITEM_NOT_FOUND", "The exact item is not embedded in this document.");
  const first = matches[0];
  invariant(matches.every(({ itemData }) => itemData && typeof itemData === "object" && !Array.isArray(itemData)
    && typeof itemData.type === "string" && itemData.type.trim().length > 0 && validCslValue(itemData)),
    "INCONSISTENT_DOCUMENT_ITEM", "The document item has no usable embedded CSL data.");
  const ids = new Set();
  for (const { processorId, itemData } of matches) {
    invariant(itemData.id === undefined || validProcessorId(itemData.id, true),
      "INCONSISTENT_DOCUMENT_ITEM", "The embedded CSL item ID is invalid.");
    if (processorId === undefined) continue;
    invariant(validProcessorId(processorId, true),
      "INCONSISTENT_DOCUMENT_ITEM", "The document processor item ID is invalid.");
    ids.add(processorId);
  }
  const data = JSON.stringify(canonicalItemData(first.itemData));
  const consistentData = matches.every(item => JSON.stringify(canonicalItemData(item.itemData)) === data);
  if (!consistentData) {
    // Classify the mismatch without returning any CSL values. An embedded CSL
    // ID is technical identity data, not bibliographic metadata, but a mismatch
    // still must not silently select an arbitrary source field.
    const withoutId = value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      const { id: _id, ...rest } = value;
      return canonicalItemData(rest);
    };
    const metadata = JSON.stringify(withoutId(first.itemData));
    const idOnly = matches.every(item => JSON.stringify(withoutId(item.itemData)) === metadata);
    invariant(false, "INCONSISTENT_DOCUMENT_ITEM", idOnly
      ? ids.size > 1
        ? "Embedded CSL item IDs and document processor IDs differ for the same exact identity."
        : "Embedded CSL item IDs differ for the same exact document identity."
      : ids.size > 1
        ? "Embedded CSL metadata and document processor IDs differ for the same exact identity."
        : "Embedded CSL metadata differs for the same exact document identity.");
  }
  invariant(ids.size <= 1, "INCONSISTENT_DOCUMENT_ITEM",
    "Document processor IDs differ for the same exact document identity.");
  const [processorId = stableProcessorId(itemUri)] = ids;
  // Listing and replacement read the first exact URI. Preserve opaque aliases
  // and the source field, but make that first exact URI the one the user chose.
  invariant(Array.isArray(first.uris) && first.uris.includes(itemUri) && first.uris.every(isUnicodeText),
    "INCONSISTENT_DOCUMENT_ITEM", "The embedded citation contains an invalid item URI list.");
  const uris = [...first.uris];
  const selected = uris.indexOf(itemUri);
  const primary = uris.findIndex(matchExactItemUri);
  if (selected > primary) {
    uris.splice(selected, 1);
    uris.splice(primary, 0, itemUri);
  }
  return { ...exactIdentity(itemUri), itemUri, itemData: structuredClone(first.itemData), uris, processorId, source: "document", options };
}

function requireDistinctItems(items) {
  const seen = new Set();
  for (const item of items) {
    const identities = new Set([item.itemUri]);
    if (item.source === "document") {
      for (const uri of item.uris) if (matchExactItemUri(uri)) identities.add(uri);
    }
    for (const uri of identities) {
      invariant(!seen.has(uri), "DUPLICATE_ITEM", "A citation cluster cannot contain the same exact Zotero item twice.");
      seen.add(uri);
    }
  }
}

export function resolveDocumentCitationItems(requestedItems, documentItems, reuse = true) {
  const reusedItems = [];
  const items = requestedItems.map(item => {
    const requestedUri = item.itemUri;
    const requested = exactIdentity(requestedUri);
    let used = item;
    let reason = "reuseDisabled";
    if (item.source === "document") {
      used = embeddedItem(documentItems, requestedUri, item.options);
      reason = "documentSelection";
    } else if (reuse) {
      const doi = normalizeDoi(item.itemData?.DOI);
      reason = doi ? "noDocumentMatch" : "noDoi";
      if (doi) {
        const uris = [...new Set(documentItems.filter(record => normalizeDoi(record.itemData?.DOI) === doi).map(record => record.itemUri))];
        invariant(uris.length <= 1, "AMBIGUOUS_DOCUMENT_ITEM", "Multiple exact document items share this DOI; choose source document with an exact identity.");
        if (uris.length === 1) {
          used = embeddedItem(documentItems, uris[0], item.options);
          reason = "doiMatch";
        }
      }
    }
    reusedItems.push({ requested, used: exactIdentity(used.itemUri), reason });
    return used;
  });
  requireDistinctItems(items);
  return { items, reusedItems };
}

export function auditDuplicateDocumentItems(documentItems) {
  const byDoi = new Map();
  for (const item of documentItems) {
    const doi = normalizeDoi(item.itemData?.DOI);
    if (!doi) continue;
    const group = byDoi.get(doi) ?? new Map();
    const fields = group.get(item.itemUri) ?? new Set();
    fields.add(item.fieldId);
    group.set(item.itemUri, fields);
    byDoi.set(doi, group);
  }
  return [...byDoi.values()].filter(group => group.size > 1).map((group, index) => ({ group: index + 1,
    items: [...group].map(([uri, fields]) => ({ ...exactIdentity(uri), fieldIds: [...fields] })) }));
}

export function defaultDocumentData(styleId = "http://www.zotero.org/styles/nature", zoteroVersion = "9.0.0") {
  return {
    style: {
      styleID: styleId,
      hasBibliography: true,
      bibliographyStyleHasBeenSet: false,
    },
    prefs: {
      fieldType: "Http",
      automaticJournalAbbreviations: true,
      delayCitationUpdates: false,
      noteType: 0,
    },
    sessionID: randomIdentifier(8),
    zoteroVersion,
    dataVersion: 4,
  };
}

export function existingDocumentData(document) {
  const encoded = existingDocumentDataString(document);
  if (encoded === undefined) return undefined;
  return encoded.trimStart().startsWith("{") ? JSON.parse(encoded) : encoded;
}

// Insertion must preserve the opaque serialization, including JSON whitespace,
// number spellings and unknown properties. Keep the parsed public reader above
// for callers that already expect an object for JSON document preferences.
export function existingDocumentDataString(document) {
  const names = new Set();
  collectDocumentNames(document.namedRanges, names);
  collectTabNamedRanges(document.tabs ?? [], names);
  if (!names.size) return undefined;
  const encoded = decodeNamedRanges("Z_D", [...names]);
  return validateDocumentDataString(encoded);
}

function collectDocumentNames(namedRanges, names) {
  for (const name of Object.keys(namedRanges ?? {})) {
    if (name.startsWith("Z_D")) names.add(name);
  }
}

function collectTabNamedRanges(tabs, names) {
  for (const tab of tabs) {
    collectDocumentNames(tab.documentTab?.namedRanges, names);
    collectTabNamedRanges(tab.childTabs ?? [], names);
  }
}

export function buildCitationField(items, options = {}) {
  invariant(Array.isArray(items) && items.length > 0 && items.length <= MAX_CITATION_ITEMS, "INVALID_REQUEST", "A citation needs 1–32 exact items.");
  requireDistinctItems(items);
  const usedIds = new Set();
  // Reserve document-owned IDs before assigning fallback IDs to local items.
  const citationItems = new Array(items.length);
  for (const [index, item] of items.entries()) {
    if (item.source === "document") citationItems[index] = citationItem(item, usedIds);
  }
  for (const [index, item] of items.entries()) {
    if (item.source !== "document") citationItems[index] = citationItem(item, usedIds);
  }
  const fieldId = options.fieldId ?? randomIdentifier(6);
  invariant(/^[A-Za-z0-9]{6}$/.test(fieldId), "INVALID_FIELD_ID", "fieldId must be six alphanumeric characters.");
  const citationId = options.citationId ?? randomIdentifier(10);
  const renderedText = options.renderedText ?? String(options.citationNumber ?? 1);
  invariant(typeof renderedText === "string" && renderedText.length > 0, "INVALID_RENDERING", "Rendered citation text is required.");
  validateDocsInsertText(renderedText, "INVALID_RENDERING");
  const formattedCitation = options.formattedCitation
    ?? (options.superscript === false ? escapeHtml(renderedText) : `<sup>${escapeHtml(renderedText)}</sup>`);
  const citation = {
    citationID: citationId,
    properties: {
      unsorted: false,
      formattedCitation,
      plainCitation: renderedText,
      noteIndex: 0,
    },
    citationItems,
  };
  const fieldCode = `ITEM CSL_CITATION ${JSON.stringify(citation)}`;
  const selectedDocumentData = options.documentData ?? defaultDocumentData(options.styleId, options.zoteroVersion ?? items[0].zoteroVersion);
  const documentData = validateDocumentDataString(
    typeof selectedDocumentData === "string" ? selectedDocumentData : JSON.stringify(selectedDocumentData),
  );
  return {
    fieldId,
    citationId,
    renderedText,
    formattedCitation,
    linkUrl: `https://www.zotero.org/google-docs/?${fieldId}`,
    fieldCode,
    documentData,
    fieldRangeNames: encodeNamedRanges(`Z_F${fieldId}`, fieldCode),
    documentRangeNames: encodeNamedRanges("Z_D", documentData),
  };
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
