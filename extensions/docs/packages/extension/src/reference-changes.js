import {
  buildCitationField, buildSetFieldCodeRequests, citationItemsFromFields, citationOptions, documentId, exactObject,
  existingDocumentDataString, invariant, listActiveFields, matchExactItemUri, requireDocsRevisionId,
  requireIsolatedFieldRanges, resolveDocumentCitationItems, validCslValue,
} from "./lib/core.js";
import { referenceDocument, excerpt } from "./reference-index.js";
import { maskedPassage, prepareRewrite, verifyRewrite } from "./ai-rewrite.js";

const prefix = "ITEM CSL_CITATION ";
function selection(uri) {
  const match = matchExactItemUri(uri);
  invariant(match && uri.length <= 256, "INVALID_REQUEST", "Choose one exact Zotero item.");
  return { libraryUri: match[1], itemKey: match[2] };
}

async function resolveItem(uri, items, resolve) {
  const { libraryUri, itemKey } = selection(uri);
  if (items.some(i => i.itemUri === uri)) {
    return resolveDocumentCitationItems([{ itemUri: uri, source: "document", options: {} }], items).items[0];
  }
  const local = await resolve({ libraryUri, itemKey });
  invariant(local?.itemUri === uri && local.itemKey === itemKey && typeof local.itemData?.type === "string" &&
    local.itemData.type.length && validCslValue(local.itemData), "INVALID_ITEM_DATA", "The item could not be verified.");
  return { itemKey, itemUri: uri, itemData: local.itemData, options: {} };
}

function editedCode(field, fromUri, replacement, options, identity) {
  const json = { ...field.citation, citationItems: field.citation.citationItems.slice() };
  const indexes = [];
  const uris = new Set(replacement.uris ?? [replacement.itemUri]);
  for (const [i, item] of json.citationItems.entries()) {
    if (item.uris.find(matchExactItemUri) === fromUri) indexes.push(i);
    else invariant(!item.uris.some(uri => uris.has(uri)), "DUPLICATE_ITEM", "The destination already occurs in this citation.");
  }
  invariant(indexes.length === 1, "AMBIGUOUS_DOCUMENT_ITEM", "The original item must occur once per citation.");
  const index = indexes[0];
  const original = json.citationItems[index];
  // Preserve the field, cluster, formatting, affixes and all other citations.
  // Do not silently transfer item-specific custom renders to another work.
  invariant(!json.properties?.custom && !json.properties?.dontUpdate,
    "CUSTOM_CITATION", "Edit manually formatted citations in Zotero.");
  const edited = { ...original };
  if (identity) {
    invariant(json.citationItems.every((it, i) => i === index || String(it.id) !== String(identity.id)),
      "INCONSISTENT_DOCUMENT_ITEM", "The selected items have conflicting processor IDs.");
    Object.assign(edited, identity);
    if (Object.hasOwn(edited, "uri")) edited.uri = Array.isArray(original.uri) ? [...identity.uris] : replacement.itemUri;
  }
  if (options) {
    for (const prop of ["label", "locator", "prefix", "suffix", "suppress-author"]) delete edited[prop];
    const { suppressAuthor, ...rest } = citationOptions(options);
    for (const [name, value] of Object.entries(rest)) if (value) edited[name] = value;
    if (suppressAuthor) edited["suppress-author"] = true;
  }
  invariant(fromUri !== replacement.itemUri || ["label", "locator", "prefix", "suffix", "suppress-author"]
    .some(key => (original[key] || "") !== (edited[key] || "")),
  "NO_CHANGE", "Choose another item or edit the citation options.");
  json.citationItems[index] = edited;
  return prefix + JSON.stringify(json);
}

export async function prepareReferenceChange(document, params, resolve) {
  exactObject(params, ["mode", "documentId", "revisionId", "fieldId", "fromUri", "itemUri", "options"]);
  const { mode, fieldId, fromUri, itemUri, options } = params;
  invariant(documentId(params.documentId) === document.documentId && requireDocsRevisionId(document.revisionId) === params.revisionId,
    "STALE_PREVIEW", "The document changed. Reload the references.");
  invariant(["cite", "edit", "all"].includes(mode) && (mode === "edit"
    ? typeof fieldId === "string" && /^[A-Za-z0-9]{6}$/.test(fieldId)
    : fieldId === undefined && options === undefined), "INVALID_REQUEST", "Choose a reference action.");
  if (mode !== "cite") selection(fromUri);
  invariant(mode !== "all" || fromUri !== itemUri, "INVALID_REQUEST", "Choose a different item.");
  const fields = listActiveFields(document, { includeCitation: true });
  const items = citationItemsFromFields(fields);
  const item = await resolveItem(itemUri, items, resolve);
  const rawTitle = item.itemData.title;
  const title = typeof rawTitle === "string" && rawTitle ? rawTitle.slice(0, 512).toWellFormed() : itemUri;
  const identity = { title, itemUri, mode, count: 1, examples: [] };
  if (mode === "cite") {
    // Resolve exact document-owned aliases now, then revalidate at anchor time.
    const insertion = { documentId: document.documentId, items: [item], reuseDocumentItems: false };
    buildCitationField([item], { documentData: existingDocumentDataString(document) });
    return { preview: identity, insertion };
  }
  const matches = new Set(items.filter(i => i.itemUri === fromUri).map(i => i.fieldId));
  const selected = fields.filter(f => (mode === "all" || f.fieldId === fieldId) && matches.has(f.fieldId));
  invariant(selected.length > 0, "FIELD_NOT_FOUND", "The selected citation was not found.");
  requireIsolatedFieldRanges(fields, selected);
  const index = referenceDocument(document, { selected });
  const locations = new Map(index.fields.map(loc => [loc.fieldId, loc]));
  // A replacement has one exact processor identity across all occurrences.
  const replacement = fromUri === itemUri ? undefined :
    JSON.parse(buildCitationField([item]).fieldCode.slice(prefix.length)).citationItems[0];
  const requests = [], changes = [], examples = [];
  for (const field of selected) {
    const loc = locations.get(field.fieldId);
    invariant(loc?.editable && field.kind === "citation", "INVALID_FIELD_RANGE", "The selected field is not safe to edit.");
    const code = editedCode(field, fromUri, item, options, replacement);
    requests.push(...buildSetFieldCodeRequests(field, code));
    changes.push({ fieldId: field.fieldId, code });
    if (examples.length < 8) examples.push(excerpt({ documents: [index] }, { ...loc, d: 0 }, 50));
  }
  invariant(requests.length <= 8000 && JSON.stringify(requests).length <= 3000000,
    "CHANGE_TOO_LARGE", "This change is too large for one batch. Edit a single occurrence.");
  return { preview: { ...identity, count: changes.length, examples, fromUri, options },
    changes, batch: { requests, writeControl: { requiredRevisionId: document.revisionId } } };
}

