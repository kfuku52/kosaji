import { decodeNamedRanges, documentDataShape, encodeNamedRanges, existingDocumentDataString, randomIdentifier, validateDocumentDataString } from "./citation-field.js";
import { invariant } from "./errors.js";
import { buildClearTextLinkRequest } from "./docs-request.js";
import { MAX_CITATION_ITEMS, citationOptions, matchExactItemUri, validateDocsInsertText } from "./validate.js";

export { validateDocumentDataString } from "./citation-field.js";

// Only the prefix identifies a chunk. The remaining payload is opaque.
const FIELD_NAME = /^Z_F([A-Za-z0-9]{6})[0-9]{3}/;
const DOCUMENT_NAME = /^Z_D/;
const ITEM_CODE_PREFIX = "ITEM CSL_CITATION ";
const MAX_FIELD_CODE = 1024 * 1024;
const VOID_TAGS = new Set(["area", "base", "col", "embed", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const TEXT_RUN_CACHE = new WeakMap();

// Internal readers can retain the already validated CSL for the lifetime of
// this read. Keep the default field shape and public summaries unchanged.
export function listActiveFields(document, { includeCitation = false } = {}) {
  const entries = collectNamedRanges(document, FIELD_NAME, "INVALID_FIELD_RANGE");
  const tabOrder = documentTabOrder(document);
  const grouped = new Map();
  for (const entry of entries) {
    const match = entry.name.match(FIELD_NAME);
    if (!match) continue;
    const [, fieldId] = match;
    const group = grouped.get(fieldId);
    if (group) group.push(entry);
    else grouped.set(fieldId, [entry]);
  }
  return [...grouped]
    .map(([fieldId, group]) => decodeField(fieldId, group, includeCitation))
    .sort((left, right) => compareRanges(left.range, right.range, tabOrder));
}

export function documentDataRecord(document) {
  const entries = collectNamedRanges(document, DOCUMENT_NAME, "INVALID_DOCUMENT_DATA");
  if (entries.length === 0) return undefined;
  const names = [...new Set(entries.map((entry) => entry.name))];
  const value = decodeNamedRanges("Z_D", names);
  try {
    validateDocumentDataString(value);
    return {
      value,
      entries,
    };
  } catch (error) {
    invariant(false, "INVALID_DOCUMENT_DATA", `Citation document data is invalid (stored ${documentDataShape(value)}).`);
  }
}

// Internal read model only. Never include this CSL data in a public summary.
export function documentCitationItems(document) {
  return citationItemsFromFields(listActiveFields(document, { includeCitation: true }));
}

export function citationItemsFromFields(fields) {
  return fields
    .filter(field => ["citation", "unmanagedCitation"].includes(field.kind))
    .flatMap(field => field.citation.citationItems.flatMap(item => {
      const uris = [...new Set((Array.isArray(item?.uris) ? item.uris : []).filter(matchExactItemUri))];
      return uris.map(itemUri => ({ fieldId: field.fieldId, itemUri, processorId: item.id,
        itemData: item.itemData, uris: [...item.uris] }));
    }));
}

export function safeFieldSummary(field) {
  return {
    fieldId: field.fieldId,
    kind: field.kind,
    documentTabId: field.range.tabId,
    noteIndex: 0,
    itemKeys: field.items.map((item) => item.itemKey),
    selections: field.items.map((item) => ({
      libraryUri: item.libraryUri,
      itemKey: item.itemKey,
      ...(Object.keys(item.options).length > 0 ? { options: item.options } : {}),
    })),
  };
}

export function buildSetFieldCodeRequests(field, code) {
  invariant(typeof code === "string" && code.length <= MAX_FIELD_CODE, "INVALID_FIELD_CODE", "Field code is invalid.");
  return [
    ...deleteNamedRangeRequests(field.entries),
    ...encodeNamedRanges(`Z_F${field.fieldId}`, code).map((name) => ({
      createNamedRange: { name, range: field.range },
    })),
  ];
}

export function buildSetDocumentDataRequests(document, data, fallbackRange) {
  validateDocumentDataString(data);
  const current = documentDataRecord(document);
  const range = current?.entries[0]?.ranges[0] ?? fallbackRange;
  invariant(range, "NO_ACTIVE_FIELD", "Document preferences require an active citation field.");
  return [
    ...deleteNamedRangeRequests(current?.entries ?? []),
    ...encodeNamedRanges("Z_D", data).map((name) => ({
      createNamedRange: { name, range },
    })),
  ];
}

// Replacing a field can remove the range carrying document preferences. Delete
// the old carriers before replacing text, then recreate the same opaque data on
// the replacement's final range, all in the caller's one revision-guarded batch.
export function buildRetargetDocumentDataRequests(document, newRange, options = {}) {
  const range = normalizedRange(newRange);
  const current = retargetDocumentDataRecord(document);
  // Only an explicit native setDocumentData command supplies a replacement
  // string. The default keeps the original opaque preferences unchanged.
  const value = options.documentData === undefined ? current?.value : validateDocumentDataString(options.documentData);
  if (value === undefined) return { beforeRequests: [], afterRequests: [] };
  return {
    beforeRequests: deleteNamedRangeRequests(current?.entries ?? []),
    afterRequests: encodeNamedRanges("Z_D", value).map(name => ({
      createNamedRange: { name, range: { ...range } },
    })),
  };
}

export function sameRangeContainer(left, right) {
  return (left.tabId ?? "") === (right.tabId ?? "") && (left.segmentId ?? "") === (right.segmentId ?? "");
}

export function rangesOverlap(left, right) {
  return sameRangeContainer(left, right)
    && left.startIndex < right.endIndex && right.startIndex < left.endIndex;
}

// Allow inspection of overlapping fields, but never delete or replace their
// shared text. The selected field comes from this same document snapshot.
export function requireIsolatedFieldRange(fields, target) {
  invariant(!fields.some(field => field !== target && rangesOverlap(field.range, target.range)),
    "INVALID_FIELD_RANGE", "The selected text overlaps another active Zotero field.");
}

// For a bulk edit each selected field must be isolated from *all* fields.
// Keep the furthest end, including enclosing ranges, in each tab and segment.
export function requireIsolatedFieldRanges(fields, selected) {
  if (selected.length === 1) return requireIsolatedFieldRange(fields, selected[0]);
  const targets = new Set(selected), ends = new Map();
  for (const field of fields.toSorted((a, b) => a.range.startIndex - b.range.startIndex)) {
    const { tabId = "", segmentId = "", startIndex, endIndex } = field.range;
    const key = JSON.stringify([tabId, segmentId]);
    const prior = ends.get(key) ?? { any: 0, target: 0 };
    const editing = targets.has(field);
    invariant(startIndex >= (editing ? prior.any : prior.target),
      "INVALID_FIELD_RANGE", "The selected text overlaps another active Zotero field.");
    prior.any = Math.max(prior.any, endIndex);
    if (editing) prior.target = endIndex;
    ends.set(key, prior);
  }
}

// Ordinary text writes need to move preferences only when their deletion can
// affect a carrier in the same document tab and segment.
export function buildPreserveDocumentDataRequests(document, deletedRange, newRange) {
  const deleted = normalizedRange(deletedRange);
  const current = retargetDocumentDataRecord(document);
  const affected = current?.entries.some(entry => entry.ranges.some(range => rangesOverlap(range, deleted)));
  return affected ? buildRetargetDocumentDataRequests(document, newRange) : { beforeRequests: [], afterRequests: [] };
}

function retargetDocumentDataRecord(document) {
  const value = existingDocumentDataString(document);
  const current = documentDataRecord(document);
  if (value === undefined && current === undefined) {
    return undefined;
  }
  invariant(
    current && current.value === value,
    "INVALID_DOCUMENT_DATA",
    "Existing document preferences cannot be safely retargeted.",
  );
  return current;
}

export function buildReplaceFieldTextRequests(field, html, options = {}) {
  const richText = parseSafeHtml(html);
  invariant(richText.text.length > 0, "INVALID_FIELD_TEXT", "Zotero returned empty field text.");
  const start = field.range.startIndex;
  const range = { ...field.range, endIndex: start + richText.text.length };
  const requests = [
    ...deleteNamedRangeRequests(field.entries),
    { deleteContentRange: { range: field.range } },
    {
      insertText: {
        location: locationFromRange(field.range),
        text: richText.text,
      },
    },
    buildClearTextLinkRequest(range, options.textStyle),
    {
      updateTextStyle: {
        range,
        textStyle: {
          link: { url: field.linkUrl },
          // Keep active-field text black when Docs reapplies link styling.
          foregroundColor: { color: { rgbColor: { red: 0, green: 0, blue: 0 } } },
        },
        fields: "link,foregroundColor",
      },
    },
  ];
  appendRichTextStyles(requests, range, richText.runs);
  for (const name of encodeNamedRanges(`Z_F${field.fieldId}`, field.code)) {
    requests.push({ createNamedRange: { name, range } });
  }
  return { requests, range, text: richText.text };
}

export function buildInsertRichTextRequests(anchor, html, options = {}) {
  const richText = parseSafeHtml(html);
  invariant(richText.text.length > 0, "INVALID_FIELD_TEXT", "Zotero returned empty inserted text.");
  const start = anchor.startIndex;
  const range = { ...anchor, endIndex: start + richText.text.length };
  const requests = [
    { deleteContentRange: { range: anchor } },
    {
      insertText: {
        location: locationFromRange(anchor),
        text: richText.text,
      },
    },
    buildClearTextLinkRequest(range, options.textStyle),
  ];
  appendRichTextStyles(requests, range, richText.runs, { allowPlaceholderLinks: true });
  return { requests, range, text: richText.text };
}

function appendRichTextStyles(requests, range, runs, { allowPlaceholderLinks = false } = {}) {
  // Docs insertText inherits adjacent styling. Reset only the properties
  // controlled by this HTML adapter before applying individual rich-text runs.
  const base = { bold: false, italic: false, underline: false, baselineOffset: "NONE" };
  // The old first author may already be in small caps. Keep inherited
  // typography only when this markup leaves the property unspecified.
  if (runs.some(run => run.smallCaps !== undefined)) base.smallCaps = false;
  requests.push({ updateTextStyle: { range, textStyle: base, fields: Object.keys(base).join(",") } });
  for (const run of runs) {
    const textStyle = {};
    for (const key of ["bold", "italic", "underline", "smallCaps"]) {
      if (run[key] !== undefined) textStyle[key] = run[key];
    }
    if (run.superscript) textStyle.baselineOffset = "SUPERSCRIPT";
    else if (run.subscript) textStyle.baselineOffset = "SUBSCRIPT";
    else if (run.superscript === false && run.subscript === false) textStyle.baselineOffset = "NONE";
    // Active fields keep a single field URL, even when the incoming HTML
    // includes a placeholder meant for Document.insertText.
    if (allowPlaceholderLinks && run.linkUrl) {
      textStyle.link = { url: run.linkUrl };
      textStyle.foregroundColor = { color: { rgbColor: { red: 0, green: 0, blue: 0 } } };
      textStyle.underline ??= false;
    }
    const fields = Object.keys(textStyle);
    if (!fields.length) continue;
    requests.push({ updateTextStyle: {
      range: {
        ...range,
        startIndex: range.startIndex + run.start,
        endIndex: range.startIndex + run.end,
      },
      textStyle,
      fields: fields.join(","),
    } });
  }
}

export function listCitationPlaceholders(document, requestedIds) {
  invariant(
    Array.isArray(requestedIds)
      && requestedIds.length <= 1000
      && requestedIds.every((value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value))
      && new Set(requestedIds).size === requestedIds.length,
    "INVALID_ZOTERO_COMMAND",
    "Citation placeholder identities are invalid.",
  );
  const requested = new Set(requestedIds);
  const matches = [];
  for (const run of styledTextRuns(document)) {
    const placeholderId = placeholderIdFromLink(run.linkUrl);
    if (!placeholderId || !requested.has(placeholderId)) continue;
    const previous = matches[matches.length - 1];
    if (
      previous
      && previous.placeholderId === placeholderId
      && previous.range.tabId === run.tabId
      && previous.range.segmentId === run.segmentId
      && previous.range.endIndex === run.startIndex
    ) {
      previous.range.endIndex = run.endIndex;
      if (run.textStyle?.underline === true) previous.underlinedRanges.push({ ...previous.range, startIndex: run.startIndex, endIndex: run.endIndex });
      continue;
    }
    matches.push({
      placeholderId,
      range: {
        ...(run.tabId ? { tabId: run.tabId } : {}),
        ...(run.segmentId ? { segmentId: run.segmentId } : {}),
        startIndex: run.startIndex,
        endIndex: run.endIndex,
      },
      underlinedRanges: run.textStyle?.underline === true ? [{
        ...(run.tabId ? { tabId: run.tabId } : {}),
        ...(run.segmentId ? { segmentId: run.segmentId } : {}),
        startIndex: run.startIndex, endIndex: run.endIndex,
      }] : [],
    });
  }
  invariant(
    matches.length === requested.size
      && new Set(matches.map(entry => entry.placeholderId)).size === requested.size,
    "PLACEHOLDER_NOT_FOUND",
    "A citation placeholder is missing or ambiguous.",
  );
  const tabOrder = documentTabOrder(document);
  return matches.sort((left, right) => compareRanges(left.range, right.range, tabOrder));
}

export function buildConvertPlaceholdersRequests(placeholders, fields) {
  invariant(
    Array.isArray(placeholders)
      && Array.isArray(fields)
      && placeholders.length === fields.length,
    "INVALID_ZOTERO_COMMAND",
    "Citation placeholder conversion is invalid.",
  );
  const requests = [];
  for (let index = placeholders.length - 1; index >= 0; index -= 1) {
    const placeholder = placeholders[index];
    const field = fields[index];
    requests.push({
      updateTextStyle: {
        range: placeholder.range,
        textStyle: {
          link: { url: field.linkUrl },
          foregroundColor: { color: { rgbColor: { red: 0, green: 0, blue: 0 } } },
          underline: false,
        },
        fields: "link,foregroundColor,underline",
      },
    });
    for (const range of placeholder.underlinedRanges ?? []) {
      requests.push({ updateTextStyle: { range, textStyle: { underline: true }, fields: "underline" } });
    }
    for (const name of [...field.fieldRangeNames, ...field.documentRangeNames]) {
      requests.push({ createNamedRange: { name, range: placeholder.range } });
    }
  }
  return requests;
}

export function buildDeleteFieldRequests(field) {
  return [
    ...deleteNamedRangeRequests(field.entries),
    { deleteContentRange: { range: field.range } },
  ];
}

export function buildRemoveFieldCodeRequests(field, document) {
  const runs = document ? styledRunsInRange(document, field.range) : [{ range: field.range, textStyle: {} }];
  invariant(runs.length > 0, "INVALID_FIELD_RANGE", "The field has no text to unlink.");
  return [
    ...runs.filter(run => !document || run.textStyle.link?.url === field.linkUrl)
      .map(run => buildClearTextLinkRequest(run.range, run.textStyle)),
    ...deleteNamedRangeRequests(field.entries),
  ];
}

/** @returns {import("./docs-request.js").DocsTextStyle} */
export function textStyleAt(document, range) {
  return styledTextRuns(document, range).next().value?.textStyle ?? {};
}

function styledRunsInRange(document, range) {
  const runs = [];
  for (const run of styledTextRuns(document, range)) {
    runs.push({
      range: { ...range, startIndex: Math.max(range.startIndex, run.startIndex), endIndex: Math.min(range.endIndex, run.endIndex) },
      textStyle: run.textStyle ?? {},
    });
  }
  return runs;
}

export function fieldText(document, field) {
  const { runs, ordered } = cachedTextRuns(document, field.range.tabId, field.range.segmentId);
  const searchable = ordered && Number.isInteger(field.range.startIndex) && Number.isInteger(field.range.endIndex);
  let first = 0;
  if (searchable) {
    let limit = runs.length;
    while (first < limit) {
      const middle = Math.floor((first + limit) / 2);
      if (runs[middle].endIndex <= field.range.startIndex) first = middle + 1;
      else limit = middle;
    }
  }
  let text = "";
  for (let index = first; index < runs.length; index += 1) {
    const run = runs[index];
    if (searchable && run.startIndex >= field.range.endIndex) break;
    const start = Math.max(run.startIndex, field.range.startIndex);
    const end = Math.min(run.endIndex, field.range.endIndex);
    if (end <= start) continue;
    text += run.content.slice(start - run.startIndex, end - run.startIndex);
  }
  return text;
}

function cachedTextRuns(document, tabId, segmentId) {
  if (!document || typeof document !== "object") return { runs: [], ordered: true };
  let documentCache = TEXT_RUN_CACHE.get(document);
  if (!documentCache) {
    documentCache = new Map();
    TEXT_RUN_CACHE.set(document, documentCache);
  }
  const key = `${tabId ?? ""}\u0000${segmentId ?? ""}`;
  if (!documentCache.has(key)) {
    const runs = [];
    walkTextRuns(document, tabId, segmentId, runs);
    // Only ordered Docs runs support range pruning; retain traversal order for
    // malformed or overlapping structures with nonmonotonic range boundaries.
    const ordered = runs.every((run, index) => index === 0 || (
      run.startIndex >= runs[index - 1].startIndex && run.endIndex >= runs[index - 1].endIndex
    ));
    documentCache.set(key, { runs, ordered });
  }
  return documentCache.get(key);
}

export function bibliographyParagraphStyleRequests(range, style) {
  if (!style) return [];
  invariant(style.tabStops.length === 0, "UNSUPPORTED_BIBLIOGRAPHY_STYLE", "Google Docs API cannot set custom bibliography tab stops.");
  const points = (twips) => Math.max(-720, Math.min(720, twips / 20));
  const paragraphStyle = {
    // Zotero's first-line offset is relative to the body indent; Docs expects
    // the complete first-line indent, not the hanging-indent offset alone.
    indentFirstLine: { magnitude: points(style.firstLineIndent + style.indent), unit: "PT" },
    indentStart: { magnitude: points(style.indent), unit: "PT" },
    lineSpacing: Math.max(50, Math.min(500, style.lineSpacing ? style.lineSpacing / 2.4 : 100)),
    spaceBelow: { magnitude: Math.max(0, points(style.entrySpacing)), unit: "PT" },
  };
  return [{
    updateParagraphStyle: {
      range,
      paragraphStyle,
      // tabStops is read-only, including an attempt to clear it with [].
      fields: "indentFirstLine,indentStart,lineSpacing,spaceBelow",
    },
  }];
}

export function buildEmptyField(fieldId = randomIdentifier(6), documentData) {
  invariant(/^[A-Za-z0-9]{6}$/.test(fieldId), "INVALID_FIELD_ID", "fieldId must be six alphanumeric characters.");
  if (documentData !== undefined) validateDocumentDataString(documentData);
  return {
    fieldId,
    code: "",
    renderedText: "\u2060",
    linkUrl: `https://www.zotero.org/google-docs/?${fieldId}`,
    fieldRangeNames: encodeNamedRanges(`Z_F${fieldId}`, ""),
    documentRangeNames: documentData === undefined ? [] : encodeNamedRanges("Z_D", documentData),
  };
}

export function parseSafeHtml(value) {
  invariant(typeof value === "string" && value.length <= MAX_FIELD_CODE, "INVALID_FIELD_TEXT", "Zotero field text is invalid.");
  const text = [];
  const runs = [];
  const stack = [];
  let position = 0;
  // Consume comments and quoted attributes whole. A literal less-than sign
  // in a comparison such as p<0.05 must not swallow the next formatting tag.
  const tokens = value.match(/<!--[\s\S]*?(?:-->|$)|<(?:\/?[a-z]|[!?])(?:[^"'<>]|"[^"]*"|'[^']*')*>|[^<]+|</gi) ?? [];
  const isBlockBoundary = (token) => /^<\/?(?:div|p|li)(?=[\s/>])/i.test(token ?? "");
  const appendText = (raw) => {
    const decoded = decodeEntities(raw).replace(/\r\n?/g, "\n");
    if (!decoded) return;
    // Check each run before joining, so a style boundary cannot split a pair.
    validateDocsInsertText(decoded, "INVALID_FIELD_TEXT");
    const style = mergedStyle(stack);
    const start = position;
    text.push(decoded);
    position += decoded.length;
    if (Object.keys(style).length > 0) runs.push({ start, end: position, ...style });
  };
  let lastExplicitBreak = -1;
  const appendBreak = (explicit = false) => {
    if (!explicit && (position === 0 || text[text.length - 1]?.endsWith("\n"))) return;
    text.push("\n");
    position += 1;
    if (explicit) lastExplicitBreak = position;
  };
  for (const [index, token] of tokens.entries()) {
    if (token === "<" || !token.startsWith("<")) {
      // Pretty-printed block HTML must not create extra bibliography paragraphs.
      // Keep inline whitespace, nonbreaking spaces and literal text newlines.
      if (/^[\t\n\f\r ]+$/.test(token)
        && (isBlockBoundary(tokens[index - 1]) || isBlockBoundary(tokens[index + 1]))) continue;
      appendText(token);
      continue;
    }
    const closing = token.match(/^<\s*\/\s*([a-zA-Z0-9]+)\s*>$/);
    if (closing) {
      const tag = closing[1].toLowerCase();
      for (let index = stack.length - 1; index >= 0; index -= 1) {
        if (stack[index].tag !== tag) continue;
        stack.splice(index, 1);
        break;
      }
      if (["div", "p", "li"].includes(tag)) appendBreak();
      continue;
    }
    const opening = token.match(/^<([a-z][a-z0-9]*)(?=[\s/>])/i);
    if (!opening) continue;
    const tag = opening[1].toLowerCase();
    if (["br", "hr"].includes(tag)) {
      appendBreak(true);
      continue;
    }
    if (["div", "p", "li"].includes(tag) && position > 0) appendBreak();
    if (VOID_TAGS.has(tag) || token.endsWith("/>")) continue;
    const style = styleForTag(tag, token);
    stack.push({ tag, ...style });
  }
  const rawText = text.join("");
  // Clip styling to the actual UTF-16 output, retaining intentional <br> runs.
  const end = Math.max(rawText.replace(/\n+$/, "").length, lastExplicitBreak);
  return {
    text: rawText.slice(0, end),
    runs: mergeRuns(runs.map(run => ({ ...run, end: Math.min(run.end, end) }))
      .filter(run => run.end > run.start)),
  };
}

function decodeField(fieldId, entries, includeCitation) {
  const names = entries.length === 1 ? [entries[0].name] : [...new Set(entries.map(entry => entry.name))];
  const code = decodeNamedRanges(`Z_F${fieldId}`, names);
  invariant(code.length <= MAX_FIELD_CODE, "INVALID_FIELD_CODE", "Active field data is too large.");
  // collectNamedRangeMap already validated and normalized each chunk.
  let range;
  for (const entry of entries) {
    for (const part of entry.ranges) {
      if (!range) range = { ...part };
      else invariant(sameRange(range, part), "INVALID_FIELD_RANGE", "Active field chunks do not share one document range.");
    }
  }
  invariant(range, "INVALID_FIELD_RANGE", "Active field has no document range.");
  const field = {
    fieldId,
    code,
    kind: code.startsWith(ITEM_CODE_PREFIX) ? "citation" : code.startsWith("BIBL") ? "bibliography" : "unknown",
    items: [],
    entries,
    range,
    linkUrl: `https://www.zotero.org/google-docs/?${fieldId}`,
  };
  if (field.kind === "citation") {
    const citation = parseCitation(code.slice(ITEM_CODE_PREFIX.length));
    if (includeCitation) field.citation = citation;
    const items = parseCitationItems(citation);
    if (items) field.items = items;
    else field.kind = "unmanagedCitation";
  }
  return field;
}

function parseCitation(value) {
  let citation;
  try {
    citation = JSON.parse(value);
  } catch {
    invariant(false, "INVALID_FIELD_CODE", "Citation field data is invalid.");
  }
  invariant(Array.isArray(citation?.citationItems), "INVALID_FIELD_CODE", "Citation field data is invalid.");
  return citation;
}

function parseCitationItems(citation) {
  // Preserve the complete field for Zotero when a bridge selection cannot represent it.
  if (citation.citationItems.length > MAX_CITATION_ITEMS) return undefined;
  const items = [];
  for (const item of citation.citationItems) {
    let match;
    for (const uri of Array.isArray(item?.uris) ? item.uris : []) {
      match = matchExactItemUri(uri);
      if (match) break;
    }
    if (!match) return undefined;
    const { locator, label, prefix, suffix, "suppress-author": suppressAuthor } = item;
    try {
      const options = citationOptions({ locator, label, prefix, suffix, suppressAuthor });
      items.push({ libraryUri: match[1], itemKey: match[2], options });
    } catch {
      // Never publish a partial selection that loses a page number or affix.
      return undefined;
    }
  }
  return items.length > 0 ? items : undefined;
}

function collectNamedRanges(document, pattern, code) {
  const result = [];
  function walkTabs(tabs) {
    for (const tab of tabs) {
      collectNamedRangeMap(tab.documentTab?.namedRanges, tab.tabProperties?.tabId, result, pattern, code);
      walkTabs(tab.childTabs ?? []);
    }
  }
  collectNamedRangeMap(document.namedRanges, undefined, result, pattern, code);
  walkTabs(document.tabs ?? []);
  return result;
}

function walkTextRuns(document, requestedTabId, requestedSegmentId, result) {
  if (Array.isArray(document.tabs)) {
    walkTextTabs(document.tabs, requestedTabId ?? document.tabs[0]?.tabProperties?.tabId, requestedSegmentId, result);
    return;
  }
  walkDocumentText(document, requestedSegmentId, result);
}

// Placeholder discovery visits all containers. A range lookup stays in one
// tab and segment and can stop as soon as the first matching style is found.
function* styledTextRuns(document, range) {
  const tabId = range?.tabId ?? document.tabs?.[0]?.tabProperties?.tabId;
  if (Array.isArray(document.tabs)) {
    yield* styledTextTabs(document.tabs, tabId, range);
  } else if (tabId === undefined) {
    yield* styledDocumentText(document, undefined, range);
  }
}

function* styledTextTabs(tabs, requestedTabId, range) {
  for (const tab of tabs) {
    const tabId = tab.tabProperties?.tabId;
    if (!range || tabId === requestedTabId) {
      yield* styledDocumentText(tab.documentTab ?? {}, tabId, range);
    }
    if (tab.childTabs) yield* styledTextTabs(tab.childTabs, requestedTabId, range);
  }
}

function* styledDocumentText(document, tabId, range) {
  if (range?.segmentId === undefined) {
    yield* styledStructuralText(document.body?.content ?? [], tabId, undefined, range);
    if (range) return;
  }
  for (const collection of [document.headers, document.footers, document.footnotes]) {
    for (const [segmentId, segment] of Object.entries(collection ?? {})) {
      if (!range || segmentId === range.segmentId) {
        yield* styledStructuralText(segment.content ?? [], tabId, segmentId, range);
      }
    }
  }
}

function* styledStructuralText(elements, tabId, segmentId, range) {
  for (const element of elements) {
    for (const part of element.paragraph?.elements ?? []) {
      if (range) {
        if (!(part.startIndex < range.endIndex && part.endIndex > range.startIndex)) continue;
      } else if (!part.textRun?.textStyle?.link?.url) {
        continue; // Only links can be citation placeholders.
      }
      if (
        typeof part.textRun?.content === "string"
        && Number.isInteger(part.startIndex)
        && Number.isInteger(part.endIndex)
      ) {
        yield {
          tabId,
          segmentId,
          startIndex: part.startIndex,
          endIndex: part.endIndex,
          linkUrl: part.textRun.textStyle?.link?.url,
          textStyle: part.textRun.textStyle,
        };
      }
    }
    if (element.table) {
      for (const row of element.table.tableRows ?? []) {
        for (const cell of row.tableCells ?? []) {
          yield* styledStructuralText(cell.content ?? [], tabId, segmentId, range);
        }
      }
    }
    if (element.tableOfContents?.content) {
      yield* styledStructuralText(element.tableOfContents.content, tabId, segmentId, range);
    }
  }
}

function walkTextTabs(tabs, requestedTabId, requestedSegmentId, result) {
  for (const tab of tabs) {
    const tabId = tab.tabProperties?.tabId;
    if (!requestedTabId || tabId === requestedTabId) {
      walkDocumentText(tab.documentTab ?? {}, requestedSegmentId, result);
    }
    walkTextTabs(tab.childTabs ?? [], requestedTabId, requestedSegmentId, result);
  }
}

function walkDocumentText(document, requestedSegmentId, result) {
  if (!requestedSegmentId) {
    walkStructuralText(document.body?.content ?? [], result);
    return;
  }
  for (const collection of [document.headers, document.footers, document.footnotes]) {
    for (const [segmentId, segment] of Object.entries(collection ?? {})) {
      if (!requestedSegmentId || segmentId === requestedSegmentId) {
        walkStructuralText(segment.content ?? [], result);
      }
    }
  }
}

function walkStructuralText(elements, result) {
  for (const element of elements) {
    for (const paragraphElement of element.paragraph?.elements ?? []) {
      if (
        typeof paragraphElement.textRun?.content === "string"
        && Number.isInteger(paragraphElement.startIndex)
        && Number.isInteger(paragraphElement.endIndex)
      ) {
        result.push({
          startIndex: paragraphElement.startIndex,
          endIndex: paragraphElement.endIndex,
          content: paragraphElement.textRun.content,
        });
      }
    }
    for (const row of element.table?.tableRows ?? []) {
      for (const cell of row.tableCells ?? []) walkStructuralText(cell.content ?? [], result);
    }
    if (element.tableOfContents?.content) walkStructuralText(element.tableOfContents.content, result);
  }
}

function collectNamedRangeMap(namedRanges, tabId, result, pattern, code) {
  for (const [name, group] of Object.entries(namedRanges ?? {})) {
    if (!pattern.test(name)) continue;
    invariant(Array.isArray(group?.namedRanges) && group.namedRanges.length > 0
      && (group.name === undefined || group.name === name), code, "A Zotero named range is incomplete.");
    for (const namedRange of group.namedRanges) {
      invariant(namedRange?.name === name && typeof namedRange.namedRangeId === "string"
        && namedRange.namedRangeId.length > 0 && Array.isArray(namedRange.ranges) && namedRange.ranges.length > 0,
        code, "A Zotero named range is invalid.");
      result.push({
        name,
        namedRangeId: namedRange.namedRangeId,
        ranges: namedRange.ranges.map(range => normalizedRange(range, tabId)),
      });
    }
  }
}

function normalizedRange(range, containingTabId) {
  invariant(
    Number.isSafeInteger(range?.startIndex) && range.startIndex >= 0
      && Number.isSafeInteger(range?.endIndex)
      && (containingTabId === undefined || typeof containingTabId === "string")
      && (range.tabId === undefined || typeof range.tabId === "string")
      && (range.segmentId === undefined || typeof range.segmentId === "string")
      && range.endIndex > range.startIndex,
    "INVALID_FIELD_RANGE",
    "Active field range is invalid.",
  );
  const tabId = containingTabId || range.tabId;
  return {
    ...(typeof tabId === "string" ? { tabId } : {}),
    ...(typeof range.segmentId === "string" ? { segmentId: range.segmentId } : {}),
    startIndex: range.startIndex,
    endIndex: range.endIndex,
  };
}

function sameRange(left, right) {
  return left.tabId === right.tabId
    && left.segmentId === right.segmentId
    && left.startIndex === right.startIndex
    && left.endIndex === right.endIndex;
}

function documentTabOrder(document) {
  const order = new Map();
  const visit = (tabs) => {
    const sorted = tabs.map((tab, index) => ({ tab, index }))
      .sort((a, b) => (a.tab.tabProperties?.index ?? a.index) - (b.tab.tabProperties?.index ?? b.index));
    for (const { tab } of sorted) {
      order.set(tab.tabProperties?.tabId, order.size);
      visit(tab.childTabs ?? []);
    }
  };
  visit(document.tabs ?? []);
  return order;
}

function compareRanges(left, right, tabOrder) {
  if ((left.tabId ?? "") !== (right.tabId ?? "")) {
    return (tabOrder.get(left.tabId) ?? -1) - (tabOrder.get(right.tabId) ?? -1);
  }
  if ((left.segmentId ?? "") !== (right.segmentId ?? "")) {
    return (left.segmentId ?? "").localeCompare(right.segmentId ?? "");
  }
  return left.startIndex - right.startIndex;
}

function deleteNamedRangeRequests(entries) {
  return [...new Set(entries.map((entry) => entry.namedRangeId))]
    .map((namedRangeId) => ({ deleteNamedRange: { namedRangeId } }));
}

function locationFromRange(range) {
  return {
    ...(range.tabId ? { tabId: range.tabId } : {}),
    ...(range.segmentId ? { segmentId: range.segmentId } : {}),
    index: range.startIndex,
  };
}

function formattingAttributes(tag, source) {
  // Consume complete attributes in order. Text inside a title or data-href
  // must not be interpreted as a link to a Zotero placeholder.
  const attributes = new Map();
  const attribute = /\s+([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/y;
  attribute.lastIndex = tag.length + 1;
  let match;
  while ((match = attribute.exec(source))) {
    const key = match[1].toLowerCase();
    if ((key === "style" || key === "href") && !attributes.has(key)) {
      attributes.set(key, match[2] ?? match[3] ?? match[4] ?? "");
    }
  }
  return attributes;
}

function styleForTag(tag, source) {
  const style = {};
  if (["b", "strong"].includes(tag)) style.bold = true;
  if (["i", "em"].includes(tag)) style.italic = true;
  if (tag === "u") style.underline = true;
  if (tag === "sup") Object.assign(style, { superscript: true, subscript: false });
  if (tag === "sub") Object.assign(style, { superscript: false, subscript: true });
  const attributes = formattingAttributes(tag, source);
  const inlineStyle = attributes.get("style") ?? "";
  for (const declaration of inlineStyle.split(";")) {
    const [name, raw] = declaration.split(":");
    const property = name.trim().toLowerCase();
    const value = raw?.trim().toLowerCase();
    if (property === "font-style" && ["italic", "normal"].includes(value)) style.italic = value === "italic";
    if (property === "font-weight" && /^(?:bold|normal|[1-9]00)$/.test(value)) style.bold = value === "bold" || Number(value) >= 600;
    if (["font-variant", "font-variant-caps"].includes(property) && ["normal", "small-caps"].includes(value)) {
      style.smallCaps = value === "small-caps";
    }
    if (["text-decoration", "text-decoration-line"].includes(property) && ["underline", "none"].includes(value)) style.underline = value === "underline";
    if (property === "vertical-align" && ["super", "sub", "baseline"].includes(value)) {
      Object.assign(style, { superscript: value === "super", subscript: value === "sub" });
    }
  }
  if (tag === "a") {
    const linkUrl = attributes.get("href");
    if (placeholderIdFromLink(linkUrl)) style.linkUrl = linkUrl;
  }
  return style;
}

function placeholderIdFromLink(value) {
  if (typeof value !== "string") return undefined;
  const match = value.match(/^https:\/\/www\.zotero\.org\/\?([A-Za-z0-9_-]{1,128})$/);
  return match?.[1];
}

function mergedStyle(stack) {
  return Object.assign({}, ...stack.map(({ tag: _tag, ...style }) => style));
}

function mergeRuns(runs) {
  const result = [];
  for (const run of runs) {
    const previous = result[result.length - 1];
    if (
      previous
      && previous.end === run.start
      && JSON.stringify({ ...previous, start: 0, end: 0 }) === JSON.stringify({ ...run, start: 0, end: 0 })
    ) {
      previous.end = run.end;
    } else {
      result.push({ ...run });
    }
  }
  return result;
}

// The extension worker has no DOM parser. Decode common references in names,
// titles and scientific notation once, after tokenizing the markup.
const BASIC_ENTITIES = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: "\u00a0", quot: '"' };
const CITATION_ENTITIES = {
  ensp: "\u2002", emsp: "\u2003", thinsp: "\u2009", hairsp: "\u200a", shy: "\u00ad",
  hyphen: "‐", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„",
  laquo: "«", raquo: "»", lsaquo: "‹", rsaquo: "›", hellip: "…", middot: "·", bull: "•", dagger: "†", Dagger: "‡",
  sect: "§", para: "¶", copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", yen: "¥", cent: "¢",
  Agrave: "À", Aacute: "Á", Acirc: "Â", Atilde: "Ã", Auml: "Ä", Aring: "Å", AElig: "Æ", Ccedil: "Ç",
  Egrave: "È", Eacute: "É", Ecirc: "Ê", Euml: "Ë", Igrave: "Ì", Iacute: "Í", Icirc: "Î", Iuml: "Ï",
  ETH: "Ð", Ntilde: "Ñ", Ograve: "Ò", Oacute: "Ó", Ocirc: "Ô", Otilde: "Õ", Ouml: "Ö", Oslash: "Ø",
  Ugrave: "Ù", Uacute: "Ú", Ucirc: "Û", Uuml: "Ü", Yacute: "Ý", THORN: "Þ", Yuml: "Ÿ", OElig: "Œ", Scaron: "Š",
  agrave: "à", aacute: "á", acirc: "â", atilde: "ã", auml: "ä", aring: "å", aelig: "æ", ccedil: "ç",
  egrave: "è", eacute: "é", ecirc: "ê", euml: "ë", igrave: "ì", iacute: "í", icirc: "î", iuml: "ï",
  eth: "ð", ntilde: "ñ", ograve: "ò", oacute: "ó", ocirc: "ô", otilde: "õ", ouml: "ö", oslash: "ø",
  ugrave: "ù", uacute: "ú", ucirc: "û", uuml: "ü", yacute: "ý", thorn: "þ", yuml: "ÿ", oelig: "œ", scaron: "š", szlig: "ß",
  Alpha: "Α", Beta: "Β", Gamma: "Γ", Delta: "Δ", Epsilon: "Ε", Zeta: "Ζ", Eta: "Η", Theta: "Θ",
  Iota: "Ι", Kappa: "Κ", Lambda: "Λ", Mu: "Μ", Nu: "Ν", Xi: "Ξ", Omicron: "Ο", Pi: "Π",
  Rho: "Ρ", Sigma: "Σ", Tau: "Τ", Upsilon: "Υ", Phi: "Φ", Chi: "Χ", Psi: "Ψ", Omega: "Ω",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", zeta: "ζ", eta: "η", theta: "θ",
  iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", omicron: "ο", pi: "π",
  rho: "ρ", sigma: "σ", sigmaf: "ς", tau: "τ", upsilon: "υ", phi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  minus: "−", plusmn: "±", times: "×", divide: "÷", micro: "µ", deg: "°", permil: "‰", prime: "′", Prime: "″",
  sup1: "¹", sup2: "²", sup3: "³", frac14: "¼", frac12: "½", frac34: "¾", radic: "√", infin: "∞",
  le: "≤", ge: "≥", ne: "≠", asymp: "≈", equiv: "≡", sim: "∼", rarr: "→", larr: "←", harr: "↔",
};

function decodeEntities(value) {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (match, entity) => {
    if (/^#x/i.test(entity)) return safeCodePoint(Number.parseInt(entity.slice(2), 16), match);
    if (entity.startsWith("#")) return safeCodePoint(Number.parseInt(entity.slice(1), 10), match);
    if (Object.hasOwn(CITATION_ENTITIES, entity)) return CITATION_ENTITIES[entity];
    const key = entity.toLowerCase();
    return Object.hasOwn(BASIC_ENTITIES, key) ? BASIC_ENTITIES[key] : match;
  });
}

function safeCodePoint(value, fallback) {
  invariant(value < 0xd800 || value > 0xdfff, "INVALID_FIELD_TEXT", "Invalid Unicode character reference.");
  return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : fallback;
}
