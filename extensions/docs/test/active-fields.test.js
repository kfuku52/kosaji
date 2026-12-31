import test from "node:test";
import assert from "node:assert/strict";
import {
  bibliographyParagraphStyleRequests,
  buildCitationField,
  buildInsertRichTextRequests,
  buildReplaceFieldTextRequests,
  buildPreserveDocumentDataRequests,
  buildRetargetDocumentDataRequests,
  buildSetFieldCodeRequests,
  documentDataRecord,
  decodeNamedRanges,
  encodeNamedRanges,
  fieldText,
  listActiveFields,
  listCitationPlaceholders,
  parseSafeHtml,
  requireIsolatedFieldRange,
  requireIsolatedFieldRanges,
  safeFieldSummary,
  validateDocumentDataString,
} from "../packages/core/src/index.js";

test("bulk range checks agree with individual checks across nested, touching and disjoint containers", () => {
  const field = (startIndex, endIndex, tabId, segmentId) => ({ range: { startIndex, endIndex, tabId, segmentId } });
  const fields = [
    field(8, 10), field(1, 12), field(4, 5), field(12, 15), field(12, 14, "t.1"),
    field(2, 6, "t.1", "fn"), field(2, 4, "t.1", "fn"), field(15, 19),
  ];
  const before = structuredClone(fields);
  for (let mask = 1; mask < 1 << fields.length; mask++) {
    const chosen = fields.filter((_, i) => mask & (1 << i));
    let unsafe = false;
    try { for (const f of chosen) requireIsolatedFieldRange(fields, f); }
    catch (error) { assert.equal(error.code, "INVALID_FIELD_RANGE"); unsafe = true; }
    const bulk = () => requireIsolatedFieldRanges(fields, chosen);
    if (unsafe) assert.throws(bulk, { code: "INVALID_FIELD_RANGE" });
    else assert.doesNotThrow(bulk);
  }
  assert.deepEqual(fields, before);
});

function fixtureDocument(fieldId = "Ab3xY9") {
  const field = buildCitationField([{
    itemKey: "HVG8QRU8",
    itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
    zoteroVersion: "9.0.6",
    itemData: { id: 999999999, type: "article-journal", title: "Private fixture title" },
    options: { locator: "7" },
  }], {
    fieldId,
    citationId: "Citation01",
    renderedText: "1",
  });
  const names = [...field.fieldRangeNames, ...field.documentRangeNames];
  const namedRanges = Object.fromEntries(names.map((name, index) => [
    name,
    {
      name,
      namedRanges: [{
        namedRangeId: `range-${index}`,
        name,
        ranges: [{ startIndex: 8, endIndex: 9 }],
      }],
    },
  ]));
  return {
    revisionId: "revision",
    tabs: [{
      tabProperties: { tabId: "t.0" },
      documentTab: {
        namedRanges,
        body: {
          content: [{
            paragraph: {
              elements: [{
                startIndex: 1,
                endIndex: 13,
                textRun: { content: "prefix 1 end\n" },
              }],
            },
          }],
        },
      },
    }],
  };
}

function appendCitationField(document, fieldId, citationItems, startIndex) {
  const code = `ITEM CSL_CITATION ${JSON.stringify({ citationItems })}`;
  const namedRanges = document.tabs[0].documentTab.namedRanges;
  for (const [index, name] of encodeNamedRanges(`Z_F${fieldId}`, code).entries()) {
    namedRanges[name] = {
      namedRanges: [{ name, namedRangeId: `${fieldId}-${index}`, ranges: [{ startIndex, endIndex: startIndex + 1 }] }],
    };
  }
}

test("lists active fields with exact identities but no item metadata", () => {
  const document = fixtureDocument();
  const fields = listActiveFields(document);
  assert.equal(fields.length, 1);
  assert.equal(fields[0].fieldId, "Ab3xY9");
  assert.equal(fields[0].kind, "citation");
  assert.deepEqual(fields[0].items, [{
    libraryUri: "http://zotero.org/users/123456",
    itemKey: "HVG8QRU8",
    options: { locator: "7" },
  }]);
  const summary = safeFieldSummary(fields[0]);
  assert.deepEqual(summary.itemKeys, ["HVG8QRU8"]);
  assert.equal(JSON.stringify(summary).includes("Private fixture title"), false);
  assert.equal(fieldText(document, fields[0]), "1");
});

