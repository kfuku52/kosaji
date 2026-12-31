import {
  ANCHOR_TEXT_CAPABILITY,
  BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY,
  DOCUMENT_ITEM_REUSE_CAPABILITY,
  DOCUMENT_METADATA_CAPABILITY,
  KosajiError,
  exactObject,
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_CAPABILITIES,
  auditDuplicateDocumentItems,
  documentCitationItems,
  resolveDocumentCitationItems,
  reuseDocumentItems,
  anchorText,
  buildReplaceFieldTextRequests,
  buildActiveFieldBatch,
  buildCitationField,
  existingDocumentDataString,
  inspectDocumentMetadata,
  isUnicodeText,
  buildRetargetDocumentDataRequests,
  buildPreserveDocumentDataRequests,
  listActiveFields,
  locateUniqueText,
  rangesOverlap,
  requireIsolatedFieldRange,
  PRODUCT_VERSION,
  UNMANAGED_CITATION_COUNT_CAPABILITY,
  safeFieldSummary,
  textStyleAt,
  remainingTime,
  requireDocsRevisionId,
  validateDeadline,
  verifiedDocumentTabs,
  withinDeadline,
  compatibleBridgePeer,
  reviewMethods,
} from "./lib/core.js";
import { referenceService } from "./reference-service.js";
import { readReferenceReport } from "./reference-report.js";
import { GoogleDocsIntegration } from "./google-docs-integration.js";
import { captureCursorAnchor, commitAnchor, editorConfirmed, markAnchorWriteStarted, readCursorAnchorSnapshot, rollbackAnchor as rollbackCursorAnchor } from "./anchor-transaction.js";

const NATIVE_HOST = "com.kosaji.docs.bridge";
const DOCUMENT_ID = /^[A-Za-z0-9_-]{10,256}$/;
const DOCS_RESPONSE_LIMIT = 32 * 1024 * 1024;
const DOCUMENT_LIST_RESPONSE_LIMIT = 1024 * 1024;
const DOCS_TIMEOUT_MS = 20_000;
const TAB_DISCOVERY_TIMEOUT_MS = 1500;
const PICKER_URL = "https://picker.example.invalid/picker/";
const PICKER_REDIRECT_PATH = "picker";
const PICKER_STATE_BYTES = 32;
// A Google write error may echo a named-range value containing citation metadata.
// Forward only familiar structural vocabulary after redacting request values.
const SAFE_DOCS_REASON_WORDS = new Set((
  "a already an and are as at attribute be before between by can cannot character characters "
  + "contain contains content document documents does empty end endindex equal exceeds exist exists "
  + "expected field fields final for from greater has in index inside insert invalid is less length "
  + "limit location long longer many maximum minimum missing more must name named newline no not null "
  + "number of one only or outside paragraph property provided range redacted request required "
  + "same segment set shorter should specified start startindex style tab tabid text than the "
  + "to too unsupported valid value within"
).split(" "));
const SAFE_DOCS_REQUEST_FIELDS = new Set((
  "range startindex endindex tabid segmentid name text location textstyle link url fields "
  + "bold italic underline baselineoffset"
).split(" "));
// With includeTabsContent=true, document content lives under tabs. Keep childTabs
// unmasked so deeper nested tabs retain the same content needed by the reader.
const DOCUMENT_FIELDS = "documentId,revisionId,tabs(tabProperties(tabId,index),documentTab(body,headers,footers,footnotes,namedRanges),childTabs)";
let nativePort;
let bridgeInfo;
let bridgeHandshake;
let reconnectTimer;
let bridgeRequestActive;
let pendingDocumentCreation;
let pendingPicker;
const integration = new GoogleDocsIntegration({
  chromeApi: chrome,
  getContext: (expected) => expected ? pinnedDocumentContext(expected) : activeDocumentContext(),
  getToken: googleToken,
  getDocument,
  request: docsRequest,
});
const references = referenceService({
  context: activeDocumentContext, read: readReferenceDocument, list: listDocumentPage,
  pick: pickerSelection,
  peer: () => bridgeInfo, send: message => nativePort.postMessage(message),
  insert: (params, opts, tab) => insertCitation(params, opts.deadlineAt, opts.signal, tab),
  async write(id, batch, opts) {
    const token = await withinDeadline(() => googleToken(false), opts);
    await docsRequest("https://docs.googleapis.com/v1/documents/" + encodeURIComponent(id) + ":batchUpdate",
      token, { ...opts, method: "POST", body: JSON.stringify(batch) });
  },
});

chrome.runtime.onInstalled.addListener(connectBridge);
chrome.runtime.onStartup.addListener(connectBridge);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "kosaji.referencePanel") {
    references.handle(message, sender)
      .then(result => sendResponse({ ok: true, result }))
      .catch(error => sendResponse({ ok: false, code: error?.code ?? "PANEL_ERROR" }));
    return true;
  }
  if (message?.type === "kosaji.citationClicked") {
    references.select(message, sender).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "kosaji.popupStatus") {
    popupStatus()
      .then(sendResponse)
      .catch(error => sendResponse({ connected: false, errorCode: error instanceof KosajiError ? error.code : "STATUS_FAILED" }));
    return true;
  }
  if (message?.type === "kosaji.authorizeGoogle") {
    authorizeGoogle()
      .then(() => sendResponse({ ok: true }))
      .catch(error => sendResponse(safeFailure(error, "GOOGLE_AUTH_FAILED", "Google authorization failed.")));
    return true;
  }
  if (message?.type === "kosaji.createDocument") {
    // The popup and setup page can both be open while Google prompts for consent.
    pendingDocumentCreation ??= createKosajiDocument().finally(() => { pendingDocumentCreation = undefined; });
    pendingDocumentCreation
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse(safeFailure(error, "DOCUMENT_CREATE_FAILED", "Could not create the Google document.")));
    return true;
  }
  if (message?.type === "kosaji.openPicker") {
    pickerSelection()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse(safeFailure(error, "PICKER_OPEN_FAILED", "Could not open Google Drive Picker.")));
    return true;
  }
  if (message?.type === "kosaji.diagnostics") {
    collectDiagnostics()
      .then((report) => sendResponse({ ok: true, report }))
      .catch(() => sendResponse({ ok: false, code: "DIAGNOSTICS_FAILED", message: "Could not create diagnostics." }));
    return true;
  }
});
connectBridge();

function connectBridge() {
  if (nativePort || reconnectTimer !== undefined) return;
  let port;
  try {
    port = chrome.runtime.connectNative(NATIVE_HOST);
    nativePort = port;
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const timeout = 5000;
    const timer = setTimeout(() => disconnectBridge(port, true), timeout);
    bridgeHandshake = { promise, resolve, timer, deadlineAt: Date.now() + timeout };
    port.onMessage.addListener((message) => nativePort === port ? handleBridgeMessage(message) : undefined);
    port.onDisconnect.addListener(() => {
      // Chrome reports an unchecked error unless lastError is read in this callback.
      // The connection state and retry below handle the disconnect without logging it.
      void chrome.runtime.lastError;
      disconnectBridge(port, false);
    });
  } catch {
    disconnectBridge(port, true);
  }
}

