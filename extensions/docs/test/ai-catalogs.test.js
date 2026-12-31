import test from "node:test";
import assert from "node:assert/strict";
import { searchCandidates } from "../packages/core/src/ai-search.js";
import { exampleUri } from "./fixtures/reference-documents.js";

const query = "Test & search + UK";
function mock(...responses) {
  const calls = [];
  return { calls, async fetch(url, init) {
    calls.push(new URL(url));
    assert.equal(init.redirect, "manual");
    assert.equal(init.cache, "no-store");
    if (url.startsWith("https:")) assert.equal(init.credentials, "omit");
    const data = responses.shift();
    return data instanceof Response ? data : Response.json(data, { headers: { "X-Zotero-Version": "7.5" } });
  } };
}
test("searches only the selected catalog with an encoded keyword query and an allowlisted field set", async () => {
  const z = mock([{ key: "ABCD2345", library: { type: "user", id: 12 },
    data: { key: "ABCD2345", title: "Local", itemType: "book", abstractNote: "Local abstract", note: "private" } }]);
  const local = await searchCandidates({ provider: "zotero", query }, z);
  assert.equal(z.calls[0].hostname, "127.0.0.1");
  assert.equal(z.calls[0].searchParams.get("qmode"), "everything");
  assert.equal(local.items[0].uri, exampleUri);
  assert.equal(local.items[0].abstract, "Local abstract");
  assert.doesNotMatch(JSON.stringify(local), /private/);
  const crossref = mock({ message: { items: [
    { DOI: "10.1234/Test", title: ["<b>Example</b>"], author: [{ family: "Yu" }], issued: { "date-parts": [[2007]] } },
    { DOI: "url", title: ["Invalid DOI"] }, { DOI: "10.1234/empty" }] } });
  const result = await searchCandidates({ provider: "crossref", query }, { ...crossref, signal: new AbortController().signal });
  assert.deepEqual(result.items, [{ id: "10.1234/test", provider: "crossref", doi: "10.1234/test", title: "Example", date: "2007", author: "Yu" }]);
  assert.equal(crossref.calls[0].origin, "https://api.crossref.org");
  assert.equal(crossref.calls[0].searchParams.get("query.bibliographic"), query);
  const open = mock({ results: [{ id: "https://openalex.org/W123", title: "Study", doi: "https://doi.org/10.1234/Test",
    publication_year: 2025, authorships: [{ author: { display_name: "Name" } }] },
  { id: "https://example.org/W123", title: "Wrong id" }] });
  const records = await searchCandidates({ provider: "openalex", query }, open);
  assert.equal(open.calls[0].origin, "https://api.openalex.org");
  assert.deepEqual(records.items, [{ provider: "openalex", id: "W123", title: "Study", doi: "10.1234/test", date: "2025", author: "Name" }]);
  const record = { uid: "2001", articleids: [{ idtype: "doi", value: "10.1234/TEST" }], title: "Result", authors: [{ name: "Lin" }], pubdate: "2008 Jan" };
  const pubmed = mock({ esearchresult: { idlist: ["2001"] } }, { result: { 2001: record } });
  const article = await searchCandidates({ provider: "pubmed", query }, pubmed);
  assert.equal(pubmed.calls[0].origin, "https://eutils.ncbi.nlm.nih.gov");
  assert.equal(pubmed.calls[0].searchParams.get("term"), query);
  assert.equal(pubmed.calls[1].searchParams.get("id"), "2001");
  assert.deepEqual(article.items, [{ provider: "pubmed", id: "2001", doi: "10.1234/test", title: "Result", author: "Lin", date: "2008 Jan" }]);
  assert.deepEqual((await searchCandidates({ provider: "pubmed", query }, mock({ esearchresult: { idlist: [] } }))).items, []);
});

test("no user-supplied hosts, redirects, broken IDs or credentials are followed or echoed", async () => {
  const invalid = opts => assert.rejects(searchCandidates({ provider: "pubmed", query }, opts), { code: "AI_SEARCH_FAILED" });
  await invalid(mock(new Response("", { status: 302 })));
  await invalid(mock({ esearchresult: { idlist: ["x"] } }));
  await invalid(mock({ esearchresult: { idlist: ["10"] } }, { result: { 10: { uid: "11" } } }));
  await assert.rejects(searchCandidates({ provider: "openalex", query }, mock({})), { code: "AI_SEARCH_FAILED" });
  await assert.rejects(searchCandidates({ provider: "crossref", query }, mock(null)), { code: "AI_SEARCH_FAILED" });
  await assert.rejects(searchCandidates({ provider: "https://invalid.example/", query }), { code: "INVALID_REQUEST" });
  await assert.rejects(searchCandidates({ provider: "pubmed", query: "x" }), { code: "INVALID_REQUEST" });
  await assert.rejects(searchCandidates({ provider: "pubmed", query, token: "fake" }), { code: "UNEXPECTED_PROPERTY" });
});
