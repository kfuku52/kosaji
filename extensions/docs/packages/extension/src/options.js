import { localize } from "./i18n.js";

localize();
const setupStatus = document.querySelector("#setup-status");
const choose = document.querySelector("#choose");
const create = document.querySelector("#create");
const diagnostics = document.querySelector("#diagnostics");
const diagnosticsStatus = document.querySelector("#diagnostics-status");
const diagnosticsOutput = document.querySelector("#diagnostics-output");

loadStatus();

choose.addEventListener("click", () => invoke({ type: "kosaji.openPicker" }, choose));
create.addEventListener("click", () => invoke({ type: "kosaji.createDocument" }, create));
diagnostics.addEventListener("click", () => {
  diagnostics.disabled = true;
  diagnosticsStatus.textContent = "";
  chrome.runtime.sendMessage({ type: "kosaji.diagnostics" }, async (response) => {
    diagnostics.disabled = false;
    if (chrome.runtime.lastError || !response?.ok) {
      diagnosticsStatus.textContent = message("diagnostics_failed");
      return;
    }
    diagnosticsOutput.value = response.report;
    diagnosticsOutput.hidden = false;
    try {
      await navigator.clipboard.writeText(response.report);
      diagnosticsStatus.textContent = message("diagnostics_copied");
    } catch {
      diagnosticsStatus.textContent = message("diagnostics_failed");
    }
  });
});

function loadStatus() {
  chrome.runtime.sendMessage({ type: "kosaji.popupStatus" }, (response) => {
    if (chrome.runtime.lastError || !response) return;
    const rows = [
      ["Extension", response.productVersion],
      ["Local companion", response.connected ? response.bridgeVersionCompatible ? "Connected" : "Version mismatch" : "Disconnected"],
      ["Google authorization", response.googleAuthorized ? "Granted" : "Not granted"],
      ["Active Google Doc", response.activeDocument ? response.documentAuthorized ? "Authorized" : "Needs selection" : "Not open"],
      ["Google Picker page URL", response.pickerConfigured ? "Configured (live service not checked)" : "Not configured"],
    ];
    setupStatus.replaceChildren(...rows.flatMap(([label, value]) => {
      const term = document.createElement("dt");
      const description = document.createElement("dd");
      term.textContent = label;
      description.textContent = value;
      return [term, description];
    }));
  });
}

function invoke(payload, button) {
  button.disabled = true;
  chrome.runtime.sendMessage(payload, (response) => {
    button.disabled = false;
    if (chrome.runtime.lastError || !response?.ok) {
      diagnosticsStatus.textContent = response?.message ?? "Operation failed.";
      return;
    }
    loadStatus();
  });
}

function message(key) {
  return chrome.i18n.getMessage(key);
}
