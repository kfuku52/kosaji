import { KosajiError, invariant } from "./errors.js";

const DEFAULT_BASE_URL = "http://127.0.0.1:23119/api";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function localApiItemPath(library, key) {
  const libraryPath = library.type === "users" ? "users/0" : `groups/${library.id}`;
  return `/${libraryPath}/items/${key}?include=data,csljson`;
}

export async function fetchExactItem(selection, options = {}) {
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const request = options.fetch ?? globalThis.fetch;
  const url = new URL(`${baseUrl}${localApiItemPath(selection.library, selection.itemKey)}`);
  const timeoutController = new AbortController();
  // AbortSignal.timeout() does not keep Node's event loop alive, so an otherwise
  // idle request can exit before its timeout fires. A referenced timer makes the
  // bound reliable in the companion app, tests, and command-line callers.
  const timeoutId = setTimeout(() => timeoutController.abort(), options.timeoutMs ?? 10_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutController.signal])
    : timeoutController.signal;
  let response;
  try {
    response = await request(url, {
      headers: { "Zotero-API-Version": "3" },
      signal,
    });
  } catch (error) {
    if (timeoutController.signal.aborted && !options.signal?.aborted) {
      throw new KosajiError("ZOTERO_TIMEOUT", "Zotero Desktop Local API timed out.");
    }
    throw new KosajiError("ZOTERO_UNAVAILABLE", "Zotero Desktop Local API is unavailable.");
  } finally {
    clearTimeout(timeoutId);
  }
  if (response.status === 404) {
    throw new KosajiError("ITEM_NOT_FOUND", "The exact Zotero item key was not found.");
  }
  invariant(response.ok, "ZOTERO_API_ERROR", `Zotero Local API returned HTTP ${response.status}.`);
  const zoteroVersion = response.headers.get("x-zotero-version");
  invariant(
    typeof zoteroVersion === "string" && /^[0-9]+(?:\.[0-9]+){1,3}$/.test(zoteroVersion),
    "INVALID_ITEM_DATA",
    "Zotero did not report a valid version.",
  );
  const value = await readBoundedJson(response);
  invariant(value && typeof value === "object" && !Array.isArray(value), "INVALID_ITEM_DATA", "Zotero returned invalid item data.");
  invariant(value.key === selection.itemKey, "AMBIGUOUS_ITEM", "Exact-key lookup returned a different item.");
  invariant(
    String(value.library?.id) === selection.library.id,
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
  invariant(itemData && typeof itemData === "object", "INVALID_ITEM_DATA", "Zotero returned invalid CSL-JSON.");
  invariant(
    (typeof itemData.id === "string" && itemData.id.length > 0) || (Number.isSafeInteger(itemData.id) && itemData.id > 0),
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

async function readBoundedJson(response) {
  const declaredLength = Number(response.headers.get("content-length"));
  invariant(
    !Number.isFinite(declaredLength) || declaredLength <= MAX_RESPONSE_BYTES,
    "INVALID_ITEM_DATA",
    "Zotero returned oversized item data.",
  );
  let text = "";
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new KosajiError("INVALID_ITEM_DATA", "Zotero returned oversized item data.");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } else {
    text = await response.text();
    invariant(
      new TextEncoder().encode(text).byteLength <= MAX_RESPONSE_BYTES,
      "INVALID_ITEM_DATA",
      "Zotero returned oversized item data.",
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new KosajiError("INVALID_ITEM_DATA", "Zotero returned invalid JSON.");
  }
}
