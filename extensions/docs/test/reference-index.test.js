import test from "node:test";
import assert from "node:assert/strict";
import { crossReference, parseFigures, figureQuery } from "../packages/extension/src/figure-references.js";
import {
  referenceDocument, referenceProject, searchFigures, searchPapers, literalMatches, locationText, excerpt,
} from "../packages/extension/src/reference-index.js";
import { documentFixture, exampleLines, supplement, exampleUri, otherUri, data } from "./fixtures/reference-documents.js";

const project = (...documents) => referenceProject(documents.map(referenceDocument));
const main = () => documentFixture(exampleLines);

test("smart search treats figure numbers as identities, panels and grouped ranges as mentions", () => {
  const p = project(main(), supplement());
  const match = text => searchFigures(p, text).map(g => [g.label, g.mentions.length, g.captions.length]);
  assert.deepEqual(match("Fig. 1"), [["Fig. 1", 3, 1]]);
  assert.deepEqual(match("Figure 1b"), [["Fig. 1", 1, 1]]);
  assert.deepEqual(match("Fig. 1D"), []);
  assert.deepEqual(match("Fig. 2"), [["Fig. 2", 2, 1]]);
  assert.deepEqual(match("Figs. 1–3").map(([name]) => name), ["Fig. 1", "Fig. 2", "Fig. 3"]);
  assert.deepEqual(match("Fig. 3, 1, 2"), match("Figs. 1–3"));
  assert.deepEqual(match("Fig. 1b and Fig. 1"), match("Fig. 1"));
  assert.deepEqual(match("Fig. 1 and Fig. 1b"), match("Fig. 1"));
  assert.deepEqual(match("Fig. 1b and Fig. 1d"), match("Fig. 1b"));
  assert.deepEqual(match("Fig. 9999"), []);
  for (const text of ["Supplementary Fig. 1", "Fig. S1", "supp. fig.1", "Supplementary\u00a0Figure\u00a01"]) {
    assert.deepEqual(match(text), [["Supplementary Fig. 1", 1, 1]]);
  }
  assert.deepEqual(match("Sampling locations"), [["Supplementary Fig. 1", 1, 1]]);
  assert.deepEqual(match("SAMPLING\u00a0locations"), match("sampling locations"));
  assert.deepEqual(searchFigures(p, ""), p.groups);
  assert.deepEqual(searchPapers(p, ""), [...p.papers.values()]);
  assert.equal(match("Table 1")[0][1], 0);
  assert.equal(p.issues.filter(i => i.code === "uncited").length, 1);
  assert.ok(!p.issues.some(i => ["targetMismatch", "missingCaption", "outOfOrder"].includes(i.code)));
  assert.equal(project(main()).issues.filter(i => i.code === "missingCaption").length, 2);
  assert.throws(() => project(main(), main()), /distinct/);
});

test("literal results match mixed spaces, punctuation, case and original UTF-16 offsets", () => {
  const p = project(main(), supplement());
  for (const input of ["supplementary Fig. 1", "Supplementary\u00a0FIG.\u00a01"]) {
    const matches = literalMatches(p, input);
    assert.equal(matches.length, 3);
    assert.equal(locationText(p, matches[0]), "Supplementary\u00a0Fig. 1");
    assert.equal(excerpt(p, matches[0]).before, "See also ");
    assert.equal(excerpt(p, matches[0], 4).after, " and");
  }
  assert.deepEqual(literalMatches(p, " "), []);
  assert.equal(literalMatches(p, "Fig.", 1).length, 1);
  assert.equal(literalMatches(p, "(Lee et al., 2022)").length, 1);
  assert.equal(literalMatches(p, "Figx 1").length, 0);
  assert.equal(literalMatches(project(documentFixture(["İ🐦 Fig. 1"])), "fig. 1")[0].from, 4);
});

