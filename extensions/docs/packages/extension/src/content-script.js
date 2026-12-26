const ANCHOR_PATTERN = /^⟦FD-[A-Za-z0-9]{20}⟧$/;
const DOCUMENT_PATH = /^\/document\/d\/([A-Za-z0-9_-]{10,256})(?:\/|$)/;
// Covers two bounded Docs API attempts plus a bounded API rollback without
// leaving a crashed operation able to block the editor indefinitely.
const ROLLBACK_WINDOW_MS = 90_000;
const CLEANUP_TIMEOUT_MS = 20_000;
const ANCHOR_ACK_WINDOW_MS = 2_000;
const EXPIRED_RESPONSE = Object.freeze({ ok: false, code: "REQUEST_EXPIRED", message: "The document operation expired." });
let pendingAnchor = null;
let expiredAnchor = null;
let expirationTimer;
let activeAlert;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "kosaji.documentContext") {
    const documentId = globalThis.location?.pathname?.match(DOCUMENT_PATH)?.[1];
    sendResponse(documentId ? { ok: true, documentId } : { ok: false });
    return;
  }
  if (["kosaji.captureAnchor", "kosaji.anchorWriteStarted", "kosaji.commitAnchor", "kosaji.rollbackAnchor",
    "kosaji.canInsertField", "kosaji.displayAlert", "kosaji.cancelAlert", "kosaji.selectField"].includes(message?.type)) {
    const documentId = globalThis.location?.pathname?.match(DOCUMENT_PATH)?.[1];
    if (!documentId || message.documentId !== documentId) {
      sendResponse({ ok: false, code: "DOCUMENT_MISMATCH", message: "The Google document changed before the command reached its tab." });
      return;
    }
  }
  // Cancellation, commit and rollback still need to clean up after a deadline.
  if (["kosaji.captureAnchor", "kosaji.anchorWriteStarted", "kosaji.canInsertField",
    "kosaji.displayAlert", "kosaji.selectField"].includes(message?.type) &&
      (!Number.isSafeInteger(message.deadlineAt) || message.deadlineAt <= Date.now())) {
    sendResponse(EXPIRED_RESPONSE);
    return;
  }
  if (message?.type === "kosaji.cancelAlert") {
    activeAlert?.finish(activeAlert.cancelChoice);
    sendResponse({ ok: true });
    return;
  }
  if (message?.type === "kosaji.captureAnchor") {
    if (expiredAnchor) {
      const { requiresCleanup } = expiredAnchor;
      if (!requiresCleanup) expiredAnchor = null;
      sendResponse({
        ok: false,
        code: "ANCHOR_EXPIRED",
        message: requiresCleanup
          ? "A previous cursor insertion could not be reconciled. Inspect the document for a Kosaji anchor and reload its tab before retrying."
          : "A previous Kosaji cursor anchor expired. Remove the visible anchor before retrying.",
      });
      return;
    }
    if (pendingAnchor) {
      sendResponse({
        ok: false,
        code: "ANCHOR_PENDING",
        message: "A citation cursor operation is already in progress.",
      });
      return;
    }
    try {
      const anchor = `⟦FD-${randomToken(20)}⟧`;
      const editorDocument = editorFrameDocument();
      const target = editorInsertionTarget(editorDocument);
      if (target.editContext != null) {
        captureEditContextAnchor(editorDocument, target, anchor, message, sendResponse);
        return true;
      }
      insertAtCursor(anchor, editorDocument, target, message);
      registerPendingAnchor(anchor, editorDocument, target, message, true);
      sendResponse({ ok: true, anchor });
    } catch (error) {
      sendResponse({ ok: false, code: error.code === "REQUEST_EXPIRED" ? error.code : "CURSOR_UNAVAILABLE", message: error.message });
    }
    return;
  }
  if (message?.type === "kosaji.anchorWriteStarted") {
    const now = Date.now();
    const valid = matchesAnchor(pendingAnchor, message) && pendingAnchor.confirmed &&
      now >= pendingAnchor.createdAt && now < pendingAnchor.expiresAt;
    if (valid) pendingAnchor.remoteWriteAttempted = true;
    sendResponse({ ok: valid });
    return;
  }
  if (message?.type === "kosaji.commitAnchor") {
    const pending = matchesAnchor(pendingAnchor, message);
    const expired = matchesAnchor(expiredAnchor, message);
    if (pending) clearPendingAnchor();
    if (expired) expiredAnchor = null;
    sendResponse({ ok: pending || expired });
    return;
  }
  if (message?.type === "kosaji.rollbackAnchor") {
    if (matchesAnchor(pendingAnchor, message)) {
      const removed = expirePendingAnchor();
      sendResponse({ ok: removed, removed });
      return;
    }
    if (matchesAnchor(expiredAnchor, message) && !expiredAnchor.requiresCleanup) expiredAnchor = null;
    sendResponse({ ok: false, removed: false });
    return;
  }
  if (message?.type === "kosaji.canInsertField") {
    try {
      const frame = editorFrame();
      const editorDocument = frame.contentDocument;
      const target = editorInsertionTarget(editorDocument);
      if (target.editContext != null) editContextAdapter(editorDocument, target);
      else legacyCursor(editorDocument, target);
      sendResponse({
        ok: true,
        canInsert: document.activeElement === frame && !pendingAnchor && !expiredAnchor?.requiresCleanup,
      });
    } catch {
      sendResponse({ ok: true, canInsert: false });
    }
    return;
  }
  if (message?.type === "kosaji.displayAlert") {
    showZoteroAlert(message)
      .then((choice) => {
        if (Date.now() >= message.deadlineAt) {
          sendResponse(EXPIRED_RESPONSE);
        } else if (globalThis.location?.pathname?.match(DOCUMENT_PATH)?.[1] !== message.documentId) {
          sendResponse({ ok: false, code: "DOCUMENT_MISMATCH", message: "The Google document changed during confirmation." });
        } else if (choice === undefined) {
          sendResponse({ ok: false, code: "ALERT_UNAVAILABLE", message: "The Zotero alert could not be confirmed." });
        } else {
          sendResponse({ ok: true, choice });
        }
      })
      .catch(() => sendResponse({
        ok: false,
        code: "ALERT_UNAVAILABLE",
        message: "The Zotero alert could not be displayed.",
      }));
    return true;
  }
  if (message?.type === "kosaji.selectField") {
    const selected = selectFieldLink(message.linkUrl, message.documentId, message.deadlineAt);
    sendResponse(Date.now() >= message.deadlineAt ? EXPIRED_RESPONSE : {
      ok: selected,
      selected,
      ...(selected ? {} : {
        code: "FIELD_SELECTION_UNAVAILABLE",
        message: "The active field could not be selected in Google Docs.",
      }),
    });
  }
});

