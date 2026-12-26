(function initChooser() {
  "use strict";

  const choiceList = document.getElementById("choice-list");
  const choicePanel = document.getElementById("choice-panel");
  const empty = document.getElementById("empty");
  const error = document.getElementById("error");
  const loading = document.getElementById("loading");
  const skipAll = document.getElementById("skip-all");
  let busy = false;
  let records = [];
  let choiceId = new URLSearchParams(window.location.search).get("choice") || undefined;

  choiceList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-choice-key]");
    if (button) {
      const record = records.find(item => item.key === button.dataset.choiceKey);
      if (record) choose(record);
    }
  });
  skipAll.addEventListener("click", skip);
  load();

  function t(key, fallback) {
    return globalThis.KosajiI18n ? KosajiI18n.t(key, undefined, fallback) : fallback;
  }

  function send(type, payload = {}) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type, choiceId, ...payload }, (response) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          reject(new Error(runtimeError.message));
          return;
        }
        if (!response || !response.ok) {
          const failure = new Error(response?.message || t("generic_error", "Request failed."));
          failure.code = response?.code;
          reject(failure);
          return;
        }
        resolve(response);
      });
    });
  }

  async function load() {
    try {
      const response = await send("kosaji.getPendingChoice");
      render(response.pendingChoice);
    } catch (caught) {
      showError(caught.message);
    }
  }

  function render(choice) {
    loading.hidden = true;
    if (choice) choiceId = choice.id;
    records = choice && Array.isArray(choice.records) ? choice.records : [];
    empty.hidden = records.length > 0;
    choicePanel.hidden = records.length === 0;
    choiceList.replaceChildren();
    records.forEach((record) => {
      const row = document.createElement("article");
      row.className = "choice";
      const copy = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = record.title;
      const detail = document.createElement("small");
      detail.textContent = new Intl.DateTimeFormat(undefined, {
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit"
      }).format(new Date(record.start));
      copy.append(title, detail);
      const button = document.createElement("button");
      button.className = "primary";
      button.type = "button";
      button.dataset.choiceKey = record.key;
      button.textContent = t("open_this_meeting_button", "Open this meeting");
      row.append(copy, button);
      choiceList.append(row);
    });
  }

  async function choose(record) {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      await send("kosaji.openChoice", { key: record.key, expectedMeetingUrl: record.meetingUrl });
      window.close();
    } catch (caught) {
      showError(caught.message);
      if (caught.code === "CHOICE_NOT_FOUND" || caught.code === "AUTH_REQUIRED") render(null);
      setBusy(false);
    }
  }

  async function skip() {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      await send("kosaji.skipPendingChoice", { expectedKeys: records.map(record => record.key) });
      render(null);
    } catch (caught) {
      showError(caught.message);
      // Reload only this group. The new list needs a separate user decision.
      if (caught.code === "CHOICE_CHANGED") await load();
    } finally {
      setBusy(false);
    }
  }

  function setBusy(value) {
    busy = value;
    if (value) {
      error.hidden = true;
      error.textContent = "";
    }
    document.querySelectorAll("button").forEach((button) => {
      button.disabled = value;
    });
  }

  function showError(message) {
    loading.hidden = true;
    error.textContent = message;
    error.hidden = false;
  }
})();
