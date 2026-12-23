/* Personal prototype only: this file is never wired into the release manifest. */
"use strict";
importScripts("shared.js");
const draftJobs = new Map();
function allowedSender(sender, settingsOnly = false) {
  if (sender.id !== chrome.runtime.id) return false;
  if (settingsOnly) return sender.url === chrome.runtime.getURL("src/ai-reply/options.html");
  try {
    const url = new URL(sender.url);
    return sender.frameId === 0 && url.origin === "https://mail.google.com" && url.pathname.startsWith("/mail/");
  } catch { return false; }
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.channel !== "kosaji-reply-draft") return false;
  const status = message.request?.type === "status";
  if (!allowedSender(sender, status)) { respond({ ok: false, error: "invalid_request" }); return false; }
  const key = `${sender.tab?.id ?? "options"}:${message.request?.id}`;
  if (message.cancel) {
    draftJobs.get(key)?.finish({ ok: false, error: "cancelled" });
    respond({ ok: true }); return false;
  }
  let request;
  try { request = KosajiReplyDraft.validate(message.request); }
  catch { respond({ ok: false, error: "invalid_request" }); return false; }
  if (draftJobs.has(key) || draftJobs.size >= 2) { respond({ ok: false, error: "busy" }); return false; }
  let port, timer, finished = false;
  function finish(result) {
    if (finished) return;
    finished = true; clearTimeout(timer); draftJobs.delete(key);
    try { port?.disconnect(); } catch { /* Already disconnected. */ }
    respond(result);
  }
  // Reserve before the asynchronous settings read so cancellation also covers
  // the interval before the native process has started.
  draftJobs.set(key, { finish, tabId: sender.tab?.id });
  chrome.storage.local.get(KosajiReplyDraft.KEY, values => {
    if (finished) return;
    if (chrome.runtime.lastError) { finish({ ok: false, error: "settings_unavailable" }); return; }
    const config = KosajiReplyDraft.settings(values[KosajiReplyDraft.KEY]);
    if (!status && (!config.enabled || request.provider !== config.provider || request.model !== config.models[config.provider] || (request.effort || "") !== config.efforts[config.provider] || request.instructions !== config.instructions)) {
      finish({ ok: false, error: "settings_changed" }); return;
    }
    try {
      port = chrome.runtime.connectNative(KosajiReplyDraft.HOST);
      timer = setTimeout(() => finish({ ok: false, error: "timeout" }), 190000);
      port.onMessage.addListener(result => {
        if (result?.id !== request.id) return;
        if (!result.ok) { finish({ ok: false, error: ["cli_missing", "cli_failed", "model_unavailable", "not_authenticated", "invalid_output", "timeout", "too_large", "busy"].includes(result.error) ? result.error : "cli_failed" }); return; }
        if (status) { finish({ ok: true, providers: result.providers }); return; }
        if (typeof result.body !== "string" || !result.body.trim() || result.body.length > 40000) { finish({ ok: false, error: "invalid_output" }); return; }
        finish({ ok: true, body: result.body });
      });
      port.onDisconnect.addListener(() => {
        // Consume Chrome's error without forwarding local paths or CLI output.
        const error = chrome.runtime.lastError;
        finish({ ok: false, error: error ? "host_unavailable" : "cli_failed" });
      });
      port.postMessage(request);
    } catch { finish({ ok: false, error: "host_unavailable" }); }
  });
  return true;
});
chrome.tabs.onRemoved.addListener(tabId => {
  for (const job of draftJobs.values()) if (job.tabId === tabId) job.finish({ ok: false, error: "cancelled" });
});
// Temporary migration endpoint. It can only transfer AI preferences to the
// explicitly allowlisted local Kosaji settings page, never mail or CLI output.
chrome.runtime.onMessageExternal?.addListener((message, sender, respond) => {
  const targets = chrome.runtime.getManifest().externally_connectable?.ids || [];
  let url; try { url = new URL(sender.url); } catch { return false; }
  if (!targets.includes(sender.id) || url.protocol !== "chrome-extension:" || url.hostname !== sender.id || url.pathname !== "/src/options.html" || url.search || message?.channel !== "kosaji-reply-draft-migration" || !["read", "complete"].includes(message.action)) return false;
  chrome.storage.local.get([KosajiReplyDraft.KEY, "kosajiReplyDraftMigrationTarget"], values => {
    if (chrome.runtime.lastError) { respond({ ok: false }); return; }
    if (values.kosajiReplyDraftMigrationTarget === sender.id) { respond({ ok: true, alreadyMigrated: true }); return; }
    const config = KosajiReplyDraft.settings(values[KosajiReplyDraft.KEY]);
    if (message.action === "read") { respond({ ok: true, settings: config }); return; }
    if (JSON.stringify(config) !== message.snapshot) { respond({ ok: false }); return; }
    chrome.storage.local.set({ [KosajiReplyDraft.KEY]: { ...values[KosajiReplyDraft.KEY], enabled: false }, kosajiReplyDraftMigrationTarget: sender.id }, () => respond({ ok: !chrome.runtime.lastError }));
  });
  return true;
});
