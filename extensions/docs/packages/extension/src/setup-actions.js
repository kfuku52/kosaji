// Consent and document creation can finish after the initial status request.
// A slow earlier check must never replace a more recent result.
export function createStatusLoader(render) {
  let revision = 0;
  return () => {
    const request = ++revision;
    chrome.runtime.sendMessage({ type: "kosaji.popupStatus" }, response => {
      const failed = chrome.runtime.lastError || response?.errorCode;
      if (request === revision) render(failed ? null : response);
    });
  };
}

export function bindSetupActions(actions, feedback, onSuccess) {
  const buttons = Object.entries(actions).map(([id, type]) => [document.querySelector(id), type]);
  for (const [trigger, type] of buttons) {
    trigger.addEventListener("click", () => {
      for (const [button] of buttons) button.disabled = true;
      feedback.textContent = chrome.i18n.getMessage("operation_working");
      chrome.runtime.sendMessage({ type }, response => {
        for (const [button] of buttons) button.disabled = false;
        if (chrome.runtime.lastError || !response?.ok) {
          feedback.textContent = response?.code === "PICKER_NOT_CONFIGURED"
            ? chrome.i18n.getMessage("picker_not_configured")
            : response?.message || chrome.i18n.getMessage("operation_failed");
          return;
        }
        feedback.textContent = "";
        onSuccess(type);
      });
    });
  }
}
