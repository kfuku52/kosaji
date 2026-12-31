import {
  documentId, verifiedDocumentTabs, listActiveFields, normalizeDoi, matchExactItemUri, invariant,
} from "./lib/core.js";
import { parseFigures, figureKinds, figureLabel, figureQuery, figureMatches } from "./figure-references.js";

const zoteroLink = /^https?:\/\/(?:www\.)?zotero\.org\/google-docs\/\?([A-Za-z0-9]{6})$/;
const sectionName = /^(?:abstract|introduction|background|results(?: and discussion)?|discussion|conclusions?|(?:materials and |online )?methods|references|bibliography|figure legends|supplementary (?:information|figures|tables)|序論|緒言|方法|結果|考察|参考文献)$/i;
const limit = (s, n) => typeof s === "string" ? s.slice(0, n).toWellFormed().trim() : "";
const fold = text => text.replaceAll("\u00a0", " ").toLowerCase();
// A project is an immutable snapshot. Keep repeated keystrokes from folding
// its labels and metadata again, without retaining a project after reload.
const filters = new WeakMap();

function* paragraphs(elements) {
  for (const element of elements ?? []) {
    if (element.paragraph) yield element.paragraph;
    // A generated table of contents repeats labels that aren't references.
    for (const row of element.table?.tableRows ?? []) {
      for (const cell of row.tableCells ?? []) yield* paragraphs(cell.content);
    }
  }
}

function readParagraph(paragraph) {
  const spans = [];
  let text = "", start;
  for (const run of paragraph.elements ?? []) {
    if (!Number.isSafeInteger(run.startIndex)) continue;
    start ??= run.startIndex;
    if (run.startIndex > start + text.length) text += "\ufffc".repeat(Math.min(1024, run.startIndex - start - text.length));
    const from = text.length;
    const value = run.textRun?.content;
    text += typeof value === "string" ? value : "\ufffc";
    const { bold, link } = run.textRun?.textStyle ?? {};
    if (link || bold) spans.push({ from, to: text.length, link, bold });
  }
  return { start, text: text.replace(/\n$/, ""), spans };
}

function segments(content) {
  return [["", content.body], ...Object.entries(content.footnotes ?? {}),
    ...Object.entries(content.headers ?? {}), ...Object.entries(content.footers ?? {})];
}

// Resolve the same non-empty paragraph ordinal used for sidebar navigation.
// Return the raw elements only to the worker, never to an AI client.
export function paragraphAt(document, index) {
  let p = 0;
  for (const { tabId, content } of verifiedDocumentTabs(document)) {
    for (const [segmentId, segment] of segments(content)) {
      for (const paragraph of paragraphs(segment?.content)) {
        const value = readParagraph(paragraph);
        if (value.text.trim() && p++ === index) return { ...value, tabId, segmentId, content, paragraph };
      }
    }
  }
}

// Reads remain useful if one collaborator's field is broken. The strict
// decoder remains mandatory for every write; never write from this fallback.
function readableFields(document, tabs, issues) {
  try { return listActiveFields(document, { includeCitation: true }); } catch { /* Isolate corrupt groups. */ }
  const groups = new Map();
  for (const { tabId, content } of tabs) {
    for (const [name, value] of Object.entries(content.namedRanges ?? {})) {
      const id = /^Z_F([A-Za-z0-9]{6})/.exec(name)?.[1];
      if (!id) continue;
      if (!groups.has(id)) groups.set(id, new Map());
      const group = groups.get(id);
      if (!group.has(tabId)) group.set(tabId, {});
      group.get(tabId)[name] = value;
    }
  }
  const fields = [];
  for (const [fieldId, group] of groups) {
    try {
      const recovered = listActiveFields({ tabs: [...group].map(([tabId, namedRanges]) =>
        ({ tabProperties: { tabId }, documentTab: { namedRanges } })) }, { includeCitation: true });
      if (recovered.length) { fields.push(...recovered); continue; }
    } catch { /* Report the field without including its raw data. */ }
    issues.push({ code: "brokenField", fieldId });
  }
  return fields;
}

function yearOf(data) {
  const value = data.issued?.["date-parts"]?.[0]?.[0] ?? data.issued?.raw ?? data.issued?.literal ?? data.year;
  return String(value).match(/\b[12]\d{3}\b/)?.[0] ?? "";
}

