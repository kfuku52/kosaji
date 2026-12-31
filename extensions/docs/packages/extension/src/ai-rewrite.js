import {
  buildClearTextLinkRequest, checkLocks, documentId, exactObject, invariant, isUnicodeText,
  listActiveFields, requireDocsRevisionId, validateDocsInsertText,
} from "./lib/core.js";
import { paragraphAt } from "./reference-index.js";

const selectionKeys = ["documentId", "revisionId", "p", "from", "to", "expected"];
const safe = ok => invariant(ok, "AI_PROTECTED", "Select plain text in one paragraph, including any references in full.");
const unchanged = ok => invariant(ok, "STALE_PREVIEW", "Reload the document and preview the current passage.");
const confirmed = ok => invariant(ok, "CHANGE_UNVERIFIED", "Check the updated paragraph before retrying.");

// Never infer write positions from a model, HTML or the visible field text.
// Protect all named ranges (including Zotero carriers) and all links, even
// custom cross-reference prefixes. A split text run can span several styles.
function protectedRuns(doc, p) {
  listActiveFields(doc);
  const info = paragraphAt(doc, p);
  safe(info && !info.text.includes("\ufffc"));
  const { start, text, content, paragraph, tabId, segmentId } = info;
  let offset = start;
  const protectedParts = [], styles = [];
  const add = (from, to, key) => {
    if (from < start + text.length && to > start) {
      protectedParts.push({ from: Math.max(0, from - start), to: Math.min(text.length, to - start), key });
    }
  };
  for (const el of paragraph.elements) {
    const run = el.textRun;
    safe(run && el.startIndex === offset && el.endIndex === offset + run.content.length &&
      !el.suggestedInsertionIds?.length && !el.suggestedDeletionIds?.length &&
      !run.suggestedInsertionIds?.length && !run.suggestedDeletionIds?.length &&
      !Object.keys(run.suggestedTextStyleChanges ?? {}).length);
    const style = run.textStyle ?? {};
    if (style.link) add(offset, el.endIndex, JSON.stringify(style.link));
    else if (style.baselineOffset === "SUPERSCRIPT" || style.baselineOffset === "SUBSCRIPT" ||
        ((style.italic || style.bold) && run.content.trim() && run.content.trim() !== text.trim())) {
      add(offset, el.endIndex, "style");
    }
    styles.push({ end: el.endIndex - start, style });
    offset = el.endIndex;
  }
  for (const [name, group] of Object.entries(content.namedRanges ?? {})) {
    safe(Array.isArray(group?.namedRanges));
    for (const entry of group.namedRanges) {
      safe(Array.isArray(entry.ranges));
      for (const r of entry.ranges) {
        if ((r.segmentId ?? "") !== segmentId) continue;
        safe((r.tabId ?? tabId) === tabId && Number.isSafeInteger(r.startIndex) &&
          Number.isSafeInteger(r.endIndex) && r.startIndex < r.endIndex);
        add(r.startIndex, r.endIndex, name);
      }
    }
  }
  const locks = [];
  for (const part of protectedParts.sort((a, b) => a.from - b.from || a.to - b.to || a.key.localeCompare(b.key))) {
    let lock = locks.at(-1);
    if (!lock || part.from > lock.to) {
      lock = { from: part.from, to: part.to, spans: new Map() };
      locks.push(lock);
    }
    lock.to = Math.max(lock.to, part.to);
    // Preserve the boundaries of each link even when several adjacent
    // references share a single token. Docs may split a run after editing.
    if (!lock.spans.has(part.key)) lock.spans.set(part.key, []);
    const ranges = lock.spans.get(part.key), last = ranges.at(-1);
    if (last && last[1] === part.from - lock.from) last[1] = part.to - lock.from;
    else ranges.push([part.from - lock.from, part.to - lock.from]);
  }
  const signature = locks.map(l => [text.slice(l.from, l.to), [...l.spans].sort(([a], [b]) => a.localeCompare(b))]);
  return { start, text, locks, signature, styles, scope: { tabId, ...(segmentId ? { segmentId } : {}) } };
}