test("parsing is bounded, separates panels and table numbers and leaves prose alone", () => {
  const refs = s => parseFigures(s).map(f => [f.kind, f.number, f.panels]);
  assert.deepEqual(refs("Tables S2–S4 and 6"), [2, 3, 4, 6].map(n => ["suppTable", n, ""]));
  assert.deepEqual(refs("Figs. 1a, b, c and 2(d)"), [["figure", 1, "abc"], ["figure", 2, "d"]]);
  assert.deepEqual(refs("Tables 3, 4, and 6; 9"), [3, 4, 6, 9].map(n => ["table", n, ""]));
  assert.deepEqual(refs("Fig. 1, 2020"), [["figure", 1, ""]]);
  assert.deepEqual(refs("Tablespoons 3, configuration 2, Fig. 1.2, Fig. 0, Table 42nd"), []);
  assert.ok(parseFigures("Fig. 4-1")[0].invalid);
  assert.equal(refs("Fig. 1–99999").length, 2);
  assert.throws(() => refs("Fig. 1 ".repeat(4100)), RangeError);
  assert.equal(figureQuery("Fig. 1 shows"), undefined);
  assert.equal(parseFigures("Fig. 1 shows")[0].caption, false);
  assert.equal(parseFigures("Table 2 Distribution", [{ bold: true, from: 0, to: 7 }])[0].caption, true);
  assert.equal(crossReference("#unknown_1"), undefined);
  assert.equal(crossReference("https://example.org/#fig_x"), undefined);
  assert.deepEqual(crossReference("https://docs.google.com/document/d/" + "synthetic/edit?tab=t.1#stabl_x"),
    { kind: "suppTable", key: "x", caption: true });
});

test("references keep links across split runs, tab nesting, non-text, tables and segments", () => {
  const doc = documentFixture([["See ", { text: "Supple", link: "#sfi_a" }, { text: "mentary Fig. 2", link: "#sfi_a" }, "b."]]);
  const tab = doc.tabs[0];
  const nested = tab.documentTab.body.content;
  tab.documentTab.body.content = [{ table: { tableRows: [{ tableCells: [{ content: nested }] }] } }];
  const other = documentFixture(["Break", "Supplementary Fig. 2. Caption", "   "]).tabs[0];
  other.tabProperties.tabId = "t.1";
  other.documentTab.body.content[0].paragraph.paragraphStyle = { namedStyleType: "HEADING_1" };
  const footnote = documentFixture(["See Fig. 5"]).tabs[0].documentTab.body;
  footnote.content[0].paragraph.elements.unshift({}, { startIndex: 0, inlineObjectElement: {} });
  other.documentTab.footnotes = { ft: footnote };
  tab.childTabs = [other];
  const p = project(doc);
  const g = p.figures.get("suppFigure:2");
  assert.equal(g.mentions[0].linked, true);
  assert.equal(g.mentions[0].panels, "b");
  assert.equal(p.documents[0].paragraphs[g.captions[0].p].section, "Break");
  assert.equal(p.documents[0].paragraphs.at(-1).segmentId, "ft");
});

test("checks first-use order independently of caption position, duplicate, missing and mismatched targets", () => {
  const p = project(documentFixture([
    "Figure 1. A", [{ text: "Fig. 2", link: "#figur_b" }, ". B"], "Figure 2. B",
    ["See ", { text: "Fig. 2", link: "#fig_a" }, " then ", { text: "Fig. 1", link: "#fig_b" }],
    "See Figure 7–5", "Also Fig. 2", "See Fig. 2",
  ]));
  for (const code of ["outOfOrder", "duplicateCaption", "missingCaption", "targetMismatch", "style", "plainReference", "invalidRange"]) {
    assert.ok(p.issues.some(i => i.code === code), code);
  }
  assert.equal(p.issues.find(i => i.code === "outOfOrder").id, "figure:1");
  assert.equal(p.issues.filter(i => i.code === "targetMismatch").length, 2);
});

