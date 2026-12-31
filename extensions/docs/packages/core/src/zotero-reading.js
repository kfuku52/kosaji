import { exactObject, isUnicodeText, itemKey, libraryUri, matchExactItemUri } from "./validate.js";
import { KosajiError, invariant } from "./errors.js";
import { cancelBody, readZoteroJson, withZoteroSignal, zoteroDeadline } from "./zotero-response.js";
import { normalizeDoi } from "./citation-field.js";
import { mapReferenceReads } from "./reference-review.js";

const base = "http://127.0.0.1:23119/api/";
const invalid = () => new KosajiError("INVALID_ITEM_DATA", "Zotero returned an invalid library record.");
const clean = (text, n = 512) => typeof text === "string" ? text.slice(0, n).toWellFormed().trim() : "";
const path = library => library.type === "groups" ? "groups/" + library.id : "users/0";

function noteText(value) {
  return clean(value, 12000).replace(/<[^<>]{0,2048}>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, code) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " })[code])
    .replace(/\s+/g, " ").trim().slice(0, 1800).toWellFormed();
}

async function read(pathname, options) {
  const deadline = zoteroDeadline(options.timeoutMs ?? 8000, options.signal);
  const signal = deadline.signal;
  try {
    const response = await withZoteroSignal(() => (options.fetch ?? fetch)(base + pathname, {
      signal, headers: { "Zotero-API-Version": "3" }, redirect: "manual", cache: "no-store",
    }), signal);
    if (!response.ok || !/^\d+(?:\.\d+){1,3}$/.test(response.headers.get("x-zotero-version"))) {
      cancelBody(response.body);
      if (response.status === 404) throw new KosajiError("ITEM_NOT_FOUND", "The cited item was not found in Zotero.");
      throw new KosajiError("ZOTERO_API_ERROR", "Check Zotero Desktop and its local API setting.");
    }
    const result = await readZoteroJson(response, signal, {
      code: "INVALID_ITEM_DATA", oversized: "Zotero data exceeds the size limit.", invalidJson: "Invalid Zotero response.",
    });
    if (deadline.expired()) throw invalid();
    return result;
  } catch (error) {
    const expired = deadline.expired();
    deadline.abort();
    if (options.signal?.aborted) throw new KosajiError("CANCELLED", "The local read was cancelled.");
    if (expired) throw new KosajiError("ZOTERO_TIMEOUT", "Zotero Desktop timed out.");
    if (error instanceof KosajiError) throw error;
    throw new KosajiError("ZOTERO_UNAVAILABLE", "Zotero Desktop is unavailable.");
  } finally { deadline.clear(); }
}

function checkRecord(record, library, parent) {
  const data = record?.data, identity = record?.library;
  if (!data || !identity || record.deleted || data.deleted || record.error || data.key !== record.key ||
      (parent && data.parentItem !== parent)) throw invalid();
  const key = itemKey(record.key);
  const id = String(identity.id);
  invariant(identity.type === (library.type === "groups" ? "group" : "user") &&
      (library.id === "0" || id === library.id) && /^[1-9]\d{0,19}$/.test(id),
    "LIBRARY_MISMATCH", "The Zotero library does not match this citation.");
  return { data, key, uri: "http://zotero.org/" + library.type + "/" + id + "/items/" + key };
}

async function children(library, key, options) {
  const response = await read(path(library) + "/items/" + key + "/children?limit=100", options);
  if (!Array.isArray(response) || response.length > 100) throw invalid();
  return response.map(r => checkRecord(r, library, key));
}

export async function searchLibrary(params, options = {}) {
  exactObject(params, ["query", "libraryUri"]);
  invariant(isUnicodeText(params.query) && params.query.trim().length >= 2 && params.query.length <= 160,
    "INVALID_REQUEST", "Enter 2–160 characters to search Zotero.");
  const library = params.libraryUri === undefined ? { type: "users", id: "0" } : libraryUri(params.libraryUri);
  const query = new URLSearchParams({ q: params.query.trim(), qmode: "titleCreatorYear", limit: "25" });
  const response = await read(path(library) + "/items/top?" + query, options);
  if (!Array.isArray(response) || response.length > 25) throw invalid();
  return { items: response.map(row => checkRecord(row, library))
    .filter(({ data }) => !["attachment", "note", "annotation"].includes(data.itemType))
    .map(({ data, uri }) => ({ uri, title: clean(data.title),
      author: clean(data.creators?.[0]?.lastName ?? data.creators?.[0]?.name, 128),
      date: clean(data.date, 48), doi: normalizeDoi(clean(data.DOI)) ?? "" })) };
}

export async function readCitedItem(itemUri, options = {}) {
  const match = matchExactItemUri(itemUri);
  invariant(match && itemUri.length <= 256, "INVALID_REQUEST", "An exact Zotero URI is required.");
  const library = libraryUri(match[1]), key = itemKey(match[2]);
  const record = checkRecord(await read(path(library) + "/items/" + key, options), library);
  if (record.uri !== itemUri) throw invalid();
  const abstract = clean(record.data.abstractNote, 12000);
  // Agent requests for an abstract never fetch child items, notes or highlights.
  if (options.abstractOnly) return { abstract };
  const notes = [], pdfs = [], highlights = [];
  const rows = await children(library, key, options);
  let truncated = rows.length === 100;
  for (const child of rows) {
    const { data } = child;
    if (data.itemType === "note" && data.note) {
      if (notes.length < 12) notes.push(noteText(data.note));
      else truncated = true;
    } else if (data.itemType === "attachment" && data.contentType === "application/pdf") {
      if (pdfs.length >= 4) { truncated = true; continue; }
      pdfs.push({ key: child.key, title: clean(data.title, 128) });
    }
  }
  const pages = await mapReferenceReads(pdfs, pdf => children(library, pdf.key, options));
  for (const [i, annotations] of pages.entries()) {
    if (annotations.length === 100) truncated = true;
    for (const { data: note, key: annotation } of annotations) {
      if (note.itemType !== "annotation" || (!note.annotationText && !note.annotationComment)) continue;
      if (highlights.length >= 36) { truncated = true; break; }
      highlights.push({ key: pdfs[i].key, annotation, page: clean(note.annotationPageLabel, 32),
        text: clean(note.annotationText, 1000), comment: clean(note.annotationComment, 600) });
    }
  }
  return { itemUri, abstract, notes, pdfs, highlights, truncated };
}

export async function supplyAbstracts(result, context, lookup = readCitedItem) {
  const missing = new Set(result.rows.filter(row => !row.abstract).map(row => row.itemUri));
  const byUri = new Map(await mapReferenceReads([...missing], async uri => {
    const timeoutMs = Math.min(2500, context.remaining());
    let value;
    try {
      value = (await lookup(uri, { abstractOnly: true, signal: context.signal, timeoutMs })).abstract;
    } catch { /* A missing group library must not suppress other citations. */ }
    context.remaining();
    return [uri, clean(value, 6000)];
  }));
  for (const row of result.rows) {
    if (row.abstract) continue;
    row.abstract = byUri.get(row.itemUri);
    row.abstractSource = row.abstract ? "zotero" : "unavailable";
  }
  return result;
}
