import { invariant, mapReferenceReads, reviewRequest, reviewPage, remainingTime } from "./lib/core.js";
import { figureQuery } from "./figure-references.js";
import { referenceDocument, referenceProject, searchFigures, excerpt } from "./reference-index.js";

export async function readReferenceReport(method, params, load, options) {
  const request = reviewRequest(method, params);
  if (method === "findReferences") {
    invariant(figureQuery(request.query), "INVALID_REQUEST", "Use a numbered figure or table, such as Fig. 3.");
  }
  const documents = await mapReferenceReads(request.documentIds, async id => {
    remainingTime(options.deadlineAt, options.signal);
    const doc = await load(id, options, method);
    remainingTime(options.deadlineAt, options.signal);
    invariant(doc.documentId === id, "DOCUMENT_MISMATCH", "The loaded document did not match your selection.");
    return referenceDocument(doc, { method });
  });
  remainingTime(options.deadlineAt, options.signal);
  const project = method === "citationEvidence" ? { documents } :
    referenceProject(documents, { checks: method === "checkReferences" });
  return createReferenceReport(method, request, project);
}

export function createReferenceReport(method, request, project) {
  const { offset, limit, section, includeContext } = request;
  let total = 0;
  const rows = [];
  function add(loc, details) {
    const doc = project.documents[loc.d], para = doc.paragraphs[loc.p];
    if (section && para?.section.toLowerCase() !== section.trim().toLowerCase()) return;
    if (total++ < offset || rows.length === limit) return;
    const row = { documentId: doc.documentId, ...details };
    if (loc.fieldId) row.fieldId = loc.fieldId;
    if (para) {
      Object.assign(row, { tabId: para.tabId, paragraph: loc.p + 1, from: loc.from, to: loc.to });
      if (includeContext) {
        const { before, match, after } = excerpt(project, loc, 400);
        row.context = before + match + after;
        row.section = para.section;
      }
    }
    rows.push(row);
  }
  if (method === "findReferences") {
    for (const g of searchFigures(project, request.query)) {
      for (const loc of request.includeCaptions ? [...g.mentions, ...g.captions] : g.mentions) {
        add(loc, { reference: g.label, caption: loc.caption, linked: loc.linked });
      }
    }
  } else if (method === "checkReferences") {
    for (const loc of project.issues) {
      if (request.issue && request.issue !== loc.code) continue;
      add(loc, {
        issue: loc.code,
        ...(loc.id ? { reference: project.figures.get(loc.id).label } : {}),
        ...(loc.uri ? { itemUri: loc.uri } : {}),
        ...(loc.other ? { other: loc.other } : {}),
        ...(loc.missing ? { missing: loc.missing } : {}),
      });
    }
  } else {
    for (const [d, doc] of project.documents.entries()) {
      const items = new Map(doc.items.map(i => [i.uri, i]));
      // Resolve again by field ID in case intervening edits moved the paragraph.
      const anchor = request.sameParagraphAs && doc.fields.find(f => f.fieldId === request.sameParagraphAs);
      invariant(!request.sameParagraphAs || anchor, "FIELD_NOT_FOUND", "The selected paragraph is no longer available.");
      for (const loc of doc.fields) {
        if (anchor && loc.p !== anchor.p) continue;
        if (request.fieldId && request.fieldId !== loc.fieldId) continue;
        for (const itemUri of new Set(loc.uris)) {
          if (request.itemUri && request.itemUri !== itemUri) continue;
          const { title, label, doi, abstract } = items.get(itemUri);
          add({ ...loc, d }, { itemUri, title, label, doi,
            ...(request.includeAbstracts && abstract
              ? { abstract: abstract.slice(0, 6000).toWellFormed(), abstractSource: "document" } : {}) });
        }
      }
    }
  }
  const nextOffset = offset + rows.length;
  return reviewPage(method, request, { total, rows, ...(nextOffset < total ? { nextOffset } : {}) });
}
