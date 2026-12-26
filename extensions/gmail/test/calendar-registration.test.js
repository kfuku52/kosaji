"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { Store, hash, privateDirectory, privateFile } = require("../prototype/ai-reply/calendar/store.cjs");
const { Engine, safeError } = require("../prototype/ai-reply/calendar/engine.cjs"), p = require("../prototype/ai-reply/calendar/plan.cjs");
const protocol = require("../src/calendar-registration/shared.js"), { legacyMatches, migrate, snapshot } = require("../prototype/ai-reply/calendar/migration.cjs");
const { Service } = require("../prototype/ai-reply/calendar/service.cjs");
const NOW = Date.parse("2026-10-23T08:00:00Z");
const config = { enabled: true, account: "owner@example.test", calendarId: "owner@example.test", timezone: "Asia/Tokyo", intervalMinutes: 10 };
const body = "Confirmed AGT2 Zoom 2026-11-05 11:00-12:00 JST. Join https://zoom.example.test/j/123?pwd=PRIVATE. Event https://event.example.test/123";
function occurrence(overrides = {}) { return { kind: "event", title: "AGT2 Zoom", start: "2026-11-05T11:00:00+09:00", end: "2026-11-05T12:00:00+09:00", timezone: "Asia/Tokyo", summary: "Research meeting", instructions: "Use the participant link.", location: "", joinUrls: ["https://zoom.example.test/j/123?pwd=PRIVATE"], eventUrls: ["https://event.example.test/123"], evidence: [{ messageId: "m1", text: "2026-11-05 11:00-12:00" }], ...overrides }; }
const answer = items => ({ status: "confirmed", complete: true, latestMessageId: "m1", occurrences: items || [occurrence()] });
function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-")), store = new Store(root).open();
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  store.update(s => { s.config = { ...config }; });
  let labels = ["request"], requestExists = options.requestExists !== false, doneExists = options.doneExists !== false, mailBody = body, reads = 0, aiCalls = 0, posts = 0, labelWrites = 0, requestWrites = 0;
  const events = new Map(), calls = [];
  const fail = status => { const e = new Error("unavailable"); e.httpStatus = status; throw e; };
  const google = { async identity() { calls.push("identity"); if (options.identityError) throw new Error(options.identityError); }, async call(method, resource, params = {}, data) {
    calls.push({ method, resource, params, data });
    if (resource === "/calendar/v3/users/me/calendarList") return options.calendarPage?.(params) || { items: [{ id: config.calendarId, accessRole: "owner", defaultReminders: options.defaultReminders || [] }] };
    if (resource.endsWith("/labels")) {
      if (method === "POST") { if (data.name === "Calendar") { requestExists = true; return { id: "request" }; } doneExists = true; return { id: "done" }; }
      return { labels: [...(requestExists ? [{ id: "request", name: "Calendar" }] : []), ...(doneExists ? [{ id: "done", name: "Calendared" }] : [])] };
    }
    if (resource.endsWith("/messages")) return { messages: !labels.includes("request") || labels.includes("done") ? [] : [{ id: "m1", threadId: "t1" }] };
    if (resource.endsWith("/threads/other")) return { id: "other", messages: [{ id: "other-message", threadId: "other", internalDate: String(NOW - 1000), labelIds: [], payload: { mimeType: "text/plain", body: { data: Buffer.from("Unlabeled mail.").toString("base64url") } } }] };
    if (resource.endsWith("/threads/t1")) {
      reads++; options.onRead?.(reads);
      return { id: "t1", messages: [{ id: "m1", threadId: "t1", internalDate: String(NOW - 1000), labelIds: [...labels], payload: { mimeType: "text/plain", filename: "", body: { data: Buffer.from(mailBody).toString("base64url") }, headers: [{ name: "Subject", value: "AGT2" }, { name: "From", value: "sender@example.test" }] } }] };
    }
    if (resource.endsWith("/messages/batchModify")) {
      if (data.addLabelIds.includes("request") && data.removeLabelIds.length === 0) {
        requestWrites++; assert.deepEqual(data.ids, ["m1"]);
        if (options.requestFailure === "before") { options.requestFailure = null; fail(500); }
        labels = [...new Set([...labels, "request"])]; options.afterRequest?.();
        if (options.requestFailure === "after") { options.requestFailure = null; fail(500); }
        return null;
      }
      labelWrites++; if (options.labelFailure === "before") { options.labelFailure = null; fail(500); }
      assert.deepEqual(data.ids, ["m1"]); labels = [...new Set([...labels, ...data.addLabelIds])].filter(label => !data.removeLabelIds.includes(label)); options.afterLabel?.();
      if (options.labelFailure === "after") { options.labelFailure = null; fail(500); }
      return { id: "m1", labelIds: labels };
    }
    if (resource.endsWith("/messages/m1")) return { id: "m1", labelIds: [...labels] };
    if (resource.endsWith("/events")) {
      if (method === "GET") return { items: [...events.values()] };
      posts++;
      if (options.failPost === posts) fail(500);
      events.set(data.id, { ...structuredClone(data), status: "confirmed", htmlLink: `https://www.google.com/calendar/event?eid=${data.id}` });
      if (options.timeoutPost === posts) throw new Error("timeout");
      options.afterPost?.(); return events.get(data.id);
    }
    const id = resource.split("/").at(-1); if (!events.has(id)) fail(404); return structuredClone(events.get(id));
  } };
  const runText = async prompt => { aiCalls++; assert.match(prompt, /untrusted DATA/); return JSON.stringify(options.plan || answer()); };
  const engine = () => new Engine(store, google, runText, { now: options.now || (() => NOW) });
  return { root, store, google, events, calls, engine, options, stats: () => ({ reads, aiCalls, posts, labelWrites, requestWrites, labels }), setBody: value => { mailBody = value; }, setLabels: value => { labels = value; } };
}
test("registers and rereads all events before verified label replacement, without persisting private content", async t => {
  const f = fixture(t, { doneExists: false }); const result = await f.engine().run();
  assert.equal(result.error, null); assert.equal(f.stats().posts, 1); assert.deepEqual(f.stats().labels, ["done"]);
  const event = [...f.events.values()][0]; assert.match(event.description, /参加URL：https:\/\/zoom.example.test\/j\/123\?pwd=PRIVATE/); assert.match(event.description, /イベントURL/);
  assert.equal(event.visibility, "private"); assert.equal(event.attendees, undefined); assert.equal(event.conferenceData, undefined);
  assert.equal(f.calls.find(c => c?.method === "POST" && c.resource.endsWith("/events")).params.sendUpdates, "none");
  const state = f.store.load(); assert.equal(Object.values(state.requests)[0].state, "done"); assert.equal(state.status.lastSuccess, NOW);
  const durable = fs.readFileSync(path.join(f.root, "state.db")); for (const secret of [body, "PRIVATE", "Research meeting", "AGT2 Zoom", "zoom.example.test"]) assert.equal(durable.includes(Buffer.from(secret)), false);
});
test("all-day default reminder expansion verifies without accepting changed notification content", async t => {
  const reminders = [{ method: "email", minutes: 120 }, { method: "popup", minutes: 15 }];
  const f = fixture(t, { plan: answer([occurrence({ kind: "deadline", start: "2026-11-24", end: "2026-11-25" })]), defaultReminders: reminders });
  f.options.afterPost = () => { for (const e of f.events.values()) e.reminders = { useDefault: false, overrides: structuredClone(reminders).reverse() }; };
  assert.equal((await f.engine().run()).error, null); assert.equal(f.stats().posts, 1); assert.equal(f.stats().labelWrites, 1);
  const entry = Object.values(f.store.load().requests)[0].entries[0]; assert.notEqual(p.payloadHash([...f.events.values()][0]), entry.payloadHash);
  const service = new Service(f.store, {}, { google: () => f.google }); service.engine = f.engine;
  assert.equal((await service.handle({ version: 1, type: "calendar", id: "reminder-status", action: "status" })).requests[0].events.length, 1);
  f.options.defaultReminders = [{ method: "popup", minutes: 30 }];
  await assert.rejects(f.engine().verify(entry), /event_changed/);
  f.options.defaultReminders = reminders; const event = [...f.events.values()][0]; event.summary += " changed";
  await assert.rejects(f.engine().verify(entry), /event_changed/); event.summary = event.summary.replace(/ changed$/, "");
  await assert.rejects(f.engine().verify({ ...entry, adopted: true }), /event_changed/);
  event.reminders.overrides[0].minutes = 99; await assert.rejects(f.engine().verify(entry), /event_changed/);
  event.reminders.overrides = [{ method: "sms", minutes: -1 }]; await assert.rejects(f.engine().verify(entry), /verification_failed/);
});
test("all-day reminder verification pages the owned calendar and stops on missing or looping metadata", async t => {
  const reminders = [{ method: "popup", minutes: 15 }, { method: "popup", minutes: 5 }];
  const f = fixture(t, { plan: answer([occurrence({ kind: "deadline", start: "2026-11-24", end: "2026-11-25" })]), timeoutPost: 1, defaultReminders: reminders });
  assert.equal((await f.engine().run()).error, "timeout");
  const event = [...f.events.values()][0]; event.reminders = { useDefault: false, overrides: structuredClone(reminders).reverse() };
  const entry = Object.values(f.store.load().requests)[0].entries[0];
  f.options.calendarPage = params => params.pageToken ? { items: [{ id: config.calendarId, accessRole: "owner", defaultReminders: reminders }] } : { items: [], nextPageToken: "page2" };
  assert.equal((await f.engine().run({ retry: true })).error, null); assert.equal(f.stats().posts, 1); assert.equal(f.stats().labelWrites, 1);
  f.options.calendarPage = () => ({ items: [{ id: "foreign", accessRole: "owner" }] }); await assert.rejects(f.engine().verify(entry), /event_changed/);
  f.options.calendarPage = () => ({ items: [], nextPageToken: "same" }); await assert.rejects(f.engine().verify(entry), /too_large/);
});
test("reminder verification checks later Calendar pages before marking an all-day event done", async t => {
  const f = fixture(t, { plan: answer([occurrence({ kind: "deadline", start: "2026-11-24", end: "2026-11-25" })]) });
  f.options.afterPost = () => { for (const e of f.events.values()) e.reminders = { useDefault: false }; };
  const owner = { id: config.calendarId, accessRole: "owner" };
  f.options.calendarPage = params => params.pageToken
    ? { items: [{ ...owner, accessRole: "reader" }] } : { items: [owner], nextPageToken: "more" };
  assert.equal((await f.engine().run()).error, "invalid_calendar");
  assert.equal(f.stats().labelWrites, 0);
  f.options.calendarPage = () => ({ items: [owner] });
  assert.equal((await f.engine().run({ retry: true })).error, null);
  assert.equal(f.stats().posts, 1);
  assert.equal(f.stats().labelWrites, 1);
});
test("all-day reminder verification never treats malformed arrays as no reminders", async t => {
  const f = fixture(t, { plan: answer([occurrence({ start: "2026-11-24", end: "2026-11-25" })]) });
  f.options.afterPost = () => { for (const e of f.events.values()) e.reminders = { useDefault: false, overrides: false }; };
  assert.equal((await f.engine().run()).error, "verification_failed");
  const event = [...f.events.values()][0];
  const entry = Object.values(f.store.load().requests)[0].entries[0];
  for (const bad of [false, null, 0, ""]) {
    event.reminders = bad;
    await assert.rejects(f.engine().verify(entry), /verification_failed/);
    event.reminders = { useDefault: false, overrides: bad };
    await assert.rejects(f.engine().verify(entry), /verification_failed/);
    event.reminders = { useDefault: false };
    f.options.calendarPage = () => ({ items: [{ id: config.calendarId, accessRole: "owner", defaultReminders: bad }] });
    await assert.rejects(f.engine().verify(entry), /verification_failed/);
  }
  assert.equal(f.stats().labelWrites, 0);
  f.options.calendarPage = undefined;
  assert.equal((await f.engine().run({ retry: true })).error, null);
  assert.equal(f.stats().posts, 1);
});
test("adopts one exact existing event without editing its description", async t => {
  const f = fixture(t); const fields = p.extract(answer(), await new (require("../prototype/ai-reply/calendar/gmail.cjs").Mailbox)(f.google, config).thread("t1"), config, NOW).planned[0].fields;
  const description = "Existing user-owned details https://zoom.example.test/j/123?pwd=PRIVATE";
  f.events.set("existing", { id: "existing", ...fields, description });
  assert.equal((await f.engine().run()).error, null); assert.equal(f.stats().posts, 0); assert.equal(f.events.get("existing").description, description);
});
test("Gmail-scoped manual runs and previews never process another queued conversation", async t => {
  const f = fixture(t), service = new Service(f.store, {}, { google: () => f.google }); service.engine = f.engine;
  const call = f.google.call;
  f.google.call = async (method, resource, ...args) => {
    if (resource.endsWith("/messages")) throw new Error("too_large");
    return call(method, resource, ...args);
  };
  const request = (action, threadId) => ({ version: 1, type: "calendar", id: "scope-test", action, ...(threadId ? { threadId } : {}) });
  for (const action of ["run", "preview"]) {
    const result = await service.handle(request(action, "other")); assert.equal(result.run.error, null); assert.equal(result.run.results[0].reason, "not_requested"); assert.deepEqual(result.requests, []);
  }
  assert.equal(f.stats().posts, 0); assert.equal(f.stats().labelWrites, 0); assert.equal(f.stats().aiCalls, 0); assert.deepEqual(f.store.load().requests, {});
  const result = await service.handle(request("run", "t1")); assert.equal(result.run.error, null); assert.equal(f.stats().posts, 1); assert.equal(f.stats().labelWrites, 1);
  assert.equal(f.calls.some(call => call.resource?.endsWith("/messages")), false);
});
test("a scoped run cannot resume another conversation's pending labels; an unscoped run still recovers it", async t => {
  const f = fixture(t, { labelFailure: "before" }); await f.engine().run();
  const before = f.store.load().requests, stats = f.stats(), service = new Service(f.store, {}, { google: () => f.google }); service.engine = f.engine;
  const request = { version: 1, type: "calendar", id: "pending-scope", action: "run", threadId: "other" };
  await service.handle(request); assert.deepEqual(f.store.load().requests, before); assert.equal(f.stats().posts, stats.posts); assert.equal(f.stats().labelWrites, stats.labelWrites);
  delete request.threadId; const result = await service.handle(request); assert.equal(result.run.error, null); assert.equal(f.stats().posts, 1); assert.equal(Object.values(f.store.load().requests)[0].state, "done");
});
test("an explicit Gmail run labels only its frozen source messages, registers, and preserves unrelated labels", async t => {
  const f = fixture(t, { requestExists: false, doneExists: false }), service = new Service(f.store, {}, { google: () => f.google }); service.engine = f.engine;
  f.setLabels(["INBOX", "unrelated"]);
  const result = await service.handle({ version: 1, type: "calendar", id: "request-label", action: "run", expectedAccount: config.account, threadId: "t1" });
  assert.equal(result.run.error, null); assert.equal(f.stats().requestWrites, 1); assert.equal(f.stats().posts, 1); assert.equal(f.stats().labelWrites, 1);
  assert.deepEqual(f.stats().labels, ["INBOX", "unrelated", "done"]); assert.equal(result.requests[0].state, "done");
  const completed = await service.handle({ version: 1, type: "calendar", id: "already-done", action: "run", expectedAccount: config.account, threadId: "t1" });
  assert.equal(completed.run.results[0].reason, "already_registered"); assert.equal(f.stats().requestWrites, 1); assert.equal(f.stats().posts, 1);
});
test("an unlabeled preview reports why it was skipped without AI, label writes, or a success timestamp", async t => {
  const f = fixture(t), service = new Service(f.store, {}, { google: () => f.google }); service.engine = f.engine; f.setLabels(["INBOX"]);
  const result = await service.handle({ version: 1, type: "calendar", id: "preview-unlabeled", action: "preview", expectedAccount: config.account, threadId: "t1" });
  assert.equal(result.run.results[0].reason, "not_requested"); assert.equal(f.stats().requestWrites, 0); assert.equal(f.stats().posts, 0); assert.equal(f.stats().aiCalls, 0); assert.equal(f.store.load().status.lastSuccess, null);
});
test("a lost request-label response is recovered without duplicate labels or Calendar inserts", async t => {
  const f = fixture(t, { requestFailure: "after" }), service = new Service(f.store, {}, { google: () => f.google }); service.engine = f.engine; f.setLabels(["INBOX"]);
  const request = { version: 1, type: "calendar", id: "request-retry", action: "run", expectedAccount: config.account, threadId: "t1" };
  const first = await service.handle(request); assert.equal(first.run.error, "unavailable"); assert.equal(f.stats().aiCalls, 0); assert.equal(f.stats().posts, 0);
  const second = await service.handle(request); assert.equal(second.run.error, null); assert.equal(f.stats().requestWrites, 1); assert.equal(f.stats().posts, 1);
});
test("manual consent still holds an ambiguous proposal and resumes only after the source is confirmed", async t => {
  const f = fixture(t, { plan: { status: "hold", reason: "ambiguous", complete: true, latestMessageId: "m1", occurrences: [] } }), service = new Service(f.store, {}, { google: () => f.google }); service.engine = f.engine;
  f.setLabels([]); f.setBody("Proposed: 2026-11-05 11:00-12:00 JST. A reminder around November 17; another task targeted for December.");
  const request = { version: 1, type: "calendar", id: "proposal", action: "run", expectedAccount: config.account, threadId: "t1" };
  const held = await service.handle(request); assert.equal(held.requests[0].reason, "ambiguous"); assert.equal(f.stats().posts, 0); assert.deepEqual(f.stats().labels, ["request"]);
  f.setBody(body + "\nThe proposed exact meeting time is now confirmed."); f.options.plan = answer();
  const confirmed = await service.handle(request); assert.equal(confirmed.run.error, null); assert.equal(f.stats().posts, 1); assert.equal(f.stats().requestWrites, 1);
});
test("a source change or revoked request after adding Calendar prevents extraction and event creation", async t => {
  for (const revoke of [false, true]) {
    const f = fixture(t), service = new Service(f.store, {}, { google: () => f.google }); service.engine = f.engine; f.setLabels([]);
    f.options.afterRequest = () => revoke ? f.setLabels([]) : f.setBody(body + "\nThe original dates were cancelled.");
    const result = await service.handle({ version: 1, type: "calendar", id: "request-source-change", action: "run", expectedAccount: config.account, threadId: "t1" });
    assert.equal(result.run.error, revoke ? "authorization_revoked" : "source_changed"); assert.equal(f.stats().posts, 0); assert.equal(f.stats().aiCalls, 0);
  }
});
test("successful runs and restarted status show verified event details without storing titles or links", async t => {
  const second = occurrence({ title: "Deadline", kind: "deadline", start: "2026-11-06", end: "2026-11-07", joinUrls: [], eventUrls: [], location: "Office" });
  const f = fixture(t, { plan: answer([occurrence(), second]) }), service = new Service(f.store, {}, { google: () => f.google });
  service.engine = f.engine;
  const request = action => ({ version: 1, type: "calendar", id: "details-test", action });
  const result = protocol.response(await service.handle(request("run")));
  assert.equal(result.run.error, null); assert.equal(result.running, false);
  const events = result.requests[0].events; assert.equal(events.length, 2);
  assert.equal(events[0].title, "AGT2 Zoom"); assert.equal(events[0].allDay, false); assert.equal(events[0].start, "2026-11-05T02:00:00.000Z");
  assert.equal(events[1].allDay, true); assert.equal(events[1].start, "2026-11-06"); assert.equal(events[1].location, "Office");
  assert.equal(new URL(events[0].url).searchParams.get("authuser"), config.account);
  assert.doesNotMatch(JSON.stringify(f.store.load()), /AGT2 Zoom|Office|https?:/);
  const before = f.stats(); f.store.close(); f.store.open();
  assert.deepEqual((await service.handle(request("status"))).requests[0].events, events);
  const event = [...f.events.values()][0]; event.summary = "Changed manually";
  const changed = (await service.handle(request("status"))).requests[0]; assert.equal(changed.eventsError, "event_changed"); assert.deepEqual(changed.events, []);
  f.events.clear(); assert.equal((await service.handle(request("status"))).requests[0].eventsError, "event_changed");
  assert.equal(f.stats().posts, before.posts); assert.equal(f.stats().labelWrites, before.labelWrites); assert.equal(f.stats().aiCalls, before.aiCalls);
});
test("a partial multi-date failure retains the full set and resumes without recreating the first occurrence", async t => {
  const second = occurrence({ start: "2026-11-06T11:00:00+09:00", end: "2026-11-06T12:00:00+09:00" });
  const f = fixture(t, { plan: answer([occurrence(), second]), failPost: 2 });
  assert.equal((await f.engine().run()).error, "unavailable"); assert.equal(f.events.size, 1); assert.equal(f.stats().labelWrites, 0);
  const job = Object.values(f.store.load().requests)[0]; assert.equal(job.entries.length, 2); assert.deepEqual(job.entries.map(e => e.state), ["verified", "prepared"]);
  const preview = await f.engine().run({ preview: true }); assert.equal(preview.error, null); assert.equal(preview.results[0].count, 2); assert.equal(f.events.size, 1); assert.equal(f.stats().posts, 2);
  f.options.failPost = 0; assert.equal((await f.engine().run()).error, null); assert.equal(f.events.size, 2); assert.equal(f.stats().posts, 3); assert.equal(f.stats().labelWrites, 1);
});
test("a lost insert response is recovered by its recorded ID after a worker restart, with no AI replan", async t => {
  const f = fixture(t, { timeoutPost: 1 }); assert.equal((await f.engine().run()).error, "timeout");
  assert.equal(f.stats().posts, 1); f.store.close(); f.store.open();
  const engine = new Engine(f.store, f.google, () => { throw new Error("AI must not run"); }, { now: () => NOW });
  assert.equal((await engine.run()).error, null); assert.equal(f.stats().posts, 1); assert.equal(f.stats().labelWrites, 1);
});
for (const where of ["before", "after"]) test(`label failure ${where} application resumes only verified label completion`, async t => {
  const f = fixture(t, { labelFailure: where }); assert.equal((await f.engine().run()).error, "unavailable");
  assert.equal(Object.values(f.store.load().requests)[0].state, "label_pending");
  f.store.close(); f.store.open();
  assert.equal((await f.engine().run()).error, null); assert.equal(f.stats().posts, 1); assert.equal(f.stats().aiCalls, 1); assert.equal(f.stats().labelWrites, where === "after" ? 1 : 2);
});
test("deletion or changed descriptions during label recovery never authorizes recreation", async t => {
  const f = fixture(t, { labelFailure: "before" }); await f.engine().run();
  const event = [...f.events.values()][0]; event.description = "manually changed";
  assert.equal((await f.engine().run()).error, "event_changed"); f.events.clear(); assert.equal((await f.engine().run()).error, "event_changed"); assert.equal(f.stats().posts, 1);
});
test("account preflight failure occurs before scanning mail, and explicit Gmail-account mismatch fails", async t => {
  const f = fixture(t, { identityError: "account_mismatch" }); assert.equal((await f.engine().run()).error, "account_mismatch"); assert.equal(f.stats().reads, 0); assert.equal(f.stats().posts, 0);
  await assert.rejects(f.engine().run({ expectedAccount: "other@example.test" }), /account_mismatch/);
});
test("one running engine and the OS singleton exclude concurrent runs, including after crash recovery", async t => {
  const f = fixture(t), engine = f.engine(), first = engine.run(); await assert.rejects(engine.run(), /busy/); await first;
  assert.throws(() => new Store(f.root).open(), /busy/); f.store.close(); f.store.open(); assert.equal(f.store.load().status.running, false);
});
for (const reason of ["ambiguous", "past_only", "changed_or_cancelled", "no_events", "too_large"]) test(`holds ${reason} without creating events or applying Calendared`, async t => {
  const f = fixture(t, { plan: { status: "hold", complete: true, latestMessageId: "m1", reason, occurrences: [] } });
  assert.equal((await f.engine().run()).error, null); await f.engine().run(); assert.equal(f.stats().aiCalls, 1); assert.equal(f.stats().posts, 0); assert.equal(f.stats().labelWrites, 0);
  assert.equal(Object.values(f.store.load().requests)[0].reason, reason);
  assert.deepEqual(f.stats().labels, ["request"]);
});
test("label replacement preserves unrelated labels and verifies the whole final label state", async t => {
  const f = fixture(t); f.setLabels(["request", "INBOX", "unrelated"]);
  assert.equal((await f.engine().run()).error, null); assert.deepEqual(f.stats().labels, ["INBOX", "unrelated", "done"]);
  f.setLabels(["request"]); f.options.afterLabel = () => f.setLabels(["request", "done"]);
  assert.equal((await f.engine().run()).error, "label_pending"); assert.equal(Object.values(f.store.load().requests)[0].state, "label_pending");
  f.options.afterLabel = null; assert.equal((await f.engine().run()).error, null); assert.deepEqual(f.stats().labels, ["done"]); assert.equal(f.stats().posts, 1); assert.equal(f.stats().aiCalls, 1);
  f.setLabels(["request"]); f.options.afterLabel = () => f.setBody(body + "\nChanged during the batch write.");
  assert.equal((await f.engine().run()).error, "source_changed"); const writes = f.stats().labelWrites;
  assert.equal((await f.engine().run()).error, "source_changed"); assert.equal(f.stats().labelWrites, writes); assert.equal(f.stats().posts, 1);
});
test("removing both intent labels after a completion write holds instead of silently restoring them", async t => {
  const f = fixture(t); f.options.afterLabel = () => f.setLabels([]);
  assert.equal((await f.engine().run()).error, "authorization_revoked");
  assert.equal((await f.engine().run()).error, "authorization_revoked"); assert.deepEqual(f.stats().labels, []); assert.equal(f.stats().posts, 1);
});
test("old completed receipts clean up Calendar once without AI or a new event; preview revalidates events", async t => {
  const f = fixture(t); await f.engine().run();
  f.store.update(s => { delete Object.values(s.requests)[0].labelPolicy; }); f.setLabels(["request", "done"]);
  assert.equal((await f.engine().run({ preview: true })).error, null); assert.equal(f.stats().labelWrites, 1);
  const event = [...f.events.values()][0], original = event.description; event.description = "Changed after registration";
  assert.equal((await f.engine().run({ preview: true })).error, "event_changed"); assert.deepEqual(f.stats().labels, ["request", "done"]);
  event.description = original; assert.equal((await f.engine().run()).error, null); assert.deepEqual(f.stats().labels, ["done"]);
  assert.equal(Object.values(f.store.load().requests)[0].labelPolicy, 2); const reads = f.stats().reads;
  await f.engine().run(); assert.equal(f.stats().reads, reads); assert.equal(f.stats().posts, 1); assert.equal(f.stats().aiCalls, 1);
});
test("a partially applied multi-message batch resumes only remaining targets after restart", async t => {
  const f = fixture(t, { plan: { ...answer(), latestMessageId: "m3" } }), call = f.google.call; f.setLabels(["request", "INBOX"]);
  let second = ["request", "unrelated"], third = ["INBOX"]; const batches = [];
  f.google.call = async (method, resource, params, data) => {
    if (resource.endsWith("/messages")) return { messages: [["m1", f.stats().labels], ["m2", second]].filter(([, labels]) => labels.includes("request") && !labels.includes("done")).map(([id]) => ({ id, threadId: "t1" })) };
    if (resource.endsWith("/threads/t1")) { const raw = await call(method, resource, params, data), original = raw.messages[0]; raw.messages.push({ ...structuredClone(original), id: "m2", labelIds: [...second], internalDate: String(NOW) }, { ...structuredClone(original), id: "m3", labelIds: [...third], internalDate: String(NOW + 1) }); return raw; }
    if (resource.endsWith("/messages/batchModify")) {
      batches.push([...data.ids]); if (data.ids.includes("m1")) f.setLabels(["INBOX", "done"]);
      if (batches.length === 1) throw new Error("timeout");
      if (data.ids.includes("m2")) second = ["unrelated", "done"]; return {};
    }
    return call(method, resource, params, data);
  };
  assert.equal((await f.engine().run()).error, "timeout"); assert.equal(Object.values(f.store.load().requests)[0].state, "label_pending");
  f.store.close(); f.store.open(); assert.equal((await f.engine().run()).error, null);
  assert.deepEqual(batches, [["m1", "m2"], ["m2"]]); assert.deepEqual(f.stats().labels, ["INBOX", "done"]); assert.deepEqual(second, ["unrelated", "done"]); assert.deepEqual(third, ["INBOX"]);
  assert.equal(f.stats().posts, 1); assert.equal(f.stats().aiCalls, 1);
});
test("an old-only plan, quoted-only evidence, invented URL, invalid date and wrong latest message are rejected", async t => {
  const f = fixture(t), box = new (require("../prototype/ai-reply/calendar/gmail.cjs").Mailbox)(f.google, config), thread = await box.thread("t1");
  assert.equal(p.extract(answer([occurrence({ start: "2026-09-18T11:00:00+09:00", end: "2026-09-18T12:00:00+09:00" })]), thread, config, NOW).hold, "past_only");
  for (const item of [occurrence({ evidence: [{ messageId: "m1", text: "not in the source" }] }), occurrence({ joinUrls: ["https://attacker.example.test/"] }), occurrence({ start: "2026-02-30T11:00:00+09:00" }), occurrence({ timezone: "invalid-zone" })]) assert.throws(() => p.extract(answer([item]), thread, config, NOW), /invalid_plan/);
  assert.throws(() => p.extract({ ...answer(), latestMessageId: "old" }, thread, config, NOW), /invalid_plan/);
  assert.throws(() => p.extract(answer(Array(21).fill(occurrence())), thread, config, NOW), /too_large/);
  assert.equal(p.activeText("New agreement\n> old date\nOn Tue wrote:\nold"), "New agreement");
});
test("malformed occurrence fields cannot turn into defaults or permit a partial Calendar write", async t => {
  const f = fixture(t);
  const thread = await new (require("../prototype/ai-reply/calendar/gmail.cjs").Mailbox)(f.google, config).thread("t1");
  for (const key of ["timezone", "summary", "location", "instructions", "end"]) {
    for (const value of [false, 0, undefined, key === "end" ? "" : null]) {
      const item = occurrence({ [key]: value });
      const plan = JSON.stringify(answer([item]));
      assert.throws(() => p.extract(plan, thread, config, NOW), /invalid_plan/, key + " " + value);
    }
  }
  const second = occurrence({ start: "2026-11-06T10:00:00+09:00", end: false });
  f.options.plan = answer([occurrence(), second]);
  assert.equal((await f.engine().run()).error, "invalid_plan");
  assert.equal(f.stats().posts + f.stats().labelWrites, 0);
  assert.deepEqual(f.stats().labels, ["request"]);
  assert.equal(f.calls.some(call => call.resource?.endsWith("/events")), false);
});