function editorFrameDocument() {
  return editorFrame().contentDocument;
}

function editorFrame() {
  const frame = document.querySelector("iframe.docs-texteventtarget-iframe");
  if (!frame?.contentDocument) throw new Error("The Google Docs editing surface is unavailable.");
  return frame;
}

function isCurrentEditor(documentId, editorDocument, target) {
  return globalThis.location?.pathname?.match(DOCUMENT_PATH)?.[1] === documentId &&
    safeEditorDocument() === editorDocument && target.isConnected && target.isContentEditable &&
    editorDocument.activeElement === target;
}

function focusCursorTarget(editorDocument, target, message) {
  target.focus();
  if (message.deadlineAt <= Date.now()) {
    throw Object.assign(new Error("The cursor capture deadline expired."), { code: "REQUEST_EXPIRED" });
  }
  if (!isCurrentEditor(message.documentId, editorDocument, target)) {
    throw new Error("The Google Docs editing surface changed during focus.");
  }
}

function legacyCursor(editorDocument, target) {
  if (typeof editorDocument.execCommand !== "function") {
    throw new Error("The Google Docs editor insertion command is unavailable.");
  }
  const selection = editorDocument.getSelection();
  if (!selection || selection.rangeCount !== 1) {
    throw new Error("The Google Docs cursor selection is unavailable.");
  }
  const range = selection.getRangeAt(0).cloneRange();
  if (!target.contains(range.startContainer) || !target.contains(range.endContainer)) {
    throw new Error("The Google Docs cursor is outside its editing surface.");
  }
  return { selection, range };
}

function insertAtCursor(text, editorDocument, target, message) {
  const { selection, range } = legacyCursor(editorDocument, target);
  // A cloned DOM Range is still live. Keep the original boundaries so a
  // focus handler cannot silently move both the range and the selection.
  const { startContainer, startOffset, endContainer, endOffset } = range;
  focusCursorTarget(editorDocument, target, message);
  if (target.editContext != null || !target.contains(range.startContainer) || !target.contains(range.endContainer)) {
    throw new Error("The Google Docs cursor changed while focusing its editing surface.");
  }
  // Focusing an unfocused textbox can reset the DOM selection. Keep the exact
  // existing cursor/selection rather than choosing a new insertion position.
  selection.removeAllRanges();
  selection.addRange(range);
  const restored = selection.rangeCount === 1 && selection.getRangeAt(0);
  if (!restored || restored.startContainer !== startContainer || restored.startOffset !== startOffset ||
      restored.endContainer !== endContainer || restored.endOffset !== endOffset) {
    throw new Error("The Google Docs cursor selection could not be restored.");
  }
  if (!editorDocument.execCommand("insertText", false, text)) {
    throw new Error("Google Docs rejected the cursor anchor.");
  }
  return editorDocument;
}