test("keeps citation fields with unknown identities opaque and uses a later exact URI", () => {
  const document = fixtureDocument();
  appendCitationField(document, "Local1", [{ uris: ["http://zotero.org/users/local/7/items/HVG8QRU8"] }], 10);
  appendCitationField(document, "NoUri1", [{ itemData: { title: "Private fixture title" } }], 12);
  appendCitationField(document, "Mixed1", [
    { uris: ["http://zotero.org/groups/123/items/HVG8QRU8"] },
    { uris: ["http://zotero.org/users/local/7/items/HVG8QRU8"] },
  ], 14);
  appendCitationField(document, "Later1", [{ uris: [
    "http://zotero.org/users/local/7/items/HVG8QRU8",
    "http://zotero.org/groups/456/items/HVG8QRU8",
  ] }], 16);
  const fields = listActiveFields(document);
  assert.equal(fields.filter((field) => field.kind === "unmanagedCitation").length, 3);
  assert.equal(fields.find((field) => field.fieldId === "Local1").items.length, 0);
  assert.match(fields.find((field) => field.fieldId === "Local1").code, /^ITEM CSL_CITATION /);
  assert.deepEqual(safeFieldSummary(fields.find((field) => field.fieldId === "Later1")).selections, [{
    libraryUri: "http://zotero.org/groups/456", itemKey: "HVG8QRU8",
  }]);
});

test("an oversized Zotero cluster stays intact without blocking other citation listings", () => {
  const document = fixtureDocument();
  const items = Array.from({ length: 33 }, (_, i) => ({ uris: [`http://zotero.org/groups/${i + 1}/items/HVG8QRU8`] }));
  appendCitationField(document, "Fits32", items.slice(0, 32), 10);
  appendCitationField(document, "Over33", items, 12);
  const fields = listActiveFields(document);
  const regular = fields.filter(field => field.kind === "citation").map(safeFieldSummary);
  assert.deepEqual(regular.map(field => field.selections.length), [1, 32]);
  const large = fields.find(field => field.fieldId === "Over33");
  assert.equal(large.kind, "unmanagedCitation");
  assert.deepEqual(large.items, []);
  assert.equal(large.code, "ITEM CSL_CITATION " + JSON.stringify({ citationItems: items }));
});

test("unsupported options keep the complete field opaque without dropping or coercing a locator", () => {
  const document = fixtureDocument();
  const uris = ["http://zotero.org/users/987/items/ABCDEFGH"];
  const valid = { uris, locator: "頁 7", prefix: "参照 🐧", "suppress-author": false };
  const bad = [{ prefix: "broken\udfff" }, { locator: "x".repeat(129) }, { label: ["page"] },
    { suffix: "x".repeat(257) }, { "suppress-author": "false" }, { locator: 3 }];
  appendCitationField(document, "Usable", [valid], 10);
  bad.forEach((extra, index) => appendCitationField(document, "Wrong" + index, [valid, { uris, ...extra }], 11 + index));
  const fields = listActiveFields(document);
  const managed = fields.filter(field => field.kind === "citation").map(safeFieldSummary);
  assert.deepEqual(managed.map(item => item.fieldId), ["Ab3xY9", "Usable"]);
  assert.deepEqual(managed[1].selections[0].options, { prefix: "参照 🐧", locator: "頁 7", suppressAuthor: false });
  for (const [index, extra] of bad.entries()) {
    const field = fields.find(item => item.fieldId === "Wrong" + index);
    assert.equal(field.kind, "unmanagedCitation");
    assert.equal(field.code, "ITEM CSL_CITATION " + JSON.stringify({ citationItems: [valid, { uris, ...extra }] }));
  }
});

test("reuses text runs for fields in the same document segment", () => {
  let contentReads = 0;
  const content = [{
    paragraph: {
      elements: [{
        startIndex: 1,
        endIndex: 7,
        textRun: { content: "abcdef" },
      }],
    },
  }];
  const document = {
    tabs: [{
      tabProperties: { tabId: "t.0" },
      documentTab: {
        body: {
          get content() {
            contentReads += 1;
            return content;
          },
        },
      },
    }],
  };
  assert.equal(fieldText(document, { range: { tabId: "t.0", startIndex: 1, endIndex: 4 } }), "abc");
  assert.equal(fieldText(document, { range: { tabId: "t.0", startIndex: 4, endIndex: 7 } }), "def");
  assert.equal(contentReads, 1);
});

test("field text never mixes overlapping body, header, footer or footnote offsets", () => {
  for (const tabbed of [false, true]) {
    const segment = content => ({ content: [{ paragraph: { elements: [
      { startIndex: 1, endIndex: content.length + 1, textRun: { content } },
    ] } }] });
    const data = { body: segment("BODY"), headers: { header: segment("HEAD") },
      footers: { footer: segment("FOOT") }, footnotes: { note: segment("NOTE") } };
    const document = tabbed ? { tabs: [{ tabProperties: { tabId: "t.0" }, documentTab: data }] } : data;
    for (const [segmentId, expected] of [[undefined, "BODY"], ["header", "HEAD"], ["footer", "FOOT"], ["note", "NOTE"]]) {
      assert.equal(fieldText(document, { range: { ...(tabbed ? { tabId: "t.0" } : {}), segmentId, startIndex: 1, endIndex: 5 } }), expected);
    }
  }
});