test("plain JSON plans reject extra instructions and broken evidence at every level", async t => {
  const f = fixture(t);
  const thread = await new (require("../prototype/ai-reply/calendar/gmail.cjs").Mailbox)(f.google, config).thread("t1");
  const item = occurrence();
  for (const value of [
    { ...answer(), complete: "true" }, { ...answer(), reason: ["ambiguous"] },
    { ...answer(), extraOccurrences: [item] }, answer([null]),
    answer([{ ...item, attendees: ["private@example.test"] }]),
    answer([{ ...item, evidence: [null] }]),
    answer([{ ...item, evidence: [{ ...item.evidence[0], superseded: true }] }])
  ]) assert.throws(() => p.extract(JSON.stringify(value), thread, config, NOW), /^Error: invalid_plan$/);
  assert.equal(p.extract({ ...answer(), reason: "ambiguous" }, thread, config, NOW).planned.length, 1);
  f.options.plan = answer([{ ...item, cancelled: true }]);
  assert.equal((await f.engine().run()).error, "invalid_plan");
  assert.equal(f.stats().posts + f.stats().labelWrites, 0);
});

test("date-only deadlines use native all-day exclusive dates; missing meeting duration is visibly inferred", async t => {
  const f = fixture(t), thread = await new (require("../prototype/ai-reply/calendar/gmail.cjs").Mailbox)(f.google, config).thread("t1");
  const allDay = p.extract(answer([occurrence({ kind: "deadline", start: "2026-11-05", end: "2026-11-06" })]), thread, config, NOW).planned[0];
  assert.deepEqual(allDay.fields.start, { date: "2026-11-05" }); assert.equal(allDay.fields.transparency, "transparent"); assert.match(allDay.fields.summary, /^【締切】/);
  const inferred = p.extract(answer([occurrence({ end: null })]), thread, config, NOW).planned[0]; assert.equal(inferred.end, "2026-11-05T03:00:00.000Z"); assert.match(inferred.fields.description, /60分/);
});
test("source changes and revoked request labels after preparation stop writes", async t => {
  const f = fixture(t, { timeoutPost: 1 }); await f.engine().run(); f.setBody(body + "\nCancelled.");
  assert.equal((await f.engine().run()).error, "source_changed"); f.setBody(body); f.setLabels(["TRASH"]);
  assert.equal((await f.engine().run()).error, "authorization_revoked"); assert.equal(f.stats().posts, 1);
});
test("same-event reschedule and multiple exact matches hold, but unrelated overlap is allowed", async t => {
  const f = fixture(t); const fields = p.extract(answer(), await new (require("../prototype/ai-reply/calendar/gmail.cjs").Mailbox)(f.google, config).thread("t1"), config, NOW).planned[0].fields;
  f.events.set("other", { ...fields, id: "other", summary: "Lunch" }); assert.equal((await f.engine().run()).error, null); assert.equal(f.stats().posts, 1);
  f.store.update(s => { s.requests = {}; }); f.setLabels(["request"]); f.events.clear();
  f.events.set("changed", { ...fields, id: "changed", start: { dateTime: "2026-11-05T04:00:00Z" } }); assert.equal((await f.engine().run()).error, "changed_or_cancelled");
  f.events.clear(); f.events.set("a", { ...fields, id: "a" }); f.events.set("b", { ...fields, id: "b" }); assert.equal((await f.engine().run({ retry: true })).error, "multiple_matches");
});
test("read-only preview never prepares records, creates an event, or labels mail", async t => {
  const f = fixture(t); f.store.update(s => { s.config.enabled = false; });
  const result = await f.engine().run({ preview: true }); assert.equal(result.results[0].count, 1); assert.deepEqual(f.store.load().requests, {}); assert.equal(f.stats().posts, 0); assert.equal(f.store.load().status.lastSuccess, null);
  await assert.rejects(f.engine().run(), /disabled/);
});
test("migration matches legacy date-only midnight events, preserves all IDs, and refuses a changing snapshot", async t => {
  const f = fixture(t); f.store.update(s => { s.config.enabled = false; });
  const legacy = { source_message_id: "m1", thread_id: "t1", kind: "deadline", start: "2026-11-05", end: "2026-11-06", timezone: "Asia/Tokyo", event_id: "legacy1", gmail_label_status: "applied" };
  const event = { id: "legacy1", summary: "Legacy deadline", start: { dateTime: "2026-11-05T00:00:00+09:00" }, end: { dateTime: "2026-11-06T00:00:00+09:00" }, visibility: "private" };
  assert.equal(legacyMatches(event, legacy), true); f.events.set("legacy1", event);
  const data = { schema: 3, records: { "CAL-OLD": legacy }, skipped: 8 };
  const deps = { execFile(_bin, _args, _opts, cb) { cb(null, JSON.stringify(data), ""); } };
  const result = await migrate(f.store, f.google, "/legacy", "/state.json", deps); assert.equal(result.complete, true); assert.equal(result.verified, 1); assert.equal(f.store.load().legacy["CAL-OLD"].eventId, "legacy1");
  f.events.clear(); assert.equal((await migrate(f.store, f.google, "/legacy", "/state.json", deps)).held, 1); assert.equal(f.store.load().legacy["CAL-OLD"].disposition, "missing");
  let reads = 0; await assert.rejects(migrate(f.store, f.google, "/legacy", "/state.json", { execFile(_b, _a, _o, cb) { cb(null, JSON.stringify({ ...data, skipped: reads++ }), ""); } }), /legacy_busy/);
  await assert.rejects(snapshot("/legacy", "/state.json", { execFile(_b, _a, _o, cb) { cb(new Error(), "", "legacy_busy"); } }), /legacy_busy/);
});
test("legacy timed receipts match equivalent RFC3339 instants while retaining time and zone change holds", () => {
  const receipt = { start: "2026-11-05T11:00:00+09:00", end: "2026-11-05T12:00:00+09:00", timezone: "Asia/Tokyo" }, original = structuredClone(receipt);
  for (const offset of [false, true]) {
    const event = { start: { dateTime: offset ? receipt.start : "2026-11-05T02:00:00Z", timeZone: "Asia/Tokyo" }, end: { dateTime: offset ? receipt.end : "2026-11-05T03:00:00.000Z", timeZone: "Asia/Tokyo" } };
    assert.equal(legacyMatches(event, receipt), true);
    assert.equal(legacyMatches({ ...event, end: { dateTime: "2026-11-05T03:01:00Z" } }, receipt), false);
    assert.equal(legacyMatches({ ...event, start: { ...event.start, timeZone: "UTC" } }, receipt), false);
  }
  assert.deepEqual(receipt, original);
});
test("reply headers on the first line or after CRLF cannot supply dates or links for registration", async t => {
  for (const header of ["On Monday, Sam wrote:", "   On Monday, Sam wrote:", "前のメールで山田さんは書きました：",
    "From: Sam <sender@example.test>\r\nSent: Last week", "From: Sam\n  Sent: Last week"]) {
    for (const prefix of ["", "Thank you!\r\n"]) {
      const active = p.activeText(prefix + header + "\r\n" + body);
      assert.equal(active, prefix.trim(), header);
    }
  }
  assert.equal(p.activeText("Keep this\r\n＞ Old date\r\n  > old meeting\r\nKeep that"), "Keep this\nKeep that");
  const f = fixture(t);
  f.setBody("On Monday, Sam wrote:\r\n" + body);
  assert.equal((await f.engine().run()).error, "invalid_plan");
  assert.equal(f.stats().posts + f.stats().labelWrites, 0);
});