export function verifyReferenceChange(document, expected, itemUri) {
  const fields = new Map(listActiveFields(document).map(f => [f.fieldId, f]));
  for (const { fieldId, code } of expected) {
    const field = fields.get(fieldId);
    invariant(field?.kind === "citation" && (code === undefined || field.code === code) &&
      field.items.some(i => i.libraryUri + "/items/" + i.itemKey === itemUri),
    "CHANGE_UNVERIFIED", "The write could not be confirmed. Inspect the document before retrying.");
  }
}

// Short-lived previews belong to this worker instance. A lost connection,
// reload, expired ticket or duplicate confirmation cannot replay a write.
export function referenceChanges({ context, read, resolve, insert, write, native }) {
  const previews = new Map();
  const pending = new Map();
  function clear() {
    for (const preview of previews.values()) clearTimeout(preview.timer);
    previews.clear();
    pending.clear();
  }
  async function activeDocument(params, opts) {
    const tab = await context(opts);
    invariant(tab.documentId === params.documentId, "DOCUMENT_MISMATCH", "Activate the selected document.");
    const doc = await read(tab.documentId, opts);
    return { tab, doc };
  }
  async function passage(params, opts) {
    return maskedPassage((await activeDocument(params, opts)).doc, params);
  }
  async function prepare(params, opts) {
    const { tab, doc } = await activeDocument(params, opts);
    const plan = params.mode === "rewrite" ? prepareRewrite(doc, params) : await prepareReferenceChange(doc, params, resolve);
    const ticket = crypto.randomUUID();
    const previous = previews.get(tab.chromeTabId);
    if (previous) clearTimeout(previous.timer);
    const timer = setTimeout(() => previews.delete(tab.chromeTabId), 120000);
    previews.set(tab.chromeTabId, { ticket, tab, timer, plan, expires: Date.now() + 120000, revision: doc.revisionId });
    return { ...plan.preview, ticket };
  }
  async function confirm(params, opts) {
    exactObject(params, ["ticket", "documentId"]);
    const tab = await context(opts);
    const preview = previews.get(tab.chromeTabId);
    invariant(preview && tab.documentId === params.documentId && preview.tab.documentId === tab.documentId &&
      preview.ticket === params.ticket && preview.expires > Date.now(), "STALE_PREVIEW", "Request a fresh preview in the original tab.");
    clearTimeout(preview.timer);
    previews.delete(tab.chromeTabId);
    pending.set(params.ticket, preview);
    try { return await native(preview.plan.rewrite ? "applyRewrite" : "apply", params); }
    finally { pending.delete(params.ticket); }
  }
  async function apply(params, opts) {
    const preview = pending.get(params.ticket);
    pending.delete(params.ticket);
    invariant(preview && params.documentId === preview.tab.documentId && preview.expires > Date.now(),
      "STALE_PREVIEW", "The confirmation is no longer valid.");
    const { tab, plan } = preview;
    const id = tab.documentId;
    const doc = await read(id, opts);
    const current = await context(opts);
    invariant(doc.revisionId === preview.revision && tab.chromeTabId === current.chromeTabId && current.documentId === id,
      "STALE_PREVIEW", "The document or active tab changed after preview.");
    if (plan.rewrite) {
      await write(id, plan.batch, opts);
      verifyRewrite(await read(id, opts), plan.rewrite);
      return { documentId: id, changed: 1 };
    }
    let expected = plan.changes;
    if (plan.insertion) {
      const result = await insert(plan.insertion, opts, tab);
      expected = [{ fieldId: result.activeFieldId }];
    } else {
      await write(id, plan.batch, opts);
    }
    verifyReferenceChange(await read(id, opts), expected, plan.preview.itemUri);
    return { documentId: id, changed: expected.length };
  }
  return { passage, prepare, confirm, apply, clear };
}
