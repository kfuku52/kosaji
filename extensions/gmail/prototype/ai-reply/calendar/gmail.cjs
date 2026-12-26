"use strict";
const protocol = require("../extension/calendar-shared.js"), p = require("./plan.cjs");
const MAX_THREAD_BYTES = 2 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodePart(data, declaredSize, remaining) {
  p.assert(typeof data === "string", "invalid_source");
  p.assert(data.length <= Math.ceil(remaining / 3) * 4, "too_large");
  const bytes = Buffer.from(data, "base64url");
  p.assert(bytes.length <= remaining, "too_large");
  p.assert(declaredSize === undefined || declaredSize === bytes.length, "invalid_source");
  // Node tolerates truncated groups, stray characters and nonzero padding
  // bits. Only accept complete Gmail data, with or without its padding.
  const canonical = bytes.toString("base64url");
  p.assert(data === canonical || data === canonical.padEnd(Math.ceil(bytes.length / 3) * 4, "="), "invalid_source");
  try { return { text: utf8.decode(bytes), size: bytes.length }; }
  catch { throw new Error("invalid_source"); }
}

function unquotedHtml(value) {
  return value.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .split(/<blockquote\b|<[a-z][^<>]*\sclass\s*=\s*(?:["'][^"'<>]*\b)?gmail_(?:quote(?:_container)?|attr)\b/i, 1)[0];
}

function htmlTargets(html) {
  // Put the href on its own word in a second text view. The same quote
  // rules must apply to link targets as to the visible anchor text.
  const candidates = new Set();
  const linked = html.replace(/<a(?=\s)(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, tag => {
    const attributes = tag.matchAll(/\s([^\s="'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/g);
    for (const [, name, double, single, bare] of attributes) {
      if (name.toLowerCase() !== "href") continue;
      const raw = double ?? single ?? bare, url = p.decodeEntities(raw);
      try {
        const parsed = new URL(url);
        if (/^https?:\/\//i.test(url) && parsed.hostname && !parsed.username && !parsed.password && !/[\s\x00-\x1f<>\\]/.test(url)) {
          candidates.add(url);
          return " " + raw + " ";
        }
      } catch { /* Ignore a malformed link. */ }
      break;
    }
    return " ";
  });
  if (!candidates.size) return [];
  return p.activeText(p.htmlText(linked)).split(/\s+/).filter(word => candidates.has(word));
}

class Mailbox {
  constructor(google, config) { this.google = google; this.config = config; this.root = `/gmail/v1/users/${encodeURIComponent(config.account)}`; }
  async labels() {
    const result = await this.google.call("GET", `${this.root}/labels`);
    p.assert(Array.isArray(result?.labels), "invalid_source");
    const ids = new Set(), byName = new Map();
    for (const label of result.labels) {
      p.assert(typeof label?.id === "string" && label.id.trim() && typeof label.name === "string" && label.name
        && !ids.has(label.id) && !byName.has(label.name), "invalid_source");
      ids.add(label.id);
      byName.set(label.name, label.id);
    }
    this.requestLabel = byName.get("Calendar");
    this.doneLabel = byName.get("Calendared");
    return this;
  }
  async queue() {
    const threads = new Map(), owners = new Map(), seen = new Set(); let pageToken;
    do {
      const page = await this.google.call("GET", `${this.root}/messages`, { q: protocol.QUERY, includeSpamTrash: false, maxResults: 100, ...(pageToken ? { pageToken } : {}) });
      p.assert(page && typeof page === "object" && !Array.isArray(page)
        && (page.messages === undefined || Array.isArray(page.messages)), "invalid_source");
      for (const item of page.messages || []) {
        p.assert(typeof item?.id === "string" && typeof item.threadId === "string" && p.IDS.test(item.id) && p.IDS.test(item.threadId), "invalid_source");
        if (owners.has(item.id)) {
          p.assert(owners.get(item.id) === item.threadId, "invalid_source");
          continue;
        }
        owners.set(item.id, item.threadId);
        p.assert(owners.size <= 5000, "too_large");
        if (!threads.has(item.threadId)) threads.set(item.threadId, []);
        threads.get(item.threadId).push(item.id);
      }
      pageToken = page.nextPageToken;
      p.assert(pageToken === undefined || (typeof pageToken === "string" && pageToken.trim()), "invalid_source");
      p.assert(seen.size < 100 && (!pageToken || !seen.has(pageToken)), "too_large"); seen.add(pageToken);
    } while (pageToken);
    return threads;
  }
  async thread(id) {
    p.assert(typeof id === "string" && p.IDS.test(id), "invalid_request");
    const data = await this.google.call("GET", `${this.root}/threads/${encodeURIComponent(id)}`, { format: "full" });
    p.assert(data?.id === id && Array.isArray(data.messages), "invalid_source");
    p.assert(data.messages.length <= 100, "too_large");
    const messages = [], ids = new Set(); let total = 0;
    for (const message of data.messages) {
      // Check uniqueness before filtering. A second copy under a different
      // label could otherwise hide a draft or a revoked registration.
      p.assert(typeof message?.id === "string" && p.IDS.test(message.id) && message.threadId === id && !ids.has(message.id), "invalid_source");
      ids.add(message.id);
      p.assert(message.labelIds === undefined || (Array.isArray(message.labelIds)
        && message.labelIds.every(label => typeof label === "string" && label.length)), "invalid_source");
      if (message.labelIds?.some(label => ["DRAFT", "SPAM", "TRASH"].includes(label))) continue;
      p.assert(typeof message.internalDate === "string" && /^-?\d{1,16}$/.test(message.internalDate)
        && Number.isFinite(new Date(Number(message.internalDate)).getTime()) && message.payload, "invalid_source");
      const plain = [], html = [];
      const visit = async (part, depth = 0) => {
        p.assert(depth <= 20, "too_large");
        p.assert(part && (part.parts === undefined || Array.isArray(part.parts))
          && (part.filename === undefined || typeof part.filename === "string")
          && (part.mimeType === undefined ? part.parts?.length : typeof part.mimeType === "string" && part.mimeType.trim()), "invalid_source");
        const type = part.mimeType?.toLowerCase();
        if (type?.startsWith("multipart/")) p.assert(part.parts?.length, "invalid_source");
        if (!part.filename && ["text/plain", "text/html"].includes(type)) {
          const { size, attachmentId } = part.body || {};
          const remaining = MAX_THREAD_BYTES - total;
          if (size !== undefined) {
            p.assert(Number.isSafeInteger(size) && size >= 0, "invalid_source");
            p.assert(size <= remaining, "too_large");
          }
          let source = part.body;
          if (attachmentId !== undefined) {
            p.assert(typeof attachmentId === "string" && /^[a-zA-Z0-9_-]{1,2048}$/.test(attachmentId)
              && (source.data === undefined || source.data === ""), "invalid_source");
            source = await this.google.call("GET", `${this.root}/messages/${message.id}/attachments/${attachmentId}`);
          }
          const body = decodePart(source?.data, source?.size, remaining);
          p.assert(size === undefined || size === body.size, "invalid_source");
          total += body.size;
          (type === "text/plain" ? plain : html).push(body.text);
        }
        for (const child of part.parts || []) await visit(child, depth + 1);
      };
      const { headers = [] } = message.payload;
      p.assert(Array.isArray(headers) && headers.every(h => typeof h?.name === "string" && typeof h.value === "string"), "invalid_source");
      await visit(message.payload);
      const htmlValue = html.join("\n"), activeHtml = unquotedHtml(htmlValue);
      const body = plain.join("\n") || p.htmlText(htmlValue), active = p.activeText(plain.join("\n") || p.htmlText(activeHtml));
      p.assert(body.length <= 60000, "too_large");
      const header = name => headers.find(h => h.name.toLowerCase() === name)?.value || "";
      const activeUrls = [...new Set([...p.urls(active), ...htmlTargets(activeHtml)])];
      messages.push({ id: message.id, date: new Date(Number(message.internalDate)).toISOString(), sender: header("from"), subject: header("subject"), body, active, urls: activeUrls, labels: message.labelIds || [] });
    }
    messages.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    p.assert(messages.length > 0, "authorization_revoked"); return { id, messages };
  }
  authorized(thread, targets, acceptCompleted = false) {
    return targets.every(id => { const m = thread.messages.find(item => item.id === id); return m && (m.labels.includes(this.requestLabel) || acceptCompleted && this.doneLabel && m.labels.includes(this.doneLabel)) && !m.labels.some(l => ["SPAM", "TRASH", "DRAFT"].includes(l)); });
  }
  queuedTargets(thread) {
    return thread.messages.filter(message => message.labels.includes(this.requestLabel) && !message.labels.includes(this.doneLabel)).map(message => message.id);
  }
  async requestThread(threadId) {
    const before = await this.thread(threadId);
    const targets = before.messages.filter(message => !this.doneLabel || !message.labels.includes(this.doneLabel)).map(message => message.id);
    if (!targets.length || this.authorized(before, targets)) return { thread: before, targets };
    const sourceHash = p.sourceFingerprint(before);
    if (!this.requestLabel) {
      try { await this.google.call("POST", `${this.root}/labels`, {}, { name: "Calendar", labelListVisibility: "labelShow", messageListVisibility: "show" }); }
      catch (error) { if (error.httpStatus !== 409) throw error; }
    }
    await this.labels(); p.assert(this.requestLabel, "verification_failed");
    const current = await this.thread(threadId);
    p.assert(p.sourceFingerprint(current) === sourceHash, "source_changed");
    p.assert(targets.every(id => current.messages.some(message => message.id === id && !message.labels.includes(this.doneLabel))), "source_changed");
    const pending = targets.filter(id => !current.messages.find(message => message.id === id).labels.includes(this.requestLabel));
    const requestLabel = this.requestLabel;
    if (pending.length) await this.google.call("POST", `${this.root}/messages/batchModify`, {}, { ids: pending, addLabelIds: [requestLabel], removeLabelIds: [] });
    await this.labels(); p.assert(this.requestLabel === requestLabel, "authorization_revoked");
    const after = await this.thread(threadId);
    p.assert(p.sourceFingerprint(after) === sourceHash, "source_changed");
    p.assert(this.authorized(after, targets), "authorization_revoked");
    return { thread: after, targets };
  }
  async completionLabel() {
    await this.labels();
    if (!this.doneLabel) {
      try { await this.google.call("POST", `${this.root}/labels`, {}, { name: "Calendared", labelListVisibility: "labelShow", messageListVisibility: "show" }); }
      catch (error) { if (error.httpStatus !== 409) throw error; }
      await this.labels();
    }
    p.assert(this.doneLabel, "label_pending"); return this.doneLabel;
  }
  completed(thread, targets) {
    return targets.every(id => { const m = thread.messages.find(item => item.id === id); return m && m.labels.includes(this.doneLabel) && !m.labels.includes(this.requestLabel) && !m.labels.some(l => ["SPAM", "TRASH", "DRAFT"].includes(l)); });
  }
  async complete(ids) {
    p.assert(this.requestLabel && this.doneLabel && this.requestLabel !== this.doneLabel && ids.length > 0 && ids.length <= 100 && new Set(ids).size === ids.length && ids.every(id => typeof id === "string" && p.IDS.test(id)), "invalid_request");
    await this.google.call("POST", `${this.root}/messages/batchModify`, {}, { ids, addLabelIds: [this.doneLabel], removeLabelIds: [this.requestLabel] });
  }
}
module.exports = { Mailbox };