test("long quoted multipart threads retain all originals and full fingerprints without repeating quotes in AI input", async () => {
  const { Mailbox } = require("../prototype/ai-reply/calendar/gmail.cjs"), quote = "Superseded quoted date 2025-09-18. ".repeat(600);
  const originals = Array.from({ length: 25 }, (_, i) => `Original ${i}: confirmed update 2026-11-05. https://join.example.test/${i}`);
  const raw = { id: "t1", messages: originals.map((active, i) => ({ id: `m${i}`, threadId: "t1", internalDate: String(NOW + i), labelIds: ["request"], payload: { parts: [
    { mimeType: "text/plain", body: { data: Buffer.from(`${active}\nOn Previous wrote:\n${quote}`).toString("base64url") } },
    { mimeType: "text/html", body: { data: Buffer.from(`<div>${active}</div><blockquote>${quote}</blockquote>`).toString("base64url") } }
  ] } })) };
  const box = new Mailbox({ call: async () => raw }, config), thread = await box.thread("t1"), prompt = p.prompt(thread, config, NOW);
  const records = JSON.parse(prompt.split("Records (oldest first): ")[1]);
  assert.deepEqual(records.map(m => m.activeText), originals);
  assert.deepEqual(records.map(m => m.messageId), raw.messages.map(m => m.id));
  assert.doesNotMatch(prompt, /Superseded quoted date/); assert.ok(Buffer.byteLength(prompt) < require("../prototype/ai-reply/native-host.cjs").MAX_FRAME);
  assert.ok(thread.messages.every(m => m.body.includes(quote)));
  const changed = structuredClone(thread); changed.messages[0].body += "changed quote";
  assert.notEqual(p.sourceFingerprint(thread), p.sourceFingerprint(changed));
  for (const message of raw.messages) for (const part of message.payload.parts) part.body.data = Buffer.from("x".repeat(50000)).toString("base64url");
  await assert.rejects(box.thread("t1"), /too_large/);
});
test("private state refuses symlinks, hardlinks, permissive leaves and content URLs", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-state-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const loose = path.join(root, "loose"); fs.mkdirSync(loose, { mode: 0o755 }); assert.throws(() => privateDirectory(loose), /storage_failed/);
  fs.symlinkSync(loose, path.join(root, "link")); assert.throws(() => privateDirectory(path.join(root, "link")), /storage_failed/);
  const file = path.join(root, "file"); fs.writeFileSync(file, "", { mode: 0o600 }); fs.linkSync(file, path.join(root, "hard")); assert.throws(() => privateFile(file), /storage_failed/);
  const store = new Store(path.join(root, "private")).open(); const state = store.load(); state.status.error = "https://private.example.test"; assert.throws(() => store.save(state), /storage_failed/); store.close();
});
test("private state permits system-owned intermediate symlinks only under non-writable system parents", t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-links-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "target"), link = path.join(root, "link"), directory = path.join(link, "private");
  fs.mkdirSync(target, { mode: 0o700 }); fs.mkdirSync(path.join(target, "private"), { mode: 0o700 }); fs.symlinkSync(target, link);
  const stat = fs.statSync, lstat = fs.lstatSync;
  let linkUid = 0, parentUid = 0, parentMode = 0o700;
  t.mock.method(fs, "statSync", (name, ...args) => {
    const value = stat(name, ...args);
    return name === root ? Object.assign(Object.create(value), { uid: parentUid, mode: (value.mode & ~0o777) | parentMode }) : value;
  });
  t.mock.method(fs, "lstatSync", (name, ...args) => {
    const value = lstat(name, ...args);
    return name === link ? Object.assign(Object.create(value), { uid: linkUid }) : value;
  });
  assert.doesNotThrow(() => privateDirectory(directory));
  linkUid = 42; assert.throws(() => privateDirectory(directory), /storage_failed/);
  linkUid = 0; parentUid = 42; assert.throws(() => privateDirectory(directory), /storage_failed/);
  parentUid = 0; parentMode = 0o722; assert.throws(() => privateDirectory(directory), /storage_failed/);
});
test("protocol restricts settings, commands, paths, and persisted AI configuration", () => {
  assert.equal(protocol.settings(config).account, config.account); assert.equal(protocol.reason("private-error"), protocol.reason("unknown")); assert.match(protocol.QUERY, /^in:anywhere/);
  for (const value of [{ ...config, intervalMinutes: 1 }, { ...config, account: "bad" }, { ...config, timezone: "bad" }, { ...config, body: "secret" }]) assert.throws(() => protocol.settings(value), /invalid_request/);
  assert.throws(() => protocol.ai({ provider: "codex", model: "--tool", effort: "" }), /invalid_request/);
  const req = { version: 1, type: "calendar", action: "status", id: "test" }; assert.equal(protocol.validate(req), req);
  for (const value of [{ ...req, action: "delete" }, { ...req, expectedAccount: "bad" }, { ...req, body: "private" }, { ...req, action: "save", settings: config, revision: -1 }, { ...req, action: "connect", clientId: "bad", clientSecret: "x" }, { ...req, action: "migrate", legacyRepo: "relative", legacyState: "/state" }]) assert.throws(() => protocol.validate(value), /invalid_request/);
  assert.equal(hash("same"), hash("same"));
  for (const code of ["model_unavailable", "invalid_output", "cli_failed", "not_authenticated"]) { assert.equal(safeError(new Error(code)), code); assert.match(protocol.reason(code), /AI/); }
});
test("Mail calendar registration rejects ambiguous label mappings before scanning or creating labels", async t => {
  const request = { id: "request", name: "Calendar" };
  for (const labels of [undefined, "Calendar", [request, request], [request, { ...request, name: "Calendared" }],
    [request, { ...request, name: "Other" }], [request, { ...request, id: "other" }],
    [{ ...request, id: ["request"] }], [{ name: "Calendar" }]]) {
    const f = fixture(t);
    const call = f.google.call;
    f.google.call = async (...args) => args[0] === "GET" && args[1].endsWith("/labels") ? { labels } : call(...args);
    assert.equal((await f.engine().run({ threadId: "t1", requestLabel: true })).error, "invalid_source");
    assert.equal(f.stats().reads + f.stats().aiCalls, 0);
    assert.ok(!f.calls.some(c => c.method === "POST"));
  }
});