function finishHandshake() {
  if (!bridgeHandshake) return;
  clearTimeout(bridgeHandshake.timer);
  bridgeHandshake.resolve();
  bridgeHandshake = undefined;
}

function disconnectBridge(port, closePort) {
  if (nativePort !== port) return;
  references.disconnect();
  nativePort = undefined;
  bridgeInfo = undefined;
  finishHandshake();
  bridgeRequestActive?.controller.abort();
  integration.end();
  if (closePort) {
    try { port?.disconnect(); } catch { /* The native port is already unavailable. */ }
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    connectBridge();
  }, 1500);
}

async function handleBridgeMessage(message) {
  if (message?.type === "kosaji.panelResult") return references.receive(message.response);
  if (message?.type === "kosaji.aiChanged") {
    const { notice } = message;
    if (typeof notice === "string" && /^[0-9a-f-]{36}$/.test(notice)) {
      await chrome.runtime.sendMessage({ type: "kosaji.aiChanged", notice }).catch(() => {});
    }
    return;
  }
  if (bridgeHandshake && Date.now() >= bridgeHandshake.deadlineAt) {
    disconnectBridge(nativePort, true);
    return;
  }
  if (message?.type === "kosaji.bridgeReady") {
    finishHandshake();
    bridgeInfo = undefined;
    if (compatibleBridgePeer(message)) {
      bridgeInfo = {
        productVersion: message.productVersion,
        protocolVersion: message.protocolVersion,
        capabilities: message.capabilities,
      };
    }
    return;
  }
  if (message?.type === "kosaji.cancelRequest") {
    if (bridgeRequestActive?.id === message.requestId) {
      bridgeRequestActive.controller.abort();
      integration.end();
    }
    return;
  }
  if (!nativePort || typeof message?.id !== "string") return;
  const port = nativePort;
  const respond = (response) => {
    try { port.postMessage(response); } catch { /* A disconnected caller recovers through requestStatus. */ }
  };
  if (bridgeRequestActive) {
    respond({ id: message.id, ok: false, error: { code: "EXTENSION_BUSY", message: "A document command is still running." } });
    return;
  }
  const controller = new AbortController();
  bridgeRequestActive = { id: message.id, controller };
  try {
    const deadlineAt = validateDeadline(message.deadlineAt);
    if (!bridgeInfo) throw codedError("VERSION_MISMATCH", "A compatible Kosaji bridge handshake is required.");
    remainingTime(deadlineAt);
    const result = await route(message.method, message.params === undefined ? {} : message.params, deadlineAt, controller.signal);
    respond({ id: message.id, ok: true, result });
  } catch (error) {
    respond({
      id: message.id,
      ok: false,
      error: {
        code: typeof error?.code === "string" ? error.code : "EXTENSION_ERROR",
        message: typeof error?.message === "string" ? error.message : "Extension operation failed.",
      },
    });
  } finally {
    bridgeRequestActive = undefined;
  }
}

async function route(method, params, deadlineAt, signal) {
  if (method === "extension.applyReference") return references.apply(params, { deadlineAt, signal });
  if (typeof method === "string" && method.startsWith("extension.") && reviewMethods.includes(method.slice(10))) {
    return readReferenceReport(method.slice(10), params, readReferenceDocument, { deadlineAt, signal });
  }
  if (method === "extension.capabilities") return { productVersion: PRODUCT_VERSION,
    protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES };
  if (method === "extension.status") return activeDocumentContext({ deadlineAt, signal });
  if (method === "extension.listDocuments") return listDocuments(params, { deadlineAt, signal });
  if (method === "extension.preview") {
    return previewCitation(params, { deadlineAt, signal });
  }
  if (method === "extension.listCitations") return listCitations(params, { deadlineAt, signal });
  if (method === "extension.inspectDocument") return inspectDocument(params, { deadlineAt, signal });
  if (method === "extension.auditDuplicateItems") return auditDuplicateItems(params, { deadlineAt, signal });
  if (method === "extension.insertCitation") return insertCitation(params, deadlineAt, signal);
  if (method === "extension.beginIntegration") {
    exactObject(params, ["documentId", "targetFieldId", "anchorText"], "integration params");
    if (params.anchorText !== undefined) {
      if (!bridgeInfo?.capabilities.includes(BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY)) {
        throw codedError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion before inserting a bibliography at exact text.");
      }
      if (params.documentId === undefined || params.targetFieldId !== undefined) {
        throw codedError("INVALID_REQUEST", "Bibliography anchorText requires documentId and cannot be combined with fieldId.");
      }
      anchorText(params.anchorText);
    }
    const context = await resolveDocumentContext(params.documentId, { deadlineAt, signal });
    remainingTime(deadlineAt, signal);
    integration.begin(context, deadlineAt, params.targetFieldId);
    if (params.anchorText !== undefined) {
      try { await integration.prepareTextBibliography(params.anchorText); }
      catch (error) { integration.end(); throw error; }
    }
    return { documentId: context.documentId };
  }
  if (method === "extension.integrationCommand") {
    return integration.execute(params.command, params.arguments);
  }
  if (method === "extension.endIntegration") {
    integration.end();
    return { ended: true };
  }
  throw codedError("UNKNOWN_METHOD", "The extension method is not allowed.");
}

