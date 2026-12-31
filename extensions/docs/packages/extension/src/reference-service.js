import {
  REFERENCES_CAPABILITY, AI_CAPABILITY, aiPanelMethods, OPERATION_TIMEOUT_MS, KosajiError, invariant, documentId, documentTabId,
  exactObject, withinDeadline, remainingTime, isUnicodeText, selectedDocuments,
} from "./lib/core.js";
import { referenceChanges } from "./reference-changes.js";
import { referenceDocument } from "./reference-index.js";

// Multiplex requests on the authenticated native port. Document mutations
// share the serial write queue. Evidence reads and AI status run independently.
export function referenceService(deps) {
  const calls = new Map();
  let selected;
  function connected() {
    return deps.peer()?.capabilities.includes(REFERENCES_CAPABILITY) === true;
  }
  async function native(method, params) {
    invariant(connected(), "BRIDGE_UPDATE_REQUIRED", "Start the updated Kosaji Cite companion.");
    const id = crypto.randomUUID();
    const deadlineAt = Date.now() + (["apply", "applyRewrite", "refresh"].includes(method) ? OPERATION_TIMEOUT_MS : 30000);
    try {
      return await withinDeadline(() => new Promise((resolve, reject) => {
        calls.set(id, { resolve, reject });
        deps.send({ type: "kosaji.panelRequest", request: { id, method, params, deadlineAt } });
      }), { deadlineAt });
    } finally { calls.delete(id); }
  }
  const changes = referenceChanges({ ...deps, native, resolve: params => native("resolve", params) });
  function receive(response) {
    const call = calls.get(response?.id);
    if (!call) return;
    if (response.ok === true && response.result && !response.error) call.resolve(response.result);
    else call.reject(new KosajiError(response.error?.code ?? "BRIDGE_UNAVAILABLE", "The companion could not complete this operation."));
  }
  function disconnect() {
    for (const call of calls.values()) call.reject(new KosajiError("BRIDGE_UNAVAILABLE", "The companion disconnected."));
    calls.clear();
    changes.clear();
  }

  // The page can only propose the ID of a clicked Zotero link. It never gets
  // a document index, library metadata, a preview ticket or a write interface.
  async function select(message, sender) {
    const tab = sender?.tab;
    if (sender?.id !== chrome.runtime.id || !Number.isSafeInteger(tab?.id) || !tab.active || sender.frameId !== 0 ||
        !/^[a-zA-Z0-9]{6}$/.test(message.fieldId) || typeof message.fieldId !== "string") return;
    const id = documentId(message.documentId);
    if (!sender.url?.startsWith("https://docs.google.com/document/d/" + id + "/")) return;
    selected = { documentId: id, fieldId: message.fieldId, windowId: tab.windowId, expires: Date.now() + 15000 };
    const opening = message.open === true ? chrome.sidePanel.open({ windowId: tab.windowId }) : undefined;
    await chrome.runtime.sendMessage({ type: "kosaji.referenceSelected", windowId: tab.windowId }).catch(() => {});
    await opening;
  }

  async function handle(message, sender) {
    invariant(sender?.id === chrome.runtime.id && sender.url === chrome.runtime.getURL(chrome.runtime.getManifest().side_panel.default_path),
      "PANEL_REQUIRED", "Use the Kosaji Cite side panel.");
    const { action, params = {} } = message;
    const opts = { deadlineAt: Date.now() + 30000 };
    if (aiPanelMethods.includes(action) || (action === "prepare" && params.mode === "rewrite")) {
      invariant(deps.peer()?.capabilities.includes(AI_CAPABILITY), "AI_UPDATE_REQUIRED", "Install the AI companion.");
      if (action !== "prepare") return native(action, params);
    }
    switch (action) {
      case "current": {
        const { windowId } = params;
        invariant(Number.isSafeInteger(windowId) && windowId >= 0, "INVALID_REQUEST", "Choose an active window.");
        const tab = await deps.context({ ...opts, windowId });
        return { documentId: tab.documentId, companion: connected() };
      }
      case "selection": {
        if (!selected || selected.windowId !== params.windowId || selected.expires <= Date.now()) return {};
        const { documentId, fieldId } = selected;
        selected = undefined;
        return { documentId, fieldId };
      }
      case "document": {
        const doc = await deps.read(documentId(params.documentId), opts);
        const index = referenceDocument(doc);
        invariant(JSON.stringify(index).length < 15000000, "DOCUMENT_TOO_LARGE", "Document index is too large.");
        return { index, companion: connected(), aiCompanion: deps.peer()?.capabilities.includes(AI_CAPABILITY) === true };
      }
      case "documents": return deps.list(params, opts);
      case "pick": return { documentIds: await deps.pick() };
      case "jump": return jumpToReference(params, opts);
      case "aiPassage": return changes.passage(params, opts);
      case "aiSelection": {
        const { documentId, chromeTabId } = await deps.context({ ...opts, windowId: params.windowId });
        invariant(selectedDocuments(params.documentIds).includes(documentId), "DOCUMENT_MISMATCH", "Choose a project document.");
        const reply = await chrome.tabs.sendMessage(chromeTabId, { type: "kosaji.readSelection", documentId });
        invariant(isUnicodeText(reply?.text) && reply.text.trim() && reply.text.length <= 12000, "AI_SELECTION", "Paste the selected text.");
        return { documentId, text: reply.text };
      }
      case "reading":
      case "library": return native(action, params);
      case "prepare": return changes.prepare(params, opts);
      case "confirm": return changes.confirm(params, opts);
      case "refresh": {
        const active = await deps.context(opts);
        invariant(active.documentId === documentId(params.documentId), "DOCUMENT_MISMATCH", "Select this document first.");
        return native("refresh", { documentId: active.documentId, ticket: crypto.randomUUID() });
      }
      default: throw new KosajiError("UNKNOWN_METHOD", "Unknown sidebar command.");
    }
  }
  return { handle, select, receive, disconnect, apply: changes.apply };
}