test("a malformed queue page or the same Gmail message in two threads cannot authorize a sweep", async t => {
  for (const page of [{ messages: "invalid" }, { messages: [{ id: "m1", threadId: "t2" }] },
    { messages: [{ id: ["m1"], threadId: "t1" }] }, { messages: [], nextPageToken: 0 }]) {
    const f = fixture(t);
    const call = f.google.call;
    f.google.call = async (method, resource, params, data) => {
      if (resource.endsWith("/messages")) return params.pageToken ? page
        : { messages: [{ id: "m1", threadId: "t1" }], nextPageToken: "last" };
      return call(method, resource, params, data);
    };
    assert.equal((await f.engine().run()).error, "invalid_source");
    assert.equal(f.stats().reads + f.stats().posts + f.stats().labelWrites, 0);
  }
});

test("Gmail MIME reads preserve active HTML targets, exclude quoted URLs/drafts and paginate outside the inbox", async () => {
  const { Mailbox } = require("../prototype/ai-reply/calendar/gmail.cjs"); let pages = 0;
  const html = '<div>Confirmed <a href="https://join.example.test/?x=1&amp;pwd=secret)">Join</a><a href="javascript:alert(1)">ignore</a><a href="not a URL">ignore</a></div><blockquote>Old <a href="https://old.example.test/">old</a></blockquote>';
  const google = { async call(_method, resource, params) {
    if (resource.endsWith("/labels")) return { labels: [{ id: "request", name: "Calendar" }] };
    if (resource.endsWith("/messages")) { assert.equal(params.q, protocol.QUERY); return ++pages === 1 ? { messages: [{ id: "m1", threadId: "t1" }], nextPageToken: "page2" } : { messages: [{ id: "m1", threadId: "t1" }, { id: "m2", threadId: "t1" }] }; }
    if (resource.includes("/attachments/")) return { data: Buffer.from(html).toString("base64url") };
    return { id: "t1", messages: [{ id: "draft", threadId: "t1", labelIds: ["DRAFT"] }, { id: "m1", threadId: "t1", internalDate: "1", labelIds: ["request"], payload: { mimeType: "multipart/alternative", parts: [{ mimeType: "text/html", body: { attachmentId: "attachment1" } }] } }] };
  } };
  const box = await new Mailbox(google, config).labels(); assert.deepEqual((await box.queue()).get("t1"), ["m1", "m2"]);
  const thread = await box.thread("t1"); assert.equal(thread.messages.length, 1); assert.match(thread.messages[0].active, /Confirmed/); assert.deepEqual(thread.messages[0].urls, ["https://join.example.test/?x=1&pwd=secret)"]);
  assert.equal(box.authorized(thread, ["m1"]), true); assert.equal(p.decodeEntities("&#65;&#x42;&quot;&apos;&lt;&gt;"), 'AB"\'<>');
});
test("only active HTML links are offered for Calendar registration", async () => {
  const { Mailbox } = require("../prototype/ai-reply/calendar/gmail.cjs");
  const link = '<a href="https://old.example.test/">Old meeting</a>';
  const active = '<div>New meeting <a class="action" href = "https://current.example.test/?x=1&amp;y=2">Join</a></div>';
  for (const tail of [
    '<div class = "other gmail_quote">Old date ' + link + '</div>',
    '<section class=gmail_quote>Old date ' + link + '</section>',
    '<div class="gmail_quote_container">Old date ' + link + '</div>',
    '<div class="gmail_attr">Old date</div>' + link,
    '<div>On Tuesday, someone wrote:</div>' + link,
    '<div>&gt; Old date ' + link + '</div>',
    '<!-- Old date ' + link + ' -->', '<style>Old date ' + link + '</style>',
    '<script>Old date ' + link + '</script>',
    '<a data-href="https://old.example.test/">Unlinked</a>',
    '<span title=\' href="https://old.example.test/"\'>Unlinked</span>',
    '<a title=\' href="https://old.example.test/"\'>Unlinked</a>'
  ]) {
    const payload = { mimeType: "text/html", body: { data: Buffer.from(active + tail).toString("base64url") } };
    const box = new Mailbox({ call: async () => ({
      id: "t1", messages: [{ id: "m1", threadId: "t1", internalDate: "1", payload }]
    }) }, config);
    const message = (await box.thread("t1")).messages[0];
    assert.match(message.active, /New meeting/);
    assert.doesNotMatch(message.active, /Old date|Old meeting/);
    assert.deepEqual(message.urls, ["https://current.example.test/?x=1&y=2"], tail);
  }
  const html = '<a HREF=https://one.example.test/>One</a><a href=\'https://two.example.test/\'>Two</a>'
    + '<a href="https://user@other.example.test/">Credentials</a><a href="https://">Missing</a>';
  const box = new Mailbox({ call: async () => ({ id: "t1", messages: [{ id: "m1", threadId: "t1", internalDate: "1",
    payload: { mimeType: "text/html", body: { data: Buffer.from(html).toString("base64url") } }
  }] }) }, config);
  assert.deepEqual((await box.thread("t1")).messages[0].urls, ["https://one.example.test/", "https://two.example.test/"]);
});