async function insertCitation(params, deadlineAt, signal, panelTab) {
  exactObject(params, ["items", "citationNumber", "styleId", "superscript", "documentTabId", "documentId",
    "replaceFieldId", "anchorText", "reuseDocumentItems"], "citation insertion params");
  checkDocumentReusePeer(params);
  if (params.anchorText !== undefined) {
    if (params.replaceFieldId !== undefined) {
      throw codedError("INVALID_REQUEST", "anchorText and replaceFieldId cannot be used together.");
    }
    if (!bridgeInfo?.capabilities.includes(ANCHOR_TEXT_CAPABILITY)) {
      throw codedError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion before using anchorText.");
    }
    const text = anchorText(params.anchorText);
    const documentId = await resolveReadDocumentId(params.documentId, { deadlineAt, signal });
    const token = await withinDeadline(() => googleToken(false), { deadlineAt, signal });
    return insertCitationAtText(documentId, token, text, params, deadlineAt, signal);
  }
  const context = await resolveDocumentContext(params.documentId, { deadlineAt, signal });
  const token = await withinDeadline(() => googleToken(false), { deadlineAt, signal });
  if (panelTab) {
    await confirmActiveDocument(panelTab, { deadlineAt, signal });
    if (context.chromeTabId !== panelTab.chromeTabId) throw codedError("DOCUMENT_MISMATCH", "The cursor tab changed.");
  }
  if (params.replaceFieldId !== undefined) {
    const document = await getDocument(context.documentId, token, { deadlineAt, signal });
    return replaceCitation(context, token, document, params, deadlineAt, signal);
  }
  remainingTime(deadlineAt, signal);
  const ownedAnchor = await captureCursorAnchor(chrome, context, { deadlineAt, signal });
  let response;
  let field;
  let reuseResult;
  let remoteWriteAttempted = false;
  try {
    const options = { deadlineAt, signal };
    const { document, anchor } = await readCursorAnchorSnapshot({
      ownedAnchor, documentTabId: params.documentTabId, options,
      checkContext: () => assertDocumentContext(context, options),
      readDocument: () => getDocument(context.documentId, token, options),
    });
    const resolution = resolveItemsInDocument(params, document);
    reuseResult = resolution.result;
    const storedDocumentData = existingDocumentDataString(document);
    field = buildCitationField(resolution.items, {
      citationNumber: params.citationNumber,
      renderedText: params.renderedText,
      styleId: params.styleId,
      superscript: params.superscript,
      documentData: storedDocumentData ?? params.documentData,
    });
    const batch = buildActiveFieldBatch(anchor, field, {
      requiredRevisionId: requireDocsRevisionId(document.revisionId),
      superscript: params.superscript,
      textStyle: textStyleAt(document, anchor),
      includeDocumentData: storedDocumentData === undefined,
    });
    preserveInsertionPreferences(document, anchor, field, batch);
    await assertDocumentContext(context, { deadlineAt, signal });
    remainingTime(deadlineAt, signal);
    await markAnchorWriteStarted(chrome, context, ownedAnchor, { deadlineAt, signal });
    await assertDocumentContext(context, { deadlineAt, signal });
    remainingTime(deadlineAt, signal);
    remoteWriteAttempted = true;
    response = await docsRequest(
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(context.documentId)}:batchUpdate`,
      token,
      { method: "POST", body: JSON.stringify(batch), deadlineAt, signal },
    );
  } catch (error) {
    const rolledBack = await rollbackAnchor(context, token, ownedAnchor, remoteWriteAttempted);
    if (!rolledBack) {
      throw codedError(
        "ROLLBACK_INCOMPLETE",
        "Citation insertion failed and the temporary cursor anchor could not be removed. Remove the visible Kosaji anchor before retrying.",
      );
    }
    throw error;
  }
  await commitAnchor(chrome, context, ownedAnchor);
  return {
    document: { source: "activeGoogleDocsTab", idHash: await sha256(context.documentId) },
    anchor: { source: "currentCursor", shortLived: true },
    renderedCitation: field.renderedText,
    activeFieldId: field.fieldId,
    compatibility: {
      officialConnectorChecksPassed: false,
      state: "pending",
    },
    warnings: ["Run the official Connector compatibility checks before release."],
    bibliographyUpdated: false,
    writeControl: response.writeControl ?? null,
    ...reuseResult,
  };
}

async function insertCitationAtText(documentId, token, text, params, deadlineAt, signal) {
  let fieldIdentity;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const document = await getDocument(documentId, token, { deadlineAt, signal });
    const resolution = resolveItemsInDocument(params, document);
    let target;
    try {
      target = locateUniqueText(document, text, params.documentTabId);
    } catch (error) {
      if (error?.code === "ANCHOR_EXPIRED") {
        throw codedError("ANCHOR_TEXT_MISMATCH", "The specified text must occur exactly once in the selected document tab.");
      }
      throw error;
    }
    if (listActiveFields(document).some(field => rangesOverlap(field.range, target))) {
      throw codedError("ANCHOR_TEXT_OVERLAPS_FIELD", "The specified text overlaps an existing Zotero field.");
    }
    const revisionId = requireDocsRevisionId(document.revisionId);
    const storedDocumentData = existingDocumentDataString(document);
    const field = buildCitationField(resolution.items, {
      ...fieldIdentity,
      citationNumber: params.citationNumber,
      renderedText: params.renderedText,
      styleId: params.styleId,
      superscript: params.superscript,
      documentData: storedDocumentData ?? params.documentData,
    });
    fieldIdentity = { fieldId: field.fieldId, citationId: field.citationId };
    const batch = buildActiveFieldBatch(target, field, {
      requiredRevisionId: revisionId,
      superscript: params.superscript,
      textStyle: textStyleAt(document, target),
      includeDocumentData: storedDocumentData === undefined,
    });
    preserveInsertionPreferences(document, target, field, batch);
    remainingTime(deadlineAt, signal);
    let response;
    try {
      response = await docsRequest(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
        token,
        { method: "POST", body: JSON.stringify(batch), deadlineAt, signal },
      );
    } catch (error) {
      if (error?.code === "DOCS_REVISION_MISMATCH" && attempt === 0) continue;
      throw error;
    }
    return {
      document: { source: "activeGoogleDocsTab", idHash: await sha256(documentId) },
      anchor: { source: "existingDocumentText", shortLived: false },
      renderedCitation: field.renderedText,
      activeFieldId: field.fieldId,
      compatibility: { officialConnectorChecksPassed: false, state: "pending" },
      warnings: ["Run the official Connector compatibility checks before release."],
      bibliographyUpdated: false,
      writeControl: response.writeControl ?? null,
      ...resolution.result,
    };
  }
  throw codedError("DOCS_REVISION_MISMATCH", "Google Docs changed during citation insertion.");
}

function preserveInsertionPreferences(document, target, field, batch) {
  const preferences = buildPreserveDocumentDataRequests(document, target,
    { ...target, endIndex: target.startIndex + field.renderedText.length });
  batch.requests = [...preferences.beforeRequests, ...batch.requests, ...preferences.afterRequests];
}

function replacementTarget(document, fieldId) {
  verifiedDocumentTabs(document);
  const fields = listActiveFields(document);
  const current = fields.find(field => field.fieldId === fieldId);
  if (!current || current.kind !== "citation") {
    throw codedError("FIELD_NOT_FOUND", "The citation selected for replacement was not found.");
  }
  requireIsolatedFieldRange(fields, current);
  return current;
}

async function replaceCitation(context, token, document, params, deadlineAt, signal) {
  const resolution = resolveItemsInDocument(params, document);
  const current = replacementTarget(document, params.replaceFieldId);
  const field = buildCitationField(resolution.items, {
    fieldId: current.fieldId,
    citationNumber: params.citationNumber,
    renderedText: params.renderedText,
    styleId: params.styleId,
    superscript: params.superscript,
    documentData: existingDocumentDataString(document) ?? params.documentData,
  });
  const replacement = buildReplaceFieldTextRequests(
    { ...current, code: field.fieldCode },
    field.formattedCitation,
    { textStyle: textStyleAt(document, current.range) },
  );
  const preferences = buildRetargetDocumentDataRequests(document, replacement.range);
  await assertDocumentContext(context, { deadlineAt, signal });
  const response = await docsRequest(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(context.documentId)}:batchUpdate`,
    token,
    {
      method: "POST",
      deadlineAt,
      signal,
      body: JSON.stringify({
        requests: [...preferences.beforeRequests, ...replacement.requests, ...preferences.afterRequests],
        writeControl: { requiredRevisionId: requireDocsRevisionId(document.revisionId) },
      }),
    },
  );
  return {
    document: { source: "activeGoogleDocsTab", idHash: await sha256(context.documentId) },
    anchor: { source: "existingActiveField", shortLived: false },
    renderedCitation: field.renderedText,
    activeFieldId: field.fieldId,
    compatibility: { officialConnectorChecksPassed: false, state: "pending" },
    warnings: ["Run Zotero Refresh to confirm style-specific rendering."],
    bibliographyUpdated: false,
    writeControl: response.writeControl ?? null,
    ...resolution.result,
  };
}

