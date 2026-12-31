import { localize } from "./i18n.js";
import { accessCheckMessage, bindSetupActions, confirmBrowserAction, createStatusLoader, disableSetupControls } from "./setup-actions.js";

localize();
const status = document.querySelector("#status");
const statusDot = document.querySelector("#status-dot");
const settings = document.querySelector("#settings");
const settingsFeedback = document.querySelector("#settings-feedback");
const authorization = document.querySelector("#authorization");
const panel = document.querySelector("#panel");
function panelFailure() { settingsFeedback.textContent = chrome.i18n.getMessage("panel_failed"); }
// Resolve the window before the click so open() keeps the activation gesture.
chrome.windows.getCurrent().then(({ id }) => {
  panel.disabled = false;
  panel.addEventListener("click", async () => {
    if (await confirmBrowserAction(() => chrome.sidePanel.open({ windowId: id })).catch(() => false)) return window.close();
    panelFailure();
  });
}).catch(panelFailure);

const loadStatus = createStatusLoader(response => {
  if (authorization.textContent === chrome.i18n.getMessage("document_authorized")) authorization.textContent = "";
  if (!response) return setStatus("status_unavailable", "error");
  if (!response.connected) return setStatus("status_bridge_missing", "error");
  if (!response.bridgeVersionCompatible) return setStatus("status_version_mismatch", "error");
  if (!response.activeDocument) return setStatus("status_document_missing", "warning");
  if (response.accessCheckError) return setStatus(accessCheckMessage(response.accessCheckError), "warning");
  if (!response.documentAuthorized) return setStatus("status_document_unauthorized", "warning");
  setStatus("status_ready", "ready");
}, () => setStatus("status_checking", "checking"));
loadStatus();

bindSetupActions({
  "#create": "kosaji.createDocument",
  "#authorize": "kosaji.authorizeGoogle",
  "#choose": "kosaji.openPicker",
}, authorization, type => {
  if (type === "kosaji.openPicker") {
    window.close();
    return;
  }
  authorization.textContent = chrome.i18n.getMessage(
    type === "kosaji.createDocument" ? "document_created" : "document_authorized",
  );
  loadStatus();
}, loadStatus.invalidate);

settings.addEventListener("click", async () => {
  const { restore } = disableSetupControls(settings);
  settingsFeedback.textContent = "";
  try {
    if (await confirmBrowserAction(() => chrome.runtime.openOptionsPage())) return window.close();
  } catch { /* A failed dispatch leaves the popup available for retry. */ }
  restore();
  settingsFeedback.textContent = chrome.i18n.getMessage("settings_open_failed");
});

function setStatus(key, state) {
  status.textContent = chrome.i18n.getMessage(key);
  statusDot.dataset.state = state;
}
