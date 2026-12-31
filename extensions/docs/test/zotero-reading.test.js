import test from "node:test";
import assert from "node:assert/strict";
import { readCitedItem, searchLibrary, supplyAbstracts } from "../packages/core/src/zotero-reading.js";
import { exampleUri, otherUri } from "./fixtures/reference-documents.js";

function record(key, data = {}, library = { type: "user", id: 12 }) {
  return { key, library, data: { key, ...data } };
}
const main = record("ABCD2345", { itemType: "journalArticle", title: "Local example", date: "2020", creators: [{ lastName: "Test" }],
  DOI: "https://doi.org/10.1234/Example", abstractNote: "Local abstract", extra: "not shared" });
const note = record("3456DEFG", { parentItem: main.key, itemType: "note", note: "<p>Hello &amp; &lt;world&gt;</p>" });
const pdf = record("4567FGHJ", { parentItem: main.key, itemType: "attachment", contentType: "application/pdf", title: "Paper", path: "private" });
const hl = record("5678GHJK", { parentItem: pdf.key, itemType: "annotation", annotationText: "Highlight", annotationComment: "Look again", annotationPageLabel: "3" });
function mock(...replies) {
  const calls = [];
  return { calls, async fetch(url, init) {
    calls.push(url);
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers["Zotero-API-Version"], "3");
    assert.equal(init.cache, "no-store");
    assert.ok(url.startsWith("http://127.0.0.1:23119/api/"));
    const r = replies.shift();
    return r instanceof Response ? r : Response.json(r, { headers: { "x-zotero-version": "9.0" } });
  } };
}

test("the local lookup returns bounded plain text and exact PDF links, without file paths or source markup", async () => {
  const options = mock(main, [note, pdf], [hl]);
  const item = await readCitedItem(exampleUri, options);
  assert.equal(item.abstract, main.data.abstractNote);
  assert.deepEqual(item.notes, ["Hello & <world>"]);
  assert.deepEqual(item.pdfs, [{ key: pdf.key, title: "Paper" }]);
  assert.deepEqual(item.highlights, [{ key: pdf.key, annotation: hl.key, page: "3", text: "Highlight", comment: "Look again" }]);
  assert.doesNotMatch(JSON.stringify(item), /private|not shared|<p>/);
  assert.match(options.calls[2], /4567FGHJ\/children\?limit=100/);
  const abstract = mock(main);
  assert.deepEqual(await readCitedItem(exampleUri, { ...abstract, abstractOnly: true }), { abstract: main.data.abstractNote });
  assert.equal(abstract.calls.length, 1);
  const cap = await readCitedItem(exampleUri, mock(main, [...Array(13).fill(note), ...Array(5).fill(pdf)],
    Array(40).fill(hl), [], [], [record(hl.key, { parentItem: pdf.key, itemType: "other" })]));
  assert.ok(cap.truncated);
  assert.equal(cap.notes.length, 12);
  assert.equal(cap.highlights.length, 36);
  assert.equal(cap.pdfs.length, 4);
});

test("out-of-order attachment reads preserve PDF order, highlights and parent identities", async () => {
  const second = record("6789HJKL", { ...pdf.data, key: "6789HJKL" });
  const another = record("789AJKLM", { ...hl.data, key: "789AJKLM", parentItem: second.key, annotationText: "Second" });
  const firstReply = Promise.withResolvers(), options = mock(main, [pdf, second], [hl], [another]);
  const result = await readCitedItem(exampleUri, {
    async fetch(url, init) {
      const response = await options.fetch(url, init);
      if (url.includes("/" + pdf.key + "/children")) await firstReply.promise;
      if (url.includes("/" + second.key + "/children")) firstReply.resolve();
      return response;
    },
    timeoutMs: 1000,
  });
  assert.equal(options.calls.length, 4);
  assert.deepEqual(result.highlights.map(h => [h.key, h.annotation, h.text]),
    [[pdf.key, hl.key, "Highlight"], [second.key, another.key, "Second"]]);
});

test("the local library uses fixed endpoint paths and treats metadata as display data", async () => {
  const options = mock([main, note]);
  const result = await searchLibrary({ query: "A & B" }, options);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].uri, exampleUri);
  assert.equal(result.items[0].doi, "10.1234/example");
  assert.match(options.calls[0], /users\/0\/items\/top\?q=A\+%26\+B&/);
  const group = mock([record("BCDE6789", {}, { id: 34, type: "group" })]);
  assert.equal((await searchLibrary({ query: "demo", libraryUri: "http://zotero.org/groups/34" }, group)).items[0].uri, otherUri);
  assert.match(group.calls[0], /groups\/34\//);
  await assert.rejects(searchLibrary({ query: "A & B" }, mock({})), { code: "INVALID_ITEM_DATA" });
  await assert.rejects(searchLibrary({ query: " " }), { code: "INVALID_REQUEST" });
  await assert.rejects(searchLibrary({ query: "search", token: "x" }), { code: "UNEXPECTED_PROPERTY" });
});

test("mismatched libraries, parents, errors and redirects are rejected", async () => {
  const reject = (opts, code) => assert.rejects(readCitedItem(exampleUri, opts), { code });
  await reject(mock({ ...main, library: { type: "group", id: 12 } }), "LIBRARY_MISMATCH");
  await reject(mock(record("ABCD5678")), "INVALID_ITEM_DATA");
  await reject(mock({ ...main, deleted: 1 }), "INVALID_ITEM_DATA");
  await reject(mock(main, {}), "INVALID_ITEM_DATA");
  await reject(mock(main, [record(note.key, { parentItem: "ABCD5678" })]), "INVALID_ITEM_DATA");
  await reject(mock(Response.redirect("https://example.invalid/")), "ZOTERO_API_ERROR");
  await reject(mock(new Response(null, { status: 404 })), "ITEM_NOT_FOUND");
  await reject(mock(new Response("{}")), "ZOTERO_API_ERROR");
  await reject({ fetch() { throw new Error("no API"); } }, "ZOTERO_UNAVAILABLE");
  await reject({ signal: AbortSignal.abort(), fetch: assert.fail }, "CANCELLED");
  await reject({ timeoutMs: 0, fetch: async () => new Promise(() => {}) }, "ZOTERO_TIMEOUT");
  await assert.rejects(readCitedItem("file:///test"), { code: "INVALID_REQUEST" });
});

test("MCP requests only missing abstracts once per identity and marks unavailable records", async () => {
  const rows = [{ itemUri: exampleUri }, { itemUri: otherUri }, { itemUri: exampleUri }, { abstract: "embedded" }];
  const lookups = [];
  const result = await supplyAbstracts({ rows }, { remaining: () => 20000 }, async (uri, options) => {
    assert.ok(options.abstractOnly);
    lookups.push(uri);
    if (uri === otherUri) throw new Error("group unavailable");
    return { abstract: "A".repeat(6020) };
  });
  assert.deepEqual(lookups, [exampleUri, otherUri]);
  assert.equal(result.rows[0].abstract.length, 6000);
  assert.equal(result.rows[2].abstractSource, "zotero");
  assert.equal(result.rows[1].abstractSource, "unavailable");
});
