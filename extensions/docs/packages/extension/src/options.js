import { localize } from "./i18n.js";
import { accessCheckMessage, bindSetupActions, createStatusLoader, sendSetupQuery } from "./setup-actions.js";

localize();
const setupStatus = document.querySelector("#setup-status");
const setupProgress = document.querySelector("#setup-progress");
const actionStatus = document.querySelector("#setup-action-status");
const diagnostics = document.querySelector("#diagnostics");
const diagnosticsStatus = document.querySelector("#diagnostics-status");
const diagnosticsOutput = document.querySelector("#diagnostics-output");
const selectReport = document.querySelector("#select-report");

const loadStatus = createStatusLoader(response => {
  if (!response) {
    setupStatus.replaceChildren();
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
}, actionStatus, type => {
  actionStatus.textContent = message(type === "kosaji.createDocument" ? "document_created" : "documents_verified");
  loadStatus();
}, loadStatus.invalidate);

diagnostics.addEventListener("click", () => {
  diagnostics.disabled = true;
  const focus = document.activeElement;
  diagnosticsStatus.textContent = message("operation_working");
  selectReport.hidden = diagnosticsOutput.hidden = true;
  diagnosticsOutput.value = "";
  sendSetupQuery("kosaji.diagnostics", async response => {
    let timer;
    try {
      if (!response?.ok || typeof response.report !== "string" || !response.report.trim()) {
        diagnosticsStatus.textContent = message("diagnostics_unavailable");
        return;
      }
      diagnosticsOutput.value = response.report;
      diagnosticsOutput.hidden = false;
      // The user may be copying something else while the report is prepared.
      if (!document.hasFocus() || document.activeElement !== focus) {
        diagnosticsStatus.textContent = message("diagnostics_ready");
        return;
      }
      const result = await Promise.race([
        navigator.clipboard.writeText(response.report).then(() => "diagnostics_copied"),
        new Promise(resolve => { timer = setTimeout(() => resolve("diagnostics_unconfirmed"), 10_000); }),
      ]);
      diagnosticsStatus.textContent = message(result);
    } catch {
      diagnosticsStatus.textContent = message("diagnostics_failed");
    } finally {
      clearTimeout(timer);
      selectReport.hidden = diagnosticsOutput.hidden;
      diagnostics.disabled = false;
    }
  });
});

selectReport.addEventListener("click", () => {
  diagnosticsOutput.focus();
  diagnosticsOutput.select();
  diagnosticsStatus.textContent = message("diagnostics_selected");
});

function message(key) {
  return chrome.i18n.getMessage(key);
}
