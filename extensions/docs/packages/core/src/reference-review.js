import { documentId, documentTabId, exactObject, isUnicodeText, matchExactItemUri } from "./validate.js";
import { invariant } from "./errors.js";

export const reviewMethods = ["findReferences", "checkReferences", "citationEvidence"];
export const issueCodes = [
  "uncited", "missingCaption", "duplicateCaption", "outOfOrder", "targetMismatch", "invalidRange",
  "plainReference", "style", "brokenField", "orphanLink", "plainCitation", "unsupportedField", "duplicateDoi", "metadata",
];
const field = value => typeof value === "string" && /^[A-Za-z0-9]{6}$/.test(value);
const string = (value, max) => isUnicodeText(value) && value.length <= max;
const count = value => Number.isSafeInteger(value) && value >= 0;
const uri = value => string(value, 256) && Boolean(matchExactItemUri(value));
const filters = {
  findReferences: ["query", "includeCaptions"],
  checkReferences: ["issue"],
  citationEvidence: ["fieldId", "sameParagraphAs", "itemUri", "includeAbstracts"],
};

export function selectedDocuments(ids) {
  invariant(Array.isArray(ids) && ids.length > 0 && ids.length <= 32 && new Set(ids).size === ids.length,
    "INVALID_REQUEST", "Select 1–32 distinct documents in reading order.");
  return ids.map(documentId);
}

// Independent reads only. Bound simultaneous responses, keep reading order,
// and let in-flight reads finish before reporting a failed project load.
export async function mapReferenceReads(values, read) {
  const results = new Array(values.length);
  let next = 0, failed = false, error;
  async function worker() {
    while (!failed && next < values.length) {
      const index = next++;
      try {
        results[index] = await read(values[index]);
      } catch (reason) {
        if (!failed) error = reason;
        failed = true;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, values.length) }, worker));
  if (failed) throw error;
  return results;
}

export function reviewRequest(method, params) {
  const require = ok => invariant(ok, "INVALID_REQUEST", "Invalid reference review request.");
  require(reviewMethods.includes(method));
  exactObject(params, ["documentIds", "offset", "limit", "includeContext", "section", ...filters[method]]);
  selectedDocuments(params.documentIds);
  for (const key of ["includeContext", "includeCaptions", "includeAbstracts"]) {
    require(params[key] === undefined || typeof params[key] === "boolean");
  }
  if (method === "findReferences") require(string(params.query, 128) && params.query.trim());
  if (params.section !== undefined) require(string(params.section, 128) && params.section.trim());
  if (params.fieldId !== undefined) require(field(params.fieldId) && params.documentIds.length === 1);
  if (params.sameParagraphAs !== undefined) {
    require(field(params.sameParagraphAs) && params.documentIds.length === 1 && params.fieldId === undefined);
  }
  if (params.itemUri !== undefined) require(uri(params.itemUri));
  if (params.issue !== undefined) require(issueCodes.includes(params.issue));
  const max = method === "citationEvidence" ? 10 : 50;
  const { offset = 0, limit = max } = params;
  require(count(offset) && count(limit) && limit > 0 && limit <= max);
  return { ...params, offset, limit };
}

// Do not forward raw extension replies through the companion. The text-bearing
// fields are opt-in, and no command receives the complete document index.
export function reviewPage(method, options, result) {
  const check = ok => invariant(ok, "INVALID_EXTENSION_RESULT", "Invalid reference review response.");
  exactObject(result, ["total", "rows", "nextOffset"]);
  const { total, rows, nextOffset } = result;
  check(count(total) && Array.isArray(rows) && rows.length === Math.min(options.limit, Math.max(0, total - options.offset)));
  const end = options.offset + rows.length;
  check(nextOffset === (end < total ? end : undefined));
  const evidence = method === "citationEvidence";
  const allowed = ["documentId", "tabId", "paragraph", "from", "to", "fieldId",
    ...(options.includeContext ? ["context", "section"] : []),
    ...(evidence ? ["itemUri", "title", "doi", "label", ...(options.includeAbstracts ? ["abstract", "abstractSource"] : [])]
      : method === "findReferences" ? ["reference", "caption", "linked"]
        : ["reference", "issue", "itemUri", "other", "missing"])];
  for (const row of rows) {
    exactObject(row, allowed);
    check(options.documentIds.includes(row.documentId));
    if (row.paragraph !== undefined) {
      documentTabId(row.tabId);
      check(count(row.paragraph) && row.paragraph >= 1 && count(row.from) && count(row.to) && row.to >= row.from);
    } else check(method === "checkReferences" && field(row.fieldId) && row.tabId === undefined &&
      row.from === undefined && row.to === undefined && row.context === undefined);
    if (row.fieldId !== undefined) check(field(row.fieldId));
    if (row.itemUri !== undefined) check(uri(row.itemUri));
    if (row.context !== undefined || row.section !== undefined) {
      check(string(row.context, 1200) && string(row.section, 128));
      if (options.section) check(row.section.toLowerCase() === options.section.trim().toLowerCase());
    }
    if (row.reference !== undefined) check(string(row.reference, 48) &&
      /^(?:Supplementary )?(?:Fig\.|Table) [1-9]\d{0,4}$/.test(row.reference));
    if (method === "checkReferences") {
      check(issueCodes.includes(row.issue) && (!options.issue || options.issue === row.issue));
      if (row.other !== undefined) check(uri(row.other));
      if (row.missing !== undefined) check(Array.isArray(row.missing) && row.missing.length <= 5 &&
        row.missing.every(key => ["title", "author", "year", "volume", "pages"].includes(key)));
    } else if (evidence) {
      check(field(row.fieldId) && uri(row.itemUri) && string(row.title, 512) && string(row.label, 550) && string(row.doi, 512));
      check((!options.itemUri || options.itemUri === row.itemUri) && (!options.fieldId || options.fieldId === row.fieldId));
      if (row.abstract !== undefined || row.abstractSource !== undefined) {
        check(row.abstractSource === "document" && string(row.abstract, 6000));
      }
    } else {
      check(typeof row.reference === "string" && typeof row.caption === "boolean" &&
        (options.includeCaptions || !row.caption) && typeof row.linked === "boolean");
    }
  }
  return result;
}
