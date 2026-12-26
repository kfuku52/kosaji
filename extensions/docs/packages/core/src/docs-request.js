// @ts-check
/**
 * @typedef {{tabId?: string, segmentId?: string, startIndex: number, endIndex: number}} DocsRange
 * @typedef {{startIndex?: number, textRun?: {content?: string}}} ParagraphElement
 * @typedef {{paragraph?: {elements?: ParagraphElement[]}, table?: {tableRows?: {tableCells?: {content?: StructuralElement[]}[]}[]}, tableOfContents?: {content?: StructuralElement[]}}} StructuralElement
 * @typedef {{content?: StructuralElement[]}} Segment
 * @typedef {{body?: Segment, headers?: Record<string, Segment>, footers?: Record<string, Segment>, footnotes?: Record<string, Segment>}} DocumentBody
 * @typedef {{tabProperties?: {tabId?: string}, documentTab?: DocumentBody, childTabs?: DocumentTab[]}} DocumentTab
 * @typedef {DocumentBody & {tabs?: DocumentTab[]}} DocsDocument
 * @typedef {{renderedText: string, linkUrl: string, fieldRangeNames: string[], documentRangeNames: string[]}} ActiveField
 * @typedef {{color?: {rgbColor?: {red?: number, green?: number, blue?: number}}}} DocsColor
 * @typedef {{link?: {url: string}, foregroundColor?: DocsColor, backgroundColor?: DocsColor, fontSize?: {magnitude?: number, unit?: string}, weightedFontFamily?: {fontFamily?: string, weight?: number}, baselineOffset?: string, bold?: boolean, italic?: boolean, underline?: boolean, strikethrough?: boolean, smallCaps?: boolean}} DocsTextStyle
 * @typedef {{requiredRevisionId?: string, superscript?: boolean, textStyle?: DocsTextStyle, includeDocumentData?: boolean}} BatchOptions
 * @typedef {{deleteContentRange: {range: DocsRange}} | {insertText: {location: {index: number, tabId?: string, segmentId?: string}, text: string}} | {updateTextStyle: {range: DocsRange, textStyle: DocsTextStyle, fields: string}} | {createNamedRange: {name: string, range: DocsRange}}} DocsWriteRequest
 */
import { invariant } from "./errors.js";
import { documentTabId, isUnicodeText, validateDocsInsertText } from "./validate.js";

/** @type {Array<keyof DocsTextStyle>} */
const PRESERVED_LINK_STYLE_FIELDS = [
  "bold", "italic", "underline", "strikethrough", "smallCaps", "backgroundColor",
  "foregroundColor", "fontSize", "weightedFontFamily", "baselineOffset",
];

/**
 * Removing a Docs link also resets unspecified styling. Preserve every supported
 * property, including inheritance (an unset value in the field mask), explicitly.
 * @param {DocsRange} range @param {DocsTextStyle} [textStyle]
 */
export function buildClearTextLinkRequest(range, textStyle = {}) {
  return { updateTextStyle: {
    range,
    textStyle: Object.fromEntries(PRESERVED_LINK_STYLE_FIELDS
      .filter(key => textStyle[key] !== undefined).map(key => [key, textStyle[key]])),
    fields: ["link", ...PRESERVED_LINK_STYLE_FIELDS].join(","),
  } };
}

/** @param {unknown} revisionId @returns {string} */
export function requireDocsRevisionId(revisionId) {
  invariant(typeof revisionId === "string" && revisionId.length > 0, "DOCS_REVISION_UNAVAILABLE",
    "Google Docs did not provide a revision guard for the selected document.");
  return revisionId;
}

/** @param {string | undefined} tabId @param {string | undefined} segmentId @param {number} startIndex @param {number} endIndex @returns {DocsRange} */
function range(tabId, segmentId, startIndex, endIndex) {
  return {
    ...(tabId ? { tabId } : {}),
    ...(segmentId ? { segmentId } : {}),
    startIndex,
    endIndex,
  };
}

