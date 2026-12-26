import { localize } from "./i18n.js";
import { accessCheckMessage, bindSetupActions, createStatusLoader, sendSetupMessage } from "./setup-actions.js";

localize();
const setupStatus = document.querySelector("#setup-status");
const setupProgress = document.querySelector("#setup-progress");
const actionStatus = document.querySelector("#setup-action-status");
const diagnostics = document.querySelector("#diagnostics");
const diagnosticsStatus = document.querySelector("#diagnostics-status");
const diagnosticsOutput = document.querySelector("#diagnostics-output");

const loadStatus = createStatusLoader(response => {
  if (!response) {
    setupProgress.textContent = message("status_unavailable");
    return;
  }
  setupProgress.textContent = "";
  const rows = [
    ["setup_extension", response.productVersion],
    ["setup_companion", message(response.connected
      ? response.bridgeVersionCompatible ? "setup_connected" : "setup_mismatch" : "setup_disconnected")],
    ["setup_google", message(response.googleAuthorized ? "setup_granted" : "setup_not_granted")],
    ["setup_document", message(!response.activeDocument ? "setup_not_open"
      : response.accessCheckError ? accessCheckMessage(response.accessCheckError)
        : response.documentAuthorized ? "setup_authorized" : "setup_needs_selection")],
    ["setup_picker", message(response.pickerConfigured ? "setup_configured" : "setup_unconfigured")],
  ];
  setupStatus.replaceChildren(...rows.flatMap(([label, value]) => {
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = message(label);
    description.textContent = value;
    return [term, description];
  }));
}, () => {
  setupStatus.replaceChildren();
  setupProgress.textContent = message("status_checking");
});
loadStatus();

bindSetupActions({
  "#choose": "kosaji.openPicker",
  "#create": "kosaji.createDocument",
}, actionStatus, loadStatus);

diagnostics.addEventListener("click", () => {
  diagnostics.disabled = true;
  diagnosticsStatus.textContent = message("operation_working");
  diagnosticsOutput.hidden = true;
  diagnosticsOutput.value = "";
  sendSetupMessage("kosaji.diagnostics", async response => {
    try {
      if (!response?.ok || !response.report) {
        diagnosticsStatus.textContent = message("diagnostics_unavailable");
        return;
      }
      diagnosticsOutput.value = response.report;
      diagnosticsOutput.hidden = false;
      await navigator.clipboard.writeText(response.report);
      diagnosticsStatus.textContent = message("diagnostics_copied");
    } catch {
      diagnosticsStatus.textContent = message("diagnostics_failed");
    } finally {
      diagnostics.disabled = false;
    }
  });
});

function message(key) {
  return chrome.i18n.getMessage(key);
}
