import test from "node:test";
import assert from "node:assert/strict";
import {
  buildActiveFieldBatch, buildCitationField, buildConvertPlaceholdersRequests,
  buildInsertRichTextRequests, buildRemoveFieldCodeRequests, buildReplaceFieldTextRequests,
  listCitationPlaceholders, parseSafeHtml, textStyleAt,
} from "../packages/core/src/index.js";

const black = { color: { rgbColor: { red: 0, green: 0, blue: 0 } } };
const defaults = { foregroundColor: black, fontSize: { magnitude: 10, unit: "PT" },
  weightedFontFamily: { fontFamily: "Arial", weight: 400 }, bold: false, italic: false,
  underline: false, baselineOffset: "NONE" };
const sourceStyle = { ...defaults, link: { url: "https://example.org/existing" },
  fontSize: { magnitude: 16, unit: "PT" }, weightedFontFamily: { fontFamily: "Georgia", weight: 400 },
  italic: true, strikethrough: true, smallCaps: true,
  backgroundColor: { color: { rgbColor: { red: 1, green: 1, blue: 0 } } } };

// A bounded, independently authored model of the documented Docs link effects:
// insertText inherits adjacent styling; setting a link changes defaults and
// overlapping URLs; clearing a link inherits/defaults unspecified properties.
function applyBatch(text, style, requests) {
  const cells = [{ text: "", style: defaults }, ...text.split("").map((text, index) => ({ text,
    style: structuredClone(Array.isArray(style) ? style[index] : style) }))];
  for (const request of requests) {
    if (request.deleteContentRange) {
      const { startIndex, endIndex } = request.deleteContentRange.range;
      cells.splice(startIndex, endIndex - startIndex);
    } else if (request.insertText) {
      const { location, text } = request.insertText;
      const inherited = cells[location.index - 1]?.style ?? defaults;
      const retained = text.replace(/[\u0000-\u0008\u000c-\u001f\ue000-\uf8ff]/g, "");
      cells.splice(location.index, 0, ...retained.split("").map(text => ({ text, style: structuredClone(inherited) })));
    } else if (request.updateTextStyle) {
      const { range, textStyle, fields } = request.updateTextStyle;
      const mask = fields.split(",");
      if (mask.includes("link") && textStyle.link) {
        const expanded = new Set();
        for (let index = range.startIndex; index < range.endIndex; index++) {
          const url = cells[index]?.style.link?.url;
          if (!url) continue;
          let from = index;
          let to = index;
          while (from > 1 && cells[from - 1].style.link?.url === url && cells[from - 1].text !== "\n") from--;
          while (to + 1 < cells.length && cells[to + 1].style.link?.url === url && cells[to + 1].text !== "\n") to++;
          for (let affected = from; affected <= to; affected++) expanded.add(affected);
        }
        for (const index of expanded) cells[index].style.link = structuredClone(textStyle.link);
      }
      const preceding = cells[range.startIndex - 1]?.style;
      for (let index = range.startIndex; index < range.endIndex; index++) {
        assert.ok(cells[index], "a request must stay inside text actually retained by Docs");
        const cell = cells[index];
        if (mask.includes("link")) {
          if (textStyle.link) {
            cell.style.foregroundColor = { color: { rgbColor: { red: 0, green: 0, blue: 1 } } };
            cell.style.underline = true;
          } else {
            cell.style = structuredClone(preceding?.link ? defaults : preceding ?? defaults);
            delete cell.style.link;
          }
        }
        for (const property of mask) {
          if (textStyle[property] !== undefined) cell.style[property] = structuredClone(textStyle[property]);
          else if (defaults[property] !== undefined) cell.style[property] = structuredClone(defaults[property]);
          else delete cell.style[property];
        }
      }
    }
  }
  return cells;
}

function fixtureField(renderedText = "(Fixture, 2006)") {
  const encoded = buildCitationField([{
    itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
    itemData: { type: "article-journal", title: "Fixture" }, options: {},
  }], { fieldId: "Ab3xY9", citationId: "Citation01", renderedText });
  return { ...encoded, code: encoded.fieldCode, entries: [{ namedRangeId: "fixture-range" }],
    range: { tabId: "t.0", startIndex: 8, endIndex: 12 } };
}