test("fields follow indexed tab topology, including child tabs, not random tab IDs", () => {
  const first = fixtureDocument();
  const child = fixtureDocument("Child1");
  const last = fixtureDocument("Last01");
  first.tabs[0].tabProperties = { tabId: "t.z", index: 0 };
  child.tabs[0].tabProperties = { tabId: "t.y", index: 0 };
  last.tabs[0].tabProperties = { tabId: "t.a", index: 1 };
  first.tabs[0].childTabs = child.tabs;
  assert.deepEqual(listActiveFields({ tabs: [last.tabs[0], first.tabs[0]] }).map(f => f.range.tabId), ["t.z", "t.y", "t.a"]);
});

test("rich-text clipping, explicit breaks and nested normal styles stay inside the field", () => {
  const field = listActiveFields(fixtureDocument())[0];
  for (const make of [html => buildReplaceFieldTextRequests(field, html), html => buildInsertRichTextRequests(field.range, html)]) {
    const clipped = make("<i>🧪A\n</i>");
    assert.equal(clipped.text, "🧪A");
    assert.ok(clipped.requests.filter(r => r.updateTextStyle).every(r => r.updateTextStyle.range.endIndex <= clipped.range.endIndex));
    const reset = make('<b><i><u><sup>A<span style="font-style: normal; font-weight: normal; text-decoration: none; vertical-align: baseline">B</span>C</sup></u></i></b>');
    const normal = reset.requests.find(r => r.updateTextStyle?.range.startIndex === reset.range.startIndex + 1);
    assert.deepEqual(normal.updateTextStyle.textStyle, { bold: false, italic: false, underline: false, baselineOffset: "NONE" });
  }
  assert.equal(parseSafeHtml("<p>First<br><br>Second</p>").text, "First\n\nSecond");
  assert.equal(parseSafeHtml("<p><br>A<br><br></p>").text, "\nA\n\n");
});

test("replaces field text and code with bounded rich-text requests", () => {
  const field = listActiveFields(fixtureDocument())[0];
  const rich = parseSafeHtml("<div><b>One</b> &amp; <i>Two</i></div><div><sup>3</sup></div>");
  assert.equal(rich.text, "One & Two\n3");
  assert.ok(rich.runs.some((run) => run.bold));
  assert.ok(rich.runs.some((run) => run.italic));
  assert.ok(rich.runs.some((run) => run.superscript));

  const replacement = buildReplaceFieldTextRequests(
    { ...field, code: "BIBL {\"uncited\":[]}" },
    "<div>Entry one</div><div><i>Entry two</i></div>",
  );
  assert.equal(replacement.text, "Entry one\nEntry two");
  assert.ok(replacement.requests.some((request) => request.deleteContentRange));
  assert.ok(replacement.requests.some((request) => request.updateTextStyle?.textStyle?.italic));
  assert.ok(replacement.requests.some((request) => request.createNamedRange?.name.startsWith("Z_FAb3xY9")));

  const codeRequests = buildSetFieldCodeRequests(field, "ITEM CSL_CITATION {}");
  assert.ok(codeRequests.some((request) => request.deleteNamedRange));
  assert.ok(codeRequests.some((request) => request.createNamedRange));
});

test("duplicate chunks retain all range IDs and require identical normalized geometry", () => {
  const document = fixtureDocument();
  const ranges = document.tabs[0].documentTab.namedRanges;
  const name = Object.keys(ranges).find(key => key.startsWith("Z_F"));
  const copy = structuredClone(ranges[name].namedRanges[0]);
  copy.namedRangeId = "duplicate";
  copy.ranges[0].tabId = "ignored-in-favor-of-container";
  ranges[name].namedRanges.push(copy);
  const [field] = listActiveFields(document);
  assert.ok(field.entries.some(entry => entry.namedRangeId === "duplicate"));
  assert.equal(field.range.tabId, "t.0");
  field.range.endIndex++;
  assert.equal(field.entries[0].ranges[0].endIndex, 9);
  copy.ranges[0].segmentId = "footnote";
  assert.throws(() => listActiveFields(document), { code: "INVALID_FIELD_RANGE" });
});