async function previewCitation(params, options) {
  exactObject(params, ["items", "replaceFieldId", "documentId", "reuseDocumentItems"], "citation preview params");
  checkDocumentReusePeer(params);
  const itemCount = Array.isArray(params.items) ? params.items.length : 0;
  let document;
  if (bridgeInfo?.capabilities.includes(DOCUMENT_ITEM_REUSE_CAPABILITY) || params.replaceFieldId !== undefined) {
    const documentId = await resolveReadDocumentId(params.documentId, options);
    const token = await withinDeadline(() => googleToken(false), options);
    document = await getDocument(documentId, token, options);
  }
  const resolution = resolveItemsInDocument(params, document);
  if (params.replaceFieldId === undefined) {
    return {
      itemCount,
      activeField: true,
      fallback: "none",
      replacement: false,
      existingItemKeys: [],
      ...resolution.result,
    };
  }
  const field = replacementTarget(document, params.replaceFieldId);
  return {
    itemCount,
    activeField: true,
    fallback: "none",
    replacement: true,
    existingItemKeys: field.items.map((item) => item.itemKey),
    ...resolution.result,
  };
}

function checkDocumentReusePeer(params) {
  if (!bridgeInfo?.capabilities.includes(DOCUMENT_ITEM_REUSE_CAPABILITY)
    && (params.reuseDocumentItems !== undefined || params.items?.some(item => item.source === "document"))) {
    throw codedError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion before using document items.");
  }
}

function resolveItemsInDocument(params, document) {
  const supported = bridgeInfo?.capabilities.includes(DOCUMENT_ITEM_REUSE_CAPABILITY);
  if (!supported) return { items: params.items, result: {} };
  const resolution = resolveDocumentCitationItems(params.items, documentCitationItems(document), reuseDocumentItems(params.reuseDocumentItems));
  return { items: resolution.items, result: { reusedItems: resolution.reusedItems } };
}

async function auditDuplicateItems(params, options) {
  exactObject(params, ["documentId"], "duplicate audit params");
  if (!bridgeInfo?.capabilities.includes(DOCUMENT_ITEM_REUSE_CAPABILITY)) {
    throw codedError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion before auditing duplicate items.");
  }
  const documentId = await resolveReadDocumentId(params.documentId, options);
  const token = await withinDeadline(() => googleToken(false), options);
  const document = await getDocument(documentId, token, options);
  return { document: { source: "activeGoogleDocsTab", idHash: await sha256(documentId) },
    duplicateGroups: auditDuplicateDocumentItems(documentCitationItems(document)) };
}

async function listCitations(params, options) {
  exactObject(params, ["documentId"], "citation list params");
  const documentId = await resolveReadDocumentId(params.documentId, options);
  const token = await withinDeadline(() => googleToken(false), options);
  const fields = listActiveFields(await getDocument(documentId, token, options));
  return {
    document: { source: "activeGoogleDocsTab", idHash: await sha256(documentId) },
    citations: fields.filter((field) => field.kind === "citation").map(safeFieldSummary),
    bibliographies: fields.filter((field) => field.kind === "bibliography").map((field) => ({
      fieldId: field.fieldId,
      documentTabId: field.range.tabId,
    })),
    ...(bridgeInfo?.capabilities.includes(UNMANAGED_CITATION_COUNT_CAPABILITY)
      ? { unmanagedCitationCount: fields.filter((field) => field.kind === "unmanagedCitation").length }
      : {}),
  };
}

async function inspectDocument(params, options) {
  exactObject(params, ["documentId"], "inspectDocument params");
  if (!bridgeInfo?.capabilities.includes(DOCUMENT_METADATA_CAPABILITY)) {
    throw codedError("BRIDGE_UPDATE_REQUIRED", "Update the Kosaji Cite companion to inspect document metadata.");
  }
  const documentId = await resolveReadDocumentId(params.documentId, options);
  const token = await withinDeadline(() => googleToken(false), options);
  return inspectDocumentMetadata(await getDocument(documentId, token, options));
}

function rollbackAnchor(context, token, anchor, remoteWriteAttempted) {
  return rollbackCursorAnchor({
    chromeApi: chrome, context, token, anchor, remoteWriteAttempted, getDocument,
    batchUpdate: (documentId, accessToken, requests, revisionId, options) => docsRequest(
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      accessToken,
      { ...options, method: "POST", body: JSON.stringify({ requests, writeControl: { requiredRevisionId: revisionId } }) },
    ),
  });
}

async function assertDocumentContext(expected, options) {
  await pinnedDocumentContext(expected, options);
}

function resolveDocumentContext(documentId, options) {
  if (documentId === undefined) return activeDocumentContext(options);
  if (typeof documentId !== "string" || !DOCUMENT_ID.test(documentId)) {
    throw codedError("INVALID_DOCUMENT_ID", "The requested Google document ID is invalid.");
  }
  return withinDeadline(async () => {
    // Tab URL/title are deliberately not inspected: the declared content script
    // reports the identity of each loaded Docs tab without broad tabs permission.
    const contexts = await loadedDocumentContexts(options);
    const matches = contexts.filter((context) => context?.documentId === documentId)
      .sort((left, right) => left.chromeTabId - right.chromeTabId);
    if (matches.length === 0) {
      throw codedError("DOCUMENT_TAB_NOT_FOUND", "Open the requested Google Doc in a loaded Chrome tab first.");
    }
    // Prefer the matching foreground tab; otherwise pick a stable tab ID.
    // Once chosen, later checks address this exact tab, never another copy.
    const activeTab = await queryActiveTab();
    return matches.find((context) => context.chromeTabId === activeTab?.id) ?? matches[0];
  }, options);
}

function loadedTab(tab) {
  return Number.isSafeInteger(tab?.id) && tab.id >= 0 && (tab.discarded === undefined || tab.discarded === false);
}

async function loadedDocumentContexts(options) {
  const tabs = await withinDeadline(() => chrome.tabs.query({}), options);
  if (!Array.isArray(tabs)) throw codedError("DOCUMENT_MISMATCH", "Could not confirm the open document tabs.");
  const ids = new Set(tabs.filter(loadedTab).map(tab => tab.id));
  return Promise.all([...ids]
    .map(id => withinDeadline(() => readTabDocumentContext(id), {
      deadlineAt: Math.min(options.deadlineAt, Date.now() + TAB_DISCOVERY_TIMEOUT_MS),
      signal: options.signal,
    }).catch(() => null)));
}

