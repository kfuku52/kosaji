import { selectedDocuments, isUnicodeText, invariant, matchExactItemUri, itemKey, normalizeDoi } from "./lib/core.js";

const storeKey = "kosaji.projects.v1";

// Saving is explicit. Never persist titles, paragraphs, searches, highlights,
// tokens or the last active document. drive.file is still checked on each load.
export function savedProjects(storage) {
  try {
    const stored = JSON.parse(storage.getItem(storeKey) ?? "[]");
    if (!Array.isArray(stored) || stored.length > 100) return [];
    return stored.map(({ name, ids }) => {
      invariant(isUnicodeText(name) && name.trim() && name.length <= 80, "INVALID_PROJECT", "Invalid project.");
      return { name, ids: selectedDocuments(ids) };
    });
  } catch { return []; }
}

export function saveProject(storage, name, ids) {
  const value = name.trim();
  const others = savedProjects(storage).filter(p => p.name !== value);
  if (ids) {
    invariant(value && isUnicodeText(value) && value.length <= 80 && others.length < 100,
      "INVALID_PROJECT", "Use a short project name.");
    others.unshift({ name: value, ids: selectedDocuments(ids) });
  }
  if (others.length) storage.setItem(storeKey, JSON.stringify(others));
  else storage.removeItem(storeKey);
}

export function zoteroUrl(uri, attachment, annotation) {
  const match = matchExactItemUri(uri);
  if (!match) return;
  const library = match[1].includes("/groups/") ? match[1].split(".org/")[1] : "library";
  if (!attachment) return "zotero://select/" + library + "/items/" + match[2];
  return "zotero://open-pdf/" + library + "/items/" + itemKey(attachment) +
    (annotation ? "?annotation=" + itemKey(annotation) : "");
}

export function doiUrl(doi) {
  const normalized = normalizeDoi(doi);
  if (!normalized) return;
  const parts = normalized.split("/");
  if (parts.some(part => part === "." || part === "..")) return;
  return "https://doi.org/" + parts.map(encodeURIComponent).join("/");
}

// A short, distinguishing piece of literal text lets Docs scroll to the
// desired occurrence even when only a few canvas pages are mounted.
export function jumpTarget(project, loc, windowId) {
  const doc = project.documents[loc.d];
  const { text, tabId } = doc.paragraphs[loc.p];
  const start = loc.from, end = Math.min(loc.to, start + 80);
  const left = text.slice(Math.max(0, start - 36), start).split(/[\r\n\t\ufffc]/).at(-1);
  const right = text.slice(end, end + 36).split(/[\r\n\t\ufffc]/)[0];
  const raw = (left + text.slice(start, end) + right).toWellFormed();
  const needle = raw.trim();
  const offset = start - left.length + raw.length - raw.trimStart().length;
  let occurrence = 1, spaceOccurrence = 1;
  if (needle) {
    const escaped = needle.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
    const pattern = new RegExp(escaped.replace(/[ \u00a0]/g, "[ \u00a0]"), "giu");
    const literal = new RegExp("^" + escaped + "$", "iu");
    for (let p = 0; p <= loc.p; p++) {
      const paragraph = doc.paragraphs[p];
      if (paragraph.tabId !== tabId) continue;
      // Avoid a fresh RegExp and iterator for each preceding paragraph.
      let match;
      while ((match = pattern.exec(paragraph.text))) {
        if (p === loc.p && match.index >= offset) break;
        spaceOccurrence++;
        if (literal.test(match[0])) occurrence++;
      }
    }
  }
  return { documentId: doc.documentId, tabId, needle, occurrence, spaceOccurrence, windowId };
}

export function citePrompt(project, kind, input, instruction, location) {
  const args = { documentIds: project.documents.map(doc => doc.documentId) };
  let tool = "check_references";
  if (kind === "unused") args.issue = "uncited";
  else if (kind === "order") args.issue = "outOfOrder";
  else if (kind === "mentions") {
    tool = "find_references";
    args.query = input.trim();
    args.includeContext = true;
  } else {
    tool = "citation_evidence";
    if (input.trim()) args.section = input.trim();
    args.includeAbstracts = true;
    if (kind === "support") {
      args.includeContext = true;
      if (location) {
        args.documentIds = [project.documents[location.d].documentId];
        args.sameParagraphAs = location.fieldId;
      }
    }
  }
  return instruction + "\n\nkosaji_docs_" + tool + "\n" + JSON.stringify(args, null, 2);
}
