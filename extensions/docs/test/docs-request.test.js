import test from "node:test";
import assert from "node:assert/strict";
import {
  buildActiveFieldBatch, buildCitationField, buildConvertPlaceholdersRequests,
  buildReplaceFieldTextRequests, locateUniqueText,
} from "../packages/core/src/index.js";

function documentWith(text) {
  return {
    revisionId: "revision-fixture",
    tabs: [{
      tabProperties: { tabId: "t.0" },
      documentTab: {
        body: {
          content: [{
            paragraph: {
              elements: [{ startIndex: 1, endIndex: text.length + 1, textRun: { content: text } }],
            },
          }],
        },
      },
    }],
  };
}

test("locates one anchor with Google Docs UTF-16 indices", () => {
  const anchor = "⟦FD-Ab3xY9Cd7kLm9Pq2Rs4Tu⟧";
  const result = locateUniqueText(documentWith(`😀${anchor}\n`), anchor, "t.0");
  assert.deepEqual(result, { tabId: "t.0", startIndex: 3, endIndex: 3 + anchor.length });
});

test("anchor lookup never selects half of a UTF-16 pair", () => {
  const document = documentWith("A🧪B\n");
  for (const half of "🧪".split("")) {
    assert.throws(() => locateUniqueText(document, half), { code: "INVALID_ANCHOR" });
  }
  assert.deepEqual(locateUniqueText(document, "🧪"), { tabId: "t.0", startIndex: 2, endIndex: 4 });
});

test("rejects missing and duplicate anchors", () => {
  assert.throws(() => locateUniqueText(documentWith("none\n"), "anchor"), { code: "ANCHOR_EXPIRED" });
  assert.throws(() => locateUniqueText(documentWith("anchor anchor\n"), "anchor"), { code: "ANCHOR_EXPIRED" });
});

test("finds anchors in nested document tabs", () => {
  const anchor = "nested-anchor";
  const document = {
    tabs: [{
      tabProperties: { tabId: "parent" },
      documentTab: { body: { content: [] } },
      childTabs: [{
        tabProperties: { tabId: "child" },
        documentTab: {
          body: {
            content: [{
              paragraph: {
                elements: [{ startIndex: 7, textRun: { content: `${anchor}\n` } }],
              },
            }],
          },
        },
      }],
    }],
  };
  assert.deepEqual(
    locateUniqueText(document, anchor, "child"),
    { tabId: "child", startIndex: 7, endIndex: 7 + anchor.length },
  );
});

test("an anchor cannot manufacture a tab identity or fall back from a damaged child to the first tab", () => {
  const parent = documentWith("other\n").tabs[0];
  const child = documentWith("marker\n").tabs[0];
  const document = { tabs: [{ ...parent, childTabs: [child] }] };
  for (const tabId of [undefined, "", "t.0", null, ["child"], "child/child"]) {
    child.tabProperties = { tabId };
    assert.throws(() => locateUniqueText(document, "marker"), { code: "INVALID_DOCUMENT_TAB_ID" });
  }
  child.tabProperties = { tabId: "t.1" };
  for (const tabId of ["", null, false, ["t.1"]]) {
    assert.throws(() => locateUniqueText(document, "marker", tabId), { code: "INVALID_DOCUMENT_TAB_ID" });
  }
  const legacy = child.documentTab;
  assert.equal(locateUniqueText(legacy, "marker").startIndex, 1);
  assert.throws(() => locateUniqueText(legacy, "marker", "t.1"), { code: "INVALID_DOCUMENT_TAB_ID" });
  assert.throws(() => locateUniqueText({ ...legacy, tabs: {} }, "marker"), { code: "INVALID_DOCUMENT_TAB_ID" });
});