async function listDocumentPage(params, options) {
  exactObject(params, ["pageToken"], "listDocuments params");
  validatePageToken(params.pageToken);
  const token = await withinDeadline(() => googleToken(false), options);
  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.search = new URLSearchParams({
    q: "mimeType = 'application/vnd.google-apps.document' and trashed = false",
    spaces: "drive", pageSize: "100", orderBy: "name",
    fields: "nextPageToken,incompleteSearch,files(id,name,capabilities(canEdit))",
    supportsAllDrives: "true", includeItemsFromAllDrives: "true",
    ...(params.pageToken === undefined ? {} : { pageToken: params.pageToken }),
  }).toString();
  // drive.file supplies the durable per-file registration. Do not cache identities
  // or names locally, or let open tabs grant access to previously unselected files.
  const page = await withinDeadline(() => docsRequest(url.toString(), token, options, "Drive", DOCUMENT_LIST_RESPONSE_LIMIT), options);
  if (!page || typeof page !== "object" || Array.isArray(page)
    || !Array.isArray(page.files) || page.files.length > 100
    || (page.incompleteSearch !== undefined && typeof page.incompleteSearch !== "boolean")) {
    throw codedError("INVALID_GOOGLE_RESPONSE", "Google returned an invalid document list.");
  }
  validatePageToken(page.nextPageToken);
  if (page.nextPageToken !== undefined && page.nextPageToken === params.pageToken) {
    throw codedError("INVALID_GOOGLE_RESPONSE", "Google returned the same document list page token.");
  }
  const documents = page.files.map((file) => {
    if (typeof file?.id !== "string" || !DOCUMENT_ID.test(file.id)
      || !isUnicodeText(file.name) || file.name.length > 1024
      || typeof file.capabilities?.canEdit !== "boolean") {
      throw codedError("INVALID_GOOGLE_RESPONSE", "Google returned invalid document metadata.");
    }
    return { documentId: file.id, title: file.name, canEdit: file.capabilities.canEdit };
  });
  if (new Set(documents.map((document) => document.documentId)).size !== documents.length) {
    throw codedError("INVALID_GOOGLE_RESPONSE", "Google returned duplicate document identities.");
  }
  return { documents, incompleteSearch: page.incompleteSearch ?? false,
    ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }) };
}

async function listDocuments(params, options) {
  // The public list needs open-tab metadata. The sidebar only uses its own
  // active tab and resolves that once after fetching the authorized pages.
  const page = await listDocumentPage(params, options);
  const { documents } = page;
  if (documents.length) {
    const contexts = await loadedDocumentContexts(options);
    const activeTab = await withinDeadline(queryActiveTab, options);
    remainingTime(options.deadlineAt, options.signal);
    const open = new Set();
    let activeId;
    for (const context of contexts) {
      if (!context) continue;
      open.add(context.documentId);
      if (context.chromeTabId === activeTab?.id) activeId = context.documentId;
    }
    for (const entry of documents) {
      entry.open = open.has(entry.documentId);
      entry.active = entry.documentId === activeId;
    }
  }
  return page;
}

function validatePageToken(value) {
  if (value !== undefined && (!isUnicodeText(value) || value.length < 1 || value.length > 4096)) {
    throw codedError("INVALID_PAGE_TOKEN", "The document list page token is invalid.");
  }
}

async function resolveReadDocumentId(documentId, options) {
  if (documentId === undefined) return (await activeDocumentContext(options)).documentId;
  if (typeof documentId !== "string" || !DOCUMENT_ID.test(documentId)) {
    throw codedError("INVALID_DOCUMENT_ID", "The requested Google document ID is invalid.");
  }
  return documentId;
}

function pinnedDocumentContext(expected, options = { deadlineAt: Date.now() + DOCS_TIMEOUT_MS }) {
  return withinDeadline(async () => {
    const current = await readTabDocumentContext(expected.chromeTabId);
    remainingTime(options.deadlineAt, options.signal);
    if (current?.documentId !== expected.documentId) {
      throw codedError("DOCUMENT_MISMATCH", "The selected Google Docs tab changed or closed before the command.");
    }
    return current;
  }, options);
}

function activeDocumentContext(options = { deadlineAt: Date.now() + DOCS_TIMEOUT_MS }) {
  return withinDeadline(() => readActiveDocumentContext(options), options);
}

async function queryActiveTab(windowId) {
  const tabs = await chrome.tabs.query(windowId === undefined
    ? { active: true, lastFocusedWindow: true } : { active: true, windowId });
  const tab = tabs?.[0];
  if (!Array.isArray(tabs) || tabs.length > 1 ||
      (tabs.length && (!loadedTab(tab) || (tab.active !== undefined && tab.active !== true) ||
        (windowId !== undefined && tab.windowId !== windowId)))) {
    throw codedError("DOCUMENT_MISMATCH", "Could not confirm the active tab. Select the intended document and try again.");
  }
  return tab;
}

async function readActiveDocumentContext({ deadlineAt, signal, windowId }) {
  const tab = await queryActiveTab(windowId);
  remainingTime(deadlineAt, signal);
  if (!tab) {
    throw codedError("NO_ACTIVE_DOCUMENT", "Open an editable Google Docs document first.");
  }
  const context = await readTabDocumentContext(tab.id);
  remainingTime(deadlineAt, signal);
  if (!context) throw codedError("NO_ACTIVE_DOCUMENT", "Open an editable Google Docs document first.");
  return context;
}

async function readTabDocumentContext(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "kosaji.documentContext" });
    if (editorConfirmed(response) && typeof response.documentId === "string" && DOCUMENT_ID.test(response.documentId)) {
      return { documentId: response.documentId, chromeTabId: tabId };
    }
  } catch {
    // Non-Docs, discarded, and closed tabs do not have our content script.
  }
  return null;
}

async function confirmActiveDocument(expected, options) {
  const current = await activeDocumentContext(options);
  if (current.chromeTabId !== expected.chromeTabId || current.documentId !== expected.documentId) {
    throw codedError("DOCUMENT_MISMATCH", "The active Google Doc changed. Check access again in the intended tab.");
  }
}

async function authorizeGoogle() {
  const context = await activeDocumentContext();
  const token = await googleToken(true);
  const options = { deadlineAt: Date.now() + DOCS_TIMEOUT_MS };
  await confirmActiveDocument(context, options);
  await verifyDocumentAccess(context.documentId, token, options);
  await confirmActiveDocument(context, options);
}

async function createKosajiDocument() {
  const token = await googleToken(true);
  // Start the budget after consent. Never resume tab creation from a late POST.
  const options = { deadlineAt: Date.now() + DOCS_TIMEOUT_MS };
  let document;
  try {
    document = await withinDeadline(() => docsRequest(
      "https://docs.googleapis.com/v1/documents",
      token,
      { ...options, method: "POST", body: JSON.stringify({ title: "Kosaji Cite" }) },
    ), options);
  } catch (error) {
    if (["GOOGLE_AUTH_REQUIRED", "DOCS_API_NOT_ENABLED", "DOCUMENT_ACCESS_DENIED"].includes(error?.code)) throw error;
    // Losing the response does not imply that Google rejected the write.
  }
  if (typeof document?.documentId !== "string" || !DOCUMENT_ID.test(document.documentId)) {
    throw codedError("DOCUMENT_CREATE_UNCONFIRMED", "Check Google Drive for a new Kosaji Cite document before trying again.");
  }
  try {
    await openDocumentTab(document.documentId, {}, options);
  } catch {
    throw codedError("DOCUMENT_OPEN_FAILED", "The document was created. Check open tabs or open it from Google Drive.");
  }
}

function confirmedTab(tab, active) {
  return loadedTab(tab) && Number.isSafeInteger(tab.windowId) && tab.windowId >= 0 && tab.active === active;
}

async function openDocumentTab(documentId, placement, options) {
  const tab = await withinDeadline(() => chrome.tabs.create({
    url: `https://docs.google.com/document/d/${encodeURIComponent(documentId)}/edit`,
    ...placement,
  }), options);
  remainingTime(options.deadlineAt, options.signal);
  // No tabs permission is required to check creation and activation. The
  // content script may not yet be available in a newly opened document.
  if (!confirmedTab(tab, placement.active ?? true)) throw new Error("Could not confirm the new document tab.");
  return tab;
}