// A jump is a literal search for a distinguishing excerpt, never a document
// mutation. Reuse a loaded tab in the panel's window or open the exact Doc tab.
export async function jumpToReference(params, opts) {
  exactObject(params, ["documentId", "tabId", "windowId", "needle", "occurrence", "spaceOccurrence"]);
  const id = documentId(params.documentId), tabId = documentTabId(params.tabId);
  const { windowId, needle, occurrence, spaceOccurrence = occurrence } = params;
  invariant(Number.isSafeInteger(windowId) && windowId >= 0 && isUnicodeText(needle) &&
    needle.trim() && needle.length <= 160 && !/[\r\n]/.test(needle) &&
    Number.isSafeInteger(occurrence) && occurrence >= 1 && Number.isSafeInteger(spaceOccurrence) && spaceOccurrence >= 1,
  "INVALID_REQUEST", "Invalid reference location.");
  const check = async tab => {
    try {
      const r = await withinDeadline(() => chrome.tabs.sendMessage(tab.id, { type: "kosaji.referenceTab" }),
        { deadlineAt: Math.min(opts.deadlineAt, Date.now() + 750) });
      return r?.documentId === id && (r.tabId === tabId || (!r.tabId && tabId === "t.0"));
    } catch { return false; }
  };
  const tabs = (await chrome.tabs.query({ windowId })).filter(t => !t.discarded && Number.isSafeInteger(t.id))
    .sort((a, b) => Number(b.active) - Number(a.active));
  let tab = tabs[0] && await check(tabs[0]) ? tabs[0] : undefined;
  if (!tab) {
    const found = await Promise.all(tabs.slice(1).map(check));
    const matched = found.indexOf(true);
    if (matched >= 0) {
      tab = await chrome.tabs.update(tabs[matched + 1].id, { active: true });
    } else {
      tab = await chrome.tabs.create({ windowId, active: true,
        url: "https://docs.google.com/document/d/" + id + "/edit?tab=" + encodeURIComponent(tabId) });
      while (!await check(tab)) {
        remainingTime(opts.deadlineAt);
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  }
  const response = await withinDeadline(() => chrome.tabs.sendMessage(tab.id, {
    type: "kosaji.referenceJump", documentId: id, tabId, needle, occurrence, spaceOccurrence, deadlineAt: opts.deadlineAt,
  }), opts);
  return { found: response?.found === true };
}
