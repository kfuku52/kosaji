(function initCommentAiBackground() {
  "use strict";

  const api = globalThis.KosajiGithubCommentAiProtocol;
  const jobs = new Map();

  chrome.permissions?.onRemoved?.addListener(removed => {
    if (!removed.permissions?.includes("nativeMessaging")) return;
    for (const job of jobs.values()) job.cancel();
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
    let timer;
    let owned = false;

    function close() {
      if (!live) return;
      live = false;
      clearTimeout(timer);
      if (owned) jobs.delete(tab);
      native?.disconnect();
    }

    function finish(result) {
      if (!live) return;
      close();
      try { port.postMessage(result); }
      catch { /* The tab can disconnect before Chrome delivers onDisconnect. */ }
      finally { port.disconnect(); }
    }

    const fail = error => finish({ ok: false, error });
    port.onDisconnect.addListener(close);
    port.onMessage.addListener(async request => {
      if (started) return;
      started = true;
      try {
        const error = api.validateFields(request);
        if (error) { fail(error); return; }
        if ((context === "options") !== (request.type === "status") ||
            (context === "issue_form" && request.type === "draft") ||
            (context !== "issue_form" && request.type === "title") ||
            Object.hasOwn(request, "model")) { fail("invalid_request"); return; }
        let nativeRequest = request;
        if (context !== "options") {
          if (jobs.has(tab) || jobs.size >= 2) { fail("busy"); return; }
          jobs.set(tab, { provider: request.provider, cancel: () => fail("connect_required") });
          owned = true;
          const modelKey = api.MODEL_KEYS[request.provider];
          const stored = await chrome.storage.local.get([api.KEY, modelKey]);
          if (!live) return;
          if (stored[api.KEY] !== request.provider) { fail("connect_required"); return; }
          const model = stored[modelKey] ?? "";
          if (!api.validModel(model)) { fail("invalid_model"); return; }
          if (model) nativeRequest = { ...request, model };
        }
        const frameError = api.validateFrame(nativeRequest);
        if (frameError) { fail(frameError); return; }
        if (!(await chrome.permissions.contains(api.PERMISSION))) { fail("connect_required"); return; }
        if (!live) return;
        if (typeof chrome.runtime.connectNative !== "function") { fail("native_api_unavailable"); return; }
        native = chrome.runtime.connectNative(api.HOST);
        native.onDisconnect.addListener(() => fail(nativeError(chrome.runtime.lastError?.message)));
        native.onMessage.addListener(result => {
          if (result?.version !== 1) { fail("invalid_output"); return; }
          if (result.ok === false && typeof result.error === "string") {
            // Older helpers reject title requests or the model field before running the CLI.
            const outdated = result.error === "invalid_request" && (request.type === "title" || nativeRequest.model);
            fail(outdated ? "helper_update_required" : result.error);
            return;
          }
          if (result.ok !== true || request.type !== "status" && !api.validOutput(request.type, result.body)) {
            fail("invalid_output"); return;
          }
          finish(request.type === "status" ? { ok: true } : { ok: true, body: result.body });
        });
        timer = setTimeout(() => fail("timeout"), request.type === "status" ? 8000 : 190000);
        native.postMessage(nativeRequest);
      } catch {
        fail("host_unavailable");
      }
    });
  });
})();