function publication(uri, data) {
  const names = (Array.isArray(data.author) ? data.author : []).map(a =>
    limit(a?.family ?? a?.literal ?? a?.given, 100)).filter(Boolean);
  const year = yearOf(data);
  const title = limit(data.title, 512);
  const author = names.slice(0, 2).join(" & ");
  const label = [(names.length > 2 ? names[0] + " et al." : author) || title || uri.split("/").at(-1), year].filter(Boolean).join(" ");
  const missing = [];
  if (!title) missing.push("title");
  if (!names.length && !data.editor?.length) missing.push("author");
  if (!year) missing.push("year");
  if (data.type === "article-journal") {
    if (!data.volume) missing.push("volume");
    if (!data.page && !data["article-number"] && !data.number) missing.push("pages");
  }
  return { uri, label, title, year, authors: names.slice(0, 100).join(", "), missing,
    journal: limit(data["container-title"], 256), doi: normalizeDoi(limit(data.DOI, 512)) ?? "",
    abstract: limit(data.abstract, 12000) };
}

function recordField(field, loc, items, index) {
  const { fieldId, kind } = field;
  if (kind !== "citation" && kind !== "unmanagedCitation") return;
  const cited = field.citation.citationItems;
  const uris = [];
  for (const entry of cited) {
    const uri = Array.isArray(entry?.uris) && entry.uris.find(matchExactItemUri);
    if (!uri) continue;
    uris.push(uri);
    const data = entry.itemData ?? {};
    if (!items.has(uri) || (!items.get(uri).title && data.title)) items.set(uri, publication(uri, data));
  }
  if (kind !== "citation") index.issues.push({ code: "unsupportedField", fieldId, ...loc });
  index.fields.push({ ...loc, fieldId, uris, editable: kind === "citation" && loc.linked,
    options: field.items.map(i => i.options) });
}

function container(tabId, segmentId = "") {
  return JSON.stringify([tabId, segmentId]);
}

function locate(range, positions, list) {
  const entries = positions.get(container(range.tabId, range.segmentId)) ?? [];
  let low = 0, high = entries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (entries[mid].start <= range.startIndex) low = mid + 1;
    else high = mid;
  }
  const match = entries[low - 1];
  if (!match || range.endIndex > match.start + list[match.p].text.length) return;
  return { p: match.p, from: range.startIndex - match.start, to: range.endIndex - match.start };
}

// A copy that lost both the link and the field has no identity left. Flag
// only a complete bracketed rendering we also saw on a real citation.
// Never turn these candidates into citation counts or edit targets.
function checkPlainCitations(index, protectedSpans) {
  const known = new Set();
  for (const { p, from, to, linked } of index.fields) {
    if (!linked || to - from > 384) continue;
    const text = fold(index.paragraphs[p].text.slice(from, to));
    if (/^\[[\d,; –—-]+\]$/.test(text) || (/[\p{L}]/u.test(text) && /\b[12]\d{3}/.test(text))) known.add(text);
  }
  if (!known.size) return;
  for (const [p, { text }] of index.paragraphs.entries()) {
    if (!text.includes("(") && !text.includes("[")) continue;
    for (const match of text.matchAll(/\([^()\n]{1,382}\)|\[[^[\]\n]{1,382}\]/gu)) {
      if (!known.has(fold(match[0]))) continue;
      const from = match.index, to = from + match[0].length;
      if (protectedSpans.get(p)?.some(s => s.from < to && s.to > from)) continue;
      index.issues.push({ code: "plainCitation", p, from, to });
    }
  }
}