test("finds an anchor split across contiguous Google Docs text runs", () => {
  const document = {
    tabs: [{
      tabProperties: { tabId: "t.0" },
      documentTab: {
        body: {
          content: [{
            paragraph: {
              elements: [
                { startIndex: 1, textRun: { content: "before ⟦FD-Ab3x" } },
                { startIndex: 16, textRun: { content: "Y9Cd7kLm9Pq2Rs4Tu⟧ after\n" } },
              ],
            },
          }],
        },
      },
    }],
  };
  const anchor = "⟦FD-Ab3xY9Cd7kLm9Pq2Rs4Tu⟧";
  assert.deepEqual(
    locateUniqueText(document, anchor, "t.0"),
    { tabId: "t.0", startIndex: 8, endIndex: 8 + anchor.length },
  );
});

test("invalid text coordinates cannot create a target or conceal a second marker", () => {
  for (const startIndex of [-1, 1.25, "1", null, undefined, Number.MAX_SAFE_INTEGER - 2]) {
    const document = documentWith("marker");
    const elements = document.tabs[0].documentTab.body.content[0].paragraph.elements;
    elements[0].startIndex = startIndex;
    assert.throws(() => locateUniqueText(document, "marker"), { code: "INVALID_FIELD_RANGE" });
    elements.push({ startIndex: 20, textRun: { content: "marker" } });
    assert.throws(() => locateUniqueText(document, "marker"), { code: "INVALID_FIELD_RANGE" });
  }
  const document = documentWith("marker");
  const tab = document.tabs[0].documentTab;
  tab.footnotes = { "": tab.body };
  delete tab.body;
  assert.throws(() => locateUniqueText(document, "marker"), { code: "INVALID_FIELD_RANGE" });
});

test("empty runs keep a contiguous anchor intact while embedded objects still interrupt it", () => {
  const document = documentWith("mark");
  const elements = document.tabs[0].documentTab.body.content[0].paragraph.elements;
  elements.push({ startIndex: 5, textRun: { content: "" } }, { startIndex: 5, textRun: { content: "er" } });
  assert.deepEqual(locateUniqueText(document, "marker"), { tabId: "t.0", startIndex: 1, endIndex: 7 });
  elements[1] = { startIndex: 5, inlineObjectElement: {} };
  assert.throws(() => locateUniqueText(document, "marker"), { code: "ANCHOR_EXPIRED" });
  for (const content of [null, undefined, ["text"]]) {
    elements[1] = { startIndex: 5, textRun: { content } };
    assert.throws(() => locateUniqueText(document, "marker"), { code: "INVALID_FIELD_RANGE" });
  }
});

test("finds anchors in header, footer, and footnote segments", () => {
  for (const [collection, segmentId] of [
    ["headers", "header-1"],
    ["footers", "footer-1"],
    ["footnotes", "footnote-1"],
  ]) {
    const document = {
      tabs: [{
        tabProperties: { tabId: "t.0" },
        documentTab: {
          body: { content: [] },
          [collection]: {
            [segmentId]: {
              content: [{
                paragraph: {
                  elements: [{ startIndex: 2, textRun: { content: "segment-anchor\n" } }],
                },
              }],
            },
          },
        },
      }],
    };
    assert.deepEqual(
      locateUniqueText(document, "segment-anchor", "t.0"),
      { tabId: "t.0", segmentId, startIndex: 2, endIndex: 16 },
    );
  }
});

test("batch atomically replaces the anchor with linked active data", () => {
  const field = buildCitationField([{
    itemKey: "HVG8QRU8",
    itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
    localItemId: 4321,
    itemData: { type: "article-journal", title: "Fixture" },
    options: {},
  }], {
    fieldId: "Ab3xY9",
    citationId: "Cite123456",
    renderedText: "1",
    documentData: { dataVersion: 4 },
  });
  const batch = buildActiveFieldBatch({ tabId: "t.0", startIndex: 4, endIndex: 20 }, field, {
    requiredRevisionId: "revision-fixture",
  });
  assert.deepEqual(batch.requests[0], {
    deleteContentRange: { range: { tabId: "t.0", startIndex: 4, endIndex: 20 } },
  });
  assert.equal(batch.requests[1].insertText.text, "1");
  const linkedStyle = batch.requests.find(request => request.updateTextStyle?.textStyle.link).updateTextStyle;
  assert.equal(linkedStyle.textStyle.link.url, field.linkUrl);
  assert.equal(linkedStyle.textStyle.baselineOffset, "SUPERSCRIPT");
  assert.ok(batch.requests.filter(request => request.createNamedRange).every(request => request.createNamedRange.range.startIndex === 4));
  assert.deepEqual(batch.writeControl, { requiredRevisionId: "revision-fixture" });
});

