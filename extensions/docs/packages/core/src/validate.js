import { invariant } from "./errors.js";

const ITEM_KEY = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/;
export const MAX_CITATION_ITEMS = 32;
const LIBRARY_URI = /^http:\/\/zotero\.org\/(users|groups)\/([1-9][0-9]*)$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{16,128}$/;
const TAB_ID = /^[A-Za-z0-9._-]{1,128}$/;
const DOCUMENT_ID = /^[A-Za-z0-9_-]{10,256}$/;
const STYLE_ID = /^https?:\/\/www\.zotero\.org\/styles\/([A-Za-z0-9._-]+)$/;

/** @param {unknown} value @returns {value is string} */
export function isUnicodeText(value) {
  // Unicode mode treats valid UTF-16 pairs as one code point.
  return typeof value === "string" && !/[\ud800-\udfff]/u.test(value);
}

// JSON escapes can encode unpaired surrogates even in well-formed UTF-8.
// Bound nesting before comparing or serializing citation metadata.
/** @param {unknown} value @returns {boolean} */
export function validCslValue(value, depth = 0) {
  if (depth > 64) return false;
  if (typeof value === "string") return isUnicodeText(value);
  if (typeof value === "number") return Number.isFinite(value);
  if (value === null || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every(entry => validCslValue(entry, depth + 1));
  return typeof value === "object" && Object.entries(value).every(([key, entry]) =>
    isUnicodeText(key) && validCslValue(entry, depth + 1));
}

/** @param {string} text @param {string} code */
export function validateDocsInsertText(text, code) {
  invariant(isUnicodeText(text), code, "Text contains an incomplete Unicode character.");
  invariant(!/[\u0000-\u0008\u000c-\u001f\ue000-\uf8ff]/.test(text), code,
    "Text contains characters that Google Docs would remove.");
  return text;
}

/** @param {unknown} value @param {string[]} allowed @param {string} [label] @returns {Record<string, unknown>} */
export function exactObject(value, allowed, label = "object") {
  invariant(
    value !== null && typeof value === "object" && !Array.isArray(value),
    "INVALID_REQUEST",
    `${label} must be an object.`,
  );
  const extras = Object.keys(value).filter((key) => !allowed.includes(key));
  invariant(
    extras.length === 0,
    "UNEXPECTED_PROPERTY",
    `${label} contains unexpected properties.`,
    { properties: extras },
  );
  return /** @type {Record<string, unknown>} */ (value);
}

export function nonEmptyString(value, label, maximum = 4096) {
  invariant(typeof value === "string", "INVALID_REQUEST", `${label} must be a string.`);
  invariant(value.length > 0 && value.length <= maximum, "INVALID_REQUEST", `${label} has an invalid length.`);
  return value;
}

export function optionalString(value, label, maximum = 1024) {
  if (value === undefined) return undefined;
  invariant(isUnicodeText(value) && value.length <= maximum, "INVALID_REQUEST", `${label} is invalid.`);
  return value;
}

export function itemKey(value) {
  invariant(typeof value === "string" && ITEM_KEY.test(value), "INVALID_ITEM_KEY", "A valid exact Zotero item key is required.");
  return value;
}

export function matchExactItemUri(value) {
  return typeof value === "string"
    ? /^(http:\/\/zotero\.org\/(?:users|groups)\/[1-9][0-9]*)\/items\/([23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8})$/.exec(value)
    : null;
}

export function libraryUri(value) {
  invariant(typeof value === "string", "INVALID_LIBRARY_URI", "An exact Zotero library URI is required.");
  const match = value.match(LIBRARY_URI);
  invariant(match, "INVALID_LIBRARY_URI", "The Zotero library URI must identify one user or group library.");
  return { uri: value, type: match[1], id: match[2] };
}

export function idempotencyKey(value) {
  invariant(
    typeof value === "string" && IDEMPOTENCY_KEY.test(value),
    "INVALID_IDEMPOTENCY_KEY",
    "A 16–128 character idempotency key is required.",
  );
  return value;
}

export function documentId(value) {
  invariant(
    typeof value === "string" && DOCUMENT_ID.test(value),
    "INVALID_DOCUMENT_ID",
    "documentId is invalid.",
  );
  return value;
}

export function documentTabId(value) {
  invariant(
    typeof value === "string" && TAB_ID.test(value),
    "INVALID_DOCUMENT_TAB_ID",
    "documentTabId is invalid.",
  );
  return value;
}

export function anchorText(value) {
  invariant(
    isUnicodeText(value)
      && value.length > 0 && value.length <= 1024
      && value.trim().length > 0
      && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(value),
    "INVALID_ANCHOR_TEXT",
    "anchorText must be 1–1024 characters of exact text within one paragraph.",
  );
  return value;
}

export function citationStyleId(value) {
  const match = typeof value === "string" && value.length <= 256 ? value.match(STYLE_ID) : undefined;
  invariant(match && match[1] !== "." && match[1] !== "..", "INVALID_STYLE_ID", "styleId is invalid.");
  return `http://www.zotero.org/styles/${match[1]}`;
}

/** @param {unknown} [input] */
export function citationOptions(input = {}) {
  const value = exactObject(input, ["locator", "label", "prefix", "suffix", "suppressAuthor"], "citation options");
  const result = {
    locator: optionalString(value.locator, "locator", 128),
    label: optionalString(value.label, "label", 64),
    prefix: optionalString(value.prefix, "prefix", 256),
    suffix: optionalString(value.suffix, "suffix", 256),
  };
  if (value.suppressAuthor !== undefined) {
    invariant(typeof value.suppressAuthor === "boolean", "INVALID_REQUEST", "suppressAuthor must be boolean.");
    result.suppressAuthor = value.suppressAuthor;
  }
  return Object.fromEntries(Object.entries(result).filter(([, entry]) => entry !== undefined));
}

export function citationSelection(value) {
  exactObject(value, ["libraryUri", "itemKey", "options", "source"], "citation selection");
  invariant(value.source === undefined || value.source === "document", "INVALID_REQUEST", "source must be document when provided.");
  return {
    library: libraryUri(value.libraryUri),
    itemKey: itemKey(value.itemKey),
    options: citationOptions(value.options),
    ...(value.source === "document" ? { source: "document" } : {}),
  };
}

export function reuseDocumentItems(value) {
  invariant(value === undefined || typeof value === "boolean", "INVALID_REQUEST", "reuseDocumentItems must be boolean.");
  return value ?? true;
}