function editContextCursor(context) {
  const { text, selectionStart, selectionEnd } = context;
  if (typeof text !== "string" || !Number.isSafeInteger(selectionStart)
    || !Number.isSafeInteger(selectionEnd) || selectionStart < 0
    || selectionStart > text.length || selectionEnd !== selectionStart) {
    throw new Error("The Google Docs EditContext cursor must be a valid collapsed selection.");
  }
  return { text, selectionStart, selectionEnd };
}

function registerPendingAnchor(anchor, editorDocument, target, { documentId, deadlineAt }, localUndoSafe) {
  const createdAt = Date.now();
  const expiresAt = Math.min(createdAt + ROLLBACK_WINDOW_MS, deadlineAt + CLEANUP_TIMEOUT_MS);
  const state = {
    anchor, documentId, editorDocument, target, createdAt, expiresAt, dirty: false,
    remoteWriteAttempted: false, localUndoSafe, confirmed: localUndoSafe,
  };
  pendingAnchor = state;
  editorDocument.addEventListener("beforeinput", markPendingDirty, true);
  editorDocument.addEventListener("input", markPendingDirty, true);
  expirationTimer = setTimeout(expirePendingAnchor, expiresAt - createdAt);
  return state;
}

function editContextAdapter(editorDocument, target) {
  const context = target.editContext;
  const realm = editorDocument.defaultView;
  if (typeof realm?.DataTransfer !== "function" || typeof realm?.ClipboardEvent !== "function"
    || typeof realm?.MutationObserver !== "function" || typeof target.dispatchEvent !== "function") {
    throw new Error("The Google Docs EditContext paste adapter is unavailable.");
  }
  return { context, realm, before: editContextCursor(context) };
}

function captureEditContextAnchor(editorDocument, target, anchor, message, sendResponse) {
  const { context, realm, before } = editContextAdapter(editorDocument, target);
  if (String(target.textContent ?? "").includes(anchor)) {
    throw new Error("The generated cursor anchor is already present.");
  }
  const clipboardData = new realm.DataTransfer();
  clipboardData.setData("text/plain", anchor);
  const paste = new realm.ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
  if (paste.clipboardData?.getData("text/plain") !== anchor) {
    throw new Error("The Google Docs EditContext paste payload is unavailable.");
  }
  focusCursorTarget(editorDocument, target, message);
  const after = editContextCursor(target.editContext ?? {});
  if (target.editContext !== context || after.text !== before.text
    || after.selectionStart !== before.selectionStart || after.selectionEnd !== before.selectionEnd) {
    throw new Error("The Google Docs cursor changed while focusing its editing surface.");
  }
  let state;
  let ackTimer;
  let settled = false;
  const finish = (response) => {
    if (settled) return;
    settled = true;
    observer.disconnect();
    clearTimeout(ackTimer);
    if (state) state.finishCapture = null;
    sendResponse(response);
  };
  const fail = (code = "CURSOR_UNAVAILABLE") => finish({
    ok: false, code,
    message: "The cursor insertion could not be confirmed. Inspect the document for a Kosaji anchor before retrying.",
  });
  const checkAcknowledgement = () => {
    if (settled || pendingAnchor !== state) return;
    const now = Date.now();
    if (now >= message.deadlineAt) return fail("REQUEST_EXPIRED");
    // A long paste handler can delay the timeout until after this observer.
    if (now < state.createdAt || now - state.createdAt >= ANCHOR_ACK_WINDOW_MS) return fail();
    try {
      if (globalThis.location?.pathname?.match(DOCUMENT_PATH)?.[1] !== message.documentId
        || target.isConnected === false || editorFrameDocument() !== editorDocument) return fail();
    } catch { return fail(); }
    // Docs' accessibility announcement log can retain old tokens. Only the
    // actual textbox's document projection acknowledges this insertion.
    const projection = String(target.textContent ?? "");
    const first = projection.indexOf(anchor);
    if (first < 0) return;
    if (projection.indexOf(anchor, first + anchor.length) >= 0) return fail();
    state.confirmed = true;
    finish({ ok: true, anchor });
  };
  const observer = new realm.MutationObserver(checkAcknowledgement);
  try {
    observer.observe(target, { childList: true, characterData: true, subtree: true });
  } catch (error) {
    observer.disconnect();
    throw error;
  }
  // Register before dispatch: Docs can acknowledge asynchronously, and another
  // capture must not insert a second token while this outcome is unknown.
  state = registerPendingAnchor(anchor, editorDocument, target, message, false);
  state.finishCapture = fail;
  ackTimer = setTimeout(() => fail(Date.now() >= message.deadlineAt ? "REQUEST_EXPIRED" : "CURSOR_UNAVAILABLE"),
    Math.min(ANCHOR_ACK_WINDOW_MS, message.deadlineAt - Date.now()));
  try {
    target.dispatchEvent(paste);
    // dispatchEvent/defaultPrevented do not prove that Docs accepted a paste.
    checkAcknowledgement();
  } catch {
    fail();
  }
}