test("insertion can retain existing preference carriers without adding duplicate document ranges", () => {
  const opaque = ' { "dataVersion" : 4, "unknown" : [1e1, -0] }\n';
  const field = buildCitationField([{
    itemKey: "HVG8QRU8",
    itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
    itemData: { type: "article-journal", title: "Fixture" },
    options: {},
  }], { fieldId: "Ab3xY9", citationId: "Cite123456", documentData: opaque });
  const anchor = { tabId: "child", segmentId: "footnote-1", startIndex: 4, endIndex: 20 };
  const options = { requiredRevisionId: "revision-fixture", superscript: false };
  const first = buildActiveFieldBatch(anchor, field, options);
  const included = buildActiveFieldBatch(anchor, field, { ...options, includeDocumentData: true });
  const retained = buildActiveFieldBatch(anchor, field, { ...options, includeDocumentData: false });
  assert.deepEqual(included, first);
  assert.deepEqual(retained.requests, first.requests.filter(request => !request.createNamedRange?.name.startsWith("Z_D")));
  assert.deepEqual(retained.requests.filter(request => request.createNamedRange).map(request => request.createNamedRange.name), field.fieldRangeNames);
  assert.equal(first.requests.filter(request => request.createNamedRange?.name.startsWith("Z_D")).length, field.documentRangeNames.length);
  assert.ok(retained.requests.some(request => request.insertText?.text === field.renderedText));
  assert.ok(retained.requests.some(request => request.updateTextStyle?.textStyle.link?.url === field.linkUrl));
  assert.deepEqual(retained.writeControl, { requiredRevisionId: "revision-fixture" });
  assert.equal(field.documentData, opaque);
});

test("non-superscript citation uses the Docs API normal baseline value", () => {
  const field = buildCitationField([{
    itemKey: "HVG8QRU8",
    itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
    itemData: { id: 4321, type: "article-journal", title: "Fixture" },
    options: {},
  }], { fieldId: "Ab3xY9", citationId: "Cite123456", renderedText: "(Fixture, 2006)", superscript: false });
  const batch = buildActiveFieldBatch({ tabId: "t.0", startIndex: 4, endIndex: 20 }, field, {
    requiredRevisionId: "revision-fixture", superscript: false,
  });
  const linkedStyle = batch.requests.find(request => request.updateTextStyle?.textStyle.link).updateTextStyle;
  assert.equal(linkedStyle.textStyle.baselineOffset, "NONE");
  assert.equal(linkedStyle.fields.includes("baselineOffset"), true);
});