test("invalid active-field carriers cannot be hidden by a valid sibling chunk", () => {
  const name = "Z_FAb3xY9000";
  const range = { startIndex: 1, endIndex: 2 };
  const valid = { name, namedRangeId: "first", ranges: [range] };
  const document = entry => ({ namedRanges: { [name]: { namedRanges: [valid, entry] } } });
  for (const invalid of [null, { name: "Z_FOther1000" }, { namedRangeId: "" }, { ranges: [] },
    { ranges: {} }, { ranges: [{ ...range, startIndex: -1 }] },
    { ranges: [{ ...range, endIndex: Number.MAX_SAFE_INTEGER + 1 }] },
    { ranges: [{ ...range, segmentId: 7 }] }, { ranges: [{ ...range, tabId: false }] }]) {
    const entry = invalid && { ...valid, namedRangeId: "second", ...invalid };
    assert.throws(() => listActiveFields(document(entry)), { code: "INVALID_FIELD_RANGE" });
  }
  for (const group of [null, { namedRanges: [] }, { namedRanges: {} }]) {
    assert.throws(() => listActiveFields({ namedRanges: { [name]: group } }), { code: "INVALID_FIELD_RANGE" });
    assert.deepEqual(listActiveFields({ namedRanges: { unrelated: group } }), []);
  }
});

test("missing preference carrier identities block writes without hiding independent fields", () => {
  const document = fixtureDocument();
  const ranges = document.tabs[0].documentTab.namedRanges;
  const name = Object.keys(ranges).find(key => key.startsWith("Z_D"));
  const carrier = ranges[name].namedRanges[0];
  ranges[name].namedRanges.push({ ...carrier, namedRangeId: "" });
  assert.equal(listActiveFields(document).length, 1);
  assert.throws(() => documentDataRecord(document), { code: "INVALID_DOCUMENT_DATA" });
});

test("rejects malformed active-field identities and unsafe HTML size", () => {
  const document = fixtureDocument();
  const name = Object.keys(document.tabs[0].documentTab.namedRanges)
    .find((entry) => entry.startsWith("Z_F"));
  document.tabs[0].documentTab.namedRanges[name].namedRanges[0].ranges[0].endIndex = 8;
  assert.throws(() => listActiveFields(document), { code: "INVALID_FIELD_RANGE" });
  const malformedCodeDocument = fixtureDocument();
  const malformedName = encodeNamedRanges("Z_FBroken", "ITEM CSL_CITATION {")[0];
  malformedCodeDocument.tabs[0].documentTab.namedRanges[malformedName] = { namedRanges: [{
    name: malformedName, namedRangeId: "malformed-code", ranges: [{ startIndex: 10, endIndex: 11 }],
  }] };
  assert.throws(() => listActiveFields(malformedCodeDocument), { code: "INVALID_FIELD_CODE" });
  assert.throws(() => parseSafeHtml("x".repeat(1024 * 1024 + 1)), { code: "INVALID_FIELD_TEXT" });
});

test("keeps rich-text ranges aligned across literal newlines", () => {
  const rich = parseSafeHtml("one\n\n\n<b>two</b>");
  assert.equal(rich.text, "one\n\n\ntwo");
  assert.deepEqual(rich.runs, [{ start: 6, end: 9, bold: true }]);
  const update = buildInsertRichTextRequests(
    { tabId: "t.0", startIndex: 10, endIndex: 11 },
    "one\n\n\n<b>two</b>",
  );
  const bold = update.requests.find((request) => (
    request.updateTextStyle?.textStyle?.bold === true
  ));
  assert.equal(bold.updateTextStyle.range.startIndex, 16);
  assert.equal(bold.updateTextStyle.range.endIndex, 19);
});

test("ignores pretty-print whitespace at block boundaries with exact UTF-16 styles", () => {
  const html = '<div class="bibliography">\n  <div><b>First 🧪</b> reference.</div>\n  <div><i>Second</i> reference.</div>\n</div>\n';
  const rich = parseSafeHtml(html);
  assert.equal(rich.text, "First 🧪 reference.\nSecond reference.");
  assert.deepEqual(rich.runs, [
    { start: 0, end: 8, bold: true },
    { start: 20, end: 26, italic: true },
  ]);
  const field = listActiveFields(fixtureDocument())[0];
  const update = buildReplaceFieldTextRequests(field, html);
  assert.equal(update.range.endIndex, field.range.startIndex + rich.text.length);
  for (const run of rich.runs) {
    const key = run.bold ? "bold" : "italic";
    const request = update.requests.find(entry => entry.updateTextStyle?.textStyle?.[key] === true);
    assert.equal(request.updateTextStyle.range.startIndex, field.range.startIndex + run.start);
    assert.equal(request.updateTextStyle.range.endIndex, field.range.startIndex + run.end);
  }
});