function editorInsertionTarget(editorDocument) {
  const active = editorDocument.activeElement;
  if (active?.isConnected && active.isContentEditable) return active;
  // Current Docs leaves BODY active after focus switches even though the
  // cursor remains in its unique editable textbox. BODY is not editable.
  if (!active || active !== editorDocument.body) throw new Error("The Google Docs textbox is not focused.");
  const candidates = Array.from(editorDocument.querySelectorAll('[contenteditable="true"][role="textbox"]'))
    .filter((element) => element.isConnected && element.isContentEditable);
  if (candidates.length !== 1) {
    throw new Error("The Google Docs cursor editing surface is unavailable.");
  }
  return candidates[0];
}

function matchesAnchor(state, message) {
  return Boolean(state && state.documentId === message.documentId && state.anchor === message.anchor &&
    ANCHOR_PATTERN.test(message.anchor));
}

function markPendingDirty() {
  if (pendingAnchor) pendingAnchor.dirty = true;
}

function clearPendingAnchor() {
  if (!pendingAnchor) return;
  const state = pendingAnchor;
  state.editorDocument.removeEventListener("beforeinput", markPendingDirty, true);
  state.editorDocument.removeEventListener("input", markPendingDirty, true);
  clearTimeout(expirationTimer);
  expirationTimer = undefined;
  pendingAnchor = null;
  state.finishCapture?.("ANCHOR_EXPIRED");
}

function expirePendingAnchor() {
  if (!pendingAnchor) return false;
  const { anchor, documentId, editorDocument, target, localUndoSafe, dirty, remoteWriteAttempted } = pendingAnchor;
  // A suspended tab may run its expiry timer long after the Undo window closed.
  const age = Date.now() - pendingAnchor.createdAt;
  clearPendingAnchor();
  if (age >= 0 && age <= ROLLBACK_WINDOW_MS && localUndoSafe && !dirty && !remoteWriteAttempted &&
      isCurrentEditor(documentId, editorDocument, target) && target.editContext == null &&
      document.activeElement?.contentDocument === editorDocument) {
    try {
      if (editorDocument.execCommand("undo") === true) return true;
    } catch {
      // A discarded editor can reject Undo. Keep the warning for the next capture.
    }
  }
  expiredAnchor = { anchor, documentId, requiresCleanup: !localUndoSafe };
  return false;
}

function visibleEditorElement(element) {
  return element.isConnected !== false && !element.closest?.('[hidden], [inert], [aria-hidden="true" i]') &&
    element.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) !== false;
}

function selectFieldLink(linkUrl, documentId, deadlineAt) {
  if (
    typeof linkUrl !== "string"
    || !/^https:\/\/www\.zotero\.org\/google-docs\/\?[A-Za-z0-9]{6}$/.test(linkUrl)
  ) {
    return false;
  }
  const matches = link => link.href === linkUrl && visibleEditorElement(link);
  function uniqueLink() {
    let candidate;
    for (const root of [document, safeEditorDocument()]) {
      if (!root) continue;
      for (const link of root.querySelectorAll("a[href]")) {
        if (!matches(link)) continue;
        if (candidate) return null;
        candidate = { root, link };
      }
    }
    return candidate;
  }
  try {
    const candidate = uniqueLink();
    if (!candidate || Date.now() >= deadlineAt) return false;
    const { root, link } = candidate;
    link.focus();
    const focused = uniqueLink();
    if (Date.now() >= deadlineAt || focused?.link !== link || focused.root !== root ||
        globalThis.location?.pathname?.match(DOCUMENT_PATH)?.[1] !== documentId) return false;
    const selection = root.getSelection();
    if (!selection) return false;
    const range = root.createRange();
    range.selectNodeContents(link);
    selection.removeAllRanges();
    selection.addRange(range);
    if (Date.now() >= deadlineAt || selection.rangeCount !== 1 || selection.isCollapsed || selection.getRangeAt(0) !== range) return false;
    link.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  } catch {
    // Docs can replace the editing frame while the link receives focus.
    return false;
  }
}

