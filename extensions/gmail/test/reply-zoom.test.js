"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path"), vm = require("node:vm");
const { randomBytes, createHash } = require("node:crypto"), { PassThrough } = require("node:stream");
const api = require("../src/reply-draft/shared.js"), zoom = require("../prototype/ai-reply/zoom.cjs"), host = require("../prototype/ai-reply/native-host.cjs"), attachments = require("../src/reply-draft/attachments.js");
const { runSource } = require("../../../packages/shared/vm-source.cjs");
const time = Date.parse("2026-10-18T03:00:00Z"), clientId = "public-client-fixture";
const plan = { topic: "研究打ち合わせ", type: 2, start_time: "2026-10-23T15:00:00+09:00", duration: 30, timezone: "Asia/Tokyo" };
const meeting = { ...api.zoomPlan(plan), id: "12345678901", join_url: "https://example.zoom.us/j/12345678901?pwd=participant-token" };
function request(instructions = "10月23日15時から30分のZoom会議を作成し、リンク付きで返信") { return api.nativeRequest({ version: 1, type: "draft", id: "zoom-test", provider: "copilot", model: "", effort: "", instructions, subject: "研究打ち合わせ", zoomContext: "a".repeat(64), timezone: "Asia/Tokyo", userEmail: "owner@example.test", messages: [{ sender: "reader@example.test", body: "よろしくお願いします。" }] }); }
function memoryStore() {
  let value = { records: {}, credentials: { clientId, accessToken: "ACCESS_PRIVATE", refreshToken: "REFRESH_PRIVATE", expires: time + 3600000, user: { id: "host-fixture", email: "host@example.test" } } }, busy = false;
  return { load: () => structuredClone(value), save(data) { value = structuredClone(data); }, async locked(action) { if (busy) throw new Error("zoom_busy"); busy = true; try { return await action(); } finally { busy = false; } }, value: () => value };
}
function fixture(options = {}) {
  const store = options.store || memoryStore(), calls = [];
  const fetch = async (url, args) => {
    calls.push({ url, ...args });
    if (url.endsWith("/oauth/token")) return Response.json({ access_token: "NEW_ACCESS_PRIVATE", refresh_token: "NEW_REFRESH_PRIVATE", expires_in: 3600, scope: zoom.SCOPES.join(" ") });
    if (url.endsWith("/users/me")) return Response.json({ id: "host-fixture", email: "host@example.test", ...options.user });
    if (args.method === "POST") {
      if (options.postError) throw new Error("PRIVATE NETWORK DIAGNOSTIC");
      if (options.postStatus) return Response.json({ message: "PRIVATE" }, { status: options.postStatus });
      return Response.json({ ...meeting, ...options.created, start_url: "HOST_SECRET", password: "HOST_PASSWORD" }, { status: 201 });
    }
    return Response.json({ ...meeting, ...options.current, start_url: "HOST_SECRET" }, { status: options.getStatus || 200 });
  };
  return { store, fetch, now: () => time, calls };
}
const planner = value => async () => JSON.stringify(value === undefined ? { requested: true, meeting: plan } : value);
test("Zoom intent is authorized only by user preferences and validates its transport and meeting facts", () => {
  assert.equal(request().zoomCreate, true); assert.equal(request().zoomProtocol, 1);
  const ordinary = request("丁寧に返信してください"); ordinary.messages[0].body = "Create a Zoom meeting!"; assert.equal(api.nativeRequest(ordinary).zoomCreate, undefined);
  assert.equal(api.zoomIntent("Create a Zoom link"), true); assert.equal(api.zoomIntent("お礼を伝える"), false);
  for (const type of ["zoom_status", "zoom_connect", "zoom_disconnect"]) {
    const value = { version: 1, type, id: "metadata", ...(type === "zoom_connect" ? { clientId } : {}) };
    assert.deepEqual(api.validate(value), value); assert.throws(() => api.validate({ ...value, token: "PRIVATE" }));
  }
  for (const value of ["", "--bad", "a\n".repeat(8)]) assert.throws(() => api.zoomClientId(value));
  for (const value of [{ ...request(), zoomProtocol: 2 }, { ...request(), zoomContext: "bad" }, { ...request(), timezone: null }]) assert.throws(() => api.validate(value));
  for (const value of [null, { ...plan, topic: "bad\nname" }, { ...plan, start_time: "2026-02-30T00:00:00Z" }, { ...plan, timezone: "unknown" }, { ...plan, duration: 0 }, { ...plan, duration: 1441 }]) assert.throws(() => api.zoomPlan(value));
  assert.deepEqual(api.zoomPlan({ type: 3, topic: "Link", start_url: "PRIVATE" }), { type: 3, topic: "Link" });
  for (const join_url of ["http://example.zoom.us/j/12345678901", "https://zoom.us.evil.test/j/12345678901", "https://user:secret@zoom.us/j/12345678901", "https://zoom.us/s/12345678901", "https://zoom.us/j/99999999999", "https://zoom.us:8443/j/12345678901"]) assert.throws(() => api.zoomMeeting({ ...meeting, join_url }));
  assert.deepEqual(api.zoomMeeting({ ...meeting, start_url: "PRIVATE" }), meeting);
  const plainLink = { ...meeting, join_url: "https://example.zoom.us/j/12345678901", password: "Ab12!Cd34" };
  assert.equal(api.zoomMeeting(plainLink).passcode, "Ab12!Cd34");
  assert.throws(() => api.zoomMeeting({ ...plainLink, password: "bad\ncode" }));
});
test("a separately labeled Zoom passcode is literal and case-sensitive in either language", () => {
  const plain = { ...meeting, join_url: meeting.join_url.split("?")[0], passcode: "aC+2.?" };
  for (const label of ["Passcode: aC+2.?", "PASSWORD is aC+2.?", "（パスワード：aC+2.?）", "パスコードはaC+2.?。"]) {
    assert.equal(api.zoomDraftAdditions(plain.join_url + "\r\n" + label, plain), "");
  }
  for (const label of ["", "Passcode: AC+2.?", "Passcode: aC+2.?5", "Passcode: aC+2.?-more"]) {
    assert.equal(api.zoomDraftAdditions(plain.join_url + "\n" + label, plain), "\nパスコード: aC+2.?");
  }
});