function changeThreadResponse(f, change) {
  const call = f.google.call;
  f.google.call = async (...args) => {
    const response = await call(...args);
    if (args[1].endsWith("/threads/t1")) change(response.messages, f.stats().reads);
    return response;
  };
}

test("ambiguous Gmail message identities, labels or chronology block registration before AI", async t => {
  for (const patch of [
    { id: "m1" }, { id: ["m2"] }, { id: 2 }, { id: null }, { threadId: "other" },
    { internalDate: null }, { internalDate: "" }, { internalDate: "1.5" }, { internalDate: "1e4" },
    { internalDate: "8640000000000001" }, { labelIds: "DRAFT" }, { labelIds: [null] }, { payload: null }
  ]) {
    const f = fixture(t);
    changeThreadResponse(f, messages => messages.push({ ...messages[0], id: "m2", labelIds: [], ...patch }));
    assert.equal((await f.engine().run()).error, "invalid_source", JSON.stringify(patch));
    assert.equal(f.stats().aiCalls, 0);
    assert.equal(f.stats().posts + f.stats().labelWrites, 0);
    assert.deepEqual(f.stats().labels, ["request"]);
  }
  assert.match(protocol.REASONS.invalid_source, /Gmail/);
});

test("an incomplete Gmail MIME tree cannot hide a later cancellation or supply evidence", async t => {
  for (const patch of [{ parts: [null] }, { parts: "broken" }, { parts: [{}] }, { filename: 1 },
    { parts: [{ mimeType: "multipart/alternative" }] }, { parts: [{ mimeType: "multipart/mixed", parts: [] }] },
    { headers: "bad" }, { headers: [{ name: "Subject", value: ["Confirmed"] }] }]) {
    const f = fixture(t);
    changeThreadResponse(f, messages => Object.assign(messages[0].payload, patch));
    assert.equal((await f.engine().run()).error, "invalid_source");
    assert.equal(f.stats().aiCalls + f.stats().posts + f.stats().labelWrites, 0);
  }
});

