(function () {
  "use strict";
  const api = KosajiGitHub;
  let writes = Promise.resolve();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  async function prerequisite(read) {
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), 15000);
    });
    try { return await Promise.race([read, limit]); }
    finally { clearTimeout(timer); }
  }
  async function current() {
    const values = await prerequisite(chrome.storage.local.get(api.KEY));
    return api.settings(values[api.KEY]);
  }
  async function requirePermission() {
    const allowed = await prerequisite(chrome.permissions.contains({ permissions: ["nativeMessaging"] }));
    if (allowed !== true) throw new Error("permission");
  }

  async function native(params) {
    const request = api.validate({ ...params, type: "github_reactions", version: 1, id: crypto.randomUUID() });
    await requirePermission();
    // A settings tab may have disabled reactions or changed accounts while
    // Chrome was checking permission. Never post under an obsolete binding.
    if (request.account && !same(request.account, (await current()).account)) throw new Error("mismatch");
    return new Promise((resolve, reject) => {
      let port, done = false;
      const timer = setTimeout(() => finish("timeout"), 45000);
      function finish(error, value) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { port?.disconnect(); } catch { /* Already closed. */ }
        if (error) reject(new Error(error));
        else resolve(value);
      }
      try {
        port = chrome.runtime.connectNative(KosajiReplyDraft.HOST);
        port.onDisconnect.addListener(() => { void chrome.runtime.lastError; finish("helper"); });
        port.onMessage.addListener(result => {
          if (result?.id !== request.id) return finish("update");
          if (result.ok === false) return finish(result.error || "unavailable");
          if (result.ok !== true || Object.hasOwn(result, "error")) return finish("update");
          try {
            const value = api.response(request.action, result.github);
            if (request.content && value.mine.includes(request.content) !== (request.action === "add")) {
              return finish("unavailable");
            }
            finish(null, value);
          } catch { finish("update"); }
        });
        port.postMessage(request);
      } catch { finish("helper"); }
    });
  }

  async function save({ expected, next }) {
    if (!expected || !next) throw new Error("invalid_request");
    const saved = await current();
    if (!same(saved, api.settings(expected))) throw new Error("conflict");
    const settings = api.settings(next);
    if (settings.enabled) {
      if (saved.enabled && !same(settings.account, saved.account)) throw new Error("mismatch");
      if (!same(settings.account, (await native({ action: "status" })).account)) throw new Error("mismatch");
      await requirePermission();
      if (!same(saved, await current())) throw new Error("conflict");
    }
    try { await chrome.storage.local.set({ [api.KEY]: settings }); }
    catch { throw new Error("storage"); }
    return { settings };
  }

  async function handle(message, sender) {
    const url = new URL(sender.url);
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0) throw new Error("invalid_request");
    if (url.protocol === "chrome-extension:" && url.hostname === chrome.runtime.id && url.pathname === "/src/options.html" && !url.search) {
      if (message.action === "status") return native({ action: "status" });
      if (message.action === "save") {
        const result = writes.then(() => save(message));
        writes = result.catch(() => {});
        return result;
      }
    }
    if (url.origin !== "https://mail.google.com" || !url.pathname.startsWith("/mail/") ||
        !["list", "add", "remove"].includes(message.action)) throw new Error("invalid_request");
    const settings = await current();
    if (!settings.enabled || message.accountId !== settings.account.id) throw new Error("mismatch");
    const { action, target, content } = message;
    return native({ action, target, account: settings.account, ...(action === "list" ? {} : { content }) });
  }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.channel !== api.CHANNEL) return false;
    handle(message, sender).then(value => respond({ ok: true, ...value }), error =>
      respond({ ok: false, error: Object.hasOwn(api.ERRORS, error?.message) ? error.message : "unavailable" }));
    return true;
  });
})();
