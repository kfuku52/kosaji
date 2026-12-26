"use strict";
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!["kosaji-calendar", "kosaji-calendar-settings"].includes(message?.channel)) return false;
  let options = false, gmail = false;
  try {
    const url = new URL(sender.url);
    options = sender.id === chrome.runtime.id && url.protocol === "chrome-extension:" && url.hostname === chrome.runtime.id && url.pathname === "/src/options.html" && !url.search;
    gmail = sender.id === chrome.runtime.id && sender.frameId === 0 && url.origin === "https://mail.google.com" && url.pathname.startsWith("/mail/");
  } catch { /* Invalid/foreign callers are rejected below. */ }
  if (message.channel === "kosaji-calendar-settings") {
    if (!gmail || Object.keys(message).length !== 1) { respond({ ok: false, error: "invalid_request" }); return false; }
    chrome.tabs.create({ url: chrome.runtime.getURL("src/options.html#calendar-registration") }, tab => respond({ ok: !chrome.runtime.lastError && Boolean(tab) })); return true;
  }
  let request;
  try {
    request = KosajiCalendar.validate(message.request);
    if (!options && (!gmail || !["status", "run", "preview"].includes(request.action) || !KosajiCalendar.email(request.expectedAccount) || !request.threadId)) throw new Error();
  } catch { respond({ ok: false, error: "invalid_request" }); return false; }
  chrome.permissions.contains({ permissions: ["nativeMessaging"] }, granted => {
    if (chrome.runtime.lastError || !granted) { respond({ ok: false, error: "helper_unavailable" }); return; }
    const send = () => {
      let port, done = false;
      const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), ["run", "preview", "migrate", "connect"].includes(request.action) ? 660000 : 45000);
      function finish(result) { if (done) return; done = true; clearTimeout(timer); try { port?.disconnect(); } catch { /* Already closed. */ } respond(result); }
      try {
        port = chrome.runtime.connectNative(KosajiReplyDraft.HOST);
        port.onMessage.addListener(result => {
          if (result?.id !== request.id) return;
          if (!result.ok) { finish({ ok: false, error: Object.hasOwn(KosajiCalendar.REASONS, result.error) ? result.error : "helper_update_required" }); return; }
          if (result.calendar?.protocol !== 1) { finish({ ok: false, error: "helper_update_required" }); return; }
          try {
            const calendar = KosajiCalendar.response(result.calendar);
            // Older helpers may return an account-wide snapshot for a scoped request.
            if (gmail) {
              if (calendar.settings.account !== request.expectedAccount.toLowerCase()) {
                finish({ ok: false, error: "account_mismatch" });
                return;
              }
              const matches = item => item.threadId === request.threadId;
              calendar.requests = calendar.requests.filter(matches);
              if (calendar.run) {
                calendar.run.results = calendar.run.results.filter(matches);
                calendar.run.totalResults = calendar.run.results.length;
              }
            }
            finish({ ok: true, calendar });
          }
          catch { finish({ ok: false, error: "helper_update_required" }); }
        });
        port.onDisconnect.addListener(() => { const ignored = chrome.runtime.lastError; finish({ ok: false, error: "helper_unavailable" }); });
        port.postMessage(request);
      } catch { finish({ ok: false, error: "helper_unavailable" }); }
    };
    if (request.action !== "save") { send(); return; }
    // Only selected CLI/model/effort go to the service; never reply instructions.
    chrome.storage.local.get(KosajiReplyDraft.KEY, values => {
      if (chrome.runtime.lastError) { respond({ ok: false, error: "storage_failed" }); return; }
      const ai = KosajiReplyDraft.settings(values[KosajiReplyDraft.KEY]);
      request = { ...request, ai: { provider: ai.provider, model: ai.models[ai.provider], effort: ai.efforts[ai.provider] } }; send();
    });
  });
  return true;
});