test("insertion, refresh and rich text isolate links without changing neighboring URLs or fonts", () => {
  const field = fixtureField();
  const options = { superscript: false, textStyle: sourceStyle };
  const html = '<i>🧪Text</i> <a href="https://www.zotero.org/?placeholder_1">[1]</a> end';
  const cases = [
    { ...buildActiveFieldBatch(field.range, field, options), text: field.renderedText, linkUrl: field.linkUrl },
    { ...buildReplaceFieldTextRequests(field, "<i>🧪Text</i> end", options), linkUrl: field.linkUrl },
    { ...buildInsertRichTextRequests(field.range, html, options), placeholder: true },
  ];
  for (const batch of cases) {
    const cells = applyBatch("Before MARK After\n", sourceStyle, batch.requests);
    assert.equal(cells.slice(1).map(cell => cell.text).join(""), `Before ${batch.text} After\n`);
    for (const cell of [...cells.slice(1, 8), ...cells.slice(8 + batch.text.length)]) {
      assert.deepEqual(cell.style, sourceStyle, "surrounding hyperlinks and typography must stay intact");
    }
    for (const cell of cells.slice(8, 8 + batch.text.length)) {
      assert.deepEqual(cell.style.fontSize, sourceStyle.fontSize);
      assert.deepEqual(cell.style.weightedFontFamily, sourceStyle.weightedFontFamily);
      assert.deepEqual(cell.style.backgroundColor, sourceStyle.backgroundColor);
      assert.equal(cell.style.smallCaps, true);
      if (batch.linkUrl) assert.equal(cell.style.link?.url, batch.linkUrl);
    }
    if (batch.placeholder) {
      const index = batch.text.indexOf("[1]");
      assert.equal(cells[8 + index].style.link.url, "https://www.zotero.org/?placeholder_1");
      assert.equal(cells[8].style.link, undefined, "plain rich text must not retain an adjacent field link");
      assert.equal(cells.at(-8).style.link, undefined);
      assert.equal(cells[8 + index].style.underline, false);
      assert.deepEqual(cells[8 + index].style.foregroundColor, black);
    }
  }
});

test("rich text shares typography while only cursor insertion can create placeholder links", () => {
  const field = fixtureField();
  field.range.segmentId = "note";
  const placeholder = "https://www.zotero.org/?nested_2";
  const html = `P<a href="${placeholder}"><b><i><u>🧪<sub>2</sub></u></i></b></a><sup>3</sup>.`;
  const replacement = buildReplaceFieldTextRequests(field, html);
  const insertion = buildInsertRichTextRequests(field.range, html);
  for (const batch of [replacement, insertion]) {
    assert.equal(batch.text, "P🧪23.");
    const { startIndex, endIndex } = batch.range;
    for (const { updateTextStyle } of batch.requests) {
      if (!updateTextStyle) continue;
      const { range, fields } = updateTextStyle;
      assert.equal(range.tabId, "t.0");
      assert.equal(range.segmentId, "note");
      assert.ok(range.startIndex >= startIndex && range.endIndex <= endIndex);
      assert.equal(new Set(fields.split(",")).size, fields.split(",").length);
    }
    const cells = applyBatch("Before MARK After\n", sourceStyle, batch.requests).slice(startIndex, endIndex);
    for (const [i, { style }] of cells.entries()) {
      const nested = i >= 1 && i < 4;
      for (const property of ["bold", "italic", "underline"]) assert.equal(style[property], nested);
      assert.equal(style.baselineOffset, i === 3 ? "SUBSCRIPT" : i === 4 ? "SUPERSCRIPT" : "NONE");
      assert.equal(style.link?.url, batch === replacement ? field.linkUrl : nested ? placeholder : undefined);
    }
  }
});

test("small-cap names do not change spelling or spread to the rest of a bibliography on refresh", () => {
  const field = fixtureField();
  const html = '<div><span style="font-variant: small-caps">Mc<i>Kay</i>'
    + '<span style="FONT-VARIANT-CAPS: normal"> Jr.</span></span> 🧪 Study</div>'
    + '<div><span style="font-variant-caps: SMALL-CAPS">Tōno</span> 2026</div>';
  const text = "McKay Jr. 🧪 Study\nTōno 2026";
  for (const inherited of [false, true]) {
    const textStyle = { ...sourceStyle, smallCaps: inherited };
    for (const batch of [
      buildInsertRichTextRequests(field.range, html, { textStyle }),
      buildReplaceFieldTextRequests(field, html, { textStyle }),
    ]) {
      assert.equal(batch.text, text);
      const cells = applyBatch("Before MARK After\n", textStyle, batch.requests);
      const { startIndex, endIndex } = batch.range;
      assert.equal(cells[startIndex - 1].style.smallCaps, inherited);
      assert.equal(cells[endIndex].style.smallCaps, inherited);
      for (const [index, { style }] of cells.slice(startIndex, endIndex).entries()) {
        const second = text.indexOf("Tōno");
        assert.equal(style.smallCaps, index < 5 || (index >= second && index < second + 4), String(index));
        assert.equal(style.italic, index >= 2 && index < 5);
        assert.equal(style.strikethrough, true);
      }
    }
  }
  assert.deepEqual(parseSafeHtml('<span style="font-variant: oldstyle-nums">123</span>').runs, []);
});