test("preserves inline spaces, explicit breaks and nonbreaking spaces in block HTML", () => {
  const rich = parseSafeHtml("\n <p>\n <b>One</b> <i>Two</i><br>Three&nbsp;</p>\n <li>Four\u00a0</li>\n");
  assert.equal(rich.text, "One Two\nThree\u00a0\nFour\u00a0");
  assert.deepEqual(rich.runs, [
    { start: 0, end: 3, bold: true },
    { start: 4, end: 7, italic: true },
  ]);
  assert.equal(parseSafeHtml("<b>One</b>\n\n<i>Two</i>").text, "One\n\nTwo");
});

test("applies writable bibliography settings without read-only tab stops", () => {
  const [request] = bibliographyParagraphStyleRequests(
    { startIndex: 2, endIndex: 20 },
    {
      firstLineIndent: -720,
      indent: 720,
      lineSpacing: 240,
      entrySpacing: 240,
      tabStops: [],
    },
  );
  assert.deepEqual(request.updateParagraphStyle.paragraphStyle, {
    indentFirstLine: { magnitude: 0, unit: "PT" },
    indentStart: { magnitude: 36, unit: "PT" },
    lineSpacing: 100,
    spaceBelow: { magnitude: 12, unit: "PT" },
  });
  assert.equal(request.updateParagraphStyle.fields, "indentFirstLine,indentStart,lineSpacing,spaceBelow");
});

test("combines bibliography body and first-line indents before converting and bounding", () => {
  for (const [firstLineIndent, indent, expected] of [[360, 720, 54], [-720, 360, -18], [20000, 20000, 720]]) {
    const [request] = bibliographyParagraphStyleRequests(
      { startIndex: 2, endIndex: 20 },
      { firstLineIndent, indent, lineSpacing: 240, entrySpacing: 0, tabStops: [] },
    );
    assert.equal(request.updateParagraphStyle.paragraphStyle.indentFirstLine.magnitude, expected);
  }
});

test("does not silently ignore unsupported bibliography tab stops", () => {
  assert.throws(() => bibliographyParagraphStyleRequests(
    { startIndex: 2, endIndex: 20 },
    { firstLineIndent: -720, indent: 720, lineSpacing: 240, entrySpacing: 240, tabStops: [720] },
  ), { code: "UNSUPPORTED_BIBLIOGRAPHY_STYLE" });
});

test("rich-text insertion and replacement clear inherited styles before applying runs", () => {
  const field = listActiveFields(fixtureDocument())[0];
  const fontSize = { magnitude: 12, unit: "PT" };
  const options = { textStyle: { fontSize } };
  for (const make of [html => buildReplaceFieldTextRequests(field, html, options), html => buildInsertRichTextRequests(field.range, html, options)]) {
    const batch = make("<b>Bold</b> <i>Italic</i> Plain <sup>2</sup><sub>3</sub>");
    const styles = Array.from({ length: batch.text.length }, () => ({ bold: true, italic: true, underline: true, baselineOffset: "SUPERSCRIPT", fontSize }));
    for (const { updateTextStyle: update } of batch.requests) {
      if (!update) continue;
      for (let index = update.range.startIndex; index < update.range.endIndex; index++) {
        for (const key of update.fields.split(",")) styles[index - batch.range.startIndex][key] = update.textStyle[key];
      }
    }
    const plain = styles[batch.text.indexOf("Plain")];
    assert.equal(plain.bold, false);
    assert.equal(plain.italic, false);
    assert.equal(plain.underline, false);
    assert.equal(plain.baselineOffset, "NONE");
    assert.deepEqual(plain.fontSize, fontSize);
    assert.equal(styles[0].bold, true);
    assert.equal(styles[batch.text.indexOf("Italic")].italic, true);
    assert.equal(styles.at(-2).baselineOffset, "SUPERSCRIPT");
    assert.equal(styles.at(-1).baselineOffset, "SUBSCRIPT");
  }
});

test("accepts Zotero XML document data and describes rejected data without exposing it", () => {
  assert.equal(validateDocumentDataString("<data data-version=\"3\"/>"), "<data data-version=\"3\"/>");
  assert.equal(validateDocumentDataString("<data><prefs/></data>"), "<data><prefs/></data>");
  assert.throws(() => validateDocumentDataString("<data><prefs/></other>"),
    { code: "INVALID_DOCUMENT_DATA", message: "Citation document data is invalid (received markup of length 22)." });
  assert.throws(() => validateDocumentDataString("[1,2]"),
    { code: "INVALID_DOCUMENT_DATA", message: "Citation document data is invalid (received a JSON array of length 5)." });
  assert.throws(() => validateDocumentDataString("{broken"),
    { code: "INVALID_DOCUMENT_DATA", message: /unparsable JSON-like text of length 7/ });
  assert.equal(validateDocumentDataString("{\"style\":{}}"), "{\"style\":{}}");
});