test("the literature index expands clusters without losing section, options or exact library identity", () => {
  const p = project(main());
  assert.equal(p.papers.size, 2);
  const paper = p.papers.get(exampleUri);
  assert.equal(paper.label, "Lee et al. 2022");
  assert.equal(paper.abstract, data.abstract);
  assert.equal(paper.mentions.length, 2);
  assert.equal(paper.mentions[1].options[0].locator, "4");
  assert.equal(paper.mentions[0].editable, true);
  assert.equal(locationText(p, paper.mentions[0]), "(Lee et al., 2022)");
  assert.deepEqual(paper.mentions[1].uris, [exampleUri, otherUri]);
  assert.equal(p.documents[0].paragraphs[paper.mentions[1].p].section, "Results");
  for (const query of ["Journal of examples", "2022", "Lin", data.DOI, "field"]) {
    assert.equal(searchPapers(p, query)[0].uri, exampleUri);
  }
  assert.equal(searchPapers(p, "2018")[0].uri, otherUri);
  assert.equal(p.issues.some(i => i.code === "brokenField"), false);
});

test("checks retain other citations after damaged chunks and distinguish missing, duplicate and unsupported records", () => {
  const doc = documentFixture([
    [{ text: "1", fieldId: "CORRUP", items: [{}], corrupted: true }],
    [{ text: "2", fieldId: "ORPHAN" }],
    [{ text: "3", fieldId: "BROKEN", items: [{}], link: "" }],
    [{ text: "4", fieldId: "OTHER1", items: [{ uri: otherUri, itemData: { type: "article-journal", DOI: "https://doi.org/10.1234/EXAMPLE" } }] }],
    [{ text: "5", fieldId: "NOKEYS", items: [{ uri: "unknown" }] }],
    [{ text: "6", fieldId: "NOWORK", items: [{}], kind: "BIBL {}" }],
    [{ text: "7", fieldId: "EMPTY1", items: [{}], kind: "OTHER" }],
  ]);
  const p = project(doc);
  for (const code of ["brokenField", "orphanLink", "duplicateDoi", "unsupportedField", "metadata"]) {
    assert.ok(p.issues.some(i => i.code === code), code);
  }
  assert.equal(p.papers.get(exampleUri).mentions[0].editable, false);
  assert.deepEqual(p.papers.get(otherUri).missing, ["title", "author", "year", "volume", "pages"]);
  assert.ok(!p.issues.some(i => i.fieldId === "NOWORK"));
  assert.equal(p.issues.find(i => i.fieldId === "CORRUP").p, 0);
});

test("a copied rendering is a candidate only, excluding live citations, unrelated links and bare numbers", () => {
  const doc = documentFixture([
    exampleLines[1], "Again (Lee\u00a0et al., 2022).", "Unrelated (Smith, 2022).",
    [{ text: "(Lee et al., 2022)", link: "https://example.org" }],
    [{ text: "(Lee et al., 2022)", fieldId: "BAD123", items: [{}], link: "" }],
    [{ text: "[4–6]", fieldId: "BBB123", items: [{}] }, " and [4–6]"],
    [{ text: "2", fieldId: "CCC123", items: [{}] }, " and 2"],
  ]);
  const p = project(doc);
  const copies = p.issues.filter(issue => issue.code === "plainCitation");
  assert.deepEqual(copies.map(i => locationText(p, i)), ["(Lee\u00a0et al., 2022)", "[4–6]"]);
  assert.equal(p.papers.get(exampleUri).mentions.length, 4);
  assert.equal(p.issues.filter(i => i.code === "brokenField").length, 1);
});

test("grouped references preserve first-use order and report spelling or linkage once per surface span", () => {
  const p = project(documentFixture([
    "Figure 1. A", "Figure 2. B", "Figure 3. C", "See Figs. 3, 1,\u00a0and 2.", "See Fig. 4–8.",
  ]));
  assert.deepEqual(p.issues.filter(i => i.code === "outOfOrder").map(i => i.id), ["figure:1", "figure:2"]);
  assert.equal(p.issues.filter(i => i.code === "plainReference").length, 2);
  const pair = parseFigures("Figs. 1 and S1", [{ from: 0, to: 7, link: { url: "#fig_main" } },
    { from: 12, to: 14, link: { url: "#sfi_extra" } }]);
  assert.deepEqual(pair.map(x => x.key), ["main", "extra"]);
});