test("corrupt or conflicting Gmail MIME bodies cannot supply Calendar evidence", async t => {
  const data = Buffer.from(body).toString("base64url");
  for (const bad of [
    { data: data + "===" }, { data: "eB" }, { data: "eA=" }, { data: "eA==QQ" },
    { data: Buffer.concat([Buffer.from(body), Buffer.from([0xff])]).toString("base64url") },
    { data, size: Buffer.byteLength(body) - 1 }, { data, size: String(Buffer.byteLength(body)) },
    { data, attachmentId: "remote" }, { attachmentId: ["remote"] }
  ]) {
    const f = fixture(t);
    changeThreadResponse(f, messages => { messages[0].payload.body = bad; });
    assert.equal((await f.engine().run()).error, "invalid_source");
    assert.equal(f.stats().aiCalls + f.stats().posts + f.stats().labelWrites, 0);
  }
});

test("Gmail text part sizes are byte counts checked both before and after external reads", async () => {
  const { Mailbox } = require("../prototype/ai-reply/calendar/gmail.cjs");
  const value = "日本語a", bytes = Buffer.from(value), size = bytes.length;
  const info = { attachmentId: "remote", data: "", size };
  let response = { size, data: bytes.toString("base64url") }, fetches = 0;
  const box = new Mailbox({ async call(_method, path) {
    if (path.endsWith("/attachments/remote")) { fetches++; return response; }
    return { id: "t1", messages: [{ id: "m1", threadId: "t1", internalDate: "1", payload: {
      mimeType: "Text/Plain", body: info
    } }] };
  } }, config);
  const read = async () => (await box.thread("t1")).messages[0].body;
  assert.equal(await read(), value);
  response.data += "==";
  assert.equal(await read(), value);
  response.size++;
  await assert.rejects(read(), /invalid_source/);
  response.size = size;
  info.size--;
  await assert.rejects(read(), /invalid_source/);
  info.size = 2 * 1024 * 1024 + 1;
  await assert.rejects(read(), /too_large/);
  assert.equal(fetches, 4);
  delete info.attachmentId;
  info.data = "A".repeat(3 * 1024 * 1024);
  delete info.size;
  await assert.rejects(read(), /too_large/);
});