test("reads XML preferences stored in Zotero named ranges without rewriting them", () => {
  const document = fixtureDocument();
  const ranges = document.tabs[0].documentTab.namedRanges;
  for (const name of Object.keys(ranges).filter((name) => name.startsWith("Z_D"))) delete ranges[name];
  const value = '<data data-version="3"><session id="Fixture01"/></data>';
  for (const [index, name] of encodeNamedRanges("Z_D", value).entries()) {
    ranges[name] = { namedRanges: [{ name, namedRangeId: `data-${index}`, ranges: [{ startIndex: 8, endIndex: 9 }] }] };
  }
  assert.equal(documentDataRecord(document).value, value);
});

function preferenceCarrierMap(value, suffix, range) {
  return Object.fromEntries(encodeNamedRanges("Z_D", value).map((name, index) => [name, {
    name, namedRanges: [{ name, namedRangeId: `${suffix}-${index}`, ranges: [{ ...range }] }],
  }]));
}

test("retargets all duplicate preference carriers to one exact opaque value on the replacement range", () => {
  const raw = ` \n{ "prefs" : { "fieldType" : "Http" }, "unknown" : [1e1, -0, "😀", "${"α".repeat(600)}"] }\t`;
  const first = preferenceCarrierMap(raw, "first", { startIndex: 8, endIndex: 9 });
  const duplicate = preferenceCarrierMap(raw, "duplicate", { startIndex: 30, endIndex: 40 });
  const nested = preferenceCarrierMap(raw, "nested", { segmentId: "footnote-1", startIndex: 2, endIndex: 4 });
  for (const name of Object.keys(first)) {
    first[name].namedRanges.push(...duplicate[name].namedRanges, first[name].namedRanges[0]);
  }
  const document = { tabs: [{ tabProperties: { tabId: "parent" }, documentTab: { namedRanges: first },
    childTabs: [{ tabProperties: { tabId: "child" }, documentTab: { namedRanges: nested } }] }] };
  const before = structuredClone(document);
  const replacementRange = { tabId: "child", segmentId: "footnote-1", startIndex: 2, endIndex: 15 };
  const requests = buildRetargetDocumentDataRequests(document, replacementRange);
  const deletedIds = requests.beforeRequests.map(request => request.deleteNamedRange.namedRangeId);
  assert.equal(deletedIds.length, encodeNamedRanges("Z_D", raw).length * 3);
  assert.equal(new Set(deletedIds).size, deletedIds.length);
  assert.deepEqual(new Set(deletedIds), new Set(Object.values(first).flatMap(entry => entry.namedRanges)
    .concat(Object.values(nested).flatMap(entry => entry.namedRanges)).map(entry => entry.namedRangeId)));
  const created = requests.afterRequests.map(request => request.createNamedRange);
  assert.equal(created.length, encodeNamedRanges("Z_D", raw).length);
  assert.equal(decodeNamedRanges("Z_D", created.map(entry => entry.name)), raw);
  assert.ok(created.every(entry => entry.range.tabId === "child" && entry.range.segmentId === "footnote-1"
    && entry.range.startIndex === 2 && entry.range.endIndex === 15));
  replacementRange.endIndex = 100;
  assert.ok(created.every(entry => entry.range.endIndex === 15));
  assert.deepEqual(document, before);
});