async function googleToken(interactive) {
  let result;
  try {
    result = await chrome.identity.getAuthToken({ interactive });
  } catch {
    // Identity errors can contain account details. Report a missing grant below.
  }
  const token = typeof result === "string" ? result : result?.token;
  if (result?.error != null || typeof token !== "string" || !/^[!-~]+$/.test(token)) {
    throw codedError(
      "GOOGLE_AUTH_REQUIRED",
      interactive
        ? "Google authorization was not granted."
        : "Authorize Google access from the Kosaji Cite popup first.",
    );
  }
  return token;
}

async function removeGoogleToken(token) {
  return chrome.identity.removeCachedAuthToken({ token });
}

async function freshGoogleToken() {
  const cachedToken = await googleToken(true);
  try {
    await withinDeadline(() => removeGoogleToken(cachedToken), { deadlineAt: Date.now() + DOCS_TIMEOUT_MS });
  } catch {
    throw codedError("GOOGLE_AUTH_REQUIRED", "Google authorization could not be refreshed.");
  }
  return googleToken(true);
}

async function readReferenceDocument(id, options, method) {
  const token = await withinDeadline(() => googleToken(false), options);
  const fields = "title," + DOCUMENT_FIELDS.replace("tabId,index", "tabId,index,title");
  // The numbered figure report uses paragraph text and links only.
  return getDocument(id, token, options, method === "findReferences" ? fields.replace(",namedRanges", "") : fields);
}

async function getDocument(documentId, token, options, fields = DOCUMENT_FIELDS) {
  const document = await docsRequest(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}`
      + `?includeTabsContent=true&fields=${encodeURIComponent(fields)}`,
    token,
    options,
  );
  requireRequestedDocument(document, documentId);
  if (!Array.isArray(document.tabs) || !document.tabs.length) {
    throw codedError("DOCS_API_ERROR", "Google Docs returned a document without tabs.");
  }
  return document;
}

async function verifyDocumentAccess(documentId, token, options) {
  const document = await withinDeadline(() => docsRequest(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}?fields=documentId`,
    token,
    options,
  ), options);
  requireRequestedDocument(document, documentId);
}

function requireRequestedDocument(document, documentId) {
  if (document?.documentId !== documentId) {
    throw codedError("DOCUMENT_MISMATCH", "Google Docs did not confirm the requested document.");
  }
}

