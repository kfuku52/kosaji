import { exactObject, isUnicodeText } from "./validate.js";
import { invariant, KosajiError } from "./errors.js";
import { normalizeDoi } from "./citation-field.js";
import { cancelBody, readZoteroJson } from "./zotero-response.js";
import { searchLibrary } from "./zotero-reading.js";

const safe = (s, n = 512) => typeof s === "string" ? s.slice(0, n).toWellFormed().replace(/<[^>]{0,512}>/g, "").trim() : "";
const check = value => invariant(value, "AI_SEARCH_FAILED", "The literature search service returned invalid data.");
function candidate(provider, id, title, author, year, doi) {
  title = safe(title);
  if (!title || !id) return;
  return { provider, id, title, author: safe(author, 128), date: safe(String(year ?? ""), 48), doi };
}

// Search never accepts an endpoint, secret, arbitrary document body or headers.
// The panel shows the literal query and destination before each external call.
export async function searchCandidates(params, options = {}) {
  exactObject(params, ["provider", "query"]);
  const { provider, query } = params;
  invariant(["zotero", "crossref", "pubmed", "openalex"].includes(provider) &&
    isUnicodeText(query) && query.trim().length >= 2 && query.length <= 160,
  "INVALID_REQUEST", "Choose a catalog and enter a short query.");
  if (provider === "zotero") return searchLibrary({ query }, { ...options, evidence: true });
  const signal = AbortSignal.any([AbortSignal.timeout(10000), ...(options.signal ? [options.signal] : [])]);
  async function get(url, args) {
    const response = await (options.fetch ?? fetch)(url + "?" + new URLSearchParams(args), {
      signal, redirect: "manual", cache: "no-store", credentials: "omit", headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      cancelBody(response.body);
      check(false);
    }
    return readZoteroJson(response, signal, { code: "AI_SEARCH_FAILED",
      oversized: "The catalog response was too large.", invalidJson: "The catalog response was invalid." });
  }
  const term = query.trim();
  try {
    let items;
    if (provider === "crossref") {
      const data = await get("https://api.crossref.org/works", {
        "query.bibliographic": term, rows: "10", select: "DOI,title,author,issued",
      });
      check(Array.isArray(data?.message?.items));
      items = data.message.items.slice(0, 10).map(row => {
        const doi = normalizeDoi(safe(row.DOI));
        return candidate(provider, doi, row.title?.[0], row.author?.[0]?.family, row.issued?.["date-parts"]?.[0]?.[0], doi);
      });
    } else if (provider === "openalex") {
      const data = await get("https://api.openalex.org/works", { search: term, "per-page": "10",
        select: "id,doi,title,authorships,publication_year" });
      check(Array.isArray(data?.results));
      items = data.results.slice(0, 10).map(row => {
        const id = /^https:\/\/openalex\.org\/(W[1-9]\d{1,18})$/.exec(row.id)?.[1];
        return candidate(provider, id, row.title, row.authorships?.[0]?.author?.display_name,
          row.publication_year, normalizeDoi(safe(row.doi)));
      });
    } else {
      const base = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/";
      const common = { db: "pubmed", retmode: "json", tool: "kosaji-cite" };
      const search = await get(base + "esearch.fcgi", { ...common, term, retmax: "10" });
      const ids = search?.esearchresult?.idlist;
      check(Array.isArray(ids) && ids.length <= 10 && ids.every(id => typeof id === "string" && /^[1-9]\d{0,11}$/.test(id)));
      if (!ids.length) return { items: [] };
      const { result } = await get(base + "esummary.fcgi", { ...common, id: ids.join(",") });
      items = ids.map(id => {
        const row = result?.[id];
        check(row?.uid === id);
        const doi = row.articleids?.find(a => a.idtype === "doi")?.value;
        return candidate(provider, id, row.title, row.authors?.[0]?.name, row.pubdate, normalizeDoi(safe(doi)));
      });
    }
    return { items: items.filter(Boolean) };
  } catch {
    throw new KosajiError("AI_SEARCH_FAILED", "The catalog was unavailable. Check the connection or try another catalog.");
  }
}