// Full index by default. A preview reuses the strictly decoded selection,
// still checking exact ranges and duplicate links across the whole document.
export function referenceDocument(document, { selected, method } = {}) {
  const figures = !selected && method !== "citationEvidence";
  const citations = method !== "findReferences";
  const checks = figures && citations;
  const tabs = verifiedDocumentTabs(document);
  const index = {
    documentId: documentId(document.documentId), title: limit(document.title, 1024),
    revisionId: document.revisionId, paragraphs: [], figures: [], fields: [], issues: [], items: [],
  };
  const titles = new Map(), positions = new Map(), links = new Map(), items = new Map(), protectedSpans = new Map();
  function collectTitles(nodes) {
    for (const tab of nodes ?? []) {
      titles.set(tab.tabProperties.tabId, limit(tab.tabProperties.title, 128));
      collectTitles(tab.childTabs);
    }
  }
  if (!selected) collectTitles(document.tabs);
  for (const { tabId, content } of tabs) {
    for (const [segmentId, segment] of segments(content)) {
      const offsets = [];
      if (citations) positions.set(container(tabId, segmentId), offsets);
      let section = "";
      for (const paragraph of paragraphs(segment?.content)) {
        const { start, text, spans } = readParagraph(paragraph);
        const trimmed = text.trim();
        if (!trimmed) continue;
        const p = index.paragraphs.length;
        if (!selected) {
          const heading = trimmed.replace(/^\d+\.?\s+/, "");
          if (/^HEADING_/.test(paragraph.paragraphStyle?.namedStyleType) || sectionName.test(heading)) {
            section = limit(heading, 128);
          }
        }
        index.paragraphs.push({ text, section, tabId, tabTitle: titles.get(tabId), segmentId });
        if (figures) {
          for (const ref of parseFigures(text, spans)) {
            ref.p = p;
            index.figures.push(ref);
          }
        }
        if (!citations) continue;
        offsets.push({ start, p });
        if (checks && spans.length) protectedSpans.set(p, spans.filter(s => s.link));
        for (const { from, to, link } of spans) {
          const fieldId = zoteroLink.exec(link?.url)?.[1];
          if (!fieldId) continue;
          if (!links.has(fieldId)) links.set(fieldId, []);
          const group = links.get(fieldId);
          const last = group.at(-1);
          if (last?.p === p && last.to === from) last.to = Math.min(to, text.length);
          else group.push({ p, from, to: Math.min(to, text.length) });
        }
      }
    }
  }
  if (!citations) return index;
  for (const field of selected ?? readableFields(document, tabs, index.issues)) {
    const { fieldId, range, kind } = field;
    const spans = links.get(fieldId) ?? [];
    links.delete(fieldId);
    if (kind === "bibliography") continue;
    const pos = locate(range, positions, index.paragraphs);
    if (checks && pos) {
      if (!protectedSpans.has(pos.p)) protectedSpans.set(pos.p, []);
      protectedSpans.get(pos.p).push(pos);
    }
    const linked = Boolean(pos && spans.length === 1 && spans[0].p === pos.p &&
      spans[0].from === pos.from && spans[0].to === pos.to);
    if (selected) {
      if (linked) index.fields.push({ fieldId, ...pos, editable: kind === "citation" });
      continue;
    }
    const where = pos ?? spans[0];
    if (kind === "unknown" || !linked) index.issues.push({ code: "brokenField", fieldId, ...where });
    if (where) recordField(field, { ...where, linked }, items, index);
  }
  if (selected) return index;
  if (checks && links.size) {
    const broken = new Map(index.issues.map(issue => [issue.fieldId, issue]));
    for (const [fieldId, locations] of links) {
      const issue = broken.get(fieldId);
      if (issue) Object.assign(issue, locations[0]);
      else index.issues.push({ code: "orphanLink", fieldId, ...locations[0] });
    }
  }
  index.fields.sort((a, b) => a.p - b.p || a.from - b.from);
  if (checks) checkPlainCitations(index, protectedSpans);
  index.items = [...items.values()];
  return index;
}

function checkFigures(figures, issues) {
  const keys = new Map();
  for (const g of figures.values()) {
    for (const c of g.captions) {
      if (c.key) keys.set(c.kind + ":" + c.key, g.id);
    }
  }
  const first = new Map(), styles = new Map();
  const byFirstMention = [...figures.values()].filter(g => g.mentions.length).sort((a, b) => {
    const [x] = a.mentions, [y] = b.mentions;
    return x.d - y.d || x.p - y.p || x.from - y.from || x.ordinal - y.ordinal;
  });
  for (const { kind, id, number, mentions } of byFirstMention) {
    const prior = first.get(kind) ?? 0;
    if (prior > number) issues.push({ code: "outOfOrder", id, ...mentions[0] });
    first.set(kind, Math.max(prior, number));
  }
  const seen = new Set();
  function oncePerSpan(code, ref) {
    const key = code + ":" + ref.d + ":" + ref.p + ":" + ref.from;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }
  for (const g of figures.values()) {
    const { id, kind, mentions, captions } = g;
    const report = (code, at) => issues.push({ code, id, ...at });
    if (!mentions.length) report("uncited", captions[0]);
    if (!captions.length) report("missingCaption", mentions[0]);
    if (captions.length > 1) report("duplicateCaption", captions[1]);
    for (const ref of [...mentions, ...captions]) {
      if (ref.invalid && oncePerSpan("invalidRange", ref)) report("invalidRange", ref);
      if (ref.key && (ref.linkKind !== kind || (keys.has(kind + ":" + ref.key)
        ? keys.get(kind + ":" + ref.key) !== id
        : captions.some(c => c.key && c.key !== ref.key)))) report("targetMismatch", ref);
    }
    for (const ref of mentions) {
      if (!ref.linked && !ref.inferred && oncePerSpan("plainReference", ref)) report("plainReference", ref);
      if (!oncePerSpan("count:" + kind, ref)) continue;
      if (!styles.has(kind)) styles.set(kind, new Map());
      const counts = styles.get(kind);
      counts.set(ref.style, (counts.get(ref.style) ?? 0) + 1);
    }
  }
  const common = new Map([...styles].map(([kind, counts]) => [kind, [...counts].sort((a, b) => b[1] - a[1])[0][0]]));
  for (const g of figures.values()) {
    for (const ref of g.mentions) {
      if (ref.style !== common.get(g.kind) && oncePerSpan("style", ref)) issues.push({ code: "style", id: g.id, ...ref });
    }
  }
}