test("active-field writes override the Docs default link color within the field", () => {
  const field = buildCitationField([{
    itemKey: "HVG8QRU8",
    itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
    itemData: { type: "article-journal", title: "Fixture" },
    options: {},
  }], { fieldId: "Ab3xY9", citationId: "Cite123456", renderedText: "(Fixture, 2006)" });
  const anchor = { tabId: "t.0", segmentId: "footnote-1", startIndex: 4, endIndex: 20 };
  const fontSize = { magnitude: 12, unit: "PT" };
  const options = { textStyle: { fontSize } };
  const existing = { ...field, range: anchor, code: field.fieldCode, entries: [] };
  const replacement = buildReplaceFieldTextRequests(existing, "<i>Fixture</i> 🧪 2006", options);
  const bibliography = buildReplaceFieldTextRequests({ ...existing, code: 'BIBL {"uncited":[]}' }, "<i>Fixture</i> 🧪 2006", options);
  const cases = [
    ["numeric insertion", buildActiveFieldBatch(anchor, { ...field, renderedText: "1" }, options).requests, { ...anchor, endIndex: 5 }],
    ["author-year insertion", buildActiveFieldBatch(anchor, field, { ...options, superscript: false }).requests, { ...anchor, endIndex: 4 + field.renderedText.length }],
    ["refresh or edit", replacement.requests, replacement.range],
    ["bibliography update", bibliography.requests, bibliography.range],
    ["placeholder conversion", buildConvertPlaceholdersRequests([{ range: anchor }], [field]), anchor],
  ];
  const inheritedColor = { color: { rgbColor: { red: 0.6, green: 0, blue: 0 } } };
  const defaultLinkColor = { color: { rgbColor: { red: 0, green: 0.3, blue: 0.8 } } };
  const black = { color: { rgbColor: { red: 0, green: 0, blue: 0 } } };
  for (const [label, requests, range] of cases) {
    const styles = Array.from({ length: range.endIndex + 1 }, () => ({ foregroundColor: inheritedColor, fontSize }));
    for (const { updateTextStyle: update } of requests) {
      if (!update) continue;
      assert.equal(update.range.tabId, range.tabId);
      assert.equal(update.range.segmentId, range.segmentId);
      const mask = update.fields.split(",");
      for (let index = update.range.startIndex; index < update.range.endIndex; index++) {
        // The Docs API applies link defaults unless overridden in the same request.
        if (mask.includes("link") && update.textStyle.link) {
          styles[index].foregroundColor = defaultLinkColor;
          styles[index].underline = true;
        }
        for (const key of mask) styles[index][key] = update.textStyle[key];
      }
    }
    for (let index = range.startIndex; index < range.endIndex; index++) {
      assert.deepEqual(styles[index].foregroundColor, black, label);
      assert.deepEqual(styles[index].link, { url: field.linkUrl }, label);
      assert.deepEqual(styles[index].fontSize, fontSize, label);
    }
    assert.deepEqual(styles[range.startIndex - 1].foregroundColor, inheritedColor, label);
    assert.deepEqual(styles[range.endIndex].foregroundColor, inheritedColor, label);
    if (["refresh or edit", "bibliography update"].includes(label)) {
      assert.equal(styles[range.startIndex].italic, true, label);
      assert.equal(styles[range.startIndex + 7].italic, false, label);
    }
  }
});

test("preserves segment identity in every request range and location", () => {
  const field = buildCitationField([{
    itemKey: "HVG8QRU8",
    itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
    itemData: { id: 4321, type: "article-journal", title: "Fixture" },
    options: {},
  }], {
    fieldId: "Ab3xY9",
    citationId: "Cite123456",
    renderedText: "1",
  });
  const batch = buildActiveFieldBatch({
    tabId: "child",
    segmentId: "footnote-1",
    startIndex: 2,
    endIndex: 16,
  }, field);
  assert.deepEqual(batch.requests[0].deleteContentRange.range, {
    tabId: "child",
    segmentId: "footnote-1",
    startIndex: 2,
    endIndex: 16,
  });
  assert.deepEqual(batch.requests[1].insertText.location, {
    tabId: "child",
    segmentId: "footnote-1",
    index: 2,
  });
  assert.ok(batch.requests.slice(2).every((request) => {
    const requestRange = request.updateTextStyle?.range ?? request.createNamedRange?.range;
    return requestRange.tabId === "child" && requestRange.segmentId === "footnote-1";
  }));
});

test("omits optional tab and segment properties for legacy single-tab documents", () => {
  const field = buildCitationField([{
    itemKey: "HVG8QRU8",
    itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
    itemData: { id: 4321, type: "article-journal", title: "Fixture" },
    options: {},
  }], {
    fieldId: "Ab3xY9",
    citationId: "Cite123456",
    renderedText: "1",
  });
  const batch = buildActiveFieldBatch({ startIndex: 2, endIndex: 16 }, field);
  assert.deepEqual(batch.requests[0].deleteContentRange.range, { startIndex: 2, endIndex: 16 });
  assert.deepEqual(batch.requests[1].insertText.location, { index: 2 });
});
