#!/usr/bin/env node
import { chmodSync } from "node:fs";
import { acquireSocketOwner } from "./socket-owner.js";
import { createConnection, createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { aiJobs } from "./ai-jobs.js";
import {
  appendAudit,
  canonicalJson,
  readIdempotency,
  stableHash,
  writeIdempotency,
} from "./audit.js";
import {
  completedIdempotency,
  ensureIdempotencyCapacity,
  IDEMPOTENCY_MAX_COMPLETED_ENTRIES,
  pendingIdempotency,
  pruneIdempotencyStore,
  replayIdempotency,
  startIdempotencyPruning,
} from "./idempotency.js";
import { LineChannel } from "./line-channel.js";
import {
  auditItemKeys,
  restoreReceiptResult,
  sanitizeCitationList,
  sanitizeInsertionResult,
  sanitizePreviewResult,
  sanitizeDuplicateAudit,
  sanitizeDocumentList,
  sanitizeDocumentMetadata,
  validateHandshake,
  validBridgeResponse,
} from "./protocol.js";
import { ensureRuntimeDirectory, getCapability, readConfig } from "./runtime.js";
import { createRequestDispatcher } from "./request-dispatcher.js";
import { createBoundedQueue } from "./request-queue.js";
import { pathToFileURL } from "node:url";
import { CLEANUP_TIMEOUT_MS, OPERATION_TIMEOUT_MS, ZOTERO_CITING_TIMEOUT_MS, remainingTime } from "../../core/src/request-deadline.js";
import {
  ANCHOR_TEXT_CAPABILITY,
  BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY,
  DOCUMENT_ITEM_REUSE_CAPABILITY,
  DOCUMENT_DISCOVERY_CAPABILITY,
  DOCUMENT_METADATA_CAPABILITY,
  REFERENCES_CAPABILITY,
  AI_CAPABILITY,
  AI_NOTICE_CAPABILITY,
  aiMethods,
  aiPanelMethods,
  reviewMethods,
  reviewPage,
  reviewRequest,
  MAX_CITATION_ITEMS,
  CitationTransaction,
  anchorText,
  citationStyleId,
  citationSelection,
  documentId,
  documentTabId,
  exactObject,
  fetchExactItem,
  idempotencyKey,
  isUnicodeText,
  normalizeDoi,
  publicError,
  runZoteroCitingCommand,
  reuseDocumentItems,
  compatibleBridgePeer,
  PRODUCT_VERSION,
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_CAPABILITIES,
} from "../../core/src/index.js";
import { KosajiError, invariant } from "../../core/src/errors.js";
import { readCitedItem, readAIEvidence, searchLibrary, supplyAbstracts } from "../../core/src/zotero-reading.js";
import { searchCandidates } from "../../core/src/ai-search.js";

export function startBridge(options = {}) {
  const paths = options.paths ?? ensureRuntimeDirectory();
  const releaseOwner = acquireSocketOwner(paths.socket);
  let capability, config, idempotency;
  try {
    capability = options.capability ?? getCapability();
    config = options.config ?? readConfig();
    idempotency = options.idempotency ?? readIdempotency();
  } catch (error) { releaseOwner(); throw error; }
  const persistIdempotency = options.writeIdempotency ?? writeIdempotency;
  const recordAudit = options.appendAudit ?? appendAudit;
  const getExactItem = options.fetchExactItem ?? fetchExactItem;
  const runCitingCommand = options.runZoteroCitingCommand ?? runZoteroCitingCommand;
  const pruneReceipts = () => pruneIdempotencyStore(idempotency, Date.now(), { write: persistIdempotency });
  try { pruneReceipts(); }
  catch (error) { releaseOwner(); throw error; }
  const pendingExtension = new Map();
  const reviews = aiJobs(options.ai);
  // Three paper jobs may each request three attachments. Limit the total
  // number of live Zotero response bodies across those jobs to three.
  const evidenceReads = createBoundedQueue(9, 3);
  const activeRequests = new Map();
  const MAX_CONNECTIONS = 32;
  const HANDSHAKE_TIMEOUT_MS = 5_000;
  const CLIENT_IDLE_TIMEOUT_MS = OPERATION_TIMEOUT_MS + CLEANUP_TIMEOUT_MS;
  let extensionChannel;
  let extensionCapabilities = new Set();
  let verifiedReuseChannel;
  let verifiedMetadataChannel;
  const enqueueClientRequest = createRequestDispatcher(route);
  let shuttingDown = false;
  const connections = new Set();
  const stopIdempotencyPruning = startIdempotencyPruning(idempotency, persistIdempotency);

  // Status and replay must only observe a receipt after the synchronous
  // writer acknowledges it. An unconfirmed completion retains the intent.
  function persistReceipt(keyHash, entry) {
    const snapshot = { ...idempotency };
    // Reserve space while the current key is still pending, so even a clock
    // adjustment cannot remove the new result during its own commit.
    const pruned = entry?.state === "completed" && Object.keys(snapshot).length > IDEMPOTENCY_MAX_COMPLETED_ENTRIES
      && pruneIdempotencyStore(snapshot, Date.now(), { reserveCompletion: true });
    if (entry === undefined) delete snapshot[keyHash];
    else snapshot[keyHash] = entry;
    try {
      persistIdempotency(snapshot);
    } catch {
      if (entry?.state === "completed") {
        throw new KosajiError("IDEMPOTENCY_INDETERMINATE",
          "The operation may have completed. Check the document before retrying because the result could not be saved.");
      }
      throw new KosajiError("IDEMPOTENCY_WRITE_FAILED", entry === undefined
        ? "The pending record could not be cleared. Check local storage and request status before retrying."
        : "The operation did not start. Check local storage and retry with the same idempotency key.");
    }
    if (pruned) {
      for (const key of Object.keys(idempotency)) {
        if (!Object.hasOwn(snapshot, key)) delete idempotency[key];
      }
    }
    if (entry === undefined) delete idempotency[keyHash];
    else idempotency[keyHash] = entry;
  }

  function recordIntent(context, keyHash, requestHash, phase) {
    context.remaining();
    persistReceipt(keyHash, pendingIdempotency(requestHash));
    // Local storage can consume the last of the budget. Only this synchronous
    // check is still before dispatch, so it is safe to undo this new intent.
    let remaining;
    try { remaining = context.remaining(); }
    catch (error) {
      persistReceipt(keyHash, undefined);
      throw error;
    }
    activeRequests.set(keyHash, phase);
    return remaining;
  }

  const server = createServer((socket) => {
    if (connections.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    const channel = new LineChannel(socket);
    connections.add(channel);
    channel.on("close", () => connections.delete(channel));
    acceptConnection(channel);
  });
  server.once("close", releaseOwner);
  server.once("error", () => { shutdown(); releaseOwner(); });
  server.listen(paths.socket, () => chmodSync(paths.socket, 0o600));

  function acceptConnection(channel) {
    let role;
    const handshakeTimeout = setTimeout(() => {
      channel.destroy();
    }, HANDSHAKE_TIMEOUT_MS);
    handshakeTimeout.unref?.();
    channel.once("close", () => clearTimeout(handshakeTimeout));
    const onFirstMessage = (message) => {
      clearTimeout(handshakeTimeout);
      channel.off("message", onFirstMessage);
      try {
        role = validateHandshake(message, capability, config.allowedOrigins);
        if (role === "extension") {
          if (extensionChannel) reviews.clear(extensionChannel);
          extensionChannel?.close();
          extensionChannel = channel;
          extensionCapabilities = new Set(message.capabilities);
          channel.on("message", (message) => {
            if (message?.type === "kosaji.panelRequest" && channel === extensionChannel) {
              enqueueClientRequest(channel, message.request, channel);
            } else receiveExtensionResponse(channel, message);
          });
          channel.on("close", () => {
            reviews.clear(channel);
            if (extensionChannel === channel) {
              extensionChannel = undefined;
              extensionCapabilities = new Set();
            }
            for (const [id, pending] of pendingExtension) {
              if (pending.channel !== channel) continue;
              pending.reject(new KosajiError("EXTENSION_DISCONNECTED", "The extension disconnected."));
              pendingExtension.delete(id);
            }
          });
        } else {
          channel.socket.setTimeout?.(CLIENT_IDLE_TIMEOUT_MS, () => channel.destroy());
          let requested = false;
          channel.on("message", (request) => {
            if (requested) { channel.destroy(); return; }
            requested = true;
            enqueueClientRequest(channel, request, extensionChannel);
          });
        }
        channel.send({
          type: "ready",
          role,
          productVersion: PRODUCT_VERSION,
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          capabilities: BRIDGE_CAPABILITIES,
        });
      } catch (error) {
        channel.send({ type: "error", error: publicError(error) });
        channel.close();
      }
    };
    channel.on("message", onFirstMessage);
  }

  async function route(method, params, context) {
    if (context.fromPanel) return panelRequest(method, params, context);
    if (aiMethods.includes(method)) {
      const channel = requireExtension(context);
      invariant(extensionCapabilities.has(AI_CAPABILITY), "EXTENSION_UPDATE_REQUIRED", "Update Kosaji Cite to use AI review.");
      return reviews.mcp(method, params, channel);
    }
    if (reviewMethods.includes(method)) {
      const request = reviewRequest(method, params);
      requireExtension(context);
      invariant(extensionCapabilities.has(REFERENCES_CAPABILITY), "EXTENSION_UPDATE_REQUIRED",
        "Update the Kosaji Cite extension for reference review.");
      let result;
      try { result = await callExtension("extension." + method, request, context); }
      catch (error) {
        if (error?.code !== "UNKNOWN_METHOD") throw error;
        throw new KosajiError("EXTENSION_UPDATE_REQUIRED", "Reload the updated Kosaji Cite extension for reference review.");
      }
      const page = reviewPage(method, request, result);
      if (method === "citationEvidence" && request.includeAbstracts) {
        return supplyAbstracts(page, context, options.readCitedItem);
      }
      return page;
    }
    if (method === "status") {
      exactObject(params, [], "status params");
      const zotero = await (options.zoteroStatus ?? zoteroStatus)(context.signal);
      context.remaining();
      return {
        bridge: "ready",
        extension: extensionChannel ? "connected" : "disconnected",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        productVersion: PRODUCT_VERSION,
        zotero,
      };
    }
    if (method === "requestStatus") {
      exactObject(params, ["idempotencyKey"], "requestStatus params");
      const keyHash = stableHash(idempotencyKey(params.idempotencyKey));
      const entry = idempotency[keyHash];
      const state = !entry ? "notStarted" : entry.state === "pending"
        ? activeRequests.has(keyHash) ? "running" : "indeterminate" : "completed";
      return { state, ...(state === "running" && activeRequests.get(keyHash)
        ? { phase: activeRequests.get(keyHash) } : {}), ...(entry?.result ? { result: restoreReceiptResult(entry.result) } : {}) };
    }
    if (method === "listDocuments") {
      exactObject(params, ["pageToken"], "listDocuments params");
      invariant(params.pageToken === undefined || (isUnicodeText(params.pageToken)
        && params.pageToken.length > 0 && params.pageToken.length <= 4096),
        "INVALID_REQUEST", "The document list page token is invalid.");
      requireExtension(context);
      invariant(extensionCapabilities.has(DOCUMENT_DISCOVERY_CAPABILITY), "EXTENSION_UPDATE_REQUIRED",
        "Update the Kosaji Cite extension to list authorized documents.");
      try {
        const page = sanitizeDocumentList(await callExtension("extension.listDocuments", params, context));
        invariant(page.nextPageToken === undefined || page.nextPageToken !== params.pageToken,
          "INVALID_EXTENSION_RESULT", "The document list repeated its page token.");
        return page;
      } catch (error) {
        if (error?.code === "UNKNOWN_METHOD") throw new KosajiError("EXTENSION_UPDATE_REQUIRED",
          "Reload the updated Kosaji Cite extension to list authorized documents.");
        throw error;
      }
    }
    if (method === "previewCitation") {
      exactObject(params, ["selections", "replaceFieldId", "documentId", "reuseDocumentItems"], "previewCitation params");
      const reuse = reuseDocumentItems(params.reuseDocumentItems);
      const target = citationTarget(params);
      await requireDocumentReuseExtension(context);
      const items = await prepareItems({ selections: params.selections }, context);
      const preview = sanitizePreviewResult(
        await callExtension("extension.preview", {
          items,
          reuseDocumentItems: reuse,
          ...target,
        }, context),
        items.length,
      );
      const replacing = target.replaceFieldId !== undefined;
      invariant(preview.replacement === replacing && (preview.existingItemKeys.length > 0) === replacing,
        "INVALID_EXTENSION_RESULT", "The citation preview does not match the requested operation.");
      checkReuseDecisions(preview.reusedItems, params.selections, reuse, items);
      return { ...preview, itemKeys: items.map((item) => item.itemKey) };
    }
    if (method === "inspectDocument") {
      exactObject(params, ["documentId"], "inspectDocument params");
      const target = params.documentId === undefined ? {} : { documentId: documentId(params.documentId) };
      await requireDocumentMetadataExtension(context);
      try {
        return sanitizeDocumentMetadata(await callExtension("extension.inspectDocument", target, context));
      } catch (error) {
        if (error?.code === "UNKNOWN_METHOD") throw new KosajiError("EXTENSION_UPDATE_REQUIRED",
          "Reload the updated Kosaji Cite extension to inspect document metadata.");
        throw error;
      }
    }
    if (method === "listCitations") {
      exactObject(params, ["documentId"], "listCitations params");
      const fields = sanitizeCitationList(await callExtension("extension.listCitations", {
        ...(params.documentId === undefined ? {} : { documentId: documentId(params.documentId) }),
      }, context));
      return checkResultDocument(fields, params.documentId);
    }
    if (method === "auditDuplicateItems") {
      exactObject(params, ["documentId"], "auditDuplicateItems params");
      await requireDocumentReuseExtension(context);
      const audit = sanitizeDuplicateAudit(await callExtension("extension.auditDuplicateItems", {
        ...(params.documentId === undefined ? {} : { documentId: documentId(params.documentId) }),
      }, context));
      return checkResultDocument(audit, params.documentId);
    }
    if (method === "insertCitation") return insertCitation(params, context);
    if (method === "refreshCitations") {
      return integrationMutation("refresh", "refreshCitations", params, context);
    }
    if (method === "insertBibliography") {
      return integrationMutation("addEditBibliography", "insertBibliography", params, context);
    }
    throw new KosajiError("UNKNOWN_METHOD", "The bridge method is not allowed.");
  }

  function checkResultDocument(result, expectedId) {
    invariant(expectedId === undefined || result.document.idHash === stableHash(expectedId),
      "DOCUMENT_MISMATCH", "The extension reported a different document. Check the intended document before retrying.");
    return result;
  }

  // Only the authenticated extension channel can request this small set of
  // actions. In particular, MCP cannot ask for private notes or commit an edit.
  async function panelRequest(method, params, context) {
    const channel = requireExtension(context);
    const { signal } = context;
    if (aiPanelMethods.includes(method)) {
      invariant(extensionCapabilities.has(AI_CAPABILITY), "EXTENSION_UPDATE_REQUIRED", "Update Kosaji Cite to use AI review.");
      if (method === "aiSearch") return (options.searchCandidates ?? searchCandidates)(params, { signal });
      if (method === "aiEvidence") return (options.readAIEvidence ?? readAIEvidence)(params, { signal, readQueue: evidenceReads });
      const notify = method === "aiStart" && extensionCapabilities.has(AI_NOTICE_CAPABILITY)
        ? notice => channel.send({ type: "kosaji.aiChanged", notice }) : undefined;
      return reviews.panel(method, params, channel, notify);
    }
    if (method === "library") {
      return (options.searchLibrary ?? searchLibrary)(params, { signal });
    }
    if (method === "reading") {
      exactObject(params, ["itemUri"]);
      return (options.readCitedItem ?? readCitedItem)(params.itemUri, { signal });
    }
    if (method === "resolve") {
      exactObject(params, ["libraryUri", "itemKey"]);
      return getExactItem(citationSelection(params), { signal });
    }
    invariant(["apply", "applyRewrite", "refresh"].includes(method), "UNKNOWN_METHOD", "Unknown panel operation.");
    exactObject(params, ["documentId", "ticket"]);
    const id = documentId(params.documentId);
    const key = idempotencyKey(params.ticket);
    let changed = 0;
    if (method !== "refresh") {
      // The extension consumes its single-use ticket before making a guarded
      // write. Only that same tab and revision have a valid preview.
      const audit = { operation: method === "applyRewrite" ? "applyRewrite" : "applyReference",
        documentHash: stableHash(id), auditId: randomUUID(),
        idempotencyHash: stableHash(key), itemKeys: [] };
      try {
        const result = await callExtension("extension.applyReference", params, context);
        exactObject(result, ["documentId", "changed"]);
        invariant(result.documentId === id && Number.isSafeInteger(result.changed) && result.changed > 0,
          "INVALID_EXTENSION_RESULT", "The reference update could not be verified.");
        changed = result.changed;
        tryAppendAudit({ ...audit, status: "success" });
        if (method === "applyRewrite") return { changed };
      } catch (error) {
        tryAppendAudit({ ...audit, status: "failure", errorCode: publicError(error).code });
        throw error;
      }
    }
    // A failed regeneration must not suggest a retry of a completed edit.
    try {
      const result = await integrationMutation("refresh", "refreshCitations", { documentId: id, idempotencyKey: key }, context);
      return { changed, refreshed: result.officialZoteroCompleted };
    } catch (error) {
      if (!changed) throw error;
      return { changed, refreshed: false };
    }
  }

  function checkReplay(matches) {
    invariant(matches, "IDEMPOTENCY_STORE_CORRUPT",
      "The saved result does not match the request. Check the document and keep the original request key.");
  }

  function checkReuseDecisions(decisions, selections, reuse, items) {
    const matches = decisions.length === selections.length && decisions.every(({ requested, reason }, index) => {
      const selection = selections[index];
      if (requested.libraryUri !== selection.libraryUri || requested.itemKey !== selection.itemKey) return false;
      if (selection.source === "document") return reason === "documentSelection";
      if (!reuse) return reason === "reuseDisabled";
      // Replays have no item metadata. Never refetch a potentially changed DOI.
      if (!items) return ["doiMatch", "noDocumentMatch", "noDoi"].includes(reason);
      return normalizeDoi(items[index].itemData?.DOI)
        ? reason === "doiMatch" || reason === "noDocumentMatch" : reason === "noDoi";
    });
    if (!items) return checkReplay(matches);
    invariant(matches, "INVALID_EXTENSION_RESULT", "The extension's item reuse decisions do not match the requested selections.");
  }

  async function prepareItems(params, context) {
    exactObject(params, ["selections"], "citation params");
    invariant(Array.isArray(params.selections) && params.selections.length > 0 && params.selections.length <= MAX_CITATION_ITEMS, "INVALID_REQUEST", "selections must contain 1–32 exact items.");
    const selections = params.selections.map(citationSelection);
    context.remaining();
    const batch = new AbortController();
    const signal = AbortSignal.any([context.signal, batch.signal]);
    try {
      return await Promise.all(selections.map(async (selection) => selection.source === "document"
        ? { itemKey: selection.itemKey, itemUri: `${selection.library.uri}/items/${selection.itemKey}`, source: "document", options: selection.options }
        : getExactItem(selection, { signal, timeoutMs: Math.min(10_000, context.remaining()) })));
    } catch (error) {
      // The citation needs every item. Stop outstanding reads before the next
      // queued request starts, while preserving the first lookup failure.
      batch.abort();
      throw error;
    }
  }

  async function requireDocumentReuseExtension(context) {
    const channel = requireExtension(context);
    invariant(extensionCapabilities.has(DOCUMENT_ITEM_REUSE_CAPABILITY), "EXTENSION_UPDATE_REQUIRED",
      "Update the Kosaji Cite extension for default document item reuse and its explicit opt-out.");
    if (verifiedReuseChannel === channel) return;
    let peer;
    try { peer = await callExtension("extension.capabilities", {}, context); }
    catch (error) {
      if (error?.code !== "UNKNOWN_METHOD") throw error;
      throw new KosajiError("EXTENSION_UPDATE_REQUIRED", "Reload the updated Kosaji Cite extension before using document item reuse.");
    }
    exactObject(peer, ["productVersion", "protocolVersion", "capabilities"], "extension capabilities");
    invariant(compatibleBridgePeer(peer) && peer.capabilities.includes(DOCUMENT_ITEM_REUSE_CAPABILITY),
      "EXTENSION_UPDATE_REQUIRED", "Reload the updated Kosaji Cite extension before using document item reuse.");
    invariant(extensionChannel === channel, "EXTENSION_DISCONNECTED", "The extension changed during capability verification.");
    verifiedReuseChannel = channel;
  }

  async function requireDocumentMetadataExtension(context) {
    const channel = requireExtension(context);
    invariant(extensionCapabilities.has(DOCUMENT_METADATA_CAPABILITY), "EXTENSION_UPDATE_REQUIRED",
      "Update the Kosaji Cite extension to inspect document metadata.");
    if (verifiedMetadataChannel === channel) return;
    let peer;
    try { peer = await callExtension("extension.capabilities", {}, context); }
    catch (error) {
      if (error?.code !== "UNKNOWN_METHOD") throw error;
      throw new KosajiError("EXTENSION_UPDATE_REQUIRED", "Reload the updated Kosaji Cite extension to inspect document metadata.");
    }
    exactObject(peer, ["productVersion", "protocolVersion", "capabilities"], "extension capabilities");
    invariant(compatibleBridgePeer(peer) && peer.capabilities.includes(DOCUMENT_METADATA_CAPABILITY),
      "EXTENSION_UPDATE_REQUIRED", "Reload the updated Kosaji Cite extension to inspect document metadata.");
    invariant(extensionChannel === channel, "EXTENSION_DISCONNECTED", "The extension changed during capability verification.");
    verifiedMetadataChannel = channel;
  }

  function citationTarget(params) {
    return {
      ...(params.documentId === undefined ? {} : { documentId: documentId(params.documentId) }),
      ...(params.replaceFieldId === undefined ? {} : { replaceFieldId: fieldId(params.replaceFieldId) }),
    };
  }

  async function insertCitation(params, context) {
    exactObject(
      params,
      ["selections", "idempotencyKey", "citationNumber", "styleId", "superscript", "documentTabId", "documentId", "replaceFieldId", "anchorText", "reuseDocumentItems"],
      "insertCitation params",
    );
    const key = idempotencyKey(params.idempotencyKey);
    const reuse = reuseDocumentItems(params.reuseDocumentItems);
    const exactAnchorText = params.anchorText === undefined ? undefined : anchorText(params.anchorText);
    invariant(exactAnchorText === undefined || params.replaceFieldId === undefined,
      "INVALID_REQUEST", "anchorText and replaceFieldId cannot be used together.");
    const insertion = {
      ...citationTarget(params),
      citationNumber: params.citationNumber === undefined ? 1 : integer(params.citationNumber, "citationNumber", 1, 999999),
      styleId: params.styleId === undefined ? undefined : citationStyleId(params.styleId),
      superscript: optionalBoolean(params.superscript, "superscript"),
      documentTabId: params.documentTabId === undefined ? undefined : documentTabId(params.documentTabId),
      anchorText: exactAnchorText,
      reuseDocumentItems: reuse,
    };
    const keyHash = stableHash(key);
    // Preserve the original style URL in the hash for existing receipts.
    const requestHash = stableHash(canonicalJson({
      selections: params.selections,
      ...insertion,
      styleId: params.styleId,
    }));
    const itemKeys = auditItemKeys(params.selections);
    const replay = replayIdempotency(idempotency, keyHash, requestHash);
    if (replay) {
      const restored = restoreReceiptResult(replay, "insertion");
      if (insertion.documentId && restored.document) checkReplay(restored.document.idHash === stableHash(insertion.documentId));
      if (insertion.replaceFieldId) checkReplay(restored.activeFieldId === insertion.replaceFieldId);
      if (restored.reusedItems) checkReuseDecisions(restored.reusedItems, params.selections, reuse);
      return {
        ...restored,
        itemKeys,
        renderedCitation: String(insertion.citationNumber),
        idempotentReplay: true,
      };
    }
    pruneReceipts();
    ensureIdempotencyCapacity(idempotency);
    const auditId = randomUUID();
    const transaction = new CitationTransaction(auditId);
    try {
      const result = await transaction.run({
        prepare: async () => {
          await requireDocumentReuseExtension(context);
          const items = await prepareItems({ selections: params.selections }, context);
          requireExtension(context);
          invariant(exactAnchorText === undefined || extensionCapabilities.has(ANCHOR_TEXT_CAPABILITY),
            "EXTENSION_UPDATE_REQUIRED", "Update the Kosaji Cite extension before using anchorText.");
          return { items, ...insertion };
        },
        execute: async (prepared) => {
          const inserted = sanitizeInsertionResult(
            await callExtension("extension.insertCitation", prepared, context, () => {
              // Large Zotero items can exceed the IPC limit after preparation.
              // Never record an intent for a message that cannot be sent.
              recordIntent(context, keyHash, requestHash);
            }),
            prepared.items.length,
          );
          checkResultDocument(inserted, prepared.documentId);
          checkReuseDecisions(inserted.reusedItems, params.selections, reuse, prepared.items);
          const source = prepared.replaceFieldId !== undefined ? "existingActiveField"
            : prepared.anchorText !== undefined ? "existingDocumentText" : "currentCursor";
          // Replay reconstructs the number from the request, without retaining
          // rendered text. Never confirm a different field or citation.
          invariant(inserted.anchor.source === source
            && (prepared.replaceFieldId === undefined || inserted.activeFieldId === prepared.replaceFieldId)
            && inserted.renderedCitation === String(prepared.citationNumber),
          "INVALID_EXTENSION_RESULT", "The citation result does not match the requested target or number. Check the document before retrying.");
          return inserted;
        },
        commit: async (result) => {
          persistReceipt(keyHash, completedIdempotency(requestHash, {
            document: result.document,
            activeFieldId: result.activeFieldId,
            compatibility: result.compatibility,
            bibliographyUpdated: result.bibliographyUpdated,
            writeControl: result.writeControl,
            reuseDecisions: result.reusedItems.map(entry => ({ requested: durableItemIdentity(entry.requested),
              used: durableItemIdentity(entry.used), reason: entry.reason })),
          }));
        },
      });
      const auditRecorded = tryAppendAudit({
        operation: "insertCitation",
        itemKeys,
        status: "success",
        idempotencyHash: keyHash,
        auditId,
        documentHash: result.document?.idHash,
      });
      return {
        ...result,
        itemKeys,
        idempotentReplay: false,
        ...(!auditRecorded ? {
          warnings: [...(result.warnings ?? []), "The local audit record could not be written."],
        } : {}),
      };
    } catch (error) {
      tryAppendAudit({
        operation: "insertCitation",
        itemKeys,
        status: "failure",
        idempotencyHash: keyHash,
        auditId,
        documentHash: typeof params.documentId === "string" ? stableHash(params.documentId) : undefined,
        errorCode: publicError(error).code,
      });
      throw error;
    } finally { activeRequests.delete(keyHash); }
  }

  async function integrationMutation(command, operation, params, context) {
    exactObject(params, ["idempotencyKey", "documentId", "fieldId",
      ...(operation === "refreshCitations" ? ["reapplyPreferences"] : ["anchorText"])], `${operation} params`);
    const exactAnchorText = params.anchorText === undefined ? undefined : anchorText(params.anchorText);
    invariant(exactAnchorText === undefined || (params.documentId !== undefined && params.fieldId === undefined),
      "INVALID_REQUEST", "Bibliography anchorText requires documentId and cannot be combined with fieldId.");
    invariant(params.reapplyPreferences === undefined || typeof params.reapplyPreferences === "boolean",
      "INVALID_REQUEST", "reapplyPreferences must be a boolean.");
    // Explicit opt-in uses the documented native preferences workflow to
    // regenerate field text. Zotero may retain paragraph formatting when the
    // style is unchanged; never reset opaque stored data to force a repair.
    const citingCommand = params.reapplyPreferences === true ? "setDocPrefs" : command;
    const key = idempotencyKey(params.idempotencyKey);
    const keyHash = stableHash(key);
    const validatedDocumentId = params.documentId === undefined ? undefined : documentId(params.documentId);
    const targetFieldId = params.fieldId === undefined ? undefined : fieldId(params.fieldId);
    const requestHash = stableHash(canonicalJson({
      command: citingCommand,
      documentId: validatedDocumentId,
      fieldId: targetFieldId,
      ...(exactAnchorText === undefined ? {} : { anchorText: exactAnchorText }),
    }));
    const replay = replayIdempotency(idempotency, keyHash, requestHash);
    if (replay) {
      const restored = restoreReceiptResult(replay, "integration");
      if (validatedDocumentId) checkReplay(restored.document.idHash === stableHash(validatedDocumentId));
      return { ...restored, idempotentReplay: true };
    }
    pruneReceipts();
    ensureIdempotencyCapacity(idempotency);
    const auditId = randomUUID();
    const transaction = new CitationTransaction(auditId);
    let integrationStarted = false;
    let adapterDispatched = false;
    try {
      const result = await transaction.run({
        prepare: async () => {
          requireExtension(context);
          if (exactAnchorText !== undefined) {
            invariant(extensionCapabilities.has(BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY), "EXTENSION_UPDATE_REQUIRED",
              "Update the Kosaji Cite extension before inserting a bibliography at exact text.");
            let peer;
            try { peer = await callExtension("extension.capabilities", {}, context); }
            catch (error) {
              if (error?.code !== "UNKNOWN_METHOD") throw error;
              throw new KosajiError("EXTENSION_UPDATE_REQUIRED", "Reload the updated Kosaji Cite extension before inserting a bibliography at exact text.");
            }
            exactObject(peer, ["productVersion", "protocolVersion", "capabilities"], "extension capabilities");
            invariant(compatibleBridgePeer(peer) && peer.capabilities.includes(BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY),
              "EXTENSION_UPDATE_REQUIRED", "Reload the updated Kosaji Cite extension before inserting a bibliography at exact text.");
          }
          const opened = await callExtension("extension.beginIntegration", {
            ...(validatedDocumentId ? { documentId: validatedDocumentId } : {}),
            ...(targetFieldId ? { targetFieldId } : {}),
            ...(exactAnchorText === undefined ? {} : { anchorText: exactAnchorText }),
          }, context);
          // A successful reply opens a session even if its identity is invalid.
          // A refusal such as INTEGRATION_BUSY must not close another session.
          integrationStarted = true;
          exactObject(opened, ["documentId"], "integration document");
          const activeId = documentId(opened.documentId);
          invariant(
            validatedDocumentId === undefined || validatedDocumentId === activeId,
            "DOCUMENT_MISMATCH",
            "The selected Google Doc is not the requested document.",
          );
          return { documentId: activeId };
        },
        execute: async ({ documentId: activeId }) => {
          const remaining = recordIntent(context, keyHash, requestHash, "zoteroProcessing");
          const timeoutMs = Math.min(remaining, ZOTERO_CITING_TIMEOUT_MS);
          const citingDeadlineAt = Math.min(context.deadlineAt, Date.now() + timeoutMs);
          const citingContext = {
            ...context,
            deadlineAt: citingDeadlineAt,
            remaining: () => remainingTime(citingDeadlineAt, context.signal),
          };
          const protocol = await runCitingCommand(
            citingCommand,
            activeId,
            async (processorCommand, argumentsValue) => {
              adapterDispatched = true;
              const confirmation = processorCommand === "Document.displayAlert";
              if (confirmation) activeRequests.set(keyHash, "awaitingUserConfirmation");
              try {
                return await callExtension("extension.integrationCommand",
                  { command: processorCommand, arguments: argumentsValue }, citingContext);
              } finally {
                if (confirmation && activeRequests.has(keyHash)) activeRequests.set(keyHash, "zoteroProcessing");
              }
            },
            { signal: context.signal, timeoutMs, requireDocumentId: true },
          );
          const fields = sanitizeCitationList(await callExtension("extension.listCitations", { documentId: activeId }, context));
          checkResultDocument(fields, activeId);
          return {
            document: fields.document,
            citationCount: fields.citations.length,
            bibliographyCount: fields.bibliographies.length,
            officialZoteroCompleted: protocol.completed === true,
            ...(protocol.outcome ? { outcome: protocol.outcome } : {}),
          };
        },
        commit: async (value) => {
          persistReceipt(keyHash, completedIdempotency(requestHash, value));
        },
        release: async () => {
          if (integrationStarted) {
            await callExtension("extension.endIntegration", {}, cleanupContext(context));
            integrationStarted = false;
          }
        },
      });
      if (integrationStarted) {
        await callExtension("extension.endIntegration", {}, cleanupContext(context));
        integrationStarted = false;
      }
      tryAppendAudit({
        operation,
        itemKeys: [],
        status: result.officialZoteroCompleted ? "success" : result.outcome === "cancelled" ? "cancelled" : "notConfirmed",
        idempotencyHash: keyHash,
        auditId,
        documentHash: result.document.idHash,
      });
      return { ...result, idempotentReplay: false };
    } catch (error) {
      // Only the initial, confirmed 503 is known not to have started. A busy
      // response after adapter dispatch or a lost HTTP response stays pending.
      if (!adapterDispatched && idempotency[keyHash]?.state === "pending" && error?.code === "ZOTERO_BUSY"
        && error.details?.zoteroTransactionStarted === false) {
        try { persistReceipt(keyHash, undefined); }
        catch (writeError) { error = writeError; }
      }
      if (integrationStarted) {
        try {
          await callExtension("extension.endIntegration", {}, cleanupContext(context));
        } catch {
          // Preserve the integration failure.
        }
      }
      tryAppendAudit({
        operation,
        itemKeys: [],
        status: "failure",
        idempotencyHash: keyHash,
        auditId,
        documentHash: validatedDocumentId ? stableHash(validatedDocumentId) : undefined,
        errorCode: publicError(error).code,
      });
      throw error;
    } finally { activeRequests.delete(keyHash); }
  }

  function tryAppendAudit(record) {
    try {
      recordAudit(record);
      return true;
    } catch {
      return false;
    }
  }

  function durableItemIdentity(identity) {
    const [, libraryType, libraryId] = /^http:\/\/zotero\.org\/(users|groups)\/([1-9][0-9]*)$/.exec(identity.libraryUri);
    return { libraryType, libraryId, itemKey: identity.itemKey };
  }

  // Another Chrome profile can connect while a request waits in the queue,
  // fetches items or runs Zotero. Never transfer its work to the new session.
  function requireExtension(context) {
    invariant(context.extensionChannel, "EXTENSION_UNAVAILABLE", "The Kosaji Cite extension is not connected.");
    invariant(context.extensionChannel === extensionChannel, "EXTENSION_DISCONNECTED",
      "The extension connection changed during the request.");
    return context.extensionChannel;
  }

  function callExtension(method, params, context, beforeWrite) {
    context.remaining();
    const channel = requireExtension(context);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pendingExtension.delete(id);
        cancel();
        context.signal?.removeEventListener("abort", cancel);
        reject(new KosajiError("EXTENSION_TIMEOUT", "The extension did not respond; reconcile the request outcome before retrying."));
      }, context.remaining());
      // Client abort and the extension deadline can fire in the same turn.
      let cancellationSent = false;
      const cancel = () => {
        if (cancellationSent) return;
        cancellationSent = true;
        try { channel.send({ type: "kosaji.cancelRequest", requestId: id }); } catch { /* Connection already ended. */ }
      };
      context.signal?.addEventListener("abort", cancel, { once: true });
      pendingExtension.set(id, {
        channel,
        resolve: (value) => {
          clearTimeout(timeout);
          context.signal?.removeEventListener("abort", cancel);
          // Socket readiness can beat a delayed timer callback. Check the
          // wall-clock budget before persisting an acknowledged mutation.
          // Early client disconnect alone must still permit reconciliation.
          if (Date.now() >= context.deadlineAt) {
            cancel();
            reject(new KosajiError("EXTENSION_TIMEOUT", "The extension replied after the request deadline; reconcile the request outcome before retrying."));
            return;
          }
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timeout);
          context.signal?.removeEventListener("abort", cancel);
          reject(error);
        },
      });
      try { channel.send({ id, method, params, deadlineAt: context.deadlineAt }, beforeWrite); }
      catch (error) {
        const pending = pendingExtension.get(id);
        pendingExtension.delete(id);
        pending.reject(error);
      }
    });
  }

  function receiveExtensionResponse(channel, message) {
    const pending = pendingExtension.get(message?.id);
    if (!pending || pending.channel !== channel) return;
    // Leave the pending entry for the disconnect handler. A malformed reply
    // cannot establish an outcome or leave an integration session reusable.
    if (!validBridgeResponse(message)) { channel.destroy(); return; }
    pendingExtension.delete(message.id);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new KosajiError(message.error.code, message.error.message));
  }

  function cleanupContext(context) {
    const deadlineAt = Date.now() + CLEANUP_TIMEOUT_MS;
    return { extensionChannel: context.extensionChannel, deadlineAt, remaining: () => remainingTime(deadlineAt) };
  }

  function integer(value, label, minimum, maximum) {
    invariant(Number.isInteger(value) && value >= minimum && value <= maximum, "INVALID_REQUEST", `${label} is invalid.`);
    return value;
  }

  function optionalBoolean(value, label) {
    if (value === undefined) return undefined;
    invariant(typeof value === "boolean", "INVALID_REQUEST", `${label} must be boolean.`);
    return value;
  }

  function fieldId(value) {
    invariant(
      typeof value === "string" && /^[A-Za-z0-9]{6}$/.test(value),
      "INVALID_FIELD_ID",
      "fieldId is invalid.",
    );
    return value;
  }

  async function zoteroStatus(signal) {
    return new Promise((resolve) => {
      const socket = createConnection({ host: "127.0.0.1", port: 23119, signal });
      let settled = false;
      const finish = (status) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(status);
      };
      socket.setTimeout(1500);
      socket.once("connect", () => finish("ready"));
      socket.once("timeout", () => finish("unavailable"));
      socket.once("error", () => finish("unavailable"));
      socket.once("close", () => finish("unavailable"));
    });
  }

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    reviews.clear();
    stopIdempotencyPruning();
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    for (const channel of connections) channel.destroy();
    connections.clear();
    server.close();
    // The listening server owns socket cleanup; never unlink another path.
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  return { server, shutdown };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startBridge();