function groupOrder(a, b) {
  return figureKinds.indexOf(a.kind) - figureKinds.indexOf(b.kind) || a.number - b.number;
}

export function referenceProject(documents, { checks = true } = {}) {
  invariant(documents.length > 0 && new Set(documents.map(d => d.documentId)).size === documents.length,
    "INVALID_REQUEST", "Select distinct documents.");
  const figures = new Map(), papers = new Map(), issues = [], dois = new Map();
  documents.forEach((doc, d) => {
    for (const issue of doc.issues) issues.push({ d, ...issue });
    for (const item of doc.items) {
      if (!papers.has(item.uri)) papers.set(item.uri, { ...item, mentions: [] });
    }
    for (const field of doc.fields) {
      for (const uri of new Set(field.uris)) papers.get(uri).mentions.push({ d, ...field });
    }
    for (const ref of doc.figures) {
      const { kind, number, caption } = ref;
      const id = kind + ":" + number;
      if (!figures.has(id)) figures.set(id, { id, kind, number, label: figureLabel(kind, number), mentions: [], captions: [] });
      figures.get(id)[caption ? "captions" : "mentions"].push({ d, ...ref });
    }
  });
  if (checks) checkFigures(figures, issues);
  for (const paper of papers.values()) {
    const { uri, doi, missing, mentions } = paper;
    if (missing.length) issues.push({ code: "metadata", uri, missing, ...mentions[0] });
    if (!doi) continue;
    if (dois.has(doi)) issues.push({ code: "duplicateDoi", uri, other: dois.get(doi), ...mentions[0] });
    else dois.set(doi, uri);
  }
  const groups = [...figures.values()].sort(groupOrder);
  return { documents, groups, figures, papers, issues };
}

export function locationText(project, loc) {
  const text = project.documents[loc.d].paragraphs[loc.p].text;
  return text.slice(loc.from, loc.to);
}

export function excerpt(project, loc, radius = 75) {
  const text = project.documents[loc.d].paragraphs[loc.p].text;
  return {
    before: text.slice(Math.max(0, loc.from - radius), loc.from).toWellFormed(),
    match: text.slice(loc.from, Math.min(loc.to, loc.from + 256)).toWellFormed(),
    after: text.slice(loc.to, loc.to + radius).toWellFormed(),
  };
}

export function searchFigures(project, input) {
  const query = figureQuery(input);
  if (!query) {
    const filter = fold(input.trim());
    if (!filter) return project.groups.slice();
    return project.groups.filter(group => {
      let terms = filters.get(group);
      if (!terms) {
        terms = [fold(group.label), ...group.captions.map(c => fold(project.documents[c.d].paragraphs[c.p].text))];
        filters.set(group, terms);
      }
      return terms.some(term => term.includes(filter));
    });
  }
  const matches = loc => figureMatches(loc, query);
  const result = [];
  // A query may repeat a label or list several panels of the same figure.
  // Look up only requested numbers, then preserve navigator sort order.
  const needsPanelFilter = new Map();
  for (const q of query) {
    const id = q.kind + ":" + q.number;
    const group = project.figures.get(id);
    if (group && needsPanelFilter.get(group) !== false) needsPanelFilter.set(group, Boolean(q.panels));
  }
  for (const [group, panels] of needsPanelFilter) {
    if (!panels) result.push(group);
    else {
      const mentions = group.mentions.filter(matches);
      if (mentions.length || group.captions.some(matches)) result.push({ ...group, mentions });
    }
  }
  return result.sort(groupOrder);
}

export function searchPapers(project, input) {
  const filter = fold(input.trim());
  if (!filter) return [...project.papers.values()];
  const result = [];
  for (const paper of project.papers.values()) {
    let terms = filters.get(paper);
    if (!terms) {
      terms = [paper.label, paper.authors, paper.title, paper.journal, paper.doi, paper.uri].map(fold);
      filters.set(paper, terms);
    }
    if (terms.some(term => term.includes(filter))) result.push(paper);
  }
  return result;
}

export function literalMatches(project, input, limit = 500) {
  const matches = [];
  if (!input.trim()) return matches;
  // Keep original offsets even for case folds that change string length.
  const escaped = input.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&").replace(/[ \u00a0]/g, "[ \u00a0]");
  const literal = new RegExp(escaped, "giu");
  for (const [d, doc] of project.documents.entries()) {
    for (const [p, { text }] of doc.paragraphs.entries()) {
      // A failed exec resets lastIndex, so one matcher serves all paragraphs.
      let match;
      while ((match = literal.exec(text))) {
        matches.push({ d, p, from: match.index, to: literal.lastIndex });
        if (matches.length >= limit) return matches;
      }
    }
  }
  return matches;
}