test("preference retargeting survives deletion of the sole carrier during a shorter replacement", () => {
  const document = fixtureDocument();
  const namedRanges = document.tabs[0].documentTab.namedRanges;
  for (const name of Object.keys(namedRanges).filter(name => name.startsWith("Z_D"))) delete namedRanges[name];
  const raw = ' \r\n<data data-version="3" unknown="unchanged"><session id="Fixture03"/></data>\t';
  Object.assign(namedRanges, preferenceCarrierMap(raw, "preference", { startIndex: 8, endIndex: 18 }));
  const field = { ...listActiveFields(document)[0], range: { tabId: "t.0", startIndex: 8, endIndex: 18 } };
  const replacement = buildReplaceFieldTextRequests(field, "😀");
  const retarget = buildRetargetDocumentDataRequests(document, replacement.range);
  const batch = [...retarget.beforeRequests, ...replacement.requests, ...retarget.afterRequests];
  const deleteTextIndex = batch.findIndex(request => request.deleteContentRange);
  const firstCreatePreferenceIndex = batch.findIndex(request => request.createNamedRange?.name.startsWith("Z_D"));
  assert.ok(deleteTextIndex >= retarget.beforeRequests.length);
  assert.ok(firstCreatePreferenceIndex > deleteTextIndex);
  const survivingRanges = new Map(Object.values(namedRanges).flatMap(entry => entry.namedRanges)
    .map(entry => [entry.namedRangeId, structuredClone(entry)]));
  let nextId = 0;
  for (const request of batch) {
    if (request.deleteNamedRange) survivingRanges.delete(request.deleteNamedRange.namedRangeId);
    if (request.deleteContentRange) {
      const removed = request.deleteContentRange.range;
      // The sole preferences carrier would disappear with the replaced text.
      for (const [id, entry] of survivingRanges) {
        if (entry.ranges.every(range => range.startIndex >= removed.startIndex && range.endIndex <= removed.endIndex)) {
          survivingRanges.delete(id);
        }
      }
    }
    if (request.createNamedRange) {
      const { name, range } = request.createNamedRange;
      const id = `created-${nextId++}`;
      survivingRanges.set(id, { name, namedRangeId: id, ranges: [{ ...range }] });
    }
  }
  const preferenceRanges = [...survivingRanges.values()].filter(entry => entry.name.startsWith("Z_D"));
  assert.equal(decodeNamedRanges("Z_D", preferenceRanges.map(entry => entry.name)), raw);
  assert.equal(preferenceRanges.length, encodeNamedRanges("Z_D", raw).length);
  assert.deepEqual(preferenceRanges[0].ranges, [{ tabId: "t.0", startIndex: 8, endIndex: 10 }]);
});

test("retargeting does not create invented preferences and validates target and source data", () => {
  const target = { startIndex: 8, endIndex: 10 };
  assert.deepEqual(buildRetargetDocumentDataRequests({ tabs: [] }, target), { beforeRequests: [], afterRequests: [] });
  for (const range of [null, {}, { startIndex: -1, endIndex: 10 }, { startIndex: 8, endIndex: 8 },
    { startIndex: 8, endIndex: Infinity }, { startIndex: 8, endIndex: Number.MAX_SAFE_INTEGER + 1 },
    { startIndex: 8, endIndex: 10, tabId: 1 }, { startIndex: 8, endIndex: 10, segmentId: null }]) {
    assert.throws(() => buildRetargetDocumentDataRequests({ tabs: [] }, range), { code: "INVALID_FIELD_RANGE" });
  }
  for (const invalid of ["{broken", "[]", "plain text"]) {
    assert.throws(() => buildRetargetDocumentDataRequests({ namedRanges: preferenceCarrierMap(invalid, "invalid", target) }, target),
      { code: "INVALID_DOCUMENT_DATA" });
  }
  const malformed = preferenceCarrierMap('{"dataVersion":4}', "missing-id", target);
  delete Object.values(malformed)[0].namedRanges[0].namedRangeId;
  assert.throws(() => buildRetargetDocumentDataRequests({ namedRanges: malformed }, target), { code: "INVALID_DOCUMENT_DATA" });
  const emptyId = preferenceCarrierMap('{"dataVersion":4}', "empty-id", target);
  Object.values(emptyId)[0].namedRanges[0].namedRangeId = "";
  assert.throws(() => buildRetargetDocumentDataRequests({ namedRanges: emptyId }, target), { code: "INVALID_DOCUMENT_DATA" });
});

test("explicit native preference updates replace the raw value without creating duplicate carriers", () => {
  const original = ' { "style" : { "unknown" : true }, "number" : 1e1 }\n';
  const updated = ' \r\n<data data-version="3" unknown="native"><prefs/></data>\t';
  const document = { namedRanges: preferenceCarrierMap(original, "original", { startIndex: 8, endIndex: 10 }) };
  const target = { startIndex: 8, endIndex: 12 };
  const result = buildRetargetDocumentDataRequests(document, target, { documentData: updated });
  assert.deepEqual(result.beforeRequests, buildRetargetDocumentDataRequests(document, target).beforeRequests);
  assert.equal(decodeNamedRanges("Z_D", result.afterRequests.map(request => request.createNamedRange.name)), updated);
  assert.equal(documentDataRecord(document).value, original);
  const newDocument = buildRetargetDocumentDataRequests({ tabs: [] }, target, { documentData: updated });
  assert.deepEqual(newDocument.beforeRequests, []);
  assert.equal(decodeNamedRanges("Z_D", newDocument.afterRequests.map(request => request.createNamedRange.name)), updated);
  for (const data of [null, "", "{broken", "[]", "plain text"]) {
    assert.throws(() => buildRetargetDocumentDataRequests(document, target, { documentData: data }), { code: "INVALID_DOCUMENT_DATA" });
  }
});