function passage(doc, params) {
  const { p, from, to, expected } = params;
  unchanged(documentId(params.documentId) === doc.documentId && params.revisionId === requireDocsRevisionId(doc.revisionId));
  safe(Number.isSafeInteger(p) && p >= 0 && Number.isSafeInteger(from) && from >= 0 &&
    Number.isSafeInteger(to) && to > from && to - from <= 12000 && isUnicodeText(expected) &&
    expected.length === to - from && expected.trim() && !expected.includes("[[K"));
  const info = protectedRuns(doc, p);
  unchanged(info.text.slice(from, to) === expected);
  const plain = [], locks = [];
  let cursor = from, text = "";
  for (const lock of info.locks) {
    if (lock.from >= to || lock.to <= from) continue;
    safe(lock.from >= from && lock.to <= to);
    plain.push([cursor, lock.from]);
    locks.push(info.text.slice(lock.from, lock.to));
    text += info.text.slice(cursor, lock.from) + "[[K" + locks.length + "]]";
    cursor = lock.to;
  }
  plain.push([cursor, to]);
  safe(plain.some(([a, b]) => info.text.slice(a, b).trim()) && plain.length <= 128);
  return { info, plain, locks, text: text + info.text.slice(cursor, to) };
}

export function maskedPassage(doc, params) {
  exactObject(params, selectionKeys);
  const { text, locks } = passage(doc, params);
  return { text, locks };
}

// Work from right to left. Inserting *inside* a plain run keeps adjacent
// named ranges outside the insertion. Never delete a link or a paragraph end.
function replaceRun(requests, info, a, b, value) {
  const { start, text, scope, styles } = info;
  const original = text.slice(a, b);
  if (original === value) return;
  safe(original.length);
  const left = start + a, right = start + b;
  const range = (startIndex, endIndex) => ({ ...scope, startIndex, endIndex });
  const remove = (from, to) => requests.push({ deleteContentRange: { range: range(from, to) } });
  if (!value) {
    safe(!info.locks.some(lock => lock.to === a) || !info.locks.some(lock => lock.from === b));
    return remove(left, right);
  }
  const first = original.codePointAt(0) > 0xffff ? 2 : 1;
  const anchor = left + first < right ? left + first :
    info.locks.some(lock => lock.to === a) ? right : left;
  safe(anchor !== right || !info.locks.some(lock => lock.from === b));
  requests.push({ insertText: { location: { ...scope, index: anchor }, text: value } });
  requests.push(buildClearTextLinkRequest(range(anchor, anchor + value.length), styles.find(s => s.end > a).style));
  if (anchor < right) remove(anchor + value.length, right + value.length);
  if (anchor > left) remove(left, anchor);
}

export function prepareRewrite(doc, params) {
  exactObject(params, [...selectionKeys, "mode", "suggestion"]);
  const { info, plain, locks, text } = passage(doc, params);
  const { p, from, to, expected, suggestion } = params;
  checkLocks(text, suggestion);
  validateDocsInsertText(suggestion, "AI_PROTECTED");
  const values = suggestion.split(/\[\[K\d+\]\]/g);
  const after = values.map((v, i) => v + (locks[i] ?? "")).join("");
  invariant(after !== expected, "NO_CHANGE", "The passage is unchanged.");
  const requests = [];
  for (let i = plain.length - 1; i >= 0; i--) replaceRun(requests, info, ...plain[i], values[i]);
  return {
    preview: { mode: "rewrite", before: expected, after },
    rewrite: { p, text: info.text.slice(0, from) + after + info.text.slice(to), signature: info.signature, scope: info.scope },
    batch: { requests, writeControl: { requiredRevisionId: doc.revisionId } },
  };
}

export function verifyRewrite(doc, expected) {
  let actual;
  try { actual = protectedRuns(doc, expected.p); } catch { confirmed(false); }
  confirmed(actual.text === expected.text && JSON.stringify(actual.signature) === JSON.stringify(expected.signature) &&
    JSON.stringify(actual.scope) === JSON.stringify(expected.scope));
}
