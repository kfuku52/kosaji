"use strict";
const protocol = require("../extension/calendar-shared.js"), p = require("./plan.cjs");
class Mailbox {
  constructor(google, config) { this.google = google; this.config = config; this.root = `/gmail/v1/users/${encodeURIComponent(config.account)}`; }
  async labels() {
    const result = await this.google.call("GET", `${this.root}/labels`);
    const find = name => { const items = (result.labels || []).filter(l => l.name === name); if (items.length > 1) throw new Error("invalid_request"); return items[0]?.id; };
    this.requestLabel = find("Calendar"); this.doneLabel = find("Calendared"); return this;
  }
  async queue() {
    const threads = new Map(), seen = new Set(); let pageToken, count = 0;
    do {
      const page = await this.google.call("GET", `${this.root}/messages`, { q: protocol.QUERY, includeSpamTrash: false, maxResults: 100, ...(pageToken ? { pageToken } : {}) });
      p.assert(page.messages === undefined || Array.isArray(page.messages));
      for (const item of page.messages || []) {
        p.assert(typeof item.id === "string" && typeof item.threadId === "string" && p.IDS.test(item.id) && p.IDS.test(item.threadId));
        if (!threads.has(item.threadId)) threads.set(item.threadId, []);
        const targets = threads.get(item.threadId);
        if (!targets.includes(item.id)) { targets.push(item.id); if (++count > 5000) throw new Error("too_large"); }
      }
      pageToken = page.nextPageToken;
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
        if (!part) return;
        p.assert(depth <= 20, "too_large");
        if (!part.filename && ["text/plain", "text/html"].includes(part.mimeType)) {
          let encoded = part.body?.data;
          if (part.body?.attachmentId) { p.assert(/^[a-zA-Z0-9_-]{1,2048}$/.test(part.body.attachmentId)); encoded = (await this.google.call("GET", `${this.root}/messages/${message.id}/attachments/${part.body.attachmentId}`)).data; }
          p.assert(typeof encoded === "string" && /^[a-zA-Z0-9_=-]*$/.test(encoded));
          // Bound decoded MIME separately from the AI input. Multipart
          // alternatives and accumulated quotes are reread for fingerprints,
          // but are not repeated in the extraction prompt.
          const body = Buffer.from(encoded, "base64url").toString("utf8"); total += Buffer.byteLength(body); p.assert(total <= 2 * 1024 * 1024, "too_large");
          (part.mimeType === "text/plain" ? plain : html).push(body);
        }
        for (const child of part.parts || []) await visit(child, depth + 1);
      };
      await visit(message.payload);
      const htmlValue = html.join("\n"), activeHtml = htmlValue.split(/<blockquote\b|<div\b[^>]*class=["'][^"']*gmail_quote/i)[0];
      const body = plain.join("\n") || p.htmlText(htmlValue), active = p.activeText(plain.join("\n") || p.htmlText(activeHtml));
      p.assert(body.length <= 60000, "too_large");
      const header = name => String((message.payload?.headers || []).find(h => h.name?.toLowerCase() === name)?.value || "");
      const targets = [...activeHtml.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map(m => {
        const url = p.decodeEntities(m[1]);
        try { const parsed = new URL(url); return ["http:", "https:"].includes(parsed.protocol) && parsed.hostname && !parsed.username && !parsed.password && !/[\x00-\x20<>]/.test(url) ? url : ""; }
        catch { return ""; }
      }).filter(Boolean);
      const activeUrls = [...new Set([...p.urls(active), ...targets])];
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