async function docsRequest(url, token, init = {}, api = "Docs", responseLimit = DOCS_RESPONSE_LIMIT) {
  const { deadlineAt, signal, ...requestInit } = init;
  const batchUpdate = api === "Docs" && requestInit.method === "POST" && url.endsWith(":batchUpdate");
  const timeout = requestTimeout(deadlineAt === undefined ? DOCS_TIMEOUT_MS : Math.min(DOCS_TIMEOUT_MS, remainingTime(deadlineAt, signal)));
  let response;
  try {
    response = await fetch(url, {
      ...requestInit,
      cache: "no-store",
      redirect: "error",
      signal: signal ? AbortSignal.any([timeout.signal, signal]) : timeout.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    if (!response.ok) {
      if (response.status === 401) {
        // Google already rejected this credential. Local cache cleanup must
        // not delay that result or leave the response body open.
        void removeGoogleToken(token).catch(() => {});
      }
      const detail = api === "Docs" && response.status === 400
        ? await safeDocsBadRequestDetail(response, batchUpdate ? requestInit.body : undefined)
        : undefined;
      throw codedError(
        detail?.code ?? await safeGoogleErrorCode(response, api),
        `Google ${api} API returned HTTP ${response.status}${detail ? ` (${detail.message})` : ""}.`,
      );
    }
    const value = await readBoundedJson(response, responseLimit);
    if (deadlineAt !== undefined) remainingTime(deadlineAt, signal);
    // A successful POST may already have changed the document. An ambiguous
    // acknowledgement must never trigger the revision-conflict retry.
    if (batchUpdate && (typeof value?.documentId !== "string" || !DOCUMENT_ID.test(value.documentId)
        || !url.endsWith(`/${value.documentId}:batchUpdate`) || value.error != null)) {
      throw codedError("DOCUMENT_UPDATE_UNCONFIRMED", "Check the document for the requested changes before retrying.");
    }
    if (value?.error != null) {
      throw codedError(api === "Drive" ? "INVALID_GOOGLE_RESPONSE" : "DOCS_API_ERROR",
        `Google ${api} returned an error in a successful response.`);
    }
    return value;
  } catch (error) {
    if (deadlineAt !== undefined) remainingTime(deadlineAt, signal);
    if (error instanceof KosajiError) throw error;
    if (timeout.signal.aborted) {
      throw codedError("DOCS_API_TIMEOUT", `Google ${api} API did not respond in time.`);
    }
    throw codedError("DOCS_API_UNAVAILABLE", `Google ${api} API is unavailable.`);
  } finally {
    timeout.cancel();
    // Rejected status codes and oversized Content-Length can leave a body unread.
    if (response?.body && !response.bodyUsed) discardBody(response.body);
  }
}

function discardBody(stream) {
  // A slow or failed cancellation must not replace the original API error.
  try { stream.cancel().catch(() => {}); } catch { /* best effort */ }
}

async function safeGoogleErrorCode(response, api) {
  if (response.status === 401) return "GOOGLE_AUTH_REQUIRED";
  if (response.status === 403) {
    try {
      const payload = await readBoundedJson(response, 8 * 1024);
      const reasons = [
        ...(Array.isArray(payload?.error?.errors) ? payload.error.errors : []),
        ...(Array.isArray(payload?.error?.details) ? payload.error.details : []),
      ].map(entry => entry?.reason);
      if (reasons.some(reason => ["SERVICE_DISABLED", "accessNotConfigured"].includes(reason))) {
        return api === "Drive" ? "DRIVE_API_NOT_ENABLED" : "DOCS_API_NOT_ENABLED";
      }
      if (reasons.some(reason => ["ACCESS_TOKEN_SCOPE_INSUFFICIENT", "insufficientPermissions"].includes(reason))) return "GOOGLE_AUTH_REQUIRED";
    } catch { /* Provider error bodies may contain private values; never forward them. */ }
  }
  if (api === "Drive") return "DRIVE_API_ERROR";
  return response.status === 403 ? "DOCUMENT_ACCESS_DENIED" : "DOCS_API_ERROR";
}

async function safeDocsBadRequestDetail(response, batchBody) {
  try {
    if (!response.body?.getReader) return { message: "invalid request" };
    const payload = await readBoundedJson(response, 8 * 1024);
    const message = typeof payload?.error?.message === "string" ? payload.error.message : "";
    const batchDetail = safeBatchUpdateDetail(message, batchBody);
    if (batchDetail) return batchDetail;
    if (/field mask|field selection/i.test(message)) return { message: "field mask rejected" };
    if (/too large|size limit|exceeds? (?:the )?(?:document|response) limit/i.test(message)) {
      return { message: "document too large" };
    }
    const status = payload?.error?.status;
    if (["INVALID_ARGUMENT", "FAILED_PRECONDITION", "RESOURCE_EXHAUSTED"].includes(status)) return { message: status };
  } catch {
    // Never return a raw Google error body: it can contain document identifiers.
  }
  return { message: "invalid request" };
}

function safeBatchUpdateDetail(message, body) {
  if (typeof body !== "string") return undefined;
  let batch;
  try { batch = JSON.parse(body); } catch { return undefined; }
  if (typeof batch.writeControl?.requiredRevisionId === "string"
    && /(?:required[ _-]*revision(?:[ _-]*id)?|revision[ _-]*id)/i.test(message)
    && /(?:mismatch|does not match|not (?:the )?(?:latest|current)|has changed|was changed|out of date|stale)/i.test(message)) {
    return { code: "DOCS_REVISION_MISMATCH", message: "required revision mismatch" };
  }
  const match = /^Invalid requests\[(\d{1,3})\]\.([A-Za-z][A-Za-z0-9]*): /.exec(message);
  if (!match) return safeInvalidValueDetail(message, batch);
  const index = Number(match[1]);
  if (!Array.isArray(batch.requests) || index >= batch.requests.length
    || !Object.hasOwn(batch.requests[index] ?? {}, match[2])) return undefined;
  const location = `Invalid requests[${index}].${match[2]}`;
  let reason = message.slice(match[0].length);
  if (!reason || reason.length > 512 || /[\r\n]/.test(reason)) return { message: location };
  const requestValues = new Set();
  const visit = (value) => {
    if (typeof value === "string" && value.length >= 4) requestValues.add(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  visit(batch.requests[index]);
  for (const value of [...requestValues].sort((left, right) => right.length - left.length)) {
    reason = reason.replaceAll(value, "[redacted]");
  }
  reason = reason.replace(/"[^"\r\n]*"|'[^'\r\n]*'|`[^`\r\n]*`/g, "[redacted]");
  reason = reason.replace(/https?:\/\/\S+|\b\S+@\S+\b|\b[A-Za-z0-9_-]{32,}\b/g, "[redacted]");
  if (reason.length > 256 || !/^[\x20-\x7e]+$/.test(reason) || /["'`{}\\]/.test(reason)) return { message: location };
  if ([...reason.matchAll(/[A-Za-z][A-Za-z0-9]*/g)]
    .some(([word]) => !SAFE_DOCS_REASON_WORDS.has(word.toLowerCase()))) return { message: location };
  return { message: `${location}: ${reason}` };
}

function safeInvalidValueDetail(message, batch) {
  const match = /^Invalid value at ['"]requests\[(\d{1,3})\]\.([A-Za-z][A-Za-z0-9_]*)([A-Za-z0-9_.\[\]]*)['"]/.exec(message);
  if (!match) return undefined;
  const index = Number(match[1]);
  const operation = match[2].replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
  if (!Array.isArray(batch.requests) || index >= batch.requests.length
    || !Object.hasOwn(batch.requests[index] ?? {}, operation)) return undefined;
  const location = `Invalid value at requests[${index}].${operation}`;
  const suffix = match[3];
  if (suffix.length > 96 || !/^(?:\.[A-Za-z][A-Za-z0-9_]*|\[\d{1,3}\])*$/.test(suffix)) return { message: location };
  const fieldNames = suffix.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? [];
  if (fieldNames.some((field) => !SAFE_DOCS_REQUEST_FIELDS.has(field.replaceAll("_", "").toLowerCase()))) {
    return { message: location };
  }
  return { message: `${location}${suffix}` };
}

function requestTimeout(milliseconds) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), milliseconds);
  return {
    signal: controller.signal,
    cancel: () => clearTimeout(timer),
  };
}

async function readBoundedJson(response, limit = DOCS_RESPONSE_LIMIT) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    throw codedError("DOCS_RESPONSE_TOO_LARGE", "Google Docs API returned an oversized response.");
  }
  const reader = response.body?.getReader();
  if (!reader) return response.json();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (!done) bytes += value.byteLength;
      if (bytes > limit) {
        discardBody(reader);
        throw codedError("DOCS_RESPONSE_TOO_LARGE", "Google Docs API returned an oversized response.");
      }
      try {
        text += decoder.decode(value, { stream: !done });
      } catch {
        discardBody(reader);
        throw codedError("DOCS_API_ERROR", "Google returned invalid UTF-8.");
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(text);
  } catch {
    throw codedError("DOCS_API_ERROR", "Google Docs API returned invalid JSON.");
  }
}

function codedError(code, message) {
  return new KosajiError(code, message);
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function popupStatus() {
  const options = { deadlineAt: Date.now() + DOCS_TIMEOUT_MS };
  const context = await activeDocumentContext(options).catch(error => {
    if (error?.code === "NO_ACTIVE_DOCUMENT") return null;
    throw error;
  });
  let documentAuthorized = false;
  let googleAuthorized = false;
  let accessCheckError;
  try {
    const token = await withinDeadline(() => googleToken(false), options);
    googleAuthorized = true;
    if (context) {
      await verifyDocumentAccess(context.documentId, token, options);
      documentAuthorized = true;
    }
  } catch (error) {
    if (error.code === "REQUEST_EXPIRED") throw error;
    // An issued token alone does not confirm access. Never prompt during a status check.
    if (error.code === "GOOGLE_AUTH_REQUIRED") googleAuthorized = false;
    if (context && error.code !== "DOCUMENT_ACCESS_DENIED") {
      accessCheckError = ["GOOGLE_AUTH_REQUIRED", "DOCS_API_NOT_ENABLED", "DOCUMENT_MISMATCH"].includes(error.code)
        ? error.code : "DOCUMENT_CHECK_FAILED";
    }
  }
  // An open native port alone does not mean the companion is incompatible.
  const ready = bridgeHandshake?.promise;
  if (ready) await withinDeadline(() => ready, options);
  if (context) await confirmActiveDocument(context, options);
  remainingTime(options.deadlineAt);
  return {
    connected: Boolean(nativePort && !bridgeHandshake),
    bridgeVersionCompatible: compatibleBridgePeer(bridgeInfo),
    productVersion: PRODUCT_VERSION,
    locale: chrome.i18n?.getUILanguage?.() ?? "unknown",
    googleAuthorized,
    activeDocument: Boolean(context),
    documentAuthorized,
    accessCheckError,
    pickerConfigured: pickerIsConfigured(),
  };
}

function pickerSelection() {
  // All extension surfaces share the authorization and tab changes. Only the
  // authenticated project editor needs the resulting ordered selection.
  pendingPicker ??= openPicker().finally(() => { pendingPicker = undefined; });
  return pendingPicker;
}

async function openPicker() {
  if (!pickerIsConfigured()) {
    throw codedError(
      "PICKER_NOT_CONFIGURED",
      "This build does not contain a valid Google Picker page URL.",
    );
  }
  const oauthToken = await freshGoogleToken();
  const redirectUri = chrome.identity.getRedirectURL(PICKER_REDIRECT_PATH);
  const state = randomPickerState();
  const pickerUrl = new URL(PICKER_URL);
  pickerUrl.hash = new URLSearchParams({
    access_token: oauthToken,
    redirect_uri: redirectUri,
    state,
    hl: chrome.i18n?.getUILanguage?.() ?? "en",
    multiselect: "1",
  }).toString();
  let responseUrl;
  try {
    responseUrl = await chrome.identity.launchWebAuthFlow({
      url: pickerUrl.toString(),
      interactive: true,
    });
  } catch {
    throw codedError(
      "PICKER_OPEN_FAILED",
      "Google Drive Picker did not complete. Reopen it and try again.",
    );
  }
  if (typeof responseUrl !== "string") {
    throw codedError("PICKER_NO_RESPONSE", "Google Drive Picker did not return a document.");
  }
  const documentIds = selectedDocumentIds(responseUrl, redirectUri, state);
  const options = { deadlineAt: Date.now() + DOCS_TIMEOUT_MS };
  const token = await withinDeadline(() => googleToken(false), options);
  for (const documentId of documentIds) {
    await verifyDocumentAccess(documentId, token, options);
  }
  // Verify the entire selection before opening tabs. Later selections add grants;
  // they do not replace grants for documents selected in earlier Picker sessions.
  try {
    await openPickerTabs(documentIds, options);
  } catch (error) {
    if (error?.code === "DOCUMENT_MISMATCH") throw error;
    // Chrome errors can include tab IDs or URLs. Some tabs may already be open.
    throw codedError("PICKER_TABS_FAILED", "Access verified. Check open tabs and open missing documents from Google Drive.");
  }
  return documentIds;
}

async function focusPickerDocument(existing, activeTab, options) {
  let tab = activeTab;
  if (existing.chromeTabId !== activeTab?.id) {
    await pinnedDocumentContext(existing, options);
    tab = await withinDeadline(() => chrome.tabs.update(existing.chromeTabId, { active: true }), options);
  }
  if (!confirmedTab(tab, true) || tab.id !== existing.chromeTabId) {
    throw new Error("Could not confirm the selected tab.");
  }
  // Activating a tab only selects it within its own window.
  if (tab.windowId !== activeTab?.windowId) {
    const window = await withinDeadline(() => chrome.windows.update(tab.windowId, { focused: true }), options);
    if (window?.id !== tab.windowId || window.focused !== true) throw new Error("Could not focus the document window.");
  }
  await confirmActiveDocument(existing, options);
  return tab.windowId;
}

async function openPickerTabs(documentIds, options) {
  const contexts = (await loadedDocumentContexts(options)).filter(Boolean)
    .sort((left, right) => left.chromeTabId - right.chromeTabId);
  const activeTab = await withinDeadline(queryActiveTab, options);
  const usedTabs = new Set(contexts.map(context => context.chromeTabId));
  let windowId;
  for (const [index, documentId] of documentIds.entries()) {
    const matches = contexts.filter(context => context.documentId === documentId);
    const existing = matches.find(context => context.chromeTabId === activeTab?.id) ?? matches[0];
    if (existing) {
      // Discovery is a snapshot. Even a background tab can close or navigate
      // while another document in this selection is opening.
      if (index === 0) windowId = await focusPickerDocument(existing, activeTab, options);
      else await pinnedDocumentContext(existing, options);
      continue;
    }
    // Do not follow changes of foreground window while the batch is opening.
    const placement = documentIds.length === 1 ? {} : index === 0 ? { active: true } : { active: false, windowId };
    const tab = await openDocumentTab(documentId, placement, options);
    windowId ??= tab.windowId;
    if (tab.windowId !== windowId || usedTabs.has(tab.id)) throw new Error("Unexpected document tab.");
    usedTabs.add(tab.id);
  }
}

function randomPickerState() {
  const bytes = crypto.getRandomValues(new Uint8Array(PICKER_STATE_BYTES));
  let value = "";
  for (const byte of bytes) value += String.fromCharCode(byte);
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function selectedDocumentIds(responseUrl, redirectUri, expectedState) {
  let response;
  let expected;
  try {
    response = new URL(responseUrl);
    expected = new URL(redirectUri);
  } catch {
    throw codedError("INVALID_PICKER_RESPONSE", "Google Picker returned an invalid callback URL.");
  }
  if (
    response.origin !== expected.origin
    || response.pathname !== expected.pathname
    || response.username
    || response.password
    || response.hash
  ) {
    throw codedError("INVALID_PICKER_ORIGIN", "Google Picker returned from an unrecognized origin.");
  }
  const stateValues = response.searchParams.getAll("state");
  if (stateValues.length !== 1 || stateValues[0] !== expectedState) {
    throw codedError("PICKER_STATE_MISMATCH", "Google Picker response verification failed.");
  }
  const errorValues = response.searchParams.getAll("error");
  const documentValues = response.searchParams.getAll("document_id");
  const allowedKeys = new Set(["state", errorValues.length ? "error" : "document_id"]);
  if ([...response.searchParams.keys()].some((key) => !allowedKeys.has(key))) {
    throw codedError("INVALID_PICKER_RESPONSE", "Google Picker returned unexpected response data.");
  }
  if (errorValues.length === 1 && documentValues.length === 0) {
    throw codedError(
      errorValues[0] === "cancelled" ? "PICKER_CANCELLED" : "PICKER_FAILED",
      errorValues[0] === "cancelled"
        ? "No Google document was selected."
        : "Google Drive Picker could not complete the selection.",
    );
  }
  if (
    errorValues.length !== 0
    || documentValues.length < 1 || documentValues.length > 32
    || new Set(documentValues).size !== documentValues.length
    || documentValues.some((value) => !DOCUMENT_ID.test(value))
  ) {
    throw codedError("INVALID_DOCUMENT_ID", "Google Picker returned an invalid document identity.");
  }
  return documentValues;
}

function pickerIsConfigured() {
  try {
    const pickerUrl = new URL(PICKER_URL);
    return pickerUrl.protocol === "https:"
      && pickerUrl.username === ""
      && pickerUrl.password === ""
      && pickerUrl.hash === "";
  } catch {
    return false;
  }
}

async function collectDiagnostics() {
  const status = await popupStatus();
  const lines = [
    "Kosaji Cite diagnostics",
    `Extension version: ${status.productVersion}`,
    `UI locale: ${status.locale}`,
    `Local bridge: ${status.connected ? "connected" : "disconnected"}`,
    `Bridge version: ${status.bridgeVersionCompatible ? "compatible" : status.connected ? "unknown or incompatible" : "unavailable"}`,
    `Google authorization: ${status.googleAuthorized ? "available" : "not granted"}`,
    `Active Google Doc: ${status.activeDocument ? "yes" : "no"}`,
    `Active document access: ${!status.activeDocument || status.accessCheckError
      ? "unverified" : status.documentAuthorized ? "authorized" : "not authorized"}`,
    `Google Picker page URL: ${status.pickerConfigured ? "configured (live service not checked)" : "not configured"}`,
    "Zotero status: checked by the local MCP status tool",
    "",
    "This report excludes document IDs, tab URLs, manuscript text, item metadata, citation contents, tokens, and personal identities.",
  ];
  return lines.join("\n");
}

function safeFailure(error, code, message) {
  // Browser and network errors can carry arbitrary account, tab and URL data.
  if (error instanceof KosajiError) return { ok: false, code: error.code, message: error.message };
  return { ok: false, code, message };
}
