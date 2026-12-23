import { localize } from "./i18n.js";

localize();
const status = document.querySelector("#status");
const statusDot = document.querySelector("#status-dot");
const create = document.querySelector("#create");
const authorize = document.querySelector("#authorize");
const choose = document.querySelector("#choose");
const settings = document.querySelector("#settings");
const authorization = document.querySelector("#authorization");

chrome.runtime.sendMessage({ type: "kosaji.popupStatus" }, (response) => {
  if (chrome.runtime.lastError || !response) {
    setStatus("status_bridge_missing", "error");
    return;
  }
  if (!response.connected) {
    setStatus("status_bridge_missing", "error");
    return;
  }
  if (!response.bridgeVersionCompatible) {
    setStatus("status_version_mismatch", "error");
    return;
  }
  if (!response.activeDocument) {
    setStatus("status_document_missing", "warning");
    return;
  }
  if (!response.documentAuthorized) {
    setStatus("status_document_unauthorized", "warning");
    return;
  }
  setStatus("status_ready", "ready");
});

create.addEventListener("click", () => {
  setBusy(create, true);
  chrome.runtime.sendMessage({ type: "kosaji.createDocument" }, (response) => {
    setBusy(create, false);
    if (chrome.runtime.lastError || !response?.ok) {
      authorization.textContent = response?.message ?? "Google document creation failed.";
      return;
    }
    authorization.textContent = message("document_created");
  });
});

authorize.addEventListener("click", () => {
  setBusy(authorize, true);
  chrome.runtime.sendMessage({ type: "kosaji.authorizeGoogle" }, (response) => {
    setBusy(authorize, false);
    if (chrome.runtime.lastError || !response?.ok) {
      authorization.textContent = response?.message ?? "Google authorization failed.";
      return;
    }
    authorization.textContent = message("document_authorized");
  });
});

choose.addEventListener("click", () => {
  setBusy(choose, true);
  chrome.runtime.sendMessage({ type: "kosaji.openPicker" }, (response) => {
    setBusy(choose, false);
    if (chrome.runtime.lastError || !response?.ok) {
      authorization.textContent = response?.message ?? message("picker_not_configured");
      return;
    }
    window.close();
  });
});

settings.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

function setStatus(key, state) {
  status.textContent = message(key);
  statusDot.dataset.state = state;
}

function setBusy(button, busy) {
  button.disabled = busy;
  authorization.textContent = busy ? message("operation_working") : "";
}

function message(key) {
  return chrome.i18n.getMessage(key);
}
