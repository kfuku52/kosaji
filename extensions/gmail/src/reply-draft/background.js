"use strict";
importScripts("shared.js", "attachments.js", "../calendar-registration/shared.js", "../calendar-registration/background.js",
  "../github-reactions/shared.js", "../github-reactions/background.js");
const draftJobs = new Map();
let settingsWrites = Promise.resolve();
function validReplyBody(text) {
  // Match lone surrogates without rejecting emoji or other complete code points.
  return typeof text === "string" && text.length <= 40000 &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\uD800-\uDFFF]/u.test(text) &&
    /[^\s\p{Default_Ignorable_Code_Point}]/u.test(text);
}
function allowedSender(sender, settingsOnly = false) {
  if (sender.id !== chrome.runtime.id) return false;
  if (settingsOnly) {
    try { const url = new URL(sender.url); return url.protocol === "chrome-extension:" && url.hostname === chrome.runtime.id && url.pathname === "/src/options.html" && !url.search; }
    catch { return false; }
  }
  try {
    const url = new URL(sender.url);
    return sender.frameId === 0 && url.origin === "https://mail.google.com" && url.pathname.startsWith("/mail/");
  } catch { return false; }
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.channel === "kosaji-reply-draft-open-settings") {
    if (!allowedSender(sender) || Object.keys(message).length !== 1) { respond({ ok: false, error: "invalid_request" }); return false; }
    // Navigation from Gmail to a private extension resource is blocked by
    // Chrome. Open only this fixed settings URL from the extension itself.
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL("src/options.html#reply-draft") }, tab => {
        respond(chrome.runtime.lastError || !tab ? { ok: false, error: "settings_unavailable" } : { ok: true });
      });
    } catch { respond({ ok: false, error: "settings_unavailable" }); return false; }
    return true;
  }
  if (message?.channel === "kosaji-reply-draft-settings") {
    if (!allowedSender(sender, true)) { respond({ ok: false, error: "invalid_request" }); return false; }
    let next, expected;
    try { next = KosajiReplyDraft.validateSettings(message.next); expected = KosajiReplyDraft.validateSettings(message.expected); }
    catch { respond({ ok: false, error: "invalid_settings" }); return false; }
    // All settings pages and imports share this queue and compare their saved
    // baseline after the preceding write, even before onChanged is delivered.
    settingsWrites = settingsWrites.then(async () => {
      let result;
      try {
        const values = await chrome.storage.local.get(KosajiReplyDraft.KEY);
        if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("settings_unavailable");
        if (JSON.stringify(KosajiReplyDraft.settings(values[KosajiReplyDraft.KEY])) !== JSON.stringify(expected)) {
          result = { ok: false, error: "settings_conflict" };
        } else {
          await chrome.storage.local.set({ [KosajiReplyDraft.KEY]: next });
          result = { ok: true };
        }
      } catch { result = { ok: false, error: "settings_unavailable" }; }
      try { respond(result); } catch { /* A closed page must not interrupt the queue. */ }
    });
    return true;
  }
  if (message?.channel !== "kosaji-reply-draft") return false;
  const status = message.request?.type === "status";
  const polish = message.request?.type === "polish";
  const models = message.request?.type === "models", gmailStatus = message.request?.type === "gmail_status", zoomMetadata = ["zoom_status", "zoom_connect", "zoom_disconnect"].includes(message.request?.type), metadata = status || models || gmailStatus || zoomMetadata;
  if (!allowedSender(sender, metadata)) { respond({ ok: false, error: "invalid_request" }); return false; }
  const key = `${sender.tab?.id ?? "options"}:${message.request?.id}`;
  if (message.cancel) {
    draftJobs.get(key)?.finish({ ok: false, error: "cancelled" });
    respond({ ok: true }); return false;
  }
  let request, nativeRequest;
  try {
    request = message.request;
    nativeRequest = metadata ? KosajiReplyDraft.validate(request) : KosajiReplyDraft.nativeRequest(request);
  }
  catch (error) { respond({ ok: false, error: ["too_large", "instructions_too_large"].includes(error.message) ? error.message : "invalid_request" }); return false; }
  if (draftJobs.has(key) || draftJobs.size >= 2) { respond({ ok: false, error: "busy" }); return false; }
  let port, timer, finished = false;
  const attachmentStream = globalThis.KosajiReplyAttachments?.receiver(nativeRequest.attachmentSelection);
  function finish(result) {
    if (finished) return;
    finished = true; clearTimeout(timer); draftJobs.delete(key);
    try { port?.disconnect(); } catch { /* Already disconnected. */ }
    try { respond(result); } catch { /* The originating tab may have closed. */ }
  }
  // Reserve before the asynchronous settings read so cancellation also covers
  // the interval before the native process has started.
  draftJobs.set(key, { finish, tabId: sender.tab?.id });
  timer = setTimeout(() => finish({ ok: false, error: "timeout" }), 15000);
  try { chrome.storage.local.get(KosajiReplyDraft.KEY, checkSettings); }
  catch { finish({ ok: false, error: "settings_unavailable" }); }
  function checkSettings(values) {
    const error = chrome.runtime.lastError;
    if (finished) return;
    if (error || !values || typeof values !== "object" || Array.isArray(values)) { finish({ ok: false, error: "settings_unavailable" }); return; }
    let config;
    try { config = KosajiReplyDraft.settings(values[KosajiReplyDraft.KEY]); }
    catch { finish({ ok: false, error: "settings_unavailable" }); return; }
    if (!metadata && (!config.enabled || request.provider !== config.provider || request.model !== config.models[config.provider] || (request.effort || "") !== config.efforts[config.provider] || request.instructions !== config.instructions)) {
      finish({ ok: false, error: "settings_changed" }); return;
    }
    try { chrome.permissions.contains({ permissions: ["nativeMessaging"] }, checkPermission); }
    catch { finish({ ok: false, error: "permission_check_failed" }); }
  }
  function checkPermission(granted) {
    const error = chrome.runtime.lastError;
    if (finished) return;
    if (error || typeof granted !== "boolean") { finish({ ok: false, error: "permission_check_failed" }); return; }
    if (!granted) { finish({ ok: false, error: "native_permission_missing" }); return; }
    if (typeof chrome.runtime.connectNative !== "function") { finish({ ok: false, error: "native_api_unavailable" }); return; }
    clearTimeout(timer);
    try {
      port = chrome.runtime.connectNative(KosajiReplyDraft.HOST);
      const draftTimeout = (nativeRequest.attachmentSearch || nativeRequest.zoomCreate ? 550000 : 190000) + (nativeRequest.recipientGuidance ? 180000 : 0);
      timer = setTimeout(() => finish({ ok: false, error: "timeout" }), request.type === "zoom_connect" ? 220000 : models || gmailStatus || zoomMetadata ? 40000 : draftTimeout);
      port.onMessage.addListener(result => {
        if (polish && result?.id === "invalid" && result.ok === false && result.error === "invalid_request") { finish({ ok: false, error: "helper_update_required" }); return; }
        if (result?.id !== request.id) return;
        if (typeof result.ok !== "boolean") { finish({ ok: false, error: "invalid_output" }); return; }
        if (!result.ok) { finish({ ok: false, error: [...KosajiReplyDraft.ZOOM_ERRORS, "cli_missing", "cli_failed", "model_unavailable", "not_authenticated", "invalid_output", "timeout", "too_large", "busy", "gmail_cli_missing", "gmail_auth_required", "gmail_access_denied", "gmail_unavailable", "gmail_account_unknown", "gmail_account_mismatch", "attachment_not_found", "attachment_missing", "attachment_changed", "attachment_too_large"].includes(result.error) ? result.error : "cli_failed" }); return; }
        if (status) { finish({ ok: true, providers: result.providers }); return; }
        if (zoomMetadata) {
          const value = result.zoom;
          if (typeof value?.connected !== "boolean" || value.connected && (typeof value.email !== "string" || value.email.length > 500 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email))) { finish({ ok: false, error: "invalid_output" }); return; }
          finish({ ok: true, zoom: { connected: value.connected, ...(value.connected ? { email: value.email } : {}) } }); return;
        }
        if (gmailStatus) {
          const email = result.gmail?.email;
          if (typeof email !== "string" || email.length > 500 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { finish({ ok: false, error: "invalid_output" }); return; }
          finish({ ok: true, gmail: { email } }); return;
        }
        if (models) {
          try { finish({ ok: true, models: KosajiReplyDraft.modelCatalog(result.models) }); }
          catch { finish({ ok: false, error: "invalid_output" }); }
          return;
        }
        if (polish) {
          if (result.polishProtocol !== 1) { finish({ ok: false, error: "helper_update_required" }); return; }
          if (!validReplyBody(result.body)) {
            finish({ ok: false, error: "invalid_output" }); return;
          }
          finish({ ok: true, body: result.body, polishProtocol: 1 }); return;
        }
        if (nativeRequest.attachmentSearch && result.attachmentProtocol !== 1) { finish({ ok: false, error: "helper_update_required" }); return; }
        if (nativeRequest.zoomCreate && result.zoomProtocol !== 1) { finish({ ok: false, error: "helper_update_required" }); return; }
        if (result.zoomMissing) {
          const fields = result.zoomMissing;
          if (!nativeRequest.zoomCreate || !Array.isArray(fields) || !fields.length || fields.length > 5 || fields.some(field => !["topic", "date", "time", "duration", "timezone"].includes(field))) { finish({ ok: false, error: "invalid_output" }); return; }
          finish({ ok: true, zoomMissing: fields, zoomProtocol: 1, ...(nativeRequest.attachmentSearch ? { attachmentProtocol: 1 } : {}) }); return;
        }
        if (result.part === "attachment") {
          if (!nativeRequest.attachmentSearch || !attachmentStream) { finish({ ok: false, error: "invalid_output" }); return; }
          try { attachmentStream.accept(result); } catch { finish({ ok: false, error: "invalid_output" }); }
          return;
        }
        if (result.candidates) {
          if (!nativeRequest.attachmentSearch) { finish({ ok: false, error: "invalid_output" }); return; }
          try { finish({ ok: true, candidates: KosajiReplyAttachments.catalog(result.candidates), truncated: Boolean(result.truncated), attachmentProtocol: 1 }); }
          catch { finish({ ok: false, error: "invalid_output" }); }
          return;
        }
        if (nativeRequest.signatureProtocol && result.signatureProtocol !== 1 || nativeRequest.recipientGuidance && !result.recipientPlan) { finish({ ok: false, error: "helper_update_required" }); return; }
        if (!validReplyBody(result.body)) { finish({ ok: false, error: "invalid_output" }); return; }
        try {
          const meeting = result.zoomMeeting ? KosajiReplyDraft.zoomMeeting(result.zoomMeeting) : undefined;
          const recipientPlan = nativeRequest.recipientGuidance ? KosajiReplyDraft.recipientPlan(result.recipientPlan, nativeRequest.recipientGuidance) : undefined;
          if (meeting && (!nativeRequest.zoomCreate || !result.body.includes(meeting.join_url) || meeting.passcode && !result.body.includes(meeting.passcode))) throw new Error("invalid_output");
          finish({ ok: true, body: result.body, ...(recipientPlan ? { recipientPlan } : {}), ...(nativeRequest.zoomCreate ? { zoomProtocol: 1, ...(meeting ? { zoomMeeting: meeting } : {}) } : {}), ...(nativeRequest.attachmentSearch ? { attachmentProtocol: 1, attachments: attachmentStream.finish(result.attachments) } : {}) });
        }
        catch { finish({ ok: false, error: "invalid_output" }); }
      });
      port.onDisconnect.addListener(() => {
        // Consume Chrome's error without forwarding local paths or CLI output.
        const error = chrome.runtime.lastError;
        const detail = error?.message || "";
        const code = /native messaging host not found/i.test(detail) ? "host_not_found"
          : /access.*native messaging host.*forbidden/i.test(detail) ? "host_forbidden"
            : /failed to start native messaging host/i.test(detail) ? "host_start_failed"
              : /native host has exited/i.test(detail) ? "host_exited"
                : /error when communicating with the native messaging host/i.test(detail) ? "host_io_error"
                  : error ? "host_unavailable" : "cli_failed";
        finish({ ok: false, error: code });
      });
      port.postMessage(nativeRequest);
    } catch { finish({ ok: false, error: "host_unavailable" }); }
  }
  return true;
});
chrome.tabs.onRemoved.addListener(tabId => {
  for (const job of draftJobs.values()) if (job.tabId === tabId) job.finish({ ok: false, error: "cancelled" });
});
