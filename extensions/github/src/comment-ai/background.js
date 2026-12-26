(function initCommentAiBackground() {
  "use strict";

  const api = globalThis.KosajiGithubCommentAiProtocol;
  const jobs = new Map();
  const connectionChecks = new Set();

  chrome.permissions?.onRemoved?.addListener(removed => {
    if (!removed.permissions?.includes("nativeMessaging")) return;
    for (const job of jobs.values()) job.cancel();
    for (const cancel of connectionChecks) cancel();
    void chrome.storage.local.remove(api.KEY).catch(() => {});
  });

  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !changes[api.KEY]) return;
    for (const job of jobs.values()) {
      if (job.provider !== changes[api.KEY].newValue) job.cancel();
    }
  });

  function source(port) {
    const sender = port.sender;
    if (sender?.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.url) return "";
    let url;
    try { url = new URL(sender.url); } catch { return ""; }
    if (url.href.split("#")[0] === chrome.runtime.getURL("src/options.html")) return "options";
    if (url.origin !== "https://github.com" || !Number.isInteger(sender.tab?.id)) return "";
    if (api.issuePath(url.pathname)) return "issue";
    return api.issueCreationPath(url.pathname) ? "issue_form" : "";
  }

  function nativeError(message) {
    if (message?.startsWith("Specified native messaging host not found")) return "host_not_found";
    if (message?.startsWith("Access to the specified native messaging host is forbidden")) return "host_forbidden";
    if (message?.startsWith("Failed to start native messaging host")) return "host_start_failed";
    return "host_unavailable";
  }

  chrome.runtime.onConnect?.addListener(port => {
    if (port.name !== api.CHANNEL) return;
    const context = source(port);
    if (!context) { port.disconnect(); return; }

    const tab = port.sender.tab?.id;
    let started = false;
    let live = true;
    let native;
    let timer, deadline;
    let owned = false;

    function close() {
      if (!live) return;
      live = false;
      clearTimeout(timer);
      if (owned) jobs.delete(tab);
      connectionChecks.delete(cancel);
      try { native?.disconnect(); }
      catch { /* The native port may already be gone. */ }
    }

    function finish(result) {
      if (!live) return;
      close();
      try { port.postMessage(result); }
      catch { /* The tab can disconnect before Chrome delivers onDisconnect. */ }
      try { port.disconnect(); }
      catch { /* The originating tab has closed. */ }
    }

    const fail = error => finish({ ok: false, error });
    const cancel = () => fail("connect_required");
    function armTimeout(ms) {
      clearTimeout(timer);
      deadline = Date.now() + ms;
      timer = setTimeout(() => fail("timeout"), ms);
    }
    function expired() {
      // After sleep an overdue read or helper response can beat its timer.
      if (live && Date.now() >= deadline) fail("timeout");
      return !live;
    }
    port.onDisconnect.addListener(close);
    port.onMessage.addListener(async request => {
      if (started || !live) return;
      started = true;
      try {
        const error = api.validateFields(request);
        if (error) { fail(error); return; }
        if ((context === "options") !== (request.type === "status") ||
            (context === "issue_form" && request.type === "draft") ||
            (context !== "issue_form" && request.type === "title") ||
            Object.hasOwn(request, "model")) { fail("invalid_request"); return; }
        let nativeRequest = request;
        armTimeout(request.type === "status" ? 8000 : 15000);
        if (context === "options") {
          connectionChecks.add(cancel);
        } else {
          if (jobs.has(tab) || jobs.size >= 2) { fail("busy"); return; }
          jobs.set(tab, { provider: request.provider, cancel });
          owned = true;
          const modelKey = api.MODEL_KEYS[request.provider];
          const stored = await chrome.storage.local.get([api.KEY, modelKey]);
          if (expired()) return;
          if (stored[api.KEY] !== request.provider) { fail("connect_required"); return; }
          const model = stored[modelKey] ?? "";
          if (!api.validModel(model)) { fail("invalid_model"); return; }
          if (model) nativeRequest = { ...request, model };
        }
        const frameError = api.validateFrame(nativeRequest);
        if (frameError) { fail(frameError); return; }
        const granted = await chrome.permissions.contains(api.PERMISSION);
        if (expired()) return;
        if (granted !== true) { fail("connect_required"); return; }
        if (typeof chrome.runtime.connectNative !== "function") { fail("native_api_unavailable"); return; }
        native = chrome.runtime.connectNative(api.HOST);
        native.onDisconnect.addListener(() => fail(nativeError(chrome.runtime.lastError?.message)));
        native.onMessage.addListener(result => {
          if (expired()) return;
          if (result?.version !== 1) { fail("invalid_output"); return; }
          if (result.ok === false && api.NATIVE_ERRORS.includes(result.error) && !Object.hasOwn(result, "body")) {
            // Older helpers reject title requests or the model field before running the CLI.
            const outdated = result.error === "invalid_request" && (request.type === "title" || nativeRequest.model);
            fail(outdated ? "helper_update_required" : result.error);
            return;
          }
          if (result.ok !== true || Object.hasOwn(result, "error") ||
              (request.type === "status" ? Object.hasOwn(result, "body") : !api.validOutput(request.type, result.body))) {
            fail("invalid_output"); return;
          }
          finish(request.type === "status" ? { ok: true } : { ok: true, body: result.body });
        });
        armTimeout(request.type === "status" ? 8000 : 190000);
        native.postMessage(nativeRequest);
      } catch {
        fail("host_unavailable");
      }
    });
  });
})();