/** @param {DocsDocument} document @param {string} needle @param {string} [requestedTabId] */
export function locateUniqueText(document, needle, requestedTabId) {
  const matches = findTextRanges(document, needle, requestedTabId);
  invariant(matches.length === 1, "ANCHOR_EXPIRED", "The cursor anchor is missing or ambiguous.");
  return matches[0];
}

/** @param {DocsDocument} document @param {string} needle @param {string} [requestedTabId] */
export function findTextRanges(document, needle, requestedTabId) {
  invariant(isUnicodeText(needle) && needle.length > 0, "INVALID_ANCHOR", "A valid cursor anchor is required.");
  if (requestedTabId !== undefined) documentTabId(requestedTabId);
  /** @type {DocsRange[]} */
  const matches = [];
  if (document.tabs !== undefined) {
    for (const { tabId, content } of verifiedDocumentTabs(document)) {
      if (requestedTabId === undefined || tabId === requestedTabId) {
        walkDocumentSegments(content, tabId, needle, matches);
      }
    }
  } else {
    invariant(requestedTabId === undefined,
      "INVALID_DOCUMENT_TAB_ID", "The document does not identify the requested tab.");
    walkDocumentSegments(document, undefined, needle, matches);
  }
  return matches;
}

/** @param {DocsDocument} document */
export function verifiedDocumentTabs(document) {
  const seen = new Set();
  /** @type {Array<{tabId: string, content: DocumentBody}>} */
  const result = [];
  /** @param {DocumentTab[]} tabs */
  function visit(tabs) {
    invariant(Array.isArray(tabs), "INVALID_DOCUMENT_TAB_ID", "Document tabs are invalid.");
    for (const tab of tabs) {
      // An omitted ID in a write targets the first tab, even for a child match.
      const tabId = documentTabId(tab?.tabProperties?.tabId);
      invariant(!seen.has(tabId), "INVALID_DOCUMENT_TAB_ID", "Document tab identities are ambiguous.");
      seen.add(tabId);
      result.push({ tabId, content: tab.documentTab ?? {} });
      if (tab.childTabs !== undefined) visit(tab.childTabs);
    }
  }
  if (document.tabs !== undefined) visit(document.tabs);
  return result;
}

/** @param {DocumentBody} documentTab @param {string | undefined} tabId @param {string} needle @param {DocsRange[]} matches */
function walkDocumentSegments(documentTab, tabId, needle, matches) {
  walkStructuralElements(documentTab.body?.content ?? [], tabId, undefined, needle, matches);
  for (const collection of [documentTab.headers, documentTab.footers, documentTab.footnotes]) {
    for (const [segmentId, segment] of Object.entries(collection ?? {})) {
      invariant(segmentId.length > 0, "INVALID_FIELD_RANGE", "The document segment has no identity.");
      walkStructuralElements(segment.content ?? [], tabId, segmentId, needle, matches);
    }
  }
}

/** @param {StructuralElement[]} elements @param {string | undefined} tabId @param {string | undefined} segmentId @param {string} needle @param {DocsRange[]} matches */
function walkStructuralElements(elements, tabId, segmentId, needle, matches) {
  for (const element of elements) {
    if (element.paragraph) {
      walkParagraphText(element.paragraph.elements ?? [], tabId, segmentId, needle, matches);
    }
    for (const tableRow of element.table?.tableRows ?? []) {
      for (const tableCell of tableRow.tableCells ?? []) {
        walkStructuralElements(tableCell.content ?? [], tabId, segmentId, needle, matches);
      }
    }
    walkStructuralElements(element.tableOfContents?.content ?? [], tabId, segmentId, needle, matches);
  }
}