test("placeholder conversion does not introduce link underlining", () => {
  const field = fixtureField();
  const style = { ...sourceStyle, link: { url: "https://www.zotero.org/?placeholder_1" } };
  const requests = buildConvertPlaceholdersRequests([{ range: { startIndex: 1, endIndex: 4 } }], [field]);
  const cells = applyBatch("[1]\n", style, requests);
  for (const cell of cells.slice(1, 4)) {
    assert.equal(cell.style.link.url, field.linkUrl);
    assert.equal(cell.style.underline, false);
    assert.deepEqual(cell.style.foregroundColor, black);
    assert.deepEqual(cell.style.fontSize, sourceStyle.fontSize);
  }
});

test("placeholder conversion preserves deliberately underlined runs without spreading them", () => {
  const field = fixtureField();
  const style = { ...sourceStyle, link: { url: "https://www.zotero.org/?placeholder_1" } };
  const document = { tabs: [{ tabProperties: { tabId: "t.0" }, documentTab: { body: { content: [{ paragraph: {
    elements: [
      { startIndex: 1, endIndex: 2, textRun: { content: "[", textStyle: { ...style, underline: true } } },
      { startIndex: 2, endIndex: 3, textRun: { content: "1", textStyle: style } },
      { startIndex: 3, endIndex: 4, textRun: { content: "]", textStyle: { ...style, underline: true } } },
    ],
  } }] } } }] };
  const placeholders = listCitationPlaceholders(document, ["placeholder_1"]);
  const cells = applyBatch("[1]\n", style, buildConvertPlaceholdersRequests(placeholders, [field]));
  assert.deepEqual(cells.slice(1, 4).map(cell => cell.style.underline), [true, false, true]);
  assert.ok(cells.slice(1, 4).every(cell => cell.style.link.url === field.linkUrl));
});

test("removing field code removes the active link while preserving each text run's formatting", () => {
  const field = { ...fixtureField(), range: { tabId: "t.0", startIndex: 1, endIndex: 4 } };
  const fieldStyle = { ...sourceStyle, link: { url: field.linkUrl } };
  const styles = [fieldStyle, { ...fieldStyle, bold: true, italic: false, baselineOffset: "SUPERSCRIPT" }];
  const document = { tabs: [{ tabProperties: { tabId: "t.0" }, documentTab: { body: { content: [{ paragraph: {
    elements: [
      { startIndex: 1, endIndex: 2, textRun: { content: "A", textStyle: styles[0] } },
      { startIndex: 2, endIndex: 4, textRun: { content: "🧪", textStyle: styles[1] } },
    ],
  } }] } } }] };
  const requests = buildRemoveFieldCodeRequests(field, document);
  const cells = applyBatch("A🧪\n", fieldStyle, requests);
  assert.equal(cells.slice(1).map(cell => cell.text).join(""), "A🧪\n");
  for (let index = 1; index < 4; index++) {
    const expected = { ...styles[index === 1 ? 0 : 1] };
    delete expected.link;
    assert.deepEqual(cells[index].style, expected);
  }
  assert.ok(requests.some(request => request.deleteNamedRange?.namedRangeId === "fixture-range"));
  assert.equal(requests.some(request => request.deleteContentRange || request.insertText), false);
});

test("style lookup stops at the first matching run inside nested tables", () => {
  const part = { startIndex: 1, endIndex: 3, textRun: { content: "AB", textStyle: sourceStyle } };
  const content = [
    { table: { tableRows: [{ tableCells: [{ content: [
      { tableOfContents: { content: [{ paragraph: { elements: [part] } }] } }
    ] }] }] } },
    { get paragraph() { throw new Error("read past first match"); } }
  ];
  const document = { tabs: [{ tabProperties: { tabId: "t.0" }, documentTab: { body: { content } } }] };
  const range = { startIndex: 2, endIndex: 3 };
  assert.deepEqual(textStyleAt(document, range), sourceStyle);
  delete part.textRun.textStyle;
  assert.deepEqual(textStyleAt(document, range), {});
});

