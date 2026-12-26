const actionMessages = new Map([
  ["PICKER_NOT_CONFIGURED", "picker_not_configured"],
  ["PICKER_CANCELLED", "picker_cancelled"],
  ["PICKER_OPEN_FAILED", "picker_failed"],
  ["PICKER_FAILED", "picker_failed"],
  ["PICKER_NO_RESPONSE", "picker_failed"],
  ["INVALID_PICKER_RESPONSE", "picker_failed"],
  ["INVALID_PICKER_ORIGIN", "picker_failed"],
  ["PICKER_STATE_MISMATCH", "picker_failed"],
  ["INVALID_DOCUMENT_ID", "picker_failed"],
  ["PICKER_TABS_FAILED", "picker_tabs_failed"],
  ["NO_ACTIVE_DOCUMENT", "status_document_missing"],
  ["DOCUMENT_MISMATCH", "document_changed"],
  ["DOCUMENT_ACCESS_DENIED", "document_access_denied"],
  ["GOOGLE_AUTH_REQUIRED", "google_auth_required"],
  ["GOOGLE_AUTH_FAILED", "document_check_failed"],
  ["DOCS_API_TIMEOUT", "document_check_failed"],
  ["DOCS_API_ERROR", "document_check_failed"],
  ["DOCS_API_UNAVAILABLE", "document_check_failed"],
  ["DOCS_RESPONSE_TOO_LARGE", "document_check_failed"],
  ["REQUEST_EXPIRED", "document_check_failed"],
  ["DOCS_API_NOT_ENABLED", "docs_api_disabled"],
  ["DOCUMENT_CREATE_UNCONFIRMED", "document_create_unconfirmed"],
  ["DOCUMENT_OPEN_FAILED", "document_open_failed"],
]);

export function accessCheckMessage(code) {
  return actionMessages.get(code) ?? "document_check_failed";
}

export function sendSetupMessage(type, callback) {
  try {
    chrome.runtime.sendMessage({ type }, response => callback(chrome.runtime.lastError ? null : response));
  } catch {
    // Chrome may reject the dispatch before registering a callback.
    callback(null);
  }
}

// Allow the background's 20-second check plus time to wake the worker.
// Interactive consent and writes have separate lifecycles.
export function sendSetupQuery(type, callback) {
  const timeout = 25_000;
  const expires = Date.now() + timeout;
  let finished = false;
  const timer = setTimeout(() => finish(null), timeout);
  function finish(response) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    return callback(Date.now() >= expires ? null : response);
  }
  sendSetupMessage(type, finish);
}

// An operation may resolve before an overdue timer runs when Chrome wakes.
// Expiry only affects feedback. Never repeat the browser action automatically.
export async function confirmBrowserAction(start) {
  const timeout = 10_000;
  const expires = Date.now() + timeout;
  let timer;
  try {
    const action = start();
    if (typeof action?.then !== "function") return false;
    const confirmed = await Promise.race([
      action.then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeout); }),
    ]);
    return confirmed && Date.now() < expires;
  } finally {
    clearTimeout(timer);
  }
}

function validStatus(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.errorCode !== undefined) return false;
  // A missing flag cannot confirm readiness. A string such as "false" must
  // never light the ready indicator or confirm a grant.
  const flags = ["connected", "bridgeVersionCompatible", "googleAuthorized", "activeDocument", "documentAuthorized", "pickerConfigured"];
  if (value.connected === undefined && value.activeDocument === undefined) return false;
  if (flags.some(key => value[key] !== undefined && typeof value[key] !== "boolean")) return false;
  if (value.productVersion !== undefined && (typeof value.productVersion !== "string" || !value.productVersion.trim())) return false;
  if (value.bridgeVersionCompatible && !value.connected) return false;
  if (value.googleAuthorized && value.accessCheckError === "GOOGLE_AUTH_REQUIRED") return false;
  if (value.documentAuthorized && (!value.activeDocument || value.googleAuthorized === false || value.accessCheckError)) return false;
  if (value.accessCheckError !== undefined && (!value.activeDocument ||
      typeof value.accessCheckError !== "string" || !value.accessCheckError.trim())) return false;
  return true;
}

// Chrome drops focus when a button becomes disabled. Restore it only if the
// user stayed on this page and has not moved to another control.
export function disableSetupControls(trigger, controls = [trigger]) {
  const focused = document.activeElement === trigger;
  for (const button of controls) button.disabled = true;
  const after = document.activeElement;
  let moved = false;
  const leave = () => { moved = true; };
  document.addEventListener("focusin", leave, { once: true });
  window.addEventListener("blur", leave, { once: true });
  function stillFocused() {
    return !moved && document.hasFocus() && document.activeElement === after;
  }
  function restore() {
    document.removeEventListener("focusin", leave);
    window.removeEventListener("blur", leave);
    for (const button of controls) button.disabled = false;
    if (focused && stillFocused() && document.activeElement === document.body) {
      trigger.focus({ preventScroll: true });
    }
  }
  return { restore, stillFocused };
}

// Consent and document creation can finish after the initial status request.
// A slow earlier check must never replace a more recent result.
export function createStatusLoader(render, checking) {
  const refresh = document.querySelector("#refresh");
  let revision = 0;
  let pending;
  function finish(value) {
    pending?.restore();
    pending = undefined;
    render(value);
  }
  function load() {
    const request = ++revision;
    pending ??= disableSetupControls(refresh);
    checking();
    sendSetupQuery("kosaji.popupStatus", response => {
      if (request !== revision) return;
      finish(validStatus(response) ? response : null);
    });
  }
  load.invalidate = () => {
    revision++;
    finish(null);
  };
  refresh.addEventListener("click", load);
  return load;
}

export function bindSetupActions(actions, feedback, onSuccess, invalidateStatus) {
  const buttons = Object.entries(actions).map(([id, type]) => [document.querySelector(id), type]);
  const controls = buttons.map(([button]) => button);
  for (const [trigger, type] of buttons) {
    trigger.addEventListener("click", () => {
      if (trigger.disabled) return;
      const { restore } = disableSetupControls(trigger, controls);
      feedback.textContent = chrome.i18n.getMessage("operation_working");
      let settled = false;
      sendSetupMessage(type, response => {
        if (settled) return;
        settled = true;
        restore();
        if (response?.ok !== true) {
          // A previous or pending readiness result can predate a revoked grant.
          if (type === "kosaji.authorizeGoogle" || response?.code === "GOOGLE_AUTH_REQUIRED" ||
              response?.code === "DOCS_API_NOT_ENABLED") invalidateStatus();
          const key = response?.ok !== false && type === "kosaji.createDocument"
            ? "document_create_unconfirmed" : actionMessages.get(response?.code);
          feedback.textContent = key
            ? chrome.i18n.getMessage(key)
            : response?.message || chrome.i18n.getMessage("operation_failed");
          return;
        }
        feedback.textContent = "";
        onSuccess(type);
      });
    });
  }
}