/** @param {ParagraphElement[]} elements @param {string | undefined} tabId @param {string | undefined} segmentId @param {string} needle @param {DocsRange[]} matches */
function walkParagraphText(elements, tabId, segmentId, needle, matches) {
  let content = "";
  /** @type {number | undefined} */
  let startIndex;
  const flush = () => {
    if (startIndex === undefined) return;
    let from = 0;
    while (true) {
      const offset = content.indexOf(needle, from);
      if (offset === -1) break;
      matches.push({
        tabId,
        ...(segmentId ? { segmentId } : {}),
        startIndex: startIndex + offset,
        endIndex: startIndex + offset + needle.length,
      });
      from = offset + 1;
    }
    content = "";
    startIndex = undefined;
  };
  for (const paragraphElement of elements) {
    if (paragraphElement.textRun === undefined) {
      flush();
      continue;
    }
    // Skipping a damaged run could hide a duplicate or falsely confirm that
    // cleanup removed a marker after the write response was lost.
    const run = paragraphElement.textRun?.content;
    invariant(typeof run === "string", "INVALID_FIELD_RANGE", "The document text is incomplete.");
    if (!run.length) continue;
    invariant(typeof paragraphElement.startIndex === "number" && paragraphElement.startIndex >= 0
      && Number.isSafeInteger(paragraphElement.startIndex) && Number.isSafeInteger(paragraphElement.startIndex + run.length),
      "INVALID_FIELD_RANGE", "The document text has invalid coordinates.");
    if (startIndex === undefined) {
      startIndex = paragraphElement.startIndex;
    } else if (paragraphElement.startIndex !== startIndex + content.length) {
      flush();
      startIndex = paragraphElement.startIndex;
    }
    content += run;
  }
  flush();
}

/** @param {DocsRange} anchor @param {ActiveField} field @param {BatchOptions} [options] */
export function buildActiveFieldBatch(anchor, field, options = {}) {
  validateDocsInsertText(field.renderedText, "INVALID_RENDERING");
  const target = range(anchor.tabId, anchor.segmentId, anchor.startIndex, anchor.endIndex);
  const citationEnd = anchor.startIndex + field.renderedText.length;
  const citationRange = range(anchor.tabId, anchor.segmentId, anchor.startIndex, citationEnd);
  /** @type {DocsWriteRequest[]} */
  const requests = [
    { deleteContentRange: { range: target } },
    {
      insertText: {
        location: {
          ...(anchor.tabId ? { tabId: anchor.tabId } : {}),
          ...(anchor.segmentId ? { segmentId: anchor.segmentId } : {}),
          index: anchor.startIndex,
        },
        text: field.renderedText,
      },
    },
    // Detach inherited links before setting a new URL: Docs otherwise changes
    // the entire overlapping link, including neighboring text outside this field.
    buildClearTextLinkRequest(citationRange, options.textStyle),
    {
      updateTextStyle: {
        range: citationRange,
        textStyle: {
          link: { url: field.linkUrl },
          // Override the Docs link color in the same request that sets the link.
          foregroundColor: { color: { rgbColor: { red: 0, green: 0, blue: 0 } } },
          bold: false, italic: false, underline: false,
          baselineOffset: options.superscript === false ? "NONE" : "SUPERSCRIPT",
        },
        fields: "link,foregroundColor,bold,italic,underline,baselineOffset",
      },
    },
  ];
  // A caller preserving existing preferences must leave their named ranges in
  // place. New documents retain the existing default of including preferences.
  const documentRangeNames = options.includeDocumentData === false ? [] : field.documentRangeNames;
  for (const name of [...field.fieldRangeNames, ...documentRangeNames]) {
    requests.push({ createNamedRange: { name, range: citationRange } });
  }
  return {
    requests,
    writeControl: options.requiredRevisionId ? { requiredRevisionId: options.requiredRevisionId } : undefined,
  };
}

/** @param {DocsDocument} document @param {string | undefined} tabId @param {string} anchorText @param {ActiveField} field @param {BatchOptions} [options] */
export function buildFeasibilityBatch(document, tabId, anchorText, field, options = {}) {
  const anchor = locateUniqueText(document, anchorText, tabId);
  return buildActiveFieldBatch(anchor, field, options);
}