test("preserves preferences only when deleted text overlaps a carrier in the same tab and segment", () => {
  const value = ' { "dataVersion" : 4, "unknown" : "unchanged" }\n';
  const document = { tabs: [{ tabProperties: { tabId: "child" }, documentTab: {
    namedRanges: preferenceCarrierMap(value, "preference", { segmentId: "footnote-1", startIndex: 8, endIndex: 18 }),
  } }] };
  const replacementRange = { tabId: "child", segmentId: "footnote-1", startIndex: 9, endIndex: 12 };
  const expected = buildRetargetDocumentDataRequests(document, replacementRange);
  for (const deletedRange of [
    { tabId: "child", segmentId: "footnote-1", startIndex: 9, endIndex: 10 },
    { tabId: "child", segmentId: "footnote-1", startIndex: 1, endIndex: 30 },
    { tabId: "child", segmentId: "footnote-1", startIndex: 17, endIndex: 19 },
  ]) {
    assert.deepEqual(buildPreserveDocumentDataRequests(document, deletedRange, replacementRange), expected);
  }
  for (const deletedRange of [
    { tabId: "other", segmentId: "footnote-1", startIndex: 9, endIndex: 10 },
    { tabId: "child", segmentId: "footnote-2", startIndex: 9, endIndex: 10 },
    { tabId: "child", startIndex: 9, endIndex: 10 },
    { tabId: "child", segmentId: "footnote-1", startIndex: 1, endIndex: 8 },
    { tabId: "child", segmentId: "footnote-1", startIndex: 18, endIndex: 20 },
  ]) {
    assert.deepEqual(buildPreserveDocumentDataRequests(document, deletedRange, replacementRange), { beforeRequests: [], afterRequests: [] });
  }
  assert.deepEqual(buildPreserveDocumentDataRequests({ tabs: [] }, { startIndex: 1, endIndex: 2 }, replacementRange),
    { beforeRequests: [], afterRequests: [] });
  assert.throws(() => buildPreserveDocumentDataRequests(document,
    { tabId: "child", segmentId: "footnote-1", startIndex: 9, endIndex: 10 }, { startIndex: 9, endIndex: 9 }),
  { code: "INVALID_FIELD_RANGE" });
  assert.throws(() => buildPreserveDocumentDataRequests(document, { startIndex: -1, endIndex: 2 }, replacementRange),
    { code: "INVALID_FIELD_RANGE" });
});

test("field text clips ordered runs, gaps and UTF-16 boundaries across nested structures", () => {
  const paragraph = elements => ({ paragraph: { elements } });
  const run = (startIndex, endIndex, content) => ({ startIndex, endIndex, textRun: { content } });
  const document = { body: { content: [
    paragraph([run(1, 4, "A🧪")]),
    { table: { tableRows: [{ tableCells: [{ content: [paragraph([run(6, 9, "BCD")])] }] }] } },
    { tableOfContents: { content: [paragraph([run(9, 12, "EFG")])] } },
  ] } };
  for (const [startIndex, endIndex, expected] of [
    [2, 8, "🧪BC"], [3, 4, "\uddea"], [4, 6, ""], [8, 10, "DE"],
    [1, 12, "A🧪BCDEFG"], [12, 13, ""], [0, 1, ""],
  ]) assert.equal(fieldText(document, { range: { startIndex, endIndex } }), expected);
});

test("field text retains traversal order for nonmonotonic start or end boundaries", () => {
  const run = (startIndex, endIndex, content) => ({ startIndex, endIndex, textRun: { content } });
  for (const elements of [
    [run(10, 13, "DEF"), run(1, 4, "ABC")],
    [run(1, 10, "ABCDEFGHI"), run(3, 6, "xyz")],
  ]) {
    const document = { body: { content: [{ paragraph: { elements } }] } };
    assert.equal(fieldText(document, { range: { startIndex: 1, endIndex: 14 } }), elements.map(entry => entry.textRun.content).join(""));
    assert.equal(fieldText(document, { range: { startIndex: 7, endIndex: 9 } }), elements[0].startIndex === 1 ? "GH" : "");
  }
});

test("placeholder lookup rejects duplicates even when the total matches the requested count", () => {
  const run = (id, startIndex) => ({
    startIndex, endIndex: startIndex + 1,
    textRun: { content: "x", textStyle: { link: { url: "https://www.zotero.org/?" + id } } }
  });
  const elements = [run("A", 1), run("A", 2), run("A", 5)];
  const document = { body: { content: [{ paragraph: { elements } }] } };
  assert.throws(() => listCitationPlaceholders(document, ["A", "B"]), { code: "PLACEHOLDER_NOT_FOUND" });
  elements[2] = run("B", 5);
  const matches = listCitationPlaceholders(document, ["B", "A"]);
  assert.deepEqual(matches.map(match => [match.placeholderId, match.range.endIndex]), [["A", 3], ["B", 6]]);
});
