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

function read(pathname, options) {
  if (options.readQueue) return options.readQueue.enqueue(() => readRecord(pathname, options), options.signal);
  return readRecord(pathname, options);
}

async function readRecord(pathname, options) {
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
  const query = new URLSearchParams({ q: params.query.trim(), qmode: options.evidence ? "everything" : "titleCreatorYear", limit: "25" });
  const response = await read(path(library) + "/items/top?" + query, options);
  if (!Array.isArray(response) || response.length > 25) throw invalid();
  return { items: response.map(row => checkRecord(row, library))
    .filter(({ data }) => !["attachment", "note", "annotation"].includes(data.itemType))
    .map(({ data, uri }) => ({ uri, title: clean(data.title),
      ...(options.evidence ? { abstract: clean(data.abstractNote, 1200) } : {}),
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
  const pages = options.skipAnnotations ? [] : await mapReferenceReads(pdfs, pdf => children(library, pdf.key, options));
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

// Rank windows of Zotero's local text index. A form feed is a PDF page
// boundary only when the number of pages agrees with the index metadata.
function passages(record, query) {
  if (typeof record?.content !== "string") throw invalid();
  const pages = record.content.trim().split("\f");
  const numbered = pages.length === record.indexedPages && pages.length > 1;
  const terms = new Set((query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 100));
  const best = [];
  for (const [index, page] of pages.entries()) {
    const body = page.replace(/\s+/gu, " ").trim();
    for (let i = 0; i < body.length; i += 1000) {
      const text = body.slice(i, i + 1100).toWellFormed();
      const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
      let score = 0;
      for (const word of terms) if (words.has(word)) score++;
      if (best.length === 3 && best[2].score >= score) continue;
      best.push({ text, page: numbered ? String(index + 1) : "", score });
      best.sort((a, b) => b.score - a.score);
      if (best.length > 3) best.pop();
    }
  }
  return best.map(({ text, page }) => ({ text, page }));
}

// This private panel action is separate from citationEvidence, whose MCP
// contract excludes annotations, notes and full text.
export async function readAIEvidence(params, options = {}) {
  exactObject(params, ["itemUri", "query", "pdf", "annotations", "abstract"]);
  const { itemUri, query, pdf, annotations, abstract } = params;
  invariant(isUnicodeText(query) && query.length <= 3000 &&
    [pdf, annotations, abstract].every(flag => typeof flag === "boolean") && (pdf || annotations || abstract),
  "INVALID_REQUEST", "Choose an evidence source.");
  const item = await readCitedItem(itemUri, { ...options, abstractOnly: !pdf && !annotations, skipAnnotations: !annotations });
  const sources = [];
  let incomplete = Boolean(item.truncated);
  if (abstract && item.abstract) sources.push({ kind: "abstract", text: item.abstract });
  if (pdf) {
    const library = libraryUri(matchExactItemUri(itemUri)[1]);
    const texts = await mapReferenceReads(item.pdfs, async ({ key }) => {
      try {
        const indexed = await read(path(library) + "/items/" + key + "/fulltext", options);
        const excerpts = passages(indexed, query);
        if (!excerpts.length || indexed.indexedPages < indexed.totalPages) incomplete = true;
        return excerpts.map(row => ({ ...row, kind: "fulltext", key }));
      } catch (error) {
        if (options.signal?.aborted) throw error;
        incomplete = true;
        return [];
      }
    });
    if (!item.pdfs.length) incomplete = true;
    sources.push(...texts.flat());
  }
  if (annotations) {
    for (const h of item.highlights) {
      const { text, comment, ...link } = h;
      if (text) sources.push({ ...link, kind: "highlight", text });
      if (comment) sources.push({ ...link, kind: "note", text: comment });
    }
    for (const text of item.notes) if (text) sources.push({ kind: "note", text });
  }
  return { itemUri, sources, incomplete };
}