function safeEditorDocument() {
  try {
    return editorFrameDocument();
  } catch {
    return undefined;
  }
}

function showZoteroAlert(message) {
  if (
    typeof message.dialogText !== "string"
    || message.dialogText.length === 0
    || message.dialogText.length > 64 * 1024
    || !Number.isInteger(message.icon)
    || message.icon < 0
    || message.icon > 2
    || !Number.isInteger(message.buttons)
    || message.buttons < 0
    || message.buttons > 3
  ) {
    return Promise.reject(new Error("invalid alert"));
  }
  activeAlert?.finish(activeAlert.cancelChoice);
  const dialog = document.createElement("dialog");
  dialog.className = `kosaji-zotero-alert kosaji-zotero-alert-icon-${message.icon}`;
  dialog.setAttribute("aria-label", "Zotero");
  const heading = document.createElement("h2");
  heading.textContent = "Zotero";
  const text = document.createElement("p");
  text.textContent = message.dialogText;
  const actions = document.createElement("div");
  actions.className = "kosaji-zotero-alert-actions";
  const choices = alertChoices(message.buttons);
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timer);
      if (activeAlert?.dialog === dialog) activeAlert = undefined;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(choice);
    };
    const controls = [];
    const showsLabel = (element, label) => element.children.length === 0 && element.textContent === label &&
      !element.hasAttribute("aria-label") && !element.hasAttribute("aria-labelledby") && visibleEditorElement(element);
    const intact = () => dialog.open && dialog.parentNode === document.body && dialog.getAttribute("aria-label") === "Zotero" &&
      dialog.children.length === 3 && dialog.children[0] === heading && dialog.children[1] === text && dialog.children[2] === actions &&
      showsLabel(heading, "Zotero") && showsLabel(text, message.dialogText) &&
      actions.children.length === controls.length && controls.every(({ button, label }, index) =>
        actions.children[index] === button && !button.disabled && showsLabel(button, label));
    // Removing a modal during a Docs redraw need not fire its close event.
    // Avoid forcing a layout check for unrelated changes to the page.
    const observer = new MutationObserver(records => {
      if (dialog.parentNode !== document.body ||
          (records.some(record => record.target !== document.body) && !intact())) finish();
    });
    const cancelChoice = choices.find((choice) => choice.cancel)?.value;
    activeAlert = { dialog, finish, cancelChoice };
    timer = setTimeout(() => finish(), message.deadlineAt - Date.now());
    for (const choice of choices) {
      const button = document.createElement("button");
      button.type = "button";
      const label = localizedButtonLabel(choice.label);
      button.textContent = label;
      button.dataset.choice = String(choice.value);
      if (choice.primary) button.className = "kosaji-zotero-alert-primary";
      button.addEventListener("click", event => {
        if (!event.isTrusted) return;
        finish(intact() ? choice.value : undefined);
      });
      controls.push({ button, label });
      actions.append(button);
    }
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      if (event.isTrusted) finish(intact() ? cancelChoice : undefined);
    });
    dialog.addEventListener("close", () => finish(), { once: true });
    dialog.append(heading, text, actions);
    document.body.append(dialog);
    try {
      observer.observe(document.body, { childList: true });
      observer.observe(dialog, { childList: true, subtree: true, characterData: true, attributes: true });
      dialog.showModal();
    } catch { finish(); }
  });
}

function alertChoices(buttons) {
  if (buttons === 0) return [{ label: "dialog_ok", value: 1, primary: true }];
  if (buttons === 1) {
    return [
      { label: "dialog_cancel", value: 0, cancel: true },
      { label: "dialog_ok", value: 1, primary: true },
    ];
  }
  if (buttons === 2) {
    return [
      { label: "dialog_no", value: 0, cancel: true },
      { label: "dialog_yes", value: 1, primary: true },
    ];
  }
  return [
    { label: "dialog_cancel", value: 0, cancel: true },
    { label: "dialog_no", value: 1 },
    { label: "dialog_yes", value: 2, primary: true },
  ];
}

function localizedButtonLabel(key) {
  return chrome.i18n?.getMessage?.(key)
    || {
      dialog_ok: "OK",
      dialog_cancel: "Cancel",
      dialog_no: "No",
      dialog_yes: "Yes",
    }[key];
}

function randomToken(length) {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}