test("style preservation selects the exact tab and segment and clips unlink requests", () => {
  const segment = textStyle => ({ content: [{ paragraph: { elements: [
    { startIndex: 1, endIndex: 6, textRun: { content: "ABCDE", textStyle } },
  ] } }] });
  for (const tabbed of [false, true]) {
    const bodyStyle = { fontSize: { magnitude: 12, unit: "PT" } };
    const data = { body: segment(bodyStyle), footnotes: { note: segment(sourceStyle) } };
    const document = tabbed ? { tabs: [
      { tabProperties: { tabId: "other" }, documentTab: { body: segment(defaults) } },
      { tabProperties: { tabId: "target" }, documentTab: data },
    ] } : data;
    const range = { ...(tabbed ? { tabId: "target" } : {}), segmentId: "note", startIndex: 2, endIndex: 4 };
    assert.deepEqual(textStyleAt(document, range), sourceStyle);
    assert.deepEqual(textStyleAt(document, { ...range, segmentId: undefined }), bodyStyle);
    const updates = buildRemoveFieldCodeRequests({ range, entries: [], linkUrl: sourceStyle.link.url }, document).map(request => request.updateTextStyle);
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0].range, range);
    assert.deepEqual(updates[0].textStyle.fontSize, sourceStyle.fontSize);
    assert.deepEqual(textStyleAt(document, { ...range, startIndex: 7, endIndex: 8 }), {});
    assert.throws(() => buildRemoveFieldCodeRequests({ range: { ...range, startIndex: 7, endIndex: 8 }, entries: [] }, document), { code: "INVALID_FIELD_RANGE" });
  }
});

test("unlink removes only the field's active URL and keeps ordinary hyperlinks intact", () => {
  const field = { ...fixtureField(), range: { tabId: "t.0", startIndex: 1, endIndex: 3 } };
  const fieldStyle = { ...sourceStyle, link: { url: field.linkUrl } };
  const document = { tabs: [{ tabProperties: { tabId: "t.0" }, documentTab: { body: { content: [{ paragraph: {
    elements: [
      { startIndex: 1, endIndex: 2, textRun: { content: "A", textStyle: fieldStyle } },
      { startIndex: 2, endIndex: 3, textRun: { content: "B", textStyle: sourceStyle } },
    ],
  } }] } } }] };
  const cells = applyBatch("AB\n", [fieldStyle, sourceStyle, defaults], buildRemoveFieldCodeRequests(field, document));
  assert.equal(cells[1].style.link, undefined);
  assert.deepEqual(cells[2].style, sourceStyle);
});

test("Docs-stripped text is refused before active-field or rich-text ranges are constructed", () => {
  const field = fixtureField();
  for (const text of ["A\u0000B", "A\rB", "A\u000cB", "A\ue000B", "A\uf8ffB"]) {
    assert.throws(() => fixtureField(text), { code: "INVALID_RENDERING" });
    assert.throws(() => buildActiveFieldBatch(field.range, { ...field, renderedText: text }), { code: "INVALID_RENDERING" });
  }
  for (const html of ["<i>A&#0;B</i>", "<i>A\u000cB</i>", "<i>A&#xE000;B</i>"]) {
    assert.throws(() => buildReplaceFieldTextRequests(field, html), { code: "INVALID_FIELD_TEXT" });
    assert.throws(() => buildInsertRichTextRequests(field.range, html), { code: "INVALID_FIELD_TEXT" });
  }
});

test("Docs rejects lone surrogates and rich text that splits a character across styles", () => {
  const field = fixtureField();
  for (const text of ["A\ud83e", "\uddeaB"]) {
    assert.throws(() => fixtureField(text), { code: "INVALID_RENDERING" });
    assert.throws(() => buildActiveFieldBatch(field.range, { ...field, renderedText: text }), { code: "INVALID_RENDERING" });
  }
  for (const html of ["<b>\ud83e</b>\uddea", "<i>A&#xD800;B</i>", "&#55358;<u>&#56810;</u>"]) {
    assert.throws(() => buildReplaceFieldTextRequests(field, html), { code: "INVALID_FIELD_TEXT" });
    assert.throws(() => buildInsertRichTextRequests(field.range, html), { code: "INVALID_FIELD_TEXT" });
  }
});

test("HTML carriage returns and uppercase hexadecimal entities retain correct UTF-16 styles", () => {
  const rich = parseSafeHtml("A\r\n<i>&#X1F9EA;\rB</i>");
  assert.equal(rich.text, "A\n🧪\nB");
  assert.deepEqual(rich.runs, [{ start: 2, end: 6, italic: true }]);
});

