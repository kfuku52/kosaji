(function initCalendarRequest() {
  "use strict";

  // Keep the consent prompt open while the user is signing in. All passive
  // requests have a wall-clock cutoff, even if Chrome suspends the page.
  globalThis.KosajiCalendarRequest = function request(message, missingReply, timeoutMs = 30_000) {
    const deadline = message.type === "kosaji.authorize" ? Infinity : Date.now() + timeoutMs;
    let timer;
    return new Promise((resolve, reject) => {
      const fail = expired => {
        clearTimeout(timer);
        reject(missingReply(message.type, expired));
      };
      if (Number.isFinite(deadline)) timer = setTimeout(() => fail(true), timeoutMs);
      try {
        const opensTab = ["kosaji.openNow", "kosaji.openChoice", "kosaji.testZoom"].includes(message.type);
        chrome.runtime.sendMessage(opensTab ? { ...message, launchDeadlineMs: deadline } : message, response => {
          const runtimeError = chrome.runtime.lastError;
          if (Date.now() >= deadline) fail(true);
          else if (runtimeError || typeof response?.ok !== "boolean"
            || (opensTab && response.ok && response.launchConfirmed === false)) fail(false);
          else {
            clearTimeout(timer);
            resolve(response);
          }
        });
      } catch {
        // Transport errors can include private extension details.
        fail(false);
      }
    });
  };
})();
