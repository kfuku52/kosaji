import { KosajiError, invariant } from "./errors.js";
import { isUnicodeText } from "./validate.js";
import { cancelBody, readZoteroJson, withZoteroSignal, zoteroDeadline } from "./zotero-response.js";

const DEFAULT_BASE_URL = "http://127.0.0.1:23119/api";

export function localApiItemPath(library, key) {
  const libraryPath = library.type === "users" ? "users/0" : `groups/${library.id}`;
  return `/${libraryPath}/items/${key}?include=data,csljson`;
}

function validCslValue(value, depth = 0) {
  // JSON escapes can encode unpaired surrogates even in well-formed UTF-8.
  // Bound nesting before serializing the item into a field or native message.
  if (depth > 64) return false;
  if (typeof value === "string") return isUnicodeText(value);
  if (typeof value === "number") return Number.isFinite(value);
  if (!value || typeof value !== "object") return true;
  return Object.keys(value).every(key => isUnicodeText(key) && validCslValue(value[key], depth + 1));
}

export async function fetchExactItem(selection, options = {}) {
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const request = options.fetch ?? globalThis.fetch;
  const url = new URL(`${baseUrl}${localApiItemPath(selection.library, selection.itemKey)}`);
  const deadline = zoteroDeadline(options.timeoutMs ?? 10_000, options.signal);
  const { signal } = deadline;
  const timeout = () => new KosajiError("ZOTERO_TIMEOUT", "Zotero Desktop Local API timed out.");
  let value;
  let zoteroVersion;
  try {
    if (deadline.expired()) throw timeout();
    const response = await withZoteroSignal(() => request(url, {
      headers: { "Zotero-API-Version": "3" },
      redirect: "manual",
      signal,
    }), signal);
    if (deadline.expired()) {
      cancelBody(response.body);
      throw timeout();
    }
    if (!response.ok) cancelBody(response.body);
    if (response.status === 404) {
      throw new KosajiError("ITEM_NOT_FOUND", "The exact Zotero item key was not found.");
    }
    invariant(response.ok, "ZOTERO_API_ERROR", `Zotero Local API returned HTTP ${response.status}.`);
    zoteroVersion = response.headers.get("x-zotero-version");
    if (typeof zoteroVersion !== "string" || !/^[0-9]+(?:\.[0-9]+){1,3}$/.test(zoteroVersion)) {
      cancelBody(response.body);
      throw new KosajiError("INVALID_ITEM_DATA", "Zotero did not report a valid version.");
    }
    value = await readZoteroJson(response, signal, {
      code: "INVALID_ITEM_DATA",
      oversized: "Zotero returned oversized item data.",
      invalidJson: "Zotero returned invalid JSON.",
    });
    if (deadline.expired()) throw timeout();
  } catch (error) {
    if (options.signal?.aborted) throw new KosajiError("CANCELLED", "The local request was cancelled.");
    const expired = deadline.expired();
    deadline.abort();
    if (expired) throw timeout();
    if (error instanceof KosajiError) throw error;
    throw new KosajiError("ZOTERO_UNAVAILABLE", "Zotero Desktop Local API is unavailable.");
  } finally {
    deadline.clear();
  }
  invariant(value && typeof value === "object" && !Array.isArray(value) && value.error == null
    && (value.data === undefined || (value.data && typeof value.data === "object" && !Array.isArray(value.data))),
    "INVALID_ITEM_DATA", "Zotero returned invalid item data.");
  invariant(value.key === selection.itemKey && (value.data?.key === undefined || value.data.key === selection.itemKey),
    "AMBIGUOUS_ITEM", "Exact-key lookup returned a different item.");
  for (const deleted of [value.deleted, value.data?.deleted]) {
    invariant(deleted !== 1 && deleted !== true, "ITEM_NOT_FOUND", "Restore the item in Zotero before citing it.");
    invariant(deleted === undefined || deleted === 0 || deleted === false,
      "INVALID_ITEM_DATA", "Zotero returned an invalid deletion flag.");
  }
  const { id, type } = value.library ?? {};
  const expectedType = selection.library.type === "users" ? "user" : "group";
  invariant(
    (typeof id === "string" || Number.isSafeInteger(id)) && String(id) === selection.library.id
      && (type === undefined || type === expectedType),
    "LIBRARY_MISMATCH",
    "The exact Zotero library identity does not match the local item.",
  );
  let cslItems;
  try {
    cslItems = typeof value.csljson === "string" ? JSON.parse(value.csljson) : value.csljson;
  } catch {
    throw new KosajiError("INVALID_ITEM_DATA", "Zotero returned invalid CSL-JSON.");
  }
  invariant(Array.isArray(cslItems) && cslItems.length === 1, "AMBIGUOUS_ITEM", "Exact-key lookup must return exactly one CSL item.");
  const itemData = cslItems[0];
  invariant(itemData && typeof itemData === "object" && !Array.isArray(itemData) && validCslValue(itemData),
    "INVALID_ITEM_DATA", "Zotero returned invalid CSL-JSON.");
  invariant(
    (typeof itemData.id === "string" && itemData.id.trim().length > 0) || (Number.isSafeInteger(itemData.id) && itemData.id > 0),
    "INVALID_ITEM_DATA",
    "Zotero returned an invalid CSL item ID.",
  );
  return {
    itemKey: selection.itemKey,
    itemUri: `${selection.library.uri}/items/${selection.itemKey}`,
    zoteroVersion,
    itemData,
    options: selection.options,
  };
}
