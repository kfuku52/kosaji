import assert from "node:assert/strict";
import { encodeNamedRanges } from "../../packages/core/src/citation-field.js";

export const exampleUri = "http://zotero.org/users/12/items/ABCD2345";
export const otherUri = "http://zotero.org/groups/34/items/BCDE6789";
export const data = { type: "article-journal", title: "Example from the field", DOI: "10.1234/example",
  author: [{ family: "Lee" }, { family: "Lin" }, { family: "Li" }], issued: { "date-parts": [[2022]] },
  "container-title": "Journal of Examples", volume: "2", page: "1-4", abstract: "Example abstract." };

export function documentFixture(lines, id = "test-document-main", title = "Main manuscript") {
  const body = { content: [] }, namedRanges = {};
  let start = 1;
  for (const line of lines) {
    const elements = [];
    for (const part of Array.isArray(line) ? [...line, "\n"] : [line + "\n"]) {
      const { text, link, bold, fieldId, items, kind, corrupted } = typeof part === "string" ? { text: part } : part;
      const url = link ?? (fieldId ? "https://www.zotero.org/google-docs/?" + fieldId : undefined);
      elements.push({ startIndex: start, endIndex: start + text.length, textRun: {
        content: text, textStyle: { bold, ...(url ? { link: { url } } : {}) },
      } });
      if (fieldId && items) {
        const citationItems = items.map(({ uri = exampleUri, id = 123, itemData = data, ...extra }) =>
          ({ id, uris: [uri], itemData: { ...itemData, id }, ...extra }));
        const code = kind ?? "ITEM CSL_CITATION " + JSON.stringify({ citationID: fieldId,
          citationItems, properties: { formattedCitation: text, plainCitation: text, noteIndex: 0 } });
        for (const name of encodeNamedRanges("Z_F" + fieldId, code)) {
          namedRanges[name] = { name, namedRanges: [{ name, namedRangeId: "range-" + Object.keys(namedRanges).length,
            ranges: corrupted ? [] : [{ startIndex: start, endIndex: start + text.length }] }] };
        }
      }
      start += text.length;
    }
    body.content.push({ paragraph: { elements } });
  }
  return { documentId: id, revisionId: "revision-1", title, tabs: [
    { tabProperties: { tabId: "t.0", title: "Chapter 1" }, documentTab: { body, namedRanges } },
  ] };
}

export const exampleLines = [
  "Introduction",
  ["Early work ", { text: "(Lee et al., 2022)", fieldId: "AAAAAA", items: [{}] }, " identified a pattern in ",
    { text: "Fig.\u00a01", link: "#fig_flow" }, "a–c."],
  ["See also ", { text: "Supplementary\u00a0Fig. 1", link: "#sfi_maps" }, " and Supplementary Fig. 10."],
  "Results",
  "The response in Figs. 1–3 was consistent with Figures 1 and 2.",
  ["See ", { text: "(Lee et al., 2022; Roe, 2018)", fieldId: "BBBBBB", items: [{ locator: "4", label: "page" },
    { uri: otherUri, id: 456, itemData: { type: "book", author: [{ family: "Roe" }], issued: { literal: "2018" }, title: "Another example" } }] }, "."],
  [{ text: "Figure\u00a01", link: "#figur_flow", bold: true }, ". Flow diagram."],
  "Figure 2. Response by group.",
  "Figure 3. Model fit.",
  "Table 1. Measurements.",
];
export const supplement = () => documentFixture([
  [{ text: "Supplementary\u00a0Fig. 1", link: "#sfigu_maps", bold: true }, ". Sampling locations."],
  "Supplementary Figure 10. Methods.",
], "test-doc-supplement", "Supporting information");

export function applyBatch(doc, batch) {
  assert.equal(batch.writeControl.requiredRevisionId, doc.revisionId);
  const names = doc.tabs[0].documentTab.namedRanges;
  for (const request of batch.requests) {
    if (request.deleteNamedRange) {
      const id = request.deleteNamedRange.namedRangeId;
      const key = Object.keys(names).find(n => names[n].namedRanges[0].namedRangeId === id);
      assert.ok(key, "only existing named ranges can be deleted");
      delete names[key];
    } else {
      const { name, range } = request.createNamedRange;
      assert.equal(range.tabId, "t.0");
      names[name] = { name, namedRanges: [{ name, ranges: [range], namedRangeId: "new-" + name }] };
    }
  }
  doc.revisionId += "-updated";
}

// A strict UTF-16 model for text-only edits in fixture bodies. Refuse even an
// intermediate deletion of a protected link or insertion into a named range.
export function applyTextBatch(doc, batch) {
  assert.equal(batch.writeControl.requiredRevisionId, doc.revisionId);
  const { body, namedRanges } = doc.tabs[0].documentTab;
  const characters = [];
  for (const { paragraph } of body.content) {
    for (const el of paragraph.elements) {
      assert.equal(el.startIndex, characters.length + 1);
      for (const ch of el.textRun.content.split("")) characters.push({ ch, style: el.textRun.textStyle });
    }
  }
  const ranges = Object.values(namedRanges).flatMap(g => g.namedRanges.flatMap(e => e.ranges));
  for (const request of batch.requests) {
    const { insertText, deleteContentRange, updateTextStyle } = request;
    const range = (deleteContentRange ?? updateTextStyle)?.range;
    const start = insertText?.location.index ?? range.startIndex;
    const end = range?.endIndex ?? start;
    assert.equal((insertText?.location ?? range).tabId, "t.0");
    assert.ok(start >= 1 && end <= characters.length);
    const slice = characters.slice(start - 1, end - 1);
    assert.ok(slice.every(c => c.ch !== "\n" && !c.style?.link));
    assert.ok(slice.map(c => c.ch).join("").isWellFormed());
    if (updateTextStyle) {
      assert.ok(updateTextStyle.fields.includes("link"));
      for (const c of slice) c.style = updateTextStyle.textStyle;
      continue;
    }
    const value = insertText?.text ?? "";
    assert.ok(value.isWellFormed());
    for (const r of ranges) {
      assert.ok(r.endIndex <= start || r.startIndex >= end);
      if (r.startIndex >= end) {
        r.startIndex += value.length - (end - start);
        r.endIndex += value.length - (end - start);
      }
    }
    characters.splice(start - 1, end - start, ...value.split("").map(ch => ({ ch, style: {} })));
  }
  body.content = [];
  let elements = [];
  for (const [i, { ch, style }] of characters.entries()) {
    if (elements.length && elements.at(-1).textRun.textStyle === style) {
      elements.at(-1).textRun.content += ch;
      elements.at(-1).endIndex++;
    } else elements.push({ startIndex: i + 1, endIndex: i + 2, textRun: { content: ch, textStyle: style } });
    if (ch === "\n") {
      body.content.push({ paragraph: { elements } });
      elements = [];
    }
  }
  doc.revisionId += "-revised";
}