test("a conflicting message identity on the pre-write reread cannot advance a registration", async t => {
  const f = fixture(t);
  changeThreadResponse(f, (messages, reads) => {
    if (reads > 1) messages.push({ ...messages[0], labelIds: ["DRAFT"] });
  });
  assert.equal((await f.engine().run()).error, "invalid_source");
  assert.equal(f.stats().aiCalls, 1);
  assert.equal(f.stats().posts + f.stats().labelWrites, 0);
});

test("thread reconstruction orders every message and treats newer unlabeled replies as source changes", async () => {
  const { Mailbox } = require("../prototype/ai-reply/calendar/gmail.cjs"); let newer = "The original date is cancelled.";
  const message = (id, time, body, labels) => ({ id, threadId: "t1", internalDate: String(time), labelIds: labels, payload: { mimeType: "text/plain", headers: [], body: { data: Buffer.from(body).toString("base64url") } } });
  const google = { async call() { return { id: "t1", messages: [message("m2", 200, newer, []), message("m1", 100, body, ["request"])] }; } };
  const box = new Mailbox(google, config), first = await box.thread("t1"); assert.deepEqual(first.messages.map(m => m.id), ["m1", "m2"]);
  assert.throws(() => p.extract(answer(), first, config, NOW), /invalid_plan/);
  assert.equal(p.extract({ status: "hold", reason: "changed_or_cancelled", complete: true, latestMessageId: "m2", occurrences: [] }, first, config, NOW).hold, "changed_or_cancelled");
  const fingerprint = p.sourceFingerprint(first); first.messages[0].labels.push("done"); assert.equal(p.sourceFingerprint(first), fingerprint);
  newer = "Confirmed a different date."; assert.notEqual(p.sourceFingerprint(await box.thread("t1")), fingerprint);
});
test("legacy midnight all-day registrations are adopted; legacy tombstones suppress recreation", async t => {
  const f = fixture(t, { plan: answer([occurrence({ kind: "deadline", title: "Submit", start: "2026-11-05", end: "2026-11-06" })]) });
  const event = { id: "old-event", summary: "【締切】Submit", start: { dateTime: "2026-11-05T00:00:00+09:00" }, end: { dateTime: "2026-11-06T00:00:00+09:00" }, visibility: "private", transparency: "transparent", description: "Existing details" };
  f.events.set(event.id, event);
  f.store.update(s => { s.legacy.old = { threadId: "t1", sourceId: "m1", kind: "deadline", start: "2026-11-05", end: "2026-11-06", timezone: "Asia/Tokyo", eventId: event.id, payloadHash: p.payloadHash(event), verified: true }; });
  assert.equal((await f.engine().run()).error, null); assert.equal(f.stats().posts, 0);
  f.setLabels(["request"]); f.store.update(s => { s.requests = {}; s.legacy.old.verified = false; s.legacy.old.disposition = "cancelled"; }); f.events.get(event.id).status = "cancelled";
  assert.equal((await f.engine().run()).error, "legacy_event_changed"); assert.equal(f.stats().posts, 0);
});
test("same title/time without source context cannot silently adopt an unrelated event", async t => {
  const f = fixture(t), thread = await new (require("../prototype/ai-reply/calendar/gmail.cjs").Mailbox)(f.google, config).thread("t1");
  const fields = p.extract(answer(), thread, config, NOW).planned[0].fields;
  f.events.set("unrelated", { id: "unrelated", ...fields, description: "A different meeting without the current source links" });
  assert.equal((await f.engine().run()).error, "likely_duplicate"); assert.equal(f.stats().posts, 0); assert.equal(f.stats().labelWrites, 0);
  f.events.get("unrelated").description = "https://zoom.example.test/j/123?pwd=PRIVATE-other";
  assert.equal((await f.engine().run({ retry: true })).error, "likely_duplicate");
});
test("new labeled message IDs cannot bypass a completed event's deletion or modification", async t => {
  const f = fixture(t); await f.engine().run(); f.setLabels(["request"]);
  f.store.update(s => { const key = Object.keys(s.requests)[0]; s.requests["previous-target-set"] = s.requests[key]; delete s.requests[key]; });
  const event = [...f.events.values()][0]; event.description = "User changed these details";
  assert.equal((await f.engine().run()).error, "event_changed"); f.events.clear();
  assert.equal((await f.engine().run({ retry: true })).error, "event_changed"); assert.equal(f.stats().posts, 1);
});
test("a completed source receipt identifies an unchanged adopted event for a later target set", async t => {
  const f = fixture(t); await f.engine().run(); f.setLabels(["request"]);
  f.store.update(s => { const key = Object.keys(s.requests)[0]; s.requests["previous-target-set"] = s.requests[key]; delete s.requests[key]; });
  assert.equal((await f.engine().run()).error, null); assert.equal(f.stats().posts, 1); assert.equal(f.stats().labelWrites, 2);
});
test("completion-label removal re-verifies receipts without AI; changed completed sources retain receipts", async t => {
  const f = fixture(t); await f.engine().run(); const id = [...f.events.keys()][0];
  f.setLabels(["request"]); assert.equal((await f.engine().run()).error, null); assert.equal(f.stats().posts, 1); assert.equal(f.stats().aiCalls, 1); assert.equal(f.stats().labelWrites, 2);
  f.setLabels(["request"]); f.setBody(body + "\nA new confirmed date.");
  assert.equal((await f.engine().run()).error, "source_changed");
  const job = Object.values(f.store.load().requests)[0]; assert.equal(job.entries[0].eventId, id); assert.equal(job.entries[0].state, "verified"); assert.equal(job.reason, "source_changed");
  f.events.clear(); assert.equal((await f.engine().run()).error, "source_changed"); assert.equal(f.stats().posts, 1);
});
test("label-stage source/account failures retain their exact cause and pending completion state", async t => {
  const f = fixture(t), call = f.google.call;
  f.google.call = async (method, resource, ...args) => {
    if (resource.endsWith("/messages/batchModify")) throw new Error("access_denied");
    return call(method, resource, ...args);
  };
  assert.equal((await f.engine().run()).error, "access_denied");
  assert.equal(Object.values(f.store.load().requests)[0].state, "label_pending"); assert.equal(Object.values(f.store.load().requests)[0].reason, "access_denied");
  f.google.call = call; assert.equal((await f.engine().run()).error, null); assert.equal(f.stats().posts, 1);
  f.setLabels(["request"]); let reads = 0;
  f.google.call = async (method, resource, ...args) => {
    if (resource.endsWith("/threads/t1") && ++reads === 4) f.setBody(body + "\nChanged during labeling.");
    return call(method, resource, ...args);
  };
  assert.equal((await f.engine().run()).error, "source_changed"); assert.equal(f.stats().posts, 1);
});
test("a start that passes during live checks never authorizes a new past event", async t => {
  let now = NOW;
  const f = fixture(t, { now: () => now, onRead: count => { if (count === 3) now = Date.parse("2026-11-05T02:00:00Z"); } });
  assert.equal((await f.engine().run()).error, "past_only"); assert.equal(f.stats().posts, 0); assert.equal(f.stats().labelWrites, 0);
  assert.equal((await f.engine().run()).error, "past_only");
});
test("an error alongside event data cannot confirm an insert or authorize another one", async t => {
  const f = fixture(t);
  const call = f.google.call;
  f.google.call = async (...args) => {
    const result = await call(...args);
    return args[0] === "GET" && args[1].includes("/events/") ? { ...result, error: "private" } : result;
  };
  for (let i = 0; i < 2; i++) {
    assert.equal((await f.engine().run({ retry: true })).error, "verification_failed");
    assert.equal(f.stats().posts, 1);
    assert.equal(f.stats().labelWrites, 0);
  }
  f.google.call = call;
  assert.equal((await f.engine().run({ retry: true })).error, null);
  assert.equal(f.stats().posts, 1);
  assert.equal(f.stats().labelWrites, 1);
});

