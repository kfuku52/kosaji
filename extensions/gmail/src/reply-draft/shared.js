(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KosajiReplyDraft = api;
})(globalThis, function () {
  "use strict";
  const HOST = "com.kosaji.reply_draft";
  const KEY = "kosajiReplyDraftPrototype";
  const MAX_NATIVE_BYTES = 256 * 1024;
  const MAX_MESSAGES = 100;
  const MAX_MESSAGE_CHARS = 20000;
  const MAX_HISTORY_CHARS = 60000;
  const ZOOM_ERRORS = Object.freeze(["zoom_auth_required", "zoom_access_denied", "zoom_api_rejected", "zoom_unavailable", "zoom_invalid_plan", "zoom_creation_uncertain", "zoom_meeting_changed", "zoom_storage_failed", "zoom_busy"]);
  function zoomIntent(text) { return /zoom/iu.test(text) && /作|発行|設定|用意|予約|リンク|URL|create|schedule|generate|set\s*up|link/iu.test(text); }
  function zoomClientId(value) {
    if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{8,200}$/.test(value)) throw new Error("invalid_request");
    return value;
  }
  function zoomPlan(value) {
    if (!value || ![2, 3].includes(value.type) || typeof value.topic !== "string" || !value.topic.trim() || value.topic.length > 200 || /[\x00-\x1f\x7f]/.test(value.topic)) throw new Error("zoom_invalid_plan");
    const result = { topic: value.topic.trim(), type: value.type };
    if (value.type === 2) {
      if (typeof value.start_time !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(value.start_time) || !Number.isFinite(Date.parse(value.start_time)) || !Number.isInteger(value.duration) || value.duration < 1 || value.duration > 1440 || typeof value.timezone !== "string" || value.timezone.length > 100) throw new Error("zoom_invalid_plan");
      const date = value.start_time.slice(0, 10), [year, month, day] = date.split("-").map(Number);
      if (new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) !== date) throw new Error("zoom_invalid_plan");
      try { new Intl.DateTimeFormat("en", { timeZone: value.timezone }); } catch { throw new Error("zoom_invalid_plan"); }
      Object.assign(result, { start_time: new Date(value.start_time).toISOString(), duration: value.duration, timezone: value.timezone });
    }
    return result;
  }
  // Meeting IDs and other URLs can contain the same digits. Count only a
  // separate line or a labeled, case-sensitive participant passcode.
  function hasZoomPasscode(body, passcode) {
    for (const line of body.split(/[\r\n]/)) {
      if (line.trim() === passcode) return true;
      const codes = line.matchAll(/(?:^|[\s（(、,])(?:passcode|password|パスコード|パスワード)(?:\s*[:：]\s*|\s+is\s+|は\s*|\s+)(\S+)/giu);
      for (const [, token] of codes) {
        if (token.startsWith(passcode) && /^[。．、，.,）)」]*$/u.test(token.slice(passcode.length))) return true;
      }
    }
    return false;
  }
  function zoomDraftAdditions(body, meeting) {
    let extra = body.includes(meeting.join_url) ? "" : "\n\nZoom: " + meeting.join_url;
    if (meeting.passcode && !hasZoomPasscode(body, meeting.passcode)) extra += "\nパスコード: " + meeting.passcode;
    return extra;
  }
  function zoomMeeting(value) {
    if (!value || (typeof value.id !== "string" && !Number.isSafeInteger(value.id)) || !/^\d{9,11}$/.test(String(value.id)) ||
        typeof value.join_url !== "string" || value.join_url.length > 2000 || /[\s\x00-\x1f\x7f\\#]/.test(value.join_url) ||
        !/^https:\/\/[^/?@]+\/j\/\d{9,11}(?:\?|$)/i.test(value.join_url)) throw new Error("invalid_output");
    let url; try { url = new URL(value.join_url); } catch { throw new Error("invalid_output"); }
    if (url.protocol !== "https:" || !/^(?:[a-z0-9-]+\.)*zoom\.us$/.test(url.hostname) || url.port || url.username || url.password || url.hash || url.pathname !== `/j/${value.id}`) throw new Error("invalid_output");
    const passwords = url.searchParams.getAll("pwd");
    if (passwords.length > 1 || passwords.some(password => !password.trim() || /[\x00-\x1f\x7f\ufffd]/.test(password)) ||
        [...url.searchParams.keys()].some(key => key !== "pwd" && /^(?:pwd|zak|access_token|refresh_token|start_url|host_key)$/i.test(key))) throw new Error("invalid_output");
    const result = { ...zoomPlan(value), id: String(value.id), join_url: url.href };
    if (!passwords.length) {
      const passcode = value.passcode ?? value.password;
      if (typeof passcode !== "string" || !/^[a-zA-Z0-9!@#$%^&*()_+\-=.?]{1,10}$/.test(passcode)) throw new Error("invalid_output");
      result.passcode = passcode;
    }
    return result;
  }
  const PROVIDERS = Object.freeze({ codex: "Codex", claude: "Claude Code", copilot: "GitHub Copilot" });
  // Curated CLI choices, checked against official docs on 2026-10-14.
  // This is a list of choices, not an account-entitlement check. Keep legacy
  // saved model IDs intact even when they are outside the current list.
  const LEVELS = Object.freeze(["low", "medium", "high", "xhigh", "max"]);
  const EFFORT_LABELS = Object.freeze({ low: "低（low）", medium: "中（medium）", high: "高（high）", xhigh: "非常に高（xhigh）", max: "最大（max）" });
  const model = (id, label, efforts = LEVELS) => Object.freeze({ id, label, efforts: Object.freeze([...efforts]) });
  const MODELS = Object.freeze({
    codex: Object.freeze([
      model("gpt-6.1-sol", "GPT-6.1 Sol"), model("gpt-6-astra", "GPT-6 Astra"), model("gpt-6-sol", "GPT-6 Sol"), model("gpt-6-luna", "GPT-6 Luna"),
      model("gpt-5.6-sol", "GPT-5.6 Sol"), model("gpt-5.6-terra", "GPT-5.6 Terra"), model("gpt-5.6-luna", "GPT-5.6 Luna")
    ]),
    claude: Object.freeze([
      model("sonnet", "Sonnet（最新）"), model("opus", "Opus（最新）"), model("haiku", "Haiku（最新）"), model("fable", "Fable（最新）"),
      model("claude-sonnet-5-5", "Claude Sonnet 5.5"), model("claude-opus-5-5", "Claude Opus 5.5"), model("claude-haiku-5-5", "Claude Haiku 5.5"),
      model("claude-fable-5-1", "Claude Fable 5.1"), model("claude-sonnet-4-6", "Claude Sonnet 4.6", ["low", "medium", "high", "max"]),
      model("claude-opus-4-6", "Claude Opus 4.6", ["low", "medium", "high", "max"]), model("claude-haiku-4-5", "Claude Haiku 4.5", [])
    ]),
    copilot: Object.freeze([
      model("auto", "Auto（自動選択）", []),
      model("gpt-6.1-sol", "GPT-6.1 Sol"), model("gpt-6-astra", "GPT-6 Astra"), model("gpt-6-sol", "GPT-6 Sol"), model("gpt-6-luna", "GPT-6 Luna"),
      model("gpt-5.6-sol", "GPT-5.6 Sol"), model("gpt-5.6-terra", "GPT-5.6 Terra"), model("gpt-5.6-luna", "GPT-5.6 Luna"),
      model("claude-sonnet-5.5", "Claude Sonnet 5.5"), model("claude-opus-5.5", "Claude Opus 5.5"), model("claude-haiku-5.5", "Claude Haiku 5.5"),
      model("claude-fable-5.1", "Claude Fable 5.1"), model("claude-sonnet-4.6", "Claude Sonnet 4.6", ["low", "medium", "high", "max"]),
      model("claude-haiku-4.5", "Claude Haiku 4.5", []), model("gpt-5.3-codex", "GPT-5.3 Codex", ["low", "medium", "high", "xhigh"])
    ])
  });
  // Official plan eligibility, checked 2026-10-18. Account policy and the CLI
  // catalog can further restrict these models; never infer access from this map.
  const COPILOT_PLANS = Object.freeze(Object.fromEntries([
    ...["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-5.6-sol", "claude-opus-5.5", "claude-fable-5.1"].map(id => [id, "Pro+ / Max / Business / Enterprise"]),
    ...["gpt-6-luna", "gpt-5.6-terra", "gpt-5.6-luna", "claude-sonnet-5.5", "claude-haiku-5.5", "claude-haiku-4.5", "gpt-5.3-codex"].map(id => [id, "Pro / Pro+ / Max / Business / Enterprise"]),
    ["auto", "全プラン"], ["claude-sonnet-4.6", "Pro / Pro+ の年間契約のみ"]
  ]));
  function modelCatalog(value) {
    if (!Array.isArray(value) || !value.length || value.length > 256) throw new Error("invalid_output");
    const seen = new Set();
    return value.map(item => {
      if (!item || typeof item.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/.test(item.id) || seen.has(item.id)
        || typeof item.label !== "string" || !item.label.trim() || item.label.length > 120 || /[\x00-\x1f\x7f]/.test(item.label) || item.available !== null && typeof item.available !== "boolean") throw new Error("invalid_output");
      seen.add(item.id);
      return { id: item.id, label: item.label, available: item.available };
    });
  }
  function effortChoices(provider, selectedModel) {
    if (!Object.hasOwn(PROVIDERS, provider)) return [];
    if (!selectedModel) return LEVELS;
    // A legacy model outside the curated list may still support the saved level.
    // Preserve CLI-valid effort values instead of silently dropping preferences.
    return MODELS[provider].find(choice => choice.id === selectedModel)?.efforts || LEVELS;
  }
  const DEFAULTS = Object.freeze({ enabled: true, provider: "codex", models: {}, efforts: {}, instructions: "相手の言語に合わせた、簡潔で丁寧な返信を作成してください。未確認の予定・金額・約束は断定せず、確認が必要な箇所は［要確認］としてください。" });
  function settings(value = {}) {
    if (!value || typeof value !== "object") value = {};
    const models = Object.fromEntries(Object.keys(PROVIDERS).map(p => [p, String(value.models?.[p] || "").slice(0, 100)]));
    return { enabled: value.enabled !== false, provider: Object.hasOwn(PROVIDERS, value.provider) ? value.provider : "codex",
      models, efforts: Object.fromEntries(Object.keys(PROVIDERS).map(p => [p, effortChoices(p, models[p]).includes(value.efforts?.[p]) ? value.efforts[p] : ""])),
      instructions: typeof value.instructions === "string" ? value.instructions.slice(0, 4000) : DEFAULTS.instructions };
  }
  function validate(value) {
    if (!value || value.version !== 1 || typeof value.id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(value.id)) throw new Error("invalid_request");
    if (value.type === "status") return value;
    if (["zoom_status", "zoom_connect", "zoom_disconnect"].includes(value.type)) {
      if (Object.keys(value).some(key => !["version", "type", "id", ...(value.type === "zoom_connect" ? ["clientId"] : [])].includes(key))) throw new Error("invalid_request");
      if (value.type === "zoom_connect") zoomClientId(value.clientId);
      return value;
    }
    if (value.type === "gmail_status") {
      if (Object.keys(value).some(key => !["version", "type", "id"].includes(key))) throw new Error("invalid_request");
      return value;
    }
    if (value.type === "models") {
      if (value.provider !== "copilot" || Object.keys(value).some(key => !["version", "type", "id", "provider"].includes(key))) throw new Error("invalid_request");
      return value;
    }
    if (!["draft", "polish"].includes(value.type) || !Object.hasOwn(PROVIDERS, value.provider)) throw new Error("invalid_request");
    if (typeof value.model !== "string" || value.model.length > 100 || /^-/.test(value.model) || /[\x00-\x1f]/.test(value.model)) throw new Error("invalid_request");
    if (value.effort !== undefined && (typeof value.effort !== "string" || value.effort !== "" && !effortChoices(value.provider, value.model).includes(value.effort))) throw new Error("invalid_request");
    if (typeof value.instructions !== "string" || value.instructions.length > 4000) throw new Error("invalid_request");
    if (value.replyInstructions !== undefined && (typeof value.replyInstructions !== "string" || value.replyInstructions.length > 4000)) throw new Error("invalid_request");
    if (value.type === "polish") {
      if (Object.keys(value).some(key => !["version", "type", "id", "provider", "model", "effort", "instructions", "draftBody"].includes(key)) ||
          typeof value.draftBody !== "string" || !value.draftBody.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value.draftBody)) throw new Error("invalid_request");
      if (value.draftBody.length > 20000) throw new Error("too_large");
      return validateFrame(value);
    }
    if (value.zoomCreate !== undefined && value.zoomCreate !== true || value.zoomCreate && (value.zoomProtocol !== 1 || typeof value.zoomContext !== "string" || !/^[a-f0-9]{64}$/.test(value.zoomContext) || typeof value.timezone !== "string" || value.timezone.length > 100)) throw new Error("invalid_request");
    if (value.attachmentSearch !== undefined && typeof value.attachmentSearch !== "boolean") throw new Error("invalid_request");
    if (value.attachmentSearch && value.attachmentProtocol !== 1 || value.attachmentProtocol !== undefined && value.attachmentProtocol !== 1) throw new Error("invalid_request");
    if (value.attachmentSelection !== undefined) {
      if (!value.attachmentSearch) throw new Error("invalid_request");
      attachmentApi().selection(value.attachmentSelection);
    }
    if (typeof value.subject !== "string" || value.subject.length > 1000) throw new Error("invalid_request");
    if (!Array.isArray(value.messages) || !value.messages.length) throw new Error("invalid_request");
    if (value.messages.length > MAX_MESSAGES) throw new Error("too_large");
    if (value.signaturePresent !== undefined && typeof value.signaturePresent !== "boolean") throw new Error("invalid_request");
    if (value.signatureProtocol !== undefined && (value.signatureProtocol !== 1 || value.signaturePresent !== false)) throw new Error("invalid_request");
    if (value.recipientGuidance !== undefined && (typeof value.recipientGuidance !== "string" || !recipientIntent(value.recipientGuidance) || !value.instructions.endsWith(value.recipientGuidance))) throw new Error("invalid_request");
    if (value.userEmail !== undefined && (typeof value.userEmail !== "string" || value.userEmail.length > 500 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.userEmail))) throw new Error("invalid_request");
    let size = 0;
    for (const m of value.messages) {
      if (!m || typeof m.sender !== "string" || m.sender.length > 500 || typeof m.body !== "string" || !m.body.trim()) throw new Error("invalid_request");
      if (m.body.length > MAX_MESSAGE_CHARS) throw new Error("too_large");
      if (m.bodyTruncated !== undefined && m.bodyTruncated !== true || m.earlierMessagesOmitted !== undefined && m.earlierMessagesOmitted !== true) throw new Error("invalid_request");
      if (m.fromUser !== undefined && typeof m.fromUser !== "boolean") throw new Error("invalid_request");
      if (m.signatureClosing !== undefined && (m.fromUser !== true || typeof m.signatureClosing !== "string" || m.signatureClosing.length > 800)) throw new Error("invalid_request");
      size += m.body.length;
    }
    if (size > MAX_HISTORY_CHARS) throw new Error("too_large");
    return validateFrame(value);
  }
  function nativeBytes(value) {
    // Chromium also escapes '<', U+2028 and U+2029 when serializing native
    // messages. JSON.stringify alone can undercount the frame and make the
    // host close a request that passed validation here.
    const nativeJSON = JSON.stringify(value).replace(/</g, "\\u003C").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    return new TextEncoder().encode(nativeJSON).length;
  }
  function validateFrame(value) {
    if (nativeBytes(value) > MAX_NATIVE_BYTES) throw new Error("too_large");
    return value;
  }
  function draftInstructions(instructions, replyInstructions) {
    if (typeof instructions !== "string" || instructions.length > 4000 || replyInstructions !== undefined && (typeof replyInstructions !== "string" || replyInstructions.length > 4000)) throw new Error("invalid_request");
    const guidance = replyInstructions?.trim();
    if (!guidance) return instructions;
    const combined = `${instructions}\n\n今回の返信方針（共通の方針と異なる場合はこちらを優先）：\n${guidance}`;
    if (combined.length > 4000) throw new Error("instructions_too_large");
    return combined;
  }
  function prepareRequest(value) {
    const { replyInstructions, ...request } = value || {};
    request.instructions = draftInstructions(request.instructions, replyInstructions);
    if (request.type === "polish") return request;
    delete request.recipientGuidance;
    if (recipientIntent(replyInstructions || "")) request.recipientGuidance = replyInstructions.trim();
    delete request.attachmentSearch;
    delete request.attachmentProtocol;
    delete request.zoomCreate;
    delete request.zoomProtocol;
    if (zoomIntent(request.instructions)) { request.zoomCreate = true; request.zoomProtocol = 1; }
    if (attachmentIntent(request.instructions)) { request.attachmentSearch = true; request.attachmentProtocol = 1; }
    return request;
  }
  function nativeRequest(value) {
    return validate(prepareRequest(value));
  }
  function draftMessages(request, history, omittedEarlier) {
    // Budget for the larger signature variant before Gmail opens the editor.
    // The CLI also needs room for its drafting instructions within 256 KiB.
    const frame = prepareRequest({ ...request, messages: [], signaturePresent: false, signatureProtocol: 1 });
    const promptReserve = 4096;
    let bytes = MAX_NATIVE_BYTES - nativeBytes(frame) - promptReserve, chars = MAX_HISTORY_CHARS;
    const messages = [];
    // Keep a contiguous suffix of visible messages. Gmail often repeats the
    // entire exchange in each hidden quote, so add those only with spare room.
    for (let i = history.length - 1; i >= 0 && messages.length < MAX_MESSAGES; i--) {
      const { text, ...message } = history[i];
      if (message.body.length > MAX_MESSAGE_CHARS) {
        message.body = message.body.slice(0, MAX_MESSAGE_CHARS).replace(/[\uD800-\uDBFF]$/, "");
      }
      if (text !== message.body) message.bodyTruncated = true;
      const cost = nativeBytes(message) + (messages.length ? 1 : 0);
      if (cost > bytes || message.body.length > chars) break;
      messages.push(message);
      bytes -= cost;
      chars -= message.body.length;
    }
    if (!messages.length) throw new Error("too_large");
    for (const [i, message] of messages.entries()) {
      if (!message.bodyTruncated) continue;
      const { text } = history[history.length - 1 - i];
      const extra = text.length - message.body.length;
      if (extra > chars || text.length > MAX_MESSAGE_CHARS) continue;
      const cost = nativeBytes(text) - nativeBytes(message.body);
      if (cost > bytes) continue;
      message.body = text;
      delete message.bodyTruncated;
      bytes -= cost;
      chars -= extra;
    }
    if (omittedEarlier || messages.length < history.length) messages.at(-1).earlierMessagesOmitted = true;
    return messages.reverse();
  }
  function recipientIntent(text) {
    return /宛先|送信先|同報|受信者|にも(?:この(?:メール|返信)を)?送|\b(?:bcc|cc|recipients?)\b|\bto\s*(?:に|欄)|\b(?:add|include|copy|put)\b[^\r\n!?]*\bto\b/iu.test(text);
  }
  function containsRecipientTarget(guidance, target) {
    for (let index = guidance.indexOf(target); index !== -1; index = guidance.indexOf(target, index + 1)) {
      const before = guidance.slice(0, index);
      const after = guidance.slice(index + target.length);
      if (target.includes("@")) {
        // A substring of an address can itself be a deliverable address.
        const extendsLocalPart = /[\p{L}\p{N}\p{M}.!#$%&'*+\/=?^_\x60{|}~@-]$|[^\p{ASCII}\p{C}\p{Z}\p{P}]$/u.test(before);
        const extendsDomain = /^(?:[\p{L}\p{N}\p{M}@-]|\.+[\p{L}\p{N}\p{M}])/u.test(after);
        const afterField = /(?:宛先|送信先|To|Cc|Bcc)(?:に|へ)$/iu.test(before);
        const beforeAdd = /^(?:を|も)(?:\s|$|(?:宛先|送信先|To|Cc|Bcc)(?:に|へ)|追加|入れ|含め|加え)/iu.test(after);
        if ((!extendsLocalPart || afterField) && (!extendsDomain || beforeAdd)) return true;
      } else if (!/@[\p{L}\p{N}\p{M}.-]*$/u.test(before) && !/^[\p{L}\p{N}\p{M}.!#$%&'*+\/=?^_\x60{|}~-]*@/u.test(after)) {
        return true;
      }
    }
    return false;
  }
  function recipientPlan(value, guidance) {
    if (!value || typeof value.unresolved !== "boolean" || !Array.isArray(value.recipients) || value.recipients.length > 10) throw new Error("invalid_output");
    const recipients = [], seen = new Set();
    for (const item of value.recipients) {
      if (!["to", "cc", "bcc"].includes(item?.mode) || typeof item.target !== "string" || !item.target || item.target.length > 254 ||
        item.target !== item.target.trim() || /[\p{C}<>]/u.test(item.target) || !containsRecipientTarget(guidance, item.target)) throw new Error("invalid_output");
      const key = item.target.toLowerCase();
      if (seen.has(key)) throw new Error("invalid_output");
      seen.add(key); recipients.push({ mode: item.mode, target: item.target });
    }
    return { recipients, unresolved: value.unresolved };
  }
  function attachmentApi() {
    return typeof module === "object" && module.exports ? require("./attachments.js") : globalThis.KosajiReplyAttachments;
  }
  function attachmentIntent(instructions) {
    return /添付|attach(?:ment|ments|ed|ing)?\b|(?:ファイル|資料|募集要項|PDF|文書).{0,40}(?:付け|つけ|探|検索|送)|(?:include|find|forward|send).{0,50}(?:file|pdf|document|job description|application guidelines)/iu.test(instructions);
  }
  function markerMatches(text) {
    return text.matchAll(/［(?:要確認|要入力|要記入|未確認|未定|氏名|名前|日付|日時|金額|TBD)[^］\r\n]*］|\[(?:要確認|要入力|要記入|未確認|未定|your\s+(?:name|date|amount)|insert\b|date\b|amount\b|TBD\b)[^\]\r\n]*\]|【(?:要確認|要入力|要記入|未確認|未定)[^】\r\n]*】/giu);
  }
  function replyMarkers(text) { return Array.from(markerMatches(text), match => match[0]); }
  function replyMarkup(text) {
    const escape = value => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    let html = "", position = 0, count = 0;
    for (const match of markerMatches(text)) {
      html += escape(text.slice(position, match.index)) + `<span style="color:#c5221f;font-weight:700">${escape(match[0])}</span>`;
      position = match.index + match[0].length; count++;
    }
    html += escape(text.slice(position));
    return { html: html.replace(/\r\n?|\n/g, "<br>"), count };
  }
  function validateSettings(value) {
    if (!value || typeof value !== "object" || typeof value.enabled !== "boolean" || !Object.hasOwn(PROVIDERS, value.provider) || typeof value.instructions !== "string" || value.instructions.length > 4000) throw new Error("invalid_settings");
    const result = settings(value);
    for (const provider of Object.keys(PROVIDERS)) {
      if (typeof value.models?.[provider] !== "string" || value.models[provider].length > 100 || /^-/.test(value.models[provider]) || /[\x00-\x1f]/.test(value.models[provider])) throw new Error("invalid_settings");
      if (typeof value.efforts?.[provider] !== "string" || value.efforts[provider] !== result.efforts[provider]) throw new Error("invalid_settings");
    }
    return result;
  }
  return Object.freeze({ HOST, KEY, MAX_NATIVE_BYTES, MAX_MESSAGES, MAX_MESSAGE_CHARS, MAX_HISTORY_CHARS, PROVIDERS, MODELS, COPILOT_PLANS, modelCatalog, EFFORT_LABELS, effortChoices, DEFAULTS, settings, validate, draftInstructions, draftMessages, nativeRequest, recipientPlan, attachmentIntent, validateSettings, replyMarkup, replyMarkers, ZOOM_ERRORS, zoomIntent, zoomClientId, zoomPlan, zoomMeeting, zoomDraftAdditions });
});
