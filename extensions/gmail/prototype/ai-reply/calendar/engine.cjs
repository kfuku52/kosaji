"use strict";
const { hash } = require("./store.cjs"), p = require("./plan.cjs"), { Mailbox } = require("./gmail.cjs");
const protocol = require("../extension/calendar-shared.js");
const { readCalendarList } = require("./google.cjs");
const safeError = error => Object.hasOwn(protocol.REASONS, error?.message) ? error.message : "unavailable";
function checkSnapshot(known, event) {
  if (!known) return;
  const a = known.extendedProperties?.private, b = event.extendedProperties?.private;
  p.assert(known.status === event.status && a?.kosajiThread === b?.kosajiThread
    && a?.kosajiOccurrence === b?.kosajiOccurrence && p.payloadHash(known) === p.payloadHash(event), "invalid_calendar");
}
async function settleReads(reads) {
  const results = await Promise.allSettled(reads);
  const failed = results.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
  return results.map(result => result.value);
}
async function readInGroups(items, read) {
  // A failed read must not leave other work running into a retry or write.
  const values = [];
  for (let offset = 0; offset < items.length; offset += 4) values.push(...await settleReads(items.slice(offset, offset + 4).map(read)));
  return values;
}
class Engine {
  constructor(store, google, runText, dependencies = {}) {
    Object.assign(this, { store, google, runText, dependencies }); this.running = false;
    this.eventsRoot = `/calendar/v3/calendars/${encodeURIComponent(store.load().config?.calendarId || "")}/events`;
  }
  time() { return (this.dependencies.now || Date.now)(); }
  async getEvent(id) {
    p.assert(typeof id === "string" && p.IDS.test(id));
    try {
      const event = await this.google.call("GET", `${this.eventsRoot}/${encodeURIComponent(id)}`);
      p.assert(event?.id === id && event.error == null, "verification_failed");
      return event;
    }
    catch (error) { if (error.httpStatus === 404 || error.httpStatus === 410) return null; throw error; }
  }
  async eventPages(params) {
    const result = [], seen = new Set(), ids = new Set(); let pageToken;
    do {
      const page = await this.google.call("GET", this.eventsRoot, { ...params, maxResults: 250, ...(pageToken ? { pageToken } : {}) });
      // A partial response is not evidence that the calendar is clear.
      // Repeated IDs also make the paginated snapshot ambiguous.
      p.assert(Array.isArray(page?.items) && page.error == null, "invalid_calendar");
      p.assert(result.length + page.items.length <= 5000 && seen.size < 100, "too_large");
      for (const event of page.items) {
        p.assert(typeof event?.id === "string" && event.id.trim() && !ids.has(event.id) && event.error == null, "invalid_calendar");
        ids.add(event.id);
        result.push(event);
      }
      pageToken = page.nextPageToken;
      p.assert(pageToken === undefined || (typeof pageToken === "string" && pageToken.trim()), "invalid_calendar");
      p.assert(!seen.has(pageToken), "too_large");
      seen.add(pageToken);
    } while (pageToken);
    return result;
  }
  async matchesPayload(entry, event) {
    if (event.reminders !== undefined) {
      p.assert(event.reminders && typeof event.reminders === "object" && !Array.isArray(event.reminders)
        && (event.reminders.overrides === undefined || Array.isArray(event.reminders.overrides)), "verification_failed");
    }
    if (p.payloadHash(event) === entry.payloadHash) return true;
    // Google can expand default reminders into explicit overrides for all-day
    // inserts. Accept only equal effective reminders; keep every other field
    // and adopted-event receipt strict. Do not rewrite events or old receipts.
    if (entry.adopted || entry.start?.length !== 10 || event.reminders?.useDefault !== false || p.payloadHash({ ...event, reminders: { useDefault: true } }) !== entry.payloadHash) return false;
    const canonical = (reminders = []) => {
      p.assert(Array.isArray(reminders) && reminders.length <= 5 && reminders.every(r => r && ["email", "popup"].includes(r.method) && Number.isInteger(r.minutes) && r.minutes >= 0 && r.minutes <= 40320), "verification_failed");
      return JSON.stringify(reminders.map(r => [r.method, r.minutes]).sort((a,b) => a[0].localeCompare(b[0]) || a[1]-b[1]));
    };
    const expected = canonical(event.reminders.overrides);
    const calendars = await readCalendarList(this.google);
    const calendar = calendars.get(this.store.load().config.calendarId);
    return calendar?.accessRole === "owner" && expected === canonical(calendar.defaultReminders);
  }
  async screeningContext(threadId, threadKey, state) {
    const own = await this.eventPages({ privateExtendedProperty: `kosajiThread=${threadKey}` }), legacy = [], recorded = [];
    // Completed requests remain tombstones too, including adopted events that
    // do not carry Kosaji properties. A new labeled reply cannot bypass them.
    const receipts = Object.values(state.requests).filter(job => job.threadId === threadId && job.state === "done").flatMap(job => job.entries);
    for (const receipt of receipts) {
      const event = await this.getEvent(receipt.eventId);
      p.assert(event && event.status !== "cancelled" && await this.matchesPayload(receipt, event), "event_changed");
      recorded.push(event);
    }
    for (const receipt of Object.values(state.legacy).filter(item => item.threadId === threadId)) {
      const event = await this.getEvent(receipt.eventId);
      if (!event || event.status === "cancelled" || !receipt.verified || p.payloadHash(event) !== receipt.payloadHash) throw new Error("legacy_event_changed");
      legacy.push({ receipt, event });
    }
    return { own, legacy, recorded };
  }
  async screen(occurrence, threadId, threadKey, state, completePlan, context) {
    const start = Date.parse(occurrence.allDay ? `${occurrence.start}T00:00:00Z` : occurrence.start);
    const [near, currentContext] = await settleReads([
      this.eventPages({ timeMin: new Date(start - 2 * 86400000).toISOString(), timeMax: new Date(Date.parse(occurrence.allDay ? `${occurrence.end}T00:00:00Z` : occurrence.end) + 2 * 86400000).toISOString(), singleEvents: true }),
      context || this.screeningContext(threadId, threadKey, state)
    ]);
    const { own, legacy, recorded } = currentContext;
    // Calendar can change between the time-window search, the source search
    // and receipt verification. Never let a later result mask a conflict.
    const events = new Map(near.map(event => [event.id, event]));
    for (const event of [...own, ...recorded]) {
      checkSnapshot(events.get(event.id), event);
      events.set(event.id, event);
    }
    const legacyMatches = require("./migration.cjs").legacyMatches;
    const adopted = [];
    for (const { receipt, event } of legacy) {
      checkSnapshot(events.get(event.id), event);
      if (receipt.kind === occurrence.kind && legacyMatches(event, occurrence)) adopted.push(event);
    }
    const relevant = [...events.values()].filter(event => !(completePlan || []).some(other => other !== occurrence && p.sameRange(event, other) && p.normalized(event.summary) === p.normalized(other.fields.summary) && p.normalized(event.location) === p.normalized(other.fields.location)));
    const match = p.duplicate(relevant.filter(event => !adopted.some(item => item.id === event.id)), occurrence, threadKey, new Set(recorded.map(event => event.id)));
    const matches = new Map([...adopted, ...(match ? [match] : [])].map(e => [e.id, e]));
    p.assert(matches.size <= 1, "multiple_matches"); return matches.values().next().value;
  }
  async fresh(box, job) {
    const thread = await box.thread(job.threadId);
    p.assert(box.authorized(thread, job.targets, this.completing(job)), "authorization_revoked");
    p.assert(p.sourceFingerprint(thread) === job.sourceHash, "source_changed"); return thread;
  }
  completing(job) { return Boolean(job?.entries?.length && job.entries.every(entry => entry.state === "verified")); }
  async verify(entry, allowPreparedMissing = false) {
    const event = await this.getEvent(entry.eventId);
    if (!event && allowPreparedMissing && entry.state === "prepared" && !entry.adopted) return null;
    p.assert(event && event.status !== "cancelled" && await this.matchesPayload(entry, event), "event_changed");
    p.assert(entry.adopted || !(event.attendees?.length || event.conferenceData || event.hangoutLink), "verification_failed"); return event;
  }
  async verifySet(entries, allowPreparedMissing = false) {
    return readInGroups(entries, entry => this.verify(entry, allowPreparedMissing));
  }
  saveJob(key, job) { this.store.update(state => { p.assert(Object.hasOwn(state.requests, key) || Object.keys(state.requests).length < 5000, "storage_failed"); state.requests[key] = job; }); }
  async process(box, threadId, targets, config, options, selectedThread) {
    const state = this.store.load(), thread = selectedThread || await box.thread(threadId);
    const threadKey = hash([config.account, config.calendarId, threadId]), sourceHash = p.sourceFingerprint(thread);
    const existing = Object.entries(state.requests).find(([, job]) => job.threadId === threadId && job.state !== "done" && job.entries?.length);
    const key = existing?.[0] || hash([config.account, config.calendarId, threadId, [...targets].sort()]);
    let job = existing?.[1] || state.requests[key];
    p.assert(box.authorized(thread, job?.targets || targets, this.completing(job)), "authorization_revoked");
    if (job?.entries?.length && job.sourceHash !== sourceHash) throw new Error("source_changed");
    if (job?.state === "held" && job.sourceHash === sourceHash && !options.retry && ["ambiguous", "past_only", "no_events", "changed_or_cancelled", "too_large"].includes(job.reason)) return;
    let plan;
    if (!job?.entries?.length) {
      plan = p.extract(await this.runText(p.prompt(thread, config, this.time()), state.ai, p.schema(thread)), thread, config, this.time());
      job = { threadId, sourceId: [...thread.messages].reverse().find(m => targets.includes(m.id)).id, targets: [...targets], sourceHash, state: "held", reason: plan.hold || null, updatedAt: this.time(), entries: [] };
      if (plan.hold) { if (!options.preview) this.saveJob(key, job); return { threadId, reason: plan.hold, count: 0 }; }
      // Share only the read-only preflight's thread/legacy snapshot. Every
      // subsequent insertion still screens the live calendar independently.
      const context = await this.screeningContext(threadId, threadKey, state);
      const matches = await readInGroups(plan.planned, occurrence => this.screen(occurrence, threadId, threadKey, state, plan.planned, context));
      p.assert(new Set(matches.filter(Boolean).map(e => e.id)).size === matches.filter(Boolean).length, "multiple_matches");
      if (options.preview) return { threadId, count: plan.planned.length, existing: matches.filter(Boolean).length };
      job.entries = plan.planned.map((occurrence, index) => {
        const matched = matches[index], occurrenceKey = p.identity(occurrence);
        return { key: occurrenceKey, kind: occurrence.kind, start: occurrence.start, end: occurrence.end, timezone: occurrence.timezone,
          eventId: matched?.id || `fd${hash([config.account, config.calendarId, job.sourceId, occurrenceKey])}`, adopted: Boolean(matched), payloadHash: p.payloadHash(matched || occurrence.fields), state: "prepared" };
      });
      job.state = "prepared"; job.reason = null;
      await this.fresh(box, job); this.saveJob(key, job);
    }
    if (options.preview) {
      await this.verifySet(job.entries, true);
      return { threadId, count: job.entries.length, pending: true };
    }
    for (const entry of job.entries) {
      const current = await this.getEvent(entry.eventId);
      if (current) {
        p.assert(current.status !== "cancelled" && await this.matchesPayload(entry, current), "event_changed");
      } else {
        p.assert(entry.state === "prepared" && !entry.adopted, "event_changed");
        if (!plan) plan = p.extract(await this.runText(p.prompt(thread, config, this.time()), state.ai, p.schema(thread)), thread, config, this.time());
        p.assert(!plan.hold, plan.hold);
        p.assert(plan.planned && plan.planned.length === job.entries.length && plan.planned.every(item => job.entries.some(e => e.key === p.identity(item))), "plan_changed");
        const occurrence = plan.planned.find(item => p.identity(item) === entry.key);
        p.assert(occurrence && p.payloadHash(occurrence.fields) === entry.payloadHash, "plan_changed");
        // Repeat live screening after durable preparation, immediately before a
        // write. An uncertain POST always retains this same deterministic ID.
        const match = await this.screen(occurrence, threadId, threadKey, this.store.load(), plan.planned);
        if (match) {
          entry.eventId = match.id; entry.adopted = true; entry.payloadHash = p.payloadHash(match); this.saveJob(key, job);
        } else {
          await this.fresh(box, job);
          p.assert(!p.expired(occurrence, this.time()), "past_only");
          try { await this.google.call("POST", this.eventsRoot, { sendUpdates: "none" }, { id: entry.eventId, ...occurrence.fields, extendedProperties: { private: { kosajiThread: threadKey, kosajiRequest: key, kosajiOccurrence: entry.key } } }); }
          catch (error) { if (error.httpStatus !== 409) throw error; }
        }
        await this.verify(entry);
      }
      entry.state = "verified"; job.updatedAt = this.time(); this.saveJob(key, job);
    }
    // Completion is for the FULL frozen request, not for the first occurrence.
    p.assert(job.entries.every(e => e.state === "verified") && new Set(job.entries.map(e => e.eventId)).size === job.entries.length, "verification_failed");
    await this.fresh(box, job);
    await this.verifySet(job.entries);
    job.state = "label_pending"; job.labelPolicy = 2; this.saveJob(key, job);
    await box.completionLabel();
    const latest = await this.fresh(box, job), pending = job.targets.filter(id => !box.completed(latest, [id]));
    if (pending.length) await box.complete(pending);
    p.assert(box.completed(await this.fresh(box, job), job.targets), "label_pending");
    job.state = "done"; job.reason = null; job.updatedAt = this.time(); this.saveJob(key, job);
    return { threadId, count: job.entries.length, done: true };
  }
  async run(options = {}) {
    if (this.running) throw new Error("busy");
    const state = this.store.load(), config = state.config;
    if (!config || !config.enabled && !options.preview) throw new Error("disabled");
    if (options.expectedAccount && options.expectedAccount.toLowerCase() !== config.account) throw new Error("account_mismatch");
    this.running = true; this.eventsRoot = `/calendar/v3/calendars/${encodeURIComponent(config.calendarId)}/events`;
    const results = []; let failure = null, skipped = false;
    try {
      this.store.update(s => {
        const status = s.status;
        if (!Object.hasOwn(status, "lastSweepAttempt")) status.lastSweepAttempt = status.lastAttempt;
        status.running = true;
        status.lastAttempt = this.time();
        if (!options.preview && !options.threadId) status.lastSweepAttempt = status.lastAttempt;
        status.error = null;
      });
      await this.google.identity();
      const box = await new Mailbox(this.google, config).labels();
      let selectedThread, threads;
      if (options.threadId) {
        const selection = options.requestLabel && !options.preview ? await box.requestThread(options.threadId) : { thread: await box.thread(options.threadId) };
        selectedThread = selection.thread;
        const targets = selection.targets || box.queuedTargets(selectedThread);
        threads = new Map(targets.length ? [[options.threadId, targets]] : []);
      } else threads = await box.queue();
      for (const job of Object.values(state.requests)) {
        if ((!selectedThread || job.threadId === selectedThread.id) && job.entries?.length && (job.state !== "done" || job.labelPolicy !== 2)) threads.set(job.threadId, job.targets);
      }
      if (selectedThread && !threads.size) {
        const done = Boolean(box.doneLabel && selectedThread.messages.every(message => message.labels.includes(box.doneLabel)));
        results.push({ threadId: options.threadId, reason: done ? "already_registered" : "not_requested", count: 0, done }); skipped = true;
      }
      for (const [threadId, targets] of threads) {
        try { const result = await this.process(box, threadId, targets, config, options, selectedThread); if (result) results.push(result); }
        catch (error) {
          const reason = safeError(error); failure ||= reason; results.push({ threadId, reason });
          if (!options.preview) this.store.update(s => {
            const key = hash([config.account, config.calendarId, threadId, [...targets].sort()]);
            const entry = Object.values(s.requests).find(j => j.threadId === threadId && j.state !== "done" && j.entries.length) || s.requests[key];
            if (entry) { entry.reason = reason; entry.updatedAt = this.time(); if (entry.state === "done") entry.state = "prepared"; }
            else if (Object.keys(s.requests).length < 5000) s.requests[key] = { threadId, targets, state: "held", reason, sourceHash: null, entries: [], updatedAt: this.time() };
            else failure = "storage_failed";
          });
          if (failure === "storage_failed" || ["auth_required", "access_denied", "account_mismatch", "storage_failed"].includes(reason)) break;
        }
      }
    } catch (error) { failure = safeError(error); if (options.threadId && !results.length) results.push({ threadId: options.threadId, reason: failure }); }
    finally {
      this.running = false;
      this.store.update(s => { s.status.running = false; s.status.error = failure; if (!failure && !options.preview && !skipped) s.status.lastSuccess = this.time(); });
    }
    return { results, error: failure, preview: Boolean(options.preview) };
  }
}
module.exports = { Engine, safeError };