test("incomplete Calendar screening pages cannot authorize a new event, including on a live recheck", async t => {
  for (const page of [{}, { items: "" }, { items: [null] }, { items: [{ id: ["event"] }] },
    { items: [], error: "private" }, { items: [{ id: "event", error: "private" }] },
    { items: [{ id: "one" }, { id: "one" }] }, { items: [], nextPageToken: 0 }]) {
    const f = fixture(t);
    const call = f.google.call;
    let scans = 0;
    f.google.call = async (method, resource, params, data) => {
      if (method === "GET" && resource.endsWith("/events") && params?.timeMin && ++scans === 2) return page;
      return call(method, resource, params, data);
    };
    assert.equal((await f.engine().run()).error, "invalid_calendar");
    assert.equal(f.stats().posts + f.stats().labelWrites, 0);
    assert.equal(Object.values(f.store.load().requests)[0].entries[0].state, "prepared");
    assert.equal((await f.engine().run()).error, null);
    assert.equal(f.stats().posts, 1);
  }
});

test("contradictory Calendar views of one event cannot hide a duplicate before insertion", async t => {
  for (const [phase, change] of [[1, { status: "cancelled" }], [2, { status: "cancelled" }],
    [2, { summary: "Unrelated" }], [1, { extendedProperties: { private: { kosajiThread: "other" } } }]]) {
    const f = fixture(t);
    const existing = {
      id: "same-event", summary: "AGT2 Zoom", status: "confirmed",
      start: { dateTime: "2026-11-05T02:00:00Z" }, end: { dateTime: "2026-11-05T03:00:00Z" }
    };
    const call = f.google.call;
    const scans = { near: 0, own: 0 };
    f.google.call = async (method, resource, params, data) => {
      if (method === "GET" && resource.endsWith("/events")) {
        const view = params.timeMin ? "near" : "own";
        if (++scans[view] === phase) return { items: [params.timeMin ? existing : { ...existing, ...change }] };
      }
      return call(method, resource, params, data);
    };
    assert.equal((await f.engine().run()).error, "invalid_calendar");
    assert.equal(f.stats().posts + f.stats().labelWrites, 0);
    assert.deepEqual(f.stats().labels, ["request"]);
  }
});

test("Calendar event pagination keeps distinct matches and rejects repeated IDs on later pages", async t => {
  const engine = fixture(t).engine();
  let second = "two";
  engine.google.call = async (_method, _resource, params) => params.pageToken === "more"
    ? { items: [{ id: second }] } : { items: [{ id: "one" }], nextPageToken: "more" };
  assert.deepEqual(await engine.eventPages({}), [{ id: "one" }, { id: "two" }]);
  second = "one";
  await assert.rejects(engine.eventPages({}), /invalid_calendar/);
});

test("bounded page traversal and post-label spam/trash checks fail closed", async t => {
  const f = fixture(t), engine = f.engine(); engine.eventsRoot = "/events";
  f.google.call = async () => ({ items: [], nextPageToken: "repeated" }); await assert.rejects(engine.eventPages({}), /too_large/);
  const { Mailbox } = require("../prototype/ai-reply/calendar/gmail.cjs");
  const box = new Mailbox({ call: async () => ({ messages: [], nextPageToken: "repeated" }) }, config); await assert.rejects(box.queue(), /too_large/);
  const moved = new Mailbox({}, config); moved.requestLabel = "request"; moved.doneLabel = "done";
  assert.equal(moved.completed({ messages: [{ id: "m1", labels: ["done", "TRASH"] }] }, ["m1"]), false);
});
test("preflight shares only the thread snapshot and re-reads live context before every insertion", async t => {
  const f = fixture(t, { plan: answer([occurrence(), occurrence({ start: "2026-11-06T11:00:00+09:00", end: "2026-11-06T12:00:00+09:00" })]) });
  assert.equal((await f.engine().run()).error, null);
  const own = f.calls.filter(call => call?.params?.privateExtendedProperty); assert.equal(own.length, 3);
  const posts = f.calls.flatMap((call, index) => call?.method === "POST" && call.resource.endsWith("/events") ? [index] : []);
  for (let i = 0; i < posts.length; i++) assert.ok(f.calls.slice(i ? posts[i-1]+1 : 0, posts[i]).some(call => call?.params?.privateExtendedProperty));
});
test("a failed preflight waits for its bounded read group and leaves no prepared writes", async t => {
  const dates = Array.from({ length: 6 }, (_, i) => occurrence({ start: `2026-11-${10 + i}`, end: `2026-11-${11 + i}`, kind: "deadline" }));
  const f = fixture(t, { plan: answer(dates) });
  const call = f.google.call;
  let active = 0, peak = 0, count = 0;
  f.google.call = async (method, resource, params, data) => {
    if (!params?.timeMin) return call(method, resource, params, data);
    const index = count++;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, index ? 10 : 1));
    active--;
    if (!index) throw new Error("timeout");
    return { items: [] };
  };
  const result = await f.engine().run();
  assert.equal(result.error, "timeout");
  assert.deepEqual({ active, peak, count }, { active: 0, peak: 4, count: 4 });
  assert.equal(f.stats().posts, 0);
  assert.equal(f.stats().labelWrites, 0);
  assert.deepEqual(Object.values(f.store.load().requests)[0].entries, []);
});
test("parallel final event reads are bounded and all in-flight reads settle before a failure returns", async t => {
  const f = fixture(t), engine = f.engine(); engine.eventsRoot = "/events";
  const event = { summary: "Meeting", start: { dateTime: "2026-11-05T02:00:00Z" }, end: { dateTime: "2026-11-05T03:00:00Z" } };
  const entries = Array.from({ length: 10 }, (_, i) => ({ eventId: `event${i}`, state: "verified", adopted: true, payloadHash: p.payloadHash(event) }));
  let active = 0, peak = 0, calls = 0, fail = true;
  f.google.call = async (_method, resource) => {
    calls++; active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, resource.endsWith("event0") ? 1 : 5)); active--;
    const id = resource.split("/").at(-1); return { ...event, id, ...(fail && id === "event0" ? { summary: "Changed" } : {}) };
  };
  await assert.rejects(engine.verifySet(entries), /event_changed/); assert.equal(active, 0); assert.equal(peak, 4); assert.equal(calls, 4);
  fail = false; calls = 0; peak = 0; await engine.verifySet(entries); assert.equal(active, 0); assert.equal(peak, 4); assert.equal(calls, 10);
});
test("a transient failure after retrying a held source is retried by the next scheduled run", async t => {
  const f = fixture(t, { plan: { status: "hold", reason: "ambiguous", complete: true, latestMessageId: "m1", occurrences: [] } });
  await f.engine().run(); const retry = new Engine(f.store, f.google, async () => { throw new Error("cli_failed"); }, { now: () => NOW });
  assert.equal((await retry.run({ retry: true })).error, "cli_failed"); f.options.plan = answer();
  assert.equal((await f.engine().run()).error, null); assert.equal(f.stats().posts, 1);
});
test("the receipt limit blocks new records but permits recovery of an existing held request", async t => {
  const f = fixture(t), key = hash([config.account, config.calendarId, "t1", ["m1"]]);
  f.store.update(s => { for (let i = 0; i < 5000; i++) s.requests[`old${i}`] = { threadId: `old${i}`, targets: [], entries: [], state: "held", reason: "ambiguous", sourceHash: null, updatedAt: NOW }; });
  assert.equal((await f.engine().run()).error, "storage_failed"); assert.equal(Object.keys(f.store.load().requests).length, 5000); assert.equal(f.stats().posts, 0);
  f.options.plan = { status: "hold", reason: "ambiguous", complete: true, latestMessageId: "m1", occurrences: [] };
  assert.equal((await f.engine().run()).error, "storage_failed"); assert.equal(Object.keys(f.store.load().requests).length, 5000); f.options.plan = answer();
  f.store.update(s => { delete s.requests.old0; s.requests[key] = { threadId: "t1", targets: ["m1"], entries: [], state: "held", reason: "ambiguous", sourceHash: null, updatedAt: NOW }; });
  assert.equal((await f.engine().run({ retry: true })).error, null); assert.equal(f.stats().posts, 1); assert.equal(Object.keys(f.store.load().requests).length, 5000);
});
