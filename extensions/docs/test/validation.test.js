import test from "node:test";
import assert from "node:assert/strict";
import {
  anchorText,
  citationSelection,
  citationStyleId,
  documentId,
  documentTabId,
  exactObject,
  libraryUri,
} from "../packages/core/src/index.js";

test("accepts exact Zotero identity and citation options", () => {
  const value = citationSelection({
    libraryUri: "http://zotero.org/users/123456",
    itemKey: "HVG8QRU8",
    options: { locator: "12", label: "page", suppressAuthor: true },
  });
  assert.equal(value.library.id, "123456");
  assert.equal(value.itemKey, "HVG8QRU8");
  assert.deepEqual(value.options, { locator: "12", label: "page", suppressAuthor: true });
});

test("citation option text preserves complete Unicode and rejects broken UTF-16", () => {
  for (const field of ["prefix", "suffix", "locator", "label"]) {
    const select = text => citationSelection({
      libraryUri: "http://zotero.org/groups/42", itemKey: "HVG8QRU8", options: { [field]: text },
    });
    assert.equal(select("表 📚").options[field], "表 📚");
    for (const invalid of ["x\ud800", "\udc00", 2]) {
      assert.throws(() => select(invalid), { code: "INVALID_REQUEST" });
    }
  }
});

test("style IDs must identify a style within the advertised URL length", () => {
  const base = "http://www.zotero.org/styles/";
  const longest = base.padEnd(256, "a");
  assert.equal(citationStyleId(longest), longest);
  for (const invalid of [longest + "a", base + ".", base + "..", null]) {
    assert.throws(() => citationStyleId(invalid), { code: "INVALID_STYLE_ID" });
  }
});

test("accepts exact single-paragraph replacement text and rejects unsafe markers", () => {
  const marker = "[Zotero: Fixture 2006, key HVG8QRU8]";
  assert.equal(anchorText(marker), marker);
  assert.equal(anchorText("引用🧪"), "引用🧪");
  for (const invalid of ["", "   ", "line\nbreak", "tab\tcharacter", "nul\u0000character", "\ud83e", "\uddea", "x".repeat(1025), 42]) {
    assert.throws(() => anchorText(invalid), { code: "INVALID_ANCHOR_TEXT" });
  }
});

test("validates Google document and document-tab identifiers without ambiguity", () => {
  assert.equal(documentId("1Abc_def-Ghijk"), "1Abc_def-Ghijk");
  assert.equal(documentTabId("t.0-child"), "t.0-child");
  assert.throws(() => documentId("../secrets"), { code: "INVALID_DOCUMENT_ID" });
  assert.throws(() => documentTabId("browser tab 7"), { code: "INVALID_DOCUMENT_TAB_ID" });
  assert.equal(
    citationStyleId("https://www.zotero.org/styles/nature"),
    "http://www.zotero.org/styles/nature",
  );
  assert.throws(() => citationStyleId("https://example.com/style"), { code: "INVALID_STYLE_ID" });
});

test("rejects ambiguous identities and unexpected fields", () => {
  assert.throws(() => libraryUri("http://zotero.org/users/current"), { code: "INVALID_LIBRARY_URI" });
  assert.throws(
    () => citationSelection({ libraryUri: "http://zotero.org/users/123", itemKey: "HVG8QRU8", title: "guess" }),
    { code: "UNEXPECTED_PROPERTY" },
  );
  assert.throws(() => exactObject({ shell: "rm" }, [], "request"), { code: "UNEXPECTED_PROPERTY" });
});