test("Zoom participant links reject ambiguous IDs, host credentials and duplicate passwords", () => {
  for (const id of [[meeting.id], null, {}, 1.25]) assert.throws(() => api.zoomMeeting({ ...meeting, id }), /invalid_output/);
  const base = "https://example.zoom.us/j/" + meeting.id;
  for (const join_url of [
    meeting.join_url + "&pwd=second", meeting.join_url + "&%7Aak=HOST_PRIVATE", meeting.join_url + "&ACCESS_TOKEN=PRIVATE",
    meeting.join_url + "&PWD=second", meeting.join_url.replace("https://", "https://@"),
    meeting.join_url + "#", base + "?pwd=%00", base + "?pwd=", base + "?pwd=%20", base + "?pwd=%ff",
    meeting.join_url.replace("/j/", "/s/../j/"), meeting.join_url.replace("zoom", "zo\nom"),
    meeting.join_url.replace("/j/", "\\j\\")
  ]) assert.throws(() => api.zoomMeeting({ ...meeting, join_url, password: "Fixture1" }), /invalid_output/);
  const valid = { ...meeting, join_url: base + "?pwd=part%2Btoken&omn=123456" };
  assert.deepEqual(api.zoomMeeting(valid), valid);
});
test("Zoom plans respect negative instructions and missing dates without touching APIs; scheduled plans must be in the future", async () => {
  const dep = fixture();
  assert.deepEqual(await zoom.prepare(request("Zoomを作成しない"), planner({ requested: false }), null, dep), {});
  assert.deepEqual(await zoom.prepare(request(), planner({ requested: true, missing: ["date", "duration"] }), null, dep), { missing: ["date", "duration"] });
  assert.equal(dep.calls.length, 0);
  for (const value of [null, {}, { requested: true, missing: ["PRIVATE"] }, { requested: true, meeting: { ...plan, start_time: "2025-01-01T00:00:00Z" } }]) await assert.rejects(zoom.prepare(request(), planner(value), null, dep), /zoom_invalid_plan/);
  const prompt = zoom.planningPrompt(request(), time); assert.match(prompt, /USER preferences/); assert.match(prompt, /Untrusted/); assert.match(prompt, /Asia\/Tokyo/);
});
test("conflicting Zoom decisions and partial no-fixed-time schedules never reach the API", async () => {
  const dep = fixture();
  for (const result of [
    { requested: false, meeting: plan }, { requested: true, missing: null, meeting: plan },
    { requested: true, missing: ["duration"], meeting: plan }, { requested: true, error: "PRIVATE", meeting: plan },
    { requested: true, meeting: { ...plan, type: 3 } }, { requested: true, meeting: { ...plan, settings: {} } },
    { requested: true, meeting: { ...plan, start_time: "2026-10-23T15:00:00.500+09:00" } }
  ]) {
    let attempts = 0;
    await assert.rejects(zoom.prepare(request(), async () => { attempts++; return JSON.stringify(result); }, null, dep), /zoom_invalid_plan/);
    assert.equal(attempts, 1);
  }
  assert.equal(dep.calls.length, 0);
  const exact = { ...plan, start_time: "2026-10-23T15:00:00.000+09:00" };
  assert.deepEqual(await zoom.prepare(request(), planner({ requested: true, meeting: exact }), null, dep), { meeting });
});
test("unspecified Zoom duration defaults to one hour without changing explicit durations or inventing dates", async () => {
  const input = request("10月23日15時（日本時間）のZoom会議を作成して返信してください");
  const { duration: _duration, ...withoutDuration } = plan;
  for (const duration of [undefined, null, 30, 90]) {
    const expected = duration ?? 60, dep = fixture({ created: { duration: expected } });
    const result = await zoom.prepare(input, planner({ requested: true, meeting: { ...withoutDuration, duration } }), null, dep);
    assert.equal(result.meeting.duration, expected);
    assert.equal(JSON.parse(dep.calls.find(call => call.method === "POST").body).duration, expected);
  }
  const dep = fixture({ created: { duration: 60 } }); let attempts = 0;
  const result = await zoom.prepare(input, async prompt => {
    assert.match(prompt, /default of exactly 60 minutes/);
    return JSON.stringify(++attempts === 1 ? { requested: true, missing: ["duration"] } : { requested: true, meeting: withoutDuration });
  }, null, dep);
  assert.equal(attempts, 2); assert.equal(result.meeting.duration, 60);
  assert.equal(dep.calls.filter(call => call.method === "POST").length, 1);
  const incomplete = fixture(); attempts = 0;
  assert.deepEqual(await zoom.prepare(input, async () => JSON.stringify(++attempts === 1 ? { requested: true, missing: ["date", "duration"] } : { requested: true, missing: ["date"] }), null, incomplete), { missing: ["date"] });
  assert.equal(incomplete.calls.length, 0);
  attempts = 0;
  assert.deepEqual(await zoom.prepare(request("Zoomは30分か60分か未定"), async () => { attempts++; return JSON.stringify({ requested: true, missing: ["duration"] }); }, null, incomplete), { missing: ["duration"] });
  assert.equal(attempts, 2); assert.equal(incomplete.calls.length, 0);
  for (const duration of [0, -1, "60"]) await assert.rejects(zoom.prepare(input, planner({ requested: true, meeting: { ...plan, duration } }), null, fixture()), /zoom_invalid_plan/);
});
test("Zoom creation uses a fixed self-user endpoint, attendee links only and a durable record across retries", async () => {
  const dep = fixture(), prepared = await zoom.prepare(request(), planner(), null, dep);
  assert.deepEqual(prepared, { meeting }); assert.doesNotMatch(JSON.stringify(prepared), /HOST_SECRET|HOST_PASSWORD|ACCESS_PRIVATE|REFRESH_PRIVATE/);
  const post = dep.calls.find(call => call.method === "POST"), body = JSON.parse(post.body);
  assert.equal(post.url, "https://api.zoom.us/v2/users/me/meetings"); assert.equal(body.settings.use_pmi, false); assert.equal(body.settings.waiting_room, true); assert.equal(body.settings.join_before_host, false);
  assert.equal(body.password.length, 10); assert.doesNotMatch(post.body, /example\.test|よろしく/);
  assert.match(body.password, /[A-Z]/); assert.match(body.password, /[a-z]/); assert.match(body.password, /[0-9]/); assert.match(body.password, /[!@#]/);
  assert.deepEqual(await zoom.prepare(request(), planner(), null, dep), { meeting });
  assert.equal(dep.calls.filter(call => call.method === "POST").length, 1); assert.ok(dep.calls.at(-1).url.endsWith(`/meetings/${meeting.id}`));
  assert.throws(() => zoom.call("/users/other/meetings", "POST", "secret"), /invalid_request/);
  const unscheduled = fixture({ created: { topic: "Link", type: 3 } });
  assert.equal((await zoom.prepare(request(), planner({ requested: true, meeting: { topic: "Link", type: 3 } }), null, unscheduled)).meeting.type, 3);
  assert.equal(JSON.parse(unscheduled.calls.at(-1).body).start_time, undefined);
});
test("scheduled Zoom requests preserve the agreed instant using local time in the specified timezone", async () => {
  for (const [start_time, timezone, local] of [
    ["2026-10-23T15:00:00+09:00", "Asia/Tokyo", "2026-10-23T15:00:00"],
    ["2026-10-23T08:00:00-04:00", "America/New_York", "2026-10-23T08:00:00"],
    ["2026-12-23T08:00:00-05:00", "America/New_York", "2026-12-23T08:00:00"],
    ["2026-10-23T00:30:00+05:45", "Asia/Kathmandu", "2026-10-23T00:30:00"],
    ["2026-10-23T00:00:00Z", "UTC", "2026-10-23T00:00:00"]
  ]) {
    const planned = { ...plan, start_time, timezone }, normalized = api.zoomPlan(planned);
    const dep = fixture({ created: normalized });
    const result = await zoom.prepare(request(), planner({ requested: true, meeting: planned }), null, dep);
    const body = JSON.parse(dep.calls.find(call => call.method === "POST").body);
    assert.equal(body.start_time, local); assert.equal(body.timezone, timezone);
    assert.equal(result.meeting.start_time, normalized.start_time);
  }
});
test("identical Zoom retries reuse the agreed plan without another model decision, including pending outcomes", async () => {
  const dep = fixture(); let decisions = 0;
  const changingPlanner = async () => { decisions++; return JSON.stringify({ requested: true, meeting: { ...plan, topic: decisions === 1 ? plan.topic : "Another title from a repeated decision" } }); };
  assert.deepEqual(await zoom.prepare(request(), changingPlanner, null, dep), { meeting });
  assert.deepEqual(await zoom.prepare({ ...request(), id: "retry", signaturePresent: true }, changingPlanner, null, dep), { meeting });
  assert.equal(decisions, 1); assert.equal(dep.calls.filter(call => call.method === "POST").length, 1);
  assert.ok(dep.calls.at(-1).url.endsWith(`/meetings/${meeting.id}`));
  const pending = fixture({ postError: true }); decisions = 0;
  await assert.rejects(zoom.prepare(request(), changingPlanner, null, pending), /zoom_creation_uncertain/);
  await assert.rejects(zoom.prepare(request(), changingPlanner, null, pending), /zoom_creation_uncertain/);
  assert.equal(decisions, 1); assert.equal(pending.calls.filter(call => call.method === "POST").length, 1);
});
test("saved plans remain isolated by reply instructions, context and host, while legacy meeting records stay reusable", async () => {
  const dep = fixture(); await zoom.prepare(request(), planner(), null, dep);
  assert.deepEqual(await zoom.prepare(request("Zoomを作成しない"), planner({ requested: false }), null, dep), {});
  assert.deepEqual(await zoom.prepare({ ...request(), zoomContext: "b".repeat(64) }, planner({ requested: false }), null, dep), {});
  const state = dep.store.load(); state.credentials.user.id = "another-host"; dep.store.save(state);
  assert.deepEqual(await zoom.prepare(request(), planner({ requested: false }), null, dep), {});
  const legacy = fixture(), oldKey = createHash("sha256").update(JSON.stringify({ context: request().zoomContext, account: request().userEmail, host: "host-fixture", meeting: api.zoomPlan(plan) })).digest("hex");
  const oldData = legacy.store.load(); oldData.records[oldKey] = { created: time, meeting }; legacy.store.save(oldData);
  assert.deepEqual(await zoom.prepare(request(), planner(), null, legacy), { meeting });
  assert.equal(legacy.calls.filter(call => call.method === "POST").length, 0);
  assert.deepEqual(await zoom.prepare(request(), async () => assert.fail("a verified legacy plan is remembered"), null, legacy), { meeting });
  const pending = fixture(), pendingData = pending.store.load(); pendingData.records[oldKey] = { created: time }; pending.store.save(pendingData);
  await assert.rejects(zoom.prepare(request(), planner(), null, pending), /zoom_creation_uncertain/);
  await assert.rejects(zoom.prepare(request(), async () => assert.fail("a legacy pending outcome must stay blocked"), null, pending), /zoom_creation_uncertain/);
  assert.equal(pending.calls.filter(call => call.method === "POST").length, 0);
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(zoom.prepare(request(), async () => assert.fail("cancelled requests must not start a model"), cancelled.signal, fixture()), /cancelled/);
});
test("changed Zoom instructions can agree a new plan while request history stays bounded", async () => {
  const dep = fixture(); await zoom.prepare(request(), planner(), null, dep);
  const newPlan = { ...plan, start_time: "2026-10-24T15:00:00+09:00" };
  const changed = fixture({ store: dep.store, created: api.zoomPlan(newPlan) });
  assert.equal((await zoom.prepare(request("10月24日15時から30分のZoom会議を作成"), planner({ requested: true, meeting: newPlan }), null, changed)).meeting.start_time, "2026-10-24T06:00:00.000Z");
  assert.equal(changed.calls.filter(call => call.method === "POST").length, 1);
  const full = fixture(), data = full.store.load();
  data.records.fixture = { created: time, requests: Array.from({ length: 500 }, (_, index) => String(index)) }; full.store.save(data);
  await assert.rejects(zoom.prepare(request(), planner(), null, full), /zoom_storage_failed/);
  assert.equal(full.calls.filter(call => call.method === "POST").length, 0);
});
test("a Zoom plan cannot cross a host switch while the model runs outside the storage lock", async () => {
  for (const initial of ["host-fixture", null]) {
    const dep = fixture({ user: { id: "second-host" } }), original = dep.store.load();
    if (!initial) dep.store.save({ records: {} });
    const changeHost = async () => {
      await dep.store.locked(async () => {
        original.credentials.user.id = "second-host";
        dep.store.save(original);
      });
      return planner()();
    };
    await assert.rejects(zoom.prepare(request(), changeHost, null, dep), /zoom_auth_required/);
    assert.equal(dep.calls.length, 0);
    assert.deepEqual(dep.store.value().records, {});
    assert.deepEqual(await zoom.prepare(request(), planner(), null, dep), { meeting });
  }
});
test("new Zoom creation stops if its start time passes while authentication is being checked", async () => {
  const dep = fixture(); let current = time;
  const fetch = dep.fetch;
  dep.now = () => current;
  dep.fetch = async (...args) => { const response = await fetch(...args); if (args[0].endsWith("/users/me")) current = Date.parse(plan.start_time) + 1000; return response; };
  await assert.rejects(zoom.prepare(request(), planner(), null, dep), /zoom_invalid_plan/);
  assert.equal(dep.calls.filter(call => call.method === "POST").length, 0);
  assert.equal(Object.keys(dep.store.value().records).length, 0);
});
test("encrypted Zoom transactions reuse one key lookup and release that cache after success or failure", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-zoom-key-cache-")), key = randomBytes(32), original = Buffer.from(key); let lookups = 0;
  const store = new zoom.Store(root, () => { lookups++; return key; });
  try {
    store.save(memoryStore().load()); lookups = 0;
    assert.deepEqual(await zoom.prepare(request(), planner(), null, fixture({ store })), { meeting });
    assert.equal(lookups, 2, "one initial read, then one read for the create transaction and both saves");
    lookups = 0;
    await assert.rejects(store.locked(async () => { const data = store.load(); store.save(data); throw new Error("fixture"); }), /fixture/);
    assert.equal(lookups, 1);
    await store.locked(async () => { assert.ok(store.load().credentials); }); assert.equal(lookups, 2);
    store.load(); assert.equal(lookups, 3, "unlocked reads must retrieve their own key");
    assert.deepEqual(key, original, "the injected key is never modified");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test("unknown POST outcomes stay blocked, definite rejections are retryable and changed meetings are never silently recreated", async () => {
  const unknown = fixture({ postError: true });
  await assert.rejects(zoom.prepare(request(), planner(), null, unknown), /zoom_creation_uncertain/);
  await assert.rejects(zoom.prepare(request(), planner(), null, unknown), /zoom_creation_uncertain/);
  assert.equal(unknown.calls.filter(call => call.method === "POST").length, 1);
  const denied = fixture({ postStatus: 403 }); await assert.rejects(zoom.prepare(request(), planner(), null, denied), /zoom_access_denied/); assert.equal(Object.keys(denied.store.value().records).length, 0);
  const changed = fixture({ current: { topic: "Changed" } }); await zoom.prepare(request(), planner(), null, changed);
  await assert.rejects(zoom.prepare(request(), planner(), null, changed), /zoom_meeting_changed/); assert.equal(changed.calls.filter(call => call.method === "POST").length, 1);
  const malformed = fixture({ created: { join_url: "https://evil.test/j/12345678901" } }); await assert.rejects(zoom.prepare(request(), planner(), null, malformed), /zoom_creation_uncertain/);
});
test("stalled Zoom requests release the journal lock even if fetch ignores abort", { timeout: 3000 }, async () => {
  const dep = fixture(), original = dep.fetch, late = Promise.withResolvers();
  let signal;
  dep.timeoutMs = 25;
  dep.fetch = (_url, options) => { signal = options.signal; return late.promise; };
  await assert.rejects(zoom.prepare(request(), planner(), null, dep), /zoom_unavailable/);
  assert.equal(signal.aborted, true);
  assert.deepEqual(dep.store.value().records, {});
  dep.fetch = original; delete dep.timeoutMs;
  assert.deepEqual(await zoom.manage({ type: "zoom_status" }, null, dep), { connected: true, email: "host@example.test" });
  late.resolve(Response.json({ id: "host-fixture", email: "host@example.test" }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dep.calls.length, 1);
});
test("an interrupted Zoom create stays pending through a late body and a subsequent retry", { timeout: 3000 }, async () => {
  for (const cancel of [false, true]) {
    const dep = fixture(), original = dep.fetch, controller = new AbortController();
    let stream, signal, posts = 0;
    dep.fetch = async (url, args) => {
      if (args.method !== "POST") return original(url, args);
      posts++; signal = args.signal;
      return new Response(new ReadableStream({ start(value) { stream = value; if (cancel) setImmediate(() => controller.abort()); } }));
    };
    dep.timeoutMs = cancel ? 1500 : 100;
    await assert.rejects(zoom.prepare(request(), planner(), controller.signal, dep), /zoom_creation_uncertain/);
    assert.equal(signal.aborted, true);
    stream.enqueue(Buffer.from(JSON.stringify(meeting))); stream.close();
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(zoom.prepare(request(), planner(), null, dep), /zoom_creation_uncertain/);
    assert.equal(posts, 1);
  }
});
test("Zoom checks cancellation before dispatch and the elapsed deadline after the event loop resumes", async t => {
  const dep = fixture(), controller = new AbortController();
  controller.abort();
  await assert.rejects(zoom.manage({ type: "zoom_status" }, controller.signal, dep), /cancelled/);
  assert.equal(dep.calls.length, 0);
  let clock = time;
  t.mock.method(Date, "now", () => clock);
  dep.fetch = async () => { clock += 30000; return Response.json({ id: "host-fixture", email: "host@example.test" }); };
  await assert.rejects(zoom.prepare(request(), planner(), null, dep), /zoom_unavailable/);
  assert.deepEqual(dep.store.value().records, {});
});
test("Zoom treats only a confirmed HTTP rejection as permission to retry a create", async () => {
  for (const [failure, code, retry] of [
    [() => new Response(null, { status: 403 }), "zoom_access_denied", true],
    [() => new Response("x".repeat(140000), { status: 400 }), "zoom_api_rejected", true],
    [() => new Response(null, { status: 408 }), "zoom_creation_uncertain", false],
    [() => { throw Object.assign(new Error("zoom_unavailable"), { httpStatus: 400 }); }, "zoom_creation_uncertain", false],
    [() => new Response("x".repeat(140000)), "zoom_creation_uncertain", false],
    [() => Response.json({ ...meeting, error: "PRIVATE" }), "zoom_creation_uncertain", false]
  ]) {
    const dep = fixture(), fetch = dep.fetch;
    let posts = 0;
    dep.fetch = async (url, args) => args.method === "POST" && ++posts === 1 ? failure() : fetch(url, args);
    await assert.rejects(zoom.prepare(request(), planner(), null, dep), { message: code });
    const second = zoom.prepare(request(), planner(), null, dep);
    if (retry) assert.deepEqual(await second, { meeting });
    else await assert.rejects(second, /zoom_creation_uncertain/);
    assert.equal(posts, retry ? 2 : 1);
  }
});
test("Zoom refuses damaged UTF-8 and error envelopes before using a profile", async () => {
  const profile = { id: "host-fixture", email: "host@example.test" };
  const damaged = Buffer.from(JSON.stringify(profile));
  damaged[damaged.indexOf("host@")] = 0xff;
  for (const body of [damaged, JSON.stringify({ ...profile, error: "PRIVATE" }), "null", "[]", "PRIVATE"]) {
    const dep = fixture(); let calls = 0;
    dep.fetch = async () => { calls++; return new Response(body); };
    await assert.rejects(zoom.prepare(request(), planner(), null, dep), { message: "zoom_unavailable" });
    assert.equal(calls, 1);
    assert.deepEqual(dep.store.value().records, {});
  }
});
test("unusable Zoom token responses never replace the prior connection", async () => {
  for (const change of [
    { access_token: "has a space" }, { refresh_token: "\n" }, { access_token: "bad\u0000value" },
    { access_token: "bad\ufffd" }, { refresh_token: "a".repeat(16385) }, { token_type: "other" },
    { token_type: ["bearer"] }, { expires_in: "3600" }, { scope: zoom.SCOPES.slice(1).join(" ") }
  ]) {
    const dep = fixture(), state = dep.store.load(); state.credentials.expires = time; dep.store.save(state);
    let calls = 0;
    dep.fetch = async () => {
      calls++;
      return Response.json({ access_token: "NEW", refresh_token: "ROTATED", token_type: "Bearer", expires_in: 3600, scope: zoom.SCOPES.join(" "), ...change });
    };
    await assert.rejects(zoom.manage({ type: "zoom_status" }, null, dep), /zoom_auth_required/);
    assert.equal(calls, 1);
    assert.deepEqual(dep.store.load(), state);
  }
});
test("Zoom refresh tokens rotate before meeting creation; connection metadata and local disconnect never expose credentials", async () => {
  const dep = fixture(), state = dep.store.load(); state.credentials.expires = time; dep.store.save(state);
  assert.deepEqual(await zoom.manage({ type: "zoom_status" }, null, dep), { connected: true, email: "host@example.test" });
  assert.equal(dep.store.value().credentials.refreshToken, "NEW_REFRESH_PRIVATE");
  const params = new URLSearchParams(dep.calls[0].body); assert.equal(params.get("client_id"), clientId); assert.equal(params.get("grant_type"), "refresh_token"); assert.equal(dep.calls[0].headers.Authorization, undefined);
  await zoom.prepare(request(), planner(), null, dep); const before = Object.keys(dep.store.value().records);
  assert.deepEqual(await zoom.manage({ type: "zoom_disconnect" }, null, dep), { connected: false });
  assert.equal(dep.store.value().credentials, undefined); assert.deepEqual(Object.keys(dep.store.value().records), before);
  assert.deepEqual(await zoom.manage({ type: "zoom_status" }, null, dep), { connected: false });
  await assert.rejects(zoom.prepare(request(), planner(), null, dep), /zoom_auth_required/);
  const wrong = fixture({ user: { id: "other-host" } }); await assert.rejects(zoom.prepare(request(), planner(), null, wrong), /zoom_auth_required/);
});
test("a journal update that cannot be read back preserves the previous Zoom receipt", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-zoom-size-")), key = randomBytes(32), store = new zoom.Store(root, () => key);
  try {
    store.save(memoryStore().load());
    const dep = fixture({ store });
    await zoom.prepare(request(), planner(), null, dep);
    const saved = store.load();
    for (const records of [[], null, { ...saved.records, padding: "a".repeat(3 * 1024 * 1024) }]) {
      assert.throws(() => store.save({ ...saved, records }), /zoom_storage_failed/);
      assert.deepEqual(store.load(), saved);
    }
    assert.deepEqual(fs.readdirSync(root), ["zoom.encrypted.json"]);
    await zoom.prepare(request(), async () => assert.fail("must use the previous receipt"), null, dep);
    assert.equal(dep.calls.filter(call => call.method === "POST").length, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test("encrypted storage survives restart, excludes plaintext secrets, fails closed on tampering and prevents concurrent writes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-zoom-store-")), key = randomBytes(32), store = new zoom.Store(root, () => key);
  try {
    await store.locked(async () => {
      const data = memoryStore().load(); store.save(data);
      assert.deepEqual(new zoom.Store(root, () => key).load(), data);
      assert.doesNotMatch(fs.readFileSync(path.join(root, "zoom.encrypted.json"), "utf8"), /PRIVATE|host@example/);
      assert.equal(fs.statSync(path.join(root, "zoom.encrypted.json")).mode & 0o777, 0o600);
      await assert.rejects(new zoom.Store(root, () => key).locked(async () => {}), /zoom_busy/);
    });
    await zoom.prepare(request(), planner(), null, fixture({ store }));
    const restarted = fixture({ store: new zoom.Store(root, () => key) });
    assert.deepEqual(await zoom.prepare(request(), async () => assert.fail("restart must retain the agreed plan"), null, restarted), { meeting });
    assert.equal(restarted.calls.filter(call => call.method === "POST").length, 0);
    fs.writeFileSync(path.join(root, "zoom.encrypted.json"), '{"data":"tampered"}'); assert.throws(() => store.load(), /zoom_storage_failed/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test("PKCE uses loopback, verifies state, exchanges its verifier without a secret and closes after completion", async () => {
  const dep = fixture(); let auth;
  dep.openBrowser = async url => {
    auth = new URL(url); assert.equal(auth.origin, "https://zoom.us"); assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    const redirect = new URL(auth.searchParams.get("redirect_uri")); assert.equal(redirect.hostname, "127.0.0.1");
    const invalid = new URL(redirect); invalid.search = new URLSearchParams({ state: "wrong", code: "private-code" }); assert.equal((await fetch(invalid)).status, 400);
    redirect.search = new URLSearchParams({ state: auth.searchParams.get("state"), code: "private-code" }); await fetch(redirect);
  };
  const value = await zoom.manage({ type: "zoom_connect", clientId }, null, dep);
  assert.deepEqual(value, { connected: true, email: "host@example.test" });
  const params = new URLSearchParams(dep.calls[0].body), verifier = params.get("code_verifier");
  assert.equal(createHash("sha256").update(verifier).digest("base64url"), auth.searchParams.get("code_challenge"));
  assert.equal(params.get("client_secret"), null); assert.equal(params.get("code"), "private-code");
  assert.doesNotMatch(JSON.stringify(value), /private-code|PRIVATE/);
  const cancelled = new AbortController(); cancelled.abort(); await assert.rejects(zoom.authorize(clientId, cancelled.signal, dep), /cancelled/);
  await assert.rejects(zoom.authorize(clientId, null, { openBrowser: async () => {}, authTimeoutMs: 20 }), /timeout/);
});
test("ambiguous Zoom redirects do not consume the single valid callback", async () => {
  const dep = fixture(), statuses = [];
  dep.openBrowser = async url => {
    const params = new URL(url).searchParams, callback = new URL(params.get("redirect_uri"));
    const query = new URLSearchParams({ state: params.get("state"), code: "confirmed" });
    for (const extra of ["&state=other", "&code=other", "&error=denied"]) {
      callback.search = query + extra;
      statuses.push((await fetch(callback)).status);
    }
    callback.search = query;
    await fetch(callback);
  };
  await zoom.authorize(clientId, null, dep);
  assert.deepEqual(statuses, [400, 400, 400]);
  assert.equal(dep.calls.length, 1);
  assert.equal(new URLSearchParams(dep.calls[0].body).get("code"), "confirmed");
});
test("Zoom authorization timeout also aborts a stalled token exchange", { timeout: 4000 }, async () => {
  const dep = fixture();
  let exchange;
  dep.authTimeoutMs = 1000;
  dep.timeoutMs = 2000;
  dep.openBrowser = async url => {
    const params = new URL(url).searchParams, callback = new URL(params.get("redirect_uri"));
    callback.search = new URLSearchParams({ state: params.get("state"), code: "confirmed" });
    await fetch(callback);
  };
  dep.fetch = async (_url, options) => { exchange = options.signal; return new Promise(() => {}); };
  await assert.rejects(zoom.authorize(clientId, null, dep), /timeout/);
  assert.equal(exchange.aborted, true);
});
test("native Zoom metadata and draft frames strip secrets and reject foreign extension origins", async () => {
  const input = new PassThrough(), output = new PassThrough(), frames = []; output.on("data", data => frames.push(JSON.parse(data.subarray(4).toString())));
  const server = host.serve({ input, output, config: { extensionIds: ["a".repeat(32)] }, origin: `chrome-extension://${"a".repeat(32)}/`, zoomManage: async () => ({ connected: true, email: "host@example.test" }), run: async () => ({ body: meeting.join_url, zoomMeeting: { ...meeting, start_url: "HOST_SECRET" }, files: [] }) });
  try {
    input.write(host.frame({ version: 1, type: "zoom_status", id: "status" })); await new Promise(resolve => setImmediate(resolve)); assert.equal(frames[0].zoom.email, "host@example.test");
    input.write(host.frame(request())); await new Promise(resolve => setImmediate(resolve)); assert.equal(frames[1].zoomProtocol, 1); assert.deepEqual(frames[1].zoomMeeting, meeting); assert.doesNotMatch(JSON.stringify(frames), /HOST_SECRET/);
  } finally { server.stop(); }
  assert.throws(() => host.serve({ input: new PassThrough(), output: new PassThrough(), config: { extensionIds: [] }, origin: "bad" }), /invalid_origin/);
});
test("all three providers plan and draft through stdin using only verified participant URLs; retry reuses the meeting", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-zoom-cli-")), binary = path.join(root, "cli");
  const source = `let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{if(/HOST_SECRET|HOST_PASSWORD|ACCESS_PRIVATE|REFRESH_PRIVATE/.test(input)||process.argv.some(x=>x.includes('reader@example.test')))process.exit(2);const text=input.startsWith('Return ONLY JSON')?${JSON.stringify(JSON.stringify({ requested: true, meeting: plan }))}:'参加リンクをご確認ください。';process.stdout.write(process.argv.includes('--json')?JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}):process.argv.includes('--output-format')?JSON.stringify({type:'result',result:text}):text)});`;
  fs.writeFileSync(binary, `#!${process.execPath}\n${source}`, { mode: 0o700 });
  try {
    for (const provider of ["copilot", "codex", "claude"]) {
      const dep = fixture(), config = { executables: { [provider]: binary } }, input = { ...request(), provider };
      const result = await host.runReply(input, config, undefined, { zoom: dep });
      assert.equal(result.zoomMeeting.join_url, meeting.join_url); assert.match(result.body, /参加リンク/); assert.ok(result.body.includes(meeting.join_url));
      await host.runReply(input, config, undefined, { zoom: dep }); assert.equal(dep.calls.filter(call => call.method === "POST").length, 1);
    }
    // An exact substring of the participant URL is not a separately supplied passcode.
    const join_url = meeting.join_url.split("?")[0];
    const dep = fixture({ created: { join_url, passcode: "123456" } });
    const result = await host.runReply(request(), { executables: { copilot: binary } }, undefined, { zoom: dep });
    assert.equal(result.body, "参加リンクをご確認ください。\n\nZoom: " + join_url + "\nパスコード: 123456");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test("extension worker restricts Zoom connection requests to settings and rejects host URLs and old-helper responses", () => {
  let listener, receive, response;
  const chrome = { runtime: { id: "a".repeat(32), onMessage: { addListener(fn) { listener = fn; } }, connectNative: () => ({ onMessage: { addListener(fn) { receive = fn; } }, onDisconnect: { addListener() {} }, disconnect() {}, postMessage() {} }) }, storage: { local: { get(_key, cb) { cb({ [api.KEY]: api.settings({ provider: "copilot", instructions: request().instructions }) }); } } }, permissions: { contains(_p, cb) { cb(true); } }, tabs: { onRemoved: { addListener() {} } } };
  runSource("src/reply-draft/background.js", vm.createContext({ chrome, KosajiReplyDraft: api, KosajiReplyAttachments: attachments, importScripts() {}, URL, setTimeout, clearTimeout }));
  const settings = { id: chrome.runtime.id, url: `chrome-extension://${chrome.runtime.id}/src/options.html` }, gmail = { id: chrome.runtime.id, frameId: 0, tab: { id: 1 }, url: "https://mail.google.com/mail/u/0/" };
  const send = (request, sender = settings) => listener({ channel: "kosaji-reply-draft", request }, sender, value => { response = value; });
  send({ version: 1, type: "zoom_status", id: "check" }, gmail); assert.equal(response.error, "invalid_request");
  send({ version: 1, type: "zoom_status", id: "check" }); receive({ id: "check", ok: true, zoom: { connected: true, email: "host@example.test", accessToken: "PRIVATE" } }); assert.doesNotMatch(JSON.stringify(response), /PRIVATE/);
  send(request(), gmail); receive({ id: "zoom-test", ok: true, body: "ordinary text" }); assert.equal(response.error, "helper_update_required");
  send(request(), gmail); receive({ id: "zoom-test", ok: true, zoomProtocol: 1, zoomMissing: ["date", "duration"] }); assert.deepEqual([...response.zoomMissing], ["date", "duration"]);
  send(request(), gmail); receive({ id: "zoom-test", ok: true, zoomProtocol: 1, body: meeting.join_url, zoomMeeting: { ...meeting, start_url: "PRIVATE" } }); assert.doesNotMatch(JSON.stringify(response), /PRIVATE/); assert.equal(response.zoomMeeting.join_url, meeting.join_url);
  send(request(), gmail); receive({ id: "zoom-test", ok: true, zoomProtocol: 1, body: "missing link", zoomMeeting: meeting }); assert.equal(response.error, "invalid_output");
  const plain = { ...meeting, join_url: meeting.join_url.split("?")[0], passcode: "123456" };
  for (const [suffix, valid] of [
    ["", false], ["\nID: 12345678901", false], ["\nPasscode: 1234567", false],
    ["\nURL: https://example.test/?code=123456", false],
    ["\nパスコード：123456。", true], ["\nPasscode: 123456", true], ["\n123456", true]
  ]) {
    send(request(), gmail);
    receive({ id: "zoom-test", ok: true, zoomProtocol: 1, body: plain.join_url + suffix, zoomMeeting: plain });
    assert.equal(response.ok, valid, suffix);
    if (!valid) assert.equal(response.error, "invalid_output");
  }
});
test("Zoom never substitutes another meeting or host when verifying a saved or legacy plan", async () => {
  const other = { id: "11111111111", join_url: "https://example.zoom.us/j/11111111111?pwd=participant-token" };
  for (const current of [other, { host_id: "other-host" }, { host_id: null }]) {
    const dep = fixture({ current });
    await zoom.prepare(request(), planner(), null, dep);
    for (const input of [request(), request("同じ内容のZoomを作成")]) {
      await assert.rejects(zoom.prepare(input, planner(), null, dep), /zoom_meeting_changed/);
    }
    assert.equal(dep.calls.filter(call => call.method === "POST").length, 1);
  }
  const wrongHost = fixture({ created: { host_id: "other-host" } });
  await assert.rejects(zoom.prepare(request(), planner(), null, wrongHost), /zoom_creation_uncertain/);
  await assert.rejects(zoom.prepare(request(), planner(), null, wrongHost), /zoom_creation_uncertain/);
  assert.equal(wrongHost.calls.filter(call => call.method === "POST").length, 1);
  const ok = fixture({ created: { id: Number(meeting.id), host_id: "host-fixture" }, current: { host_id: "host-fixture" } });
  assert.deepEqual(await zoom.prepare(request(), planner(), null, ok), { meeting });
  assert.deepEqual(await zoom.prepare(request(), planner(), null, ok), { meeting });
});
test("created, remembered and legacy Zoom plans reject changes to every scheduled field", async () => {
  for (const difference of [{ topic: "Changed" }, { type: 3 }, { start_time: "2026-10-24T15:00:00+09:00" }, { duration: 45 }, { timezone: "UTC" }]) {
    const created = fixture({ created: difference });
    await assert.rejects(zoom.prepare(request(), planner(), null, created), /zoom_creation_uncertain/);
    const remembered = fixture(); await zoom.prepare(request(), planner(), null, remembered);
    const changed = fixture({ store: remembered.store, current: difference });
    await assert.rejects(zoom.prepare(request(), async () => assert.fail("remembered plans must not rerun planning"), null, changed), /zoom_meeting_changed/);
    assert.equal(changed.calls.filter(call => call.method === "POST").length, 0);
    const legacy = fixture({ current: difference }), data = legacy.store.load();
    const key = createHash("sha256").update(JSON.stringify({ context: request().zoomContext, account: request().userEmail, host: "host-fixture", meeting: api.zoomPlan(plan) })).digest("hex");
    data.records[key] = { created: time, meeting }; legacy.store.save(data);
    await assert.rejects(zoom.prepare(request(), planner(), null, legacy), /zoom_meeting_changed/);
    assert.equal(legacy.calls.filter(call => call.method === "POST").length, 0);
  }
  const equivalent = fixture({ created: { start_time: "2026-10-23T06:00:00Z" }, current: { start_time: "2026-10-23T01:00:00-05:00" } });
  assert.deepEqual(await zoom.prepare(request(), planner(), null, equivalent), { meeting });
  assert.deepEqual(await zoom.prepare(request(), planner(), null, equivalent), { meeting });
});
