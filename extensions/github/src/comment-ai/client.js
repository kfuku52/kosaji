(function initCommentAiClient() {
  "use strict";

  const api = globalThis.KosajiGithubCommentAiProtocol;
  const loginCommands = new Map([
    ["codex", "codex login"],
    ["claude", "claude auth login"],
    ["copilot", "copilot login"]
  ]);
  const errors = new Set([...api.NATIVE_ERRORS, "helper_update_required", "busy", "host_not_found",
    "native_api_unavailable", "host_forbidden", "host_start_failed", "host_unavailable", "connect_required",
    "history_unavailable", "editor_changed", "copy_failed", "permission_denied"]);

  function t(key, substitutions) {
    try { return chrome.i18n.getMessage(`comment_ai_${key}`, substitutions); }
    catch { return ""; }
  }

  function errorText(code, { provider, type } = {}) {
    const login = loginCommands.get(provider);
    if (login && code === "not_authenticated") return t("not_authenticated_with_command", login);
    if (login && code === "cli_failed") return t("cli_failed_with_command", [provider, login]);
    if (code === "helper_update_required" && type === "title") return t("title_helper_update_required");
    if (code === "too_large" && ["draft", "polish", "title"].includes(type)) return t(`too_large_${type}`);
    return t(errors.has(code) ? code : "host_unavailable");
  }

  // The user-facing permission prompt has no deadline. A missing response
  // from a passive Chrome operation must not lock the settings or Issue controls.
  async function bounded(start) {
    const deadline = Date.now() + 5000;
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 5000);
      });
      const result = await Promise.race([start(), timeout]);
      if (Date.now() >= deadline) throw new Error("timeout");
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  async function readSettings(keys) {
    const values = await bounded(() => chrome.storage.local.get(keys));
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("unavailable");
    return values;
  }

  function request(value) {
    let port;
    let resolveResult;
    const result = new Promise(resolve => { resolveResult = resolve; });
    // Cover both worker phases plus delivery, even if the worker disappears
    // before either its result or a disconnect event reaches this page.
    const timeoutMs = value.type === "status" ? 20_000 : 210_000;
    const deadline = Date.now() + timeoutMs;
    const expire = () => finish({ ok: false, error: "timeout" });
    const timer = setTimeout(expire, timeoutMs);

    function finish(response) {
      clearTimeout(timer);
      const connection = port;
      port = null;
      resolveResult(response);
      try { connection?.disconnect(); }
      catch { /* The extension context can disappear while a request is open. */ }
    }

    try {
      port = chrome.runtime.connect({ name: api.CHANNEL });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        finish({ ok: false, error: "host_unavailable" });
      });
      port.onMessage.addListener(response => {
        if (Date.now() >= deadline) expire();
        else finish(response);
      });
      port.postMessage({ version: 1, ...value });
    } catch {
      finish({ ok: false, error: "host_unavailable" });
    }
    return { result, cancel: () => finish({ ok: false, error: "cancelled" }) };
  }

  globalThis.KosajiGithubCommentAiClient = { t, errorText, request, bounded, readSettings };
})();