test("scientific comparisons survive rich text with quoted angle brackets and comments", () => {
  const html = '<p title="a > b">p<0.05 and x < y > 2. <i title="x < y > z">🧪</i><!-- > <b>note</b> --></p>'
    + "\n<p>n &lt; 10, p <</p>";
  const text = "p<0.05 and x < y > 2. 🧪\nn < 10, p <";
  const start = text.indexOf("🧪");
  assert.deepEqual(parseSafeHtml(html), { text, runs: [{ start, end: start + 2, italic: true }] });
  assert.equal(parseSafeHtml("<0.01").text, "<0.01");
  const field = fixtureField();
  for (const batch of [buildReplaceFieldTextRequests(field, html), buildInsertRichTextRequests(field.range, html)]) {
    assert.equal(batch.text, text);
    const italics = batch.requests.find(request => request.updateTextStyle?.textStyle.italic)?.updateTextStyle;
    assert.equal(italics.range.startIndex, field.range.startIndex + start);
    assert.equal(italics.range.endIndex, field.range.startIndex + start + 2);
    assert.equal(batch.range.endIndex, field.range.startIndex + text.length);
  }
});

test("only actual href and style attributes can format Cite text or create placeholder links", () => {
  const url = "https://www.zotero.org/?real_2";
  const other = "https://www.zotero.org/?wrong_1";
  const html = `<a data-href="${other}" data-style="font-weight:bold">A</a>`
    + `<span title='style="font-style:italic"'>B</span>`
    + `<a title='href="${other}"' HREF = "${url}" style="font-family:'Serif'; font-weight:bold">C</a>`
    + `<a href="https://example.org/" data-href="${other}">D</a>`;
  assert.deepEqual(parseSafeHtml(html), {
    text: "ABCD", runs: [{ start: 2, end: 3, bold: true, linkUrl: url }],
  });
  const { requests } = buildInsertRichTextRequests(fixtureField().range, html);
  assert.deepEqual(requests.map(r => r.updateTextStyle?.textStyle.link?.url).filter(Boolean), [url]);
});

test("empty formatting tags and void elements do not style following bibliography entries", () => {
  const html = '<img style="font-weight:bold"><span style="font-style:italic"/><a href="https://www.zotero.org/?ref"/>Plain';
  assert.deepEqual(parseSafeHtml(html), { text: "Plain", runs: [] });
});

test("citation entities preserve author names, page ranges and scientific units before computing styles", () => {
  const html = "M&uuml;ller &amp; &Eacute;vrard, &ldquo;A&ndash;B&rdquo; &mdash; "
    + "<i>🧪&Delta;&thinsp;&le;&thinsp;&minus;3&deg;C</i> &alpha;/&Alpha; &micro;m&sup2; &times; &frac12;";
  const text = "Müller & Évrard, “A–B” — 🧪Δ\u2009≤\u2009−3°C α/Α µm² × ½";
  const field = fixtureField();
  for (const batch of [buildReplaceFieldTextRequests(field, html), buildInsertRichTextRequests(field.range, html)]) {
    assert.equal(batch.text, text);
    assert.equal(batch.range.endIndex, field.range.startIndex + text.length);
    const italics = batch.requests.find(r => r.updateTextStyle?.textStyle.italic).updateTextStyle;
    assert.deepEqual(italics.range, {
      ...field.range, startIndex: field.range.startIndex + text.indexOf("🧪"),
      endIndex: field.range.startIndex + text.indexOf("C ") + 1,
    });
  }
  assert.equal(parseSafeHtml("&amp;ndash; &Eacute; &eacute; &eACUTE; &micro; &mu;").text, "&ndash; É é &eACUTE; µ μ");
  assert.deepEqual(parseSafeHtml("&LT;i&GT;&amp;alpha;&lt;/i&gt;"), { text: "<i>&alpha;</i>", runs: [] });
});

test("unknown HTML entities are preserved literally without resolving object properties", () => {
  assert.equal(parseSafeHtml("&constructor; &unknown; &amp; &quot;").text, '&constructor; &unknown; & "');
});

test("HTML void-element slash forms retain explicit line breaks and rich-text offsets", () => {
  for (const html of ["A<br/><i>🧪</i><br/>", "A<br /><i>🧪</i><br />", "A<BR/><i>🧪</i><hr/>"]) {
    const rich = parseSafeHtml(html);
    assert.equal(rich.text, "A\n🧪\n");
    assert.deepEqual(rich.runs, [{ start: 2, end: 4, italic: true }]);
  }
});
