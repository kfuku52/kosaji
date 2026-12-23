(function initCommentAiClient() {
  "use strict";

  const api = globalThis.KosajiGithubCommentAiProtocol;
  const loginCommands = new Map([
    ["codex", "codex login"],
    ["claude", "claude auth login"],
    ["copilot", "copilot login"]
  ]);
  const errors = new Set(["invalid_request", "invalid_model", "helper_update_required", "invalid_output", "markdown_changed", "too_large", "cli_missing",
    "cli_failed", "not_authenticated", "model_unavailable", "timeout", "cancelled", "busy", "host_not_found",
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

  function request(value) {
    let port;
    let resolveResult;
    const result = new Promise(resolve => { resolveResult = resolve; });

    function finish(response) {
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
      port.onMessage.addListener(finish);
      port.postMessage({ version: 1, ...value });
    } catch {
      finish({ ok: false, error: "host_unavailable" });
    }
    return { result, cancel: () => finish({ ok: false, error: "cancelled" }) };
  }

  globalThis.KosajiGithubCommentAiClient = { t, errorText, request };
})();
