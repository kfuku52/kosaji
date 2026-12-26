"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http"), net = require("node:net"), crypto = require("node:crypto"), { EventEmitter } = require("node:events"), { PassThrough } = require("node:stream");
const { Google, SCOPES, request, authorize, keychain } = require("../prototype/ai-reply/calendar/google.cjs");
const { Store, initial } = require("../prototype/ai-reply/calendar/store.cjs"), { Service, status, start, client } = require("../prototype/ai-reply/calendar/service.cjs");
const { installService } = require("../prototype/ai-reply/calendar/install.cjs"), host = require("../prototype/ai-reply/native-host.cjs"), protocol = require("../src/calendar-registration/shared.js");
const { payloadHash } = require("../prototype/ai-reply/calendar/plan.cjs");
const { spawnSync } = require("node:child_process");
const config = { enabled: false, account: "owner@example.test", calendarId: "owner@example.test", timezone: "Asia/Tokyo", intervalMinutes: 10 };
const req = (action, fields = {}) => ({ version: 1, type: "calendar", id: crypto.randomUUID(), action, ...fields });
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
function temporary(t) { const root = fs.mkdtempSync(path.join(os.tmpdir(), "fdcal-")); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; }
function googleFixture(options = {}) {
  let credentials = { clientId: "client.apps.googleusercontent.com", clientSecret: "client-secret", refreshToken: "refresh-secret", account: config.account, subject: "subject-id" };
  const calls = [], vault = value => { if (value !== undefined) credentials = value; return credentials; };
  const fetch = async (url, opts) => {
    calls.push({ url: String(url), ...opts });
    if (options.failures?.length) { const code = options.failures.shift(); if (code) return response({}, code); }
    if (String(url).includes("oauth2.googleapis.com/token")) return response({ access_token: "access-secret", expires_in: 3600, refresh_token: "refresh-secret", scope: SCOPES.join(" ") });
    if (String(url).includes("userinfo")) return response({ email: options.email || config.account, sub: options.subject || "subject-id", email_verified: options.verified !== false });
    if (String(url).includes("/profile")) return response({ emailAddress: options.gmailAccount || config.account });
    if (String(url).includes("calendarList")) return response({ items: [{ id: config.calendarId, primary: true, accessRole: options.role || "owner" }] });
    return response({ id: "event1" });
  };
  const google = new Google(config, { vault, fetch, pause: async () => {} }); return { google, calls, vault, fetch };
}
test("dedicated Google connection pins stable subject, Gmail account, primary calendar and target ownership", async () => {
  const f = googleFixture(); assert.deepEqual(await f.google.identity(), { account: config.account, calendarId: config.calendarId });
  await f.google.identity(); assert.equal(f.calls.filter(c => c.url.endsWith("/token")).length, 2);
  const call = f.calls.find(c => c.url.endsWith("/token")); assert.match(call.body, /refresh_token=refresh-secret/); assert.equal(call.redirect, "error"); assert.equal(call.headers["Content-Type"], "application/x-www-form-urlencoded");
  for (const options of [{ email: "other@example.test" }, { subject: "other-id" }, { gmailAccount: "other@example.test" }, { verified: false }]) await assert.rejects(googleFixture(options).google.identity(), /account_mismatch/);
  await assert.rejects(googleFixture({ role: "writer" }).google.identity(), /access_denied/);
  f.vault(null); f.google.cached = null; await assert.rejects(f.google.token(), /auth_required/); f.google.disconnect();
});
test("Mail requires an explicit verified Google identity before checking either service", async () => {
  for (const profile of [null, { emailAddress: [config.account] }, { emailAddress: config.account, error: "private" }]) {
    const f = googleFixture();
    f.google.dependencies.fetch = (url, options) => url.includes("/profile") ? response(profile) : f.fetch(url, options);
    await assert.rejects(f.google.identityRole("gmail"), /^Error: account_mismatch$/);
  }
  for (const role of ["gmail", "calendar"]) {
    for (const bad of [null, { email_verified: "false" }, { email_verified: 1 }, { email_verified: [true] },
      { sub: " " }, { email: [config.account] }, { error: { message: "private" } }]) {
      const f = googleFixture();
      f.google.dependencies.fetch = (url, options) => url.includes("userinfo")
        ? response(bad && { email_verified: true, email: config.account, sub: "subject-id", ...bad })
        : f.fetch(url, options);
      await assert.rejects(f.google.identityRole(role), /^Error: account_mismatch$/);
      assert.ok(f.calls.every(call => call.url.endsWith("/token")));
    }
  }
});
test("transient refresh failures retry once while authentication failures require reconnection", async () => {
  const transient = googleFixture({ failures: [503, 0] }); assert.equal(await transient.google.token(), "access-secret"); assert.equal(transient.calls.length, 2);
  const denied = googleFixture({ failures: [401] }); await assert.rejects(denied.google.token(), /auth_required/); assert.equal(denied.calls.length, 1);
});
test("Google request deadlines release stalled reads and never repeat an uncertain write", { timeout: 2000 }, async () => {
  const f = googleFixture(), root = `/gmail/v1/users/${encodeURIComponent(config.account)}`;
  await f.google.token("gmail");
  const stalled = new Promise(() => {}), signals = [];
  f.google.dependencies.timeoutMs = 25;
  f.google.dependencies.fetch = async (_url, { signal }) => {
    signals.push(signal);
    return signals.length === 2 ? response({ emailAddress: config.account }) : stalled;
  };
  assert.equal((await f.google.call("GET", `${root}/profile`)).emailAddress, config.account);
  await assert.rejects(f.google.call("POST", `${root}/labels`, {}, { name: "Calendar" }), /^Error: timeout$/);
  assert.deepEqual(signals.map(signal => signal.aborted), [true, false, true]);

  const body = new ReadableStream();
  const parent = new AbortController();
  let responseSignal;
  const pending = request("https://example.test/", { signal: parent.signal }, { fetch: async (_url, { signal }) => {
    responseSignal = signal;
    return new Response(body);
  } });
  await new Promise(resolve => setImmediate(resolve));
  parent.abort();
  await assert.rejects(pending, /^Error: timeout$/);
  assert.equal(responseSignal.aborted, true);
});
test("a stalled HTTP response times out even when Node collects temporary signals", () => {
  const googleModule = require.resolve("../prototype/ai-reply/calendar/google.cjs");
  const result = spawnSync(process.execPath, ["--expose-gc", "-e", `
    const http = require('node:http'), assert = require('node:assert/strict');
    const { request } = require(${JSON.stringify(googleModule)});
    let collecting, collections = 0;
    const server = http.createServer((incoming, response) => {
      if (incoming.url === '/ready') { response.writeHead(204).end(); return; }
      response.writeHead(200).write('{');
      collecting = setInterval(() => { global.gc(); collections++; }, 5);
    });
    server.listen(0, '127.0.0.1', async () => {
      try {
        const url = 'http://127.0.0.1:' + server.address().port;
        // Keep startup of Node's fetch transport outside the short deadline.
        assert.equal((await fetch(url + '/ready')).status, 204);
        await assert.rejects(request(url, {}, { timeoutMs: 500 }), /^Error: timeout$/);
        assert.ok(collections > 0, 'garbage collection must run after the HTTP response starts');
      } catch (error) {
        console.error(error);
        process.exitCode = 1;
      } finally {
        clearInterval(collecting);
        server.closeAllConnections();
        server.close();
      }
    });
  `], { timeout: 5000, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
test("parallel reads share one token refresh, and a rejected refresh remains retryable", async () => {
  const f = googleFixture(); const tokens = await Promise.all(Array.from({ length: 4 }, () => f.google.token("calendar")));
  assert.deepEqual(tokens, Array(4).fill("access-secret")); assert.equal(f.calls.filter(c => c.url.endsWith("/token")).length, 1);
  const failed = googleFixture({ failures: [401] }); await assert.rejects(Promise.all([failed.google.token(), failed.google.token()]), /auth_required/);
  assert.equal(await failed.google.token(), "access-secret"); assert.equal(failed.calls.length, 2);
});
test("a rejected cached access token is discarded before the next Google read", async () => {
  const f = googleFixture(); await f.google.token("calendar"); const original = f.google.dependencies.fetch; let denied = true;
  f.google.dependencies.fetch = async (url, options) => { if (String(url).includes("/events/") && denied) { denied = false; return response({}, 401); } return original(url, options); };
  const resource = `/calendar/v3/calendars/${encodeURIComponent(config.calendarId)}/events/event1`;
  await assert.rejects(f.google.call("GET", resource), /auth_required/); assert.equal((await f.google.call("GET", resource)).id, "event1");
  assert.equal(f.calls.filter(c => c.url.endsWith("/token")).length, 2);
});
test("disconnecting during token refresh cannot restore the discarded token cache", async () => {
  const f = googleFixture(); let release;
  f.google.dependencies.fetch = async () => new Promise(resolve => { release = resolve; });
  const pending = f.google.token(); f.google.disconnect(); release(response({ access_token: "old-token", expires_in: 3600 }));
  await assert.rejects(pending, /auth_required/); assert.deepEqual(f.google.cached, {});
});
test("Google API allowlist confines writes and account paths; bodies travel in HTTPS, reads alone retry", async () => {
  const f = googleFixture(), account = encodeURIComponent(config.account), calendar = encodeURIComponent(config.calendarId);
  await f.google.call("POST", `/calendar/v3/calendars/${calendar}/events`, { sendUpdates: "none" }, { id: "fixed-id", description: "https://join.example.test/?pwd=secret" });
  const posted = f.calls.at(-1); assert.equal(new URL(posted.url).searchParams.get("sendUpdates"), "none"); assert.doesNotMatch(posted.url, /pwd|secret/); assert.match(posted.body, /pwd=secret/);
  for (const [method, resource, body] of [["POST", `/gmail/v1/users/${account}/messages/send`, {}], ["DELETE", `/calendar/v3/calendars/${calendar}/events/id`, {}], ["PATCH", `/calendar/v3/calendars/${calendar}/events/id`, {}], ["GET", "/gmail/v1/users/other%40example.test/profile", null], ["POST", `/gmail/v1/users/${account}/messages/id/modify`, { removeLabelIds: ["request"] }], ["POST", `/calendar/v3/calendars/${calendar}/events`, { attendees: [] }]]) await assert.rejects(f.google.call(method, resource, {}, body), /invalid_request/);
  await f.google.token("gmail"); let reads = 0;
  delete f.google.dependencies.pause;
  f.google.dependencies.fetch = async () => { reads++; return response({}, reads === 1 ? 503 : 200); };
  await f.google.call("GET", `/gmail/v1/users/${account}/profile`); assert.equal(reads, 2);
  reads = 0; await assert.rejects(f.google.call("POST", `/gmail/v1/users/${account}/labels`, {}, { name: "Calendared" }), /unavailable/); assert.equal(reads, 1);
  for (const code of [400, 401, 403, 404, 429]) await assert.rejects(request("https://oauth2.googleapis.com/token", {}, { fetch: async () => response({}, code) }), new RegExp(code === 400 || code === 401 ? "auth_required" : code === 403 ? "access_denied" : "unavailable"));
  await assert.rejects(request("https://example.test/", {}, { fetch: async () => { throw new Error("private-token/raw-error"); } }), /unavailable/);
  await assert.rejects(request("https://example.test/", {}, { fetch: async () => new Response("x".repeat(4 * 1024 * 1024 + 1)) }), /too_large/);
});
test("Mail rejects corrupted Google JSON bytes and preserves split multibyte values", async () => {
  const bytes = Buffer.from('{"title":"会議","details":"private"}');
  const split = bytes.indexOf("会") + 1;
  const read = () => request("https://example.test/", {}, {
    fetch: async () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(bytes.subarray(0, split));
      controller.enqueue(bytes.subarray(split));
      controller.close();
    } }))
  });
  assert.equal((await read()).title, "会議");
  bytes[split] = 0xff;
  await assert.rejects(read(), /^Error: unavailable$/);
});
test("Gmail batch replacement binds exact named labels, limits targets, and handles empty success bodies", async () => {
  const f = googleFixture(), root = `/gmail/v1/users/${encodeURIComponent(config.account)}`, valid = { ids: ["m1", "m2"], addLabelIds: ["done"], removeLabelIds: ["request"] };
  const fetch = f.google.dependencies.fetch; let status = 200, labels = [{ id: "request", name: "Calendar" }, { id: "done", name: "Calendared" }], writes = 0;
  f.google.dependencies.fetch = async (url, options) => {
    if (url.endsWith("/labels")) return response({ labels });
    if (url.endsWith("/batchModify")) { writes++; return new Response(null, { status }); }
    return fetch(url, options);
  };
  await assert.rejects(f.google.call("POST", `${root}/messages/batchModify`, {}, valid), /invalid_request/);
  await f.google.call("GET", `${root}/labels`);
  for (const body of [{ ...valid, removeLabelIds: ["INBOX"] }, { ...valid, addLabelIds: ["INBOX"] }, { ...valid, ids: [] }, { ...valid, ids: ["m1", "m1"] }, { ...valid, ids: [null] }, { ...valid, ids: [42] }, { ...valid, ids: [""] }, { ...valid, ids: Array.from({ length: 101 }, (_, i) => `m${i}`) }, { ...valid, extra: true }]) await assert.rejects(f.google.call("POST", `${root}/messages/batchModify`, {}, body), /invalid_request/);
  assert.equal(await f.google.call("POST", `${root}/messages/batchModify`, {}, valid), null); status = 204;
  assert.equal(await f.google.call("POST", `${root}/messages/batchModify`, {}, valid), null);
  status = 503; await assert.rejects(f.google.call("POST", `${root}/messages/batchModify`, {}, valid), /unavailable/); assert.equal(writes, 3, "uncertain label writes must not be automatically retried");
  labels = [{ id: "request", name: "Calendar" }, { id: "another", name: "Calendar" }, { id: "done", name: "Calendared" }];
  await f.google.call("GET", `${root}/labels`); await assert.rejects(f.google.call("POST", `${root}/messages/batchModify`, {}, valid), /invalid_request/);
  labels = [{ id: "request", name: "Calendar" }, { id: "done", name: "Renamed by user" }];
  await f.google.call("GET", `${root}/labels`); await assert.rejects(f.google.call("POST", `${root}/messages/batchModify`, {}, valid), /invalid_request/);
  await assert.rejects(request("https://example.test/", {}, { fetch: async () => new Response(null, { status: 204 }) }), /unavailable/);
});
test("manual request labels permit only the exact Calendar label without removing existing labels", async () => {
  const f = googleFixture(), root = `/gmail/v1/users/${encodeURIComponent(config.account)}`;
  const valid = { ids: ["m1", "m2"], addLabelIds: ["request"], removeLabelIds: [] };
  const fetch = f.google.dependencies.fetch; let labels = [{ id: "request", name: "Calendar" }], writes = 0;
  f.google.dependencies.fetch = async (url, options) => {
    if (url.endsWith("/labels") && options.method === "GET") return response({ labels });
    if (url.endsWith("/batchModify")) { writes++; return new Response(null, { status: 204 }); }
    return fetch(url, options);
  };
  await assert.rejects(f.google.call("POST", `${root}/messages/batchModify`, {}, valid), /invalid_request/);
  await f.google.call("GET", `${root}/labels`);
  for (const body of [{ ...valid, addLabelIds: ["INBOX"] }, { ...valid, addLabelIds: ["request", "done"] }, { ...valid, removeLabelIds: ["INBOX"] }, { ...valid, ids: ["m1", "m1"] }, { ...valid, ids: [] }, { ...valid, extra: true }]) await assert.rejects(f.google.call("POST", `${root}/messages/batchModify`, {}, body), /invalid_request/);
  assert.equal(await f.google.call("POST", `${root}/messages/batchModify`, {}, valid), null); assert.equal(writes, 1);
  await f.google.call("POST", `${root}/labels`, {}, { name: "Calendar" });
  await assert.rejects(f.google.call("POST", `${root}/labels`, {}, { name: "Unrelated" }), /invalid_request/);
  labels = [{ id: "request", name: "Renamed by user" }]; await f.google.call("GET", `${root}/labels`);
  await assert.rejects(f.google.call("POST", `${root}/messages/batchModify`, {}, valid), /invalid_request/);
});
test("Gmail and Calendar grants remain separate when the mailbox and calendar owner differ", async () => {
  const source = "source@example.test", owner = "owner@example.test", credentials = {
    gmail: { clientId: "client", clientSecret: "secret", refreshToken: "gmail-refresh", account: source, subject: "gmail-subject" },
    calendar: { clientId: "client", clientSecret: "secret", refreshToken: "calendar-refresh", account: owner, subject: "calendar-subject" }
  };
  const google = new Google({ ...config, account: source, calendarAccount: owner }, { vault: (_value, role) => credentials[role], fetch: async (url, options) => {
    if (url.endsWith("/token")) { const value = new URLSearchParams(options.body).get("refresh_token"); return response({ access_token: value, expires_in: 3600 }); }
    if (url.includes("userinfo")) { const gmail = options.headers.Authorization.endsWith("gmail-refresh"); return response({ email: gmail ? source : owner, sub: gmail ? "gmail-subject" : "calendar-subject", email_verified: true }); }
    if (url.includes("/profile")) { assert.match(options.headers.Authorization, /gmail-refresh$/); return response({ emailAddress: source }); }
    assert.match(options.headers.Authorization, /calendar-refresh$/); return response({ items: [{ primary: true, id: owner, accessRole: "owner" }] });
  } });
  await google.identity(); credentials.gmail.account = owner; google.cached = {}; await assert.rejects(google.identity(), /auth_required/);
});
test("Google OAuth uses loopback state and PKCE, checks scopes/identity before replacing Keychain grant", async () => {
  const f = googleFixture(); let verifier, challenge, invalidStatus;
  f.google.dependencies.open = url => {
    const auth = new URL(url), redirect = new URL(auth.searchParams.get("redirect_uri")); challenge = auth.searchParams.get("code_challenge");
    assert.equal(redirect.hostname, "127.0.0.1"); assert.equal(auth.searchParams.get("access_type"), "offline"); assert.equal(auth.searchParams.get("login_hint"), config.account);
    const invalid = new URL(redirect); invalid.search = "state=wrong&code=ignored";
    http.get(invalid, res => { invalidStatus = res.statusCode; res.resume(); res.on("end", () => { redirect.search = new URLSearchParams({ state: auth.searchParams.get("state"), code: "code-secret" }); http.get(redirect, r => r.resume()); }); });
    return new EventEmitter();
  };
  const fetch = f.google.dependencies.fetch;
  f.google.dependencies.fetch = async (url, options) => { if (url.endsWith("/token")) { const body = new URLSearchParams(options.body); verifier = body.get("code_verifier"); assert.equal(body.get("code"), "code-secret"); } return fetch(url, options); };
  await f.google.connect("client.apps.googleusercontent.com", "client-secret"); assert.equal(invalidStatus, 400); assert.equal(crypto.createHash("sha256").update(verifier).digest("base64url"), challenge); assert.equal(f.vault().subject, "subject-id");
  await f.google.connect("client.apps.googleusercontent.com", "", "calendar"); assert.equal(f.vault().clientSecret, "client-secret");
  await assert.rejects(authorize("client", "secret", config.account, { open() {}, authTimeoutMs: 5 }), /timeout/);
  await assert.rejects(authorize("client", "secret", config.account, { open() { throw new Error(); } }), /unavailable/);
});
test("a rejected reauthorization preserves the previous grant and cached token", async () => {
  const f = googleFixture(); await f.google.token(); const old = structuredClone(f.vault()), cached = structuredClone(f.google.cached);
  f.google.dependencies.cached = f.google.cached;
  f.google.dependencies.open = value => {
    const auth = new URL(value), redirect = new URL(auth.searchParams.get("redirect_uri"));
    redirect.search = new URLSearchParams({ state: auth.searchParams.get("state"), code: "code" }); http.get(redirect, res => res.resume()); return new EventEmitter();
  };
  const fetch = f.google.dependencies.fetch;
  f.google.dependencies.fetch = async (url, options) => url.includes("userinfo") ? response({ email: "wrong@example.test", sub: "wrong", email_verified: true }) : url.endsWith("/token") ? response({ access_token: "rejected-candidate-token", refresh_token: "refresh", expires_in: 3600, scope: SCOPES.join(" ") }) : fetch(url, options);
  await assert.rejects(f.google.connect("client.apps.googleusercontent.com", "client-secret"), /account_mismatch/);
  assert.deepEqual(f.vault(), old); assert.deepEqual(f.google.cached, cached); assert.equal(await f.google.token(), "access-secret");
  f.google.dependencies.fetch = async (url, options) => url.endsWith("/token") ? response({ access_token: "rejected-token", refresh_token: "refresh", expires_in: 3600, scope: "openid email" }) : fetch(url, options);
  await assert.rejects(f.google.connect("client.apps.googleusercontent.com", "client-secret"), /access_denied/); assert.deepEqual(f.google.cached, cached);
});
test("Mail ownership checks require one primary identity and an unambiguous Calendar list", async () => {
  const owner = { id: config.calendarId, primary: true, accessRole: "owner" };
  for (const page of [
    {}, { items: [null] }, { items: [owner], error: "private" }, { items: [owner], nextPageToken: 0 },
    { items: [{ ...owner, primary: "false" }] }, { items: [{ ...owner, deleted: true }] },
    { items: [owner, { ...owner, id: "other@example.test" }] },
    { items: [owner, { ...owner, accessRole: "reader" }] }
  ]) {
    const f = googleFixture();
    f.google.call = async () => page;
    await assert.rejects(f.google.identityRole("calendar"), /^Error: (invalid_calendar|account_mismatch)$/);
  }
  const f = googleFixture();
  f.google.call = async (_method, _path, params) => params.pageToken
    ? { items: [{ ...owner, accessRole: "reader" }] } : { items: [owner], nextPageToken: "more" };
  await assert.rejects(f.google.identityRole("calendar"), /invalid_calendar/);
});
test("calendar-list traversal refuses a non-progressing page token", async () => {
  const f = googleFixture(), fetch = f.google.dependencies.fetch;
  f.google.dependencies.fetch = async (url, options) => url.includes("calendarList") ? response({ items: [], nextPageToken: "repeated" }) : fetch(url, options);
  await assert.rejects(f.google.identityRole("calendar"), /too_large/);
});
test("Calendar Claude extraction requires structured output and keeps private prompt text out of arguments", async () => {
  const schema = require("../prototype/ai-reply/calendar/plan.cjs").schema({ messages: [{ id: "m1" }, { id: "m2" }] });
  const value = { status: "hold", reason: "past_only", complete: true, latestMessageId: "m2", occurrences: [] }, prompt = "Private mail text and https://join.example.test/?pwd=private";
  let seenArgs, input = "";
  const result = await host.runText({ provider: "claude", model: "", effort: "" }, prompt, { executables: { claude: process.execPath } }, undefined, { jsonSchema: schema, spawn(_binary, args) {
    seenArgs = args; const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.stdin.on("data", chunk => { input += chunk; });
    setImmediate(() => { child.stdout.end(JSON.stringify({ type: "result", subtype: "success", result: "Presentation text must be ignored", structured_output: value })); child.emit("close", 0); }); return child;
  } });
  assert.deepEqual(JSON.parse(result), value); assert.equal(input, prompt); assert.ok(!seenArgs.some(arg => arg.includes("private")));
  assert.deepEqual(JSON.parse(seenArgs[seenArgs.indexOf("--json-schema") + 1]), schema);
  for (const structured_output of [undefined, null, [], "not an object"]) assert.throws(() => host.parseOutput("claude", JSON.stringify({ type: "result", subtype: "success", result: JSON.stringify(value), structured_output }), true), /invalid_output/);
  assert.equal(host.parseOutput("claude", JSON.stringify({ type: "result", subtype: "success", result: "Ordinary reply", structured_output: value })), "Ordinary reply");
});
test("service supplies the full Calendar schema and pinned latest source ID to its AI runner", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close()); store.update(s => { s.config = config; s.ai = { provider: "claude", model: "", effort: "" }; });
  let schema;
  const google = { identity: async () => {}, call: async (_method, resource) => {
    if (resource.endsWith("/labels")) return { labels: [{ name: "Calendar", id: "request" }] };
    if (resource.endsWith("/messages")) return { messages: [{ id: "m1", threadId: "t1" }] };
    if (resource.endsWith("/threads/t1")) return { id: "t1", messages: [{ id: "m1", threadId: "t1", internalDate: "1792713600000", labelIds: ["request"], payload: { mimeType: "text/plain", body: { data: Buffer.from("Past meeting 2026-09-18.").toString("base64url") } } }] };
    throw new Error("unexpected API call");
  } };
  const service = new Service(store, {}, { google: () => google, runText: async (ai, _prompt, _config, _signal, options) => { assert.equal(ai.provider, "claude"); schema = options.jsonSchema; return JSON.stringify({ status: "hold", complete: true, latestMessageId: "m1", reason: "past_only", occurrences: [] }); } });
  const result = await service.handle(req("preview")); assert.equal(result.run.error, null); assert.equal(result.run.results[0].reason, "past_only");
  assert.equal(schema.properties.latestMessageId.const, "m1"); assert.deepEqual(schema.properties.occurrences.items.properties.evidence.items.properties.messageId.enum, ["m1"]); assert.deepEqual(store.load().requests, {});
});
test("Keychain secrets use stdin, with bounded safe failures and no credential-file fallback", () => {
  const credentials = { refreshToken: "secret" }, calls = [];
  const run = (_file, args, options) => { calls.push({ args, options }); return Buffer.from(Buffer.from(JSON.stringify(credentials)).toString("base64")); };
  keychain(credentials, run); assert.deepEqual(calls[0].args, ["-i"]); assert.match(calls[0].options.input, /add-generic-password/); assert.equal(JSON.stringify(calls[0].args).includes("secret"), false);
  assert.deepEqual(keychain(undefined, run), credentials); keychain(null, run);
  assert.ok(calls.every(({ options }) => options.timeout === 10000 && options.killSignal === "SIGKILL"));
  assert.equal(keychain(undefined, () => { const e = new Error(); e.status = 44; throw e; }), null);
  assert.throws(() => keychain(credentials, () => { throw new Error("raw secret"); }), /^Error: storage_failed$/);
});
test("service serializes writes, rejects stale config and account switching, and retains user data on disconnect", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close());
  const google = { identity: async () => ({}), connect: async () => ({}), disconnect() {} }, service = new Service(store, {}, { google: () => google });
  const save = req("save", { settings: config, revision: 0, ai: { provider: "claude", model: "sonnet", effort: "low" } });
  assert.equal((await service.handle(save)).revision, 1); await assert.rejects(service.handle(save), /settings_conflict/);
  await service.handle(req("check")); await service.handle(req("connect", { role: "gmail", clientId: "client.apps.googleusercontent.com", clientSecret: "secret" }));
  await assert.rejects(service.handle(req("status", { expectedAccount: "other@example.test" })), /account_mismatch/);
  service.busy = true; assert.equal((await service.handle(req("status"))).settings.account, config.account); assert.equal((await service.handle(req("status"))).running, true); await assert.rejects(service.handle(req("check")), /busy/); await service.tick(); service.busy = false;
  store.update(s => { s.requests.old = { threadId: "old", entries: [], state: "held", reason: "ambiguous", updatedAt: 1 }; s.requests.newer = { threadId: "newer", entries: [], state: "held", reason: "past_only", updatedAt: 2 }; });
  await assert.rejects(service.handle(req("save", { ...save, id: "new", settings: { ...config, account: "other@example.test" }, revision: 1 })), /account_locked/);
  await service.handle(req("ai", { ai: { provider: "codex", model: "", effort: "" } }));
  await service.handle(req("disconnect")); assert.equal(store.load().config.enabled, false); assert.equal(Object.keys(store.load().requests).length, 2);
  assert.equal(protocol.response(status(store)).requests[0].reason, "past_only"); await service.tick();
});
test("the Calendar socket client never sends a changed or expired command after a delayed connect", async () => {
  for (const mode of ["expired", "closed", "changed", "writeFailure", "readTimeout"]) {
    const socket = new EventEmitter(), writes = [];
    let now = 100;
    socket.setEncoding = socket.setTimeout = () => {};
    socket.destroy = () => { socket.closed = true; };
    socket.write = data => {
      if (mode === "writeFailure") throw new Error("private detail");
      writes.push(JSON.parse(data));
    };
    const request = req("status");
    const result = client(request, "/synthetic", { connect: () => socket, timeoutMs: 25, now: () => now });
    request.action = "run";
    if (mode === "expired") now += 26;
    if (mode === "closed") socket.emit("close");
    socket.emit("connect");
    if (mode === "readTimeout") now += 26;
    socket.emit("data", '{"ok":false,"error":"busy"}\n');
    const expected = mode === "changed" ? "busy" : ["expired", "readTimeout"].includes(mode) ? "timeout" : "helper_unavailable";
    await assert.rejects(result, { message: expected });
    assert.deepEqual(writes.map(item => item.action), ["changed", "readTimeout"].includes(mode) ? ["status"] : []);
    assert.equal(socket.closed, true);
  }
});
test("the Calendar socket deadline covers connection setup and partial replies", async () => {
  const connect = () => { throw new Error("private socket path"); };
  await assert.rejects(client(req("status"), "/synthetic", { connect }), { message: "helper_unavailable" });
  const socket = new EventEmitter();
  socket.setEncoding = () => {};
  socket.destroy = () => { socket.closed = true; };
  const result = client(req("status"), "/synthetic", { connect: () => socket, timeoutMs: 10 });
  socket.emit("data", '{"ok":');
  await assert.rejects(result, { message: "timeout" });
  assert.equal(socket.closed, true);
});
test("the Calendar socket client rejects ambiguous helper replies before forwarding them to Chrome", async t => {
  const store = new Store(temporary(t)).open();
  t.after(() => store.close());
  const calendar = status(store);
  for (const value of [
    { ok: "true", calendar }, { ok: true, calendar, error: "timeout" },
    { ok: false, error: ["timeout"] }, { ok: false, error: "private detail" }, null
  ]) {
    const socket = new EventEmitter();
    socket.setEncoding = socket.setTimeout = () => {};
    socket.destroy = () => { socket.closed = true; };
    const result = client(req("status"), store.root, { connect: () => socket });
    socket.emit("data", (value ? JSON.stringify(value) : "malformed") + "\n");
    await assert.rejects(result, { message: "helper_update_required" });
    assert.equal(socket.closed, true);
  }
});
test("Unix IPC survives a client disconnect and refuses a second service owner", async t => {
  const store = new Store(temporary(t)).open(), runtime = start(store, {}, { google: () => ({ identity: async () => ({}) }) });
  await new Promise(resolve => runtime.server.once("listening", resolve)); t.after(() => runtime.close());
  const result = await client(req("status"), store.root); assert.equal(result.protocol, 1); assert.equal(result.settings.enabled, false);
  const save = req("save", { settings: config, revision: 0, ai: { provider: "codex", model: "", effort: "" } });
  await client(save, store.root); assert.equal((await client(req("status"), store.root)).revision, 1);
  await assert.rejects(client(save, store.root), /settings_conflict/);
  const socket = net.connect(path.join(store.root, "service.sock")); await new Promise(resolve => socket.once("connect", resolve)); socket.end(JSON.stringify(req("check")) + "\n");
  await new Promise(resolve => setTimeout(resolve, 10)); assert.equal((await client(req("status"), store.root)).settings.account, config.account);
  await assert.rejects(client(req("status"), path.join(store.root, "missing")), /helper_unavailable/);
});
test("scheduled and manual service runs share state, update success, and honor interval/disable settings", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close());
  let checks = 0;
  const google = { identity: async () => { checks++; }, async call(_method, resource) { return resource.endsWith("/labels") ? { labels: [] } : { messages: [] }; } };
  const service = new Service(store, {}, { google: () => google });
  store.update(s => { s.config = { ...config, enabled: true }; });
  await service.tick(); assert.equal(checks, 1); assert.ok(store.load().status.lastSuccess); await service.tick(); assert.equal(checks, 1);
  const preview = await service.handle(req("preview")); assert.equal(preview.run.preview, true); const run = await service.handle(req("run")); assert.equal(run.run.error, null);
  store.update(s => { s.config.enabled = false; }); await service.tick(); assert.equal(checks, 3);
  assert.ok(new Service(store).google() instanceof Google);
});
test("scoped actions and previews cannot postpone an already due account-wide sweep", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close());
  const due = Date.now() - 11 * 60000;
  store.update(s => { s.config = { ...config, enabled: true }; s.status.lastAttempt = due; delete s.status.lastSweepAttempt; });
  let queues = 0;
  const google = { identity: async () => {}, async call(_method, resource) {
    if (resource.endsWith("/labels")) return { labels: [] };
    if (resource.endsWith("/threads/t1")) return { id: "t1", messages: [{ id: "m1", threadId: "t1", internalDate: String(due),
      labelIds: [], payload: { mimeType: "text/plain", body: { data: Buffer.from("Unlabeled").toString("base64url") } } }] };
    assert.ok(resource.endsWith("/messages")); queues++; return { messages: [] };
  } };
  const service = new Service(store, {}, { google: () => google });
  await service.handle(req("preview"));
  const selected = await service.handle(req("run", { threadId: "t1" }));
  assert.equal(selected.run.results[0].reason, "not_requested");
  assert.equal(queues, 1);
  assert.equal(store.load().status.lastSweepAttempt, due);
  await service.tick(); await service.tick();
  assert.equal(queues, 2);
});
test("IPC timeout leaves daemon-owned work running", { timeout: 5000 }, async t => {
  const store = new Store(temporary(t)).open();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let finished = false;
  store.update(s => { s.config = config; });
  const runtime = start(store, {}, { google: () => ({ async identity() {
    started.resolve();
    await release.promise;
    finished = true;
  } }) });
  await new Promise(resolve => runtime.server.once("listening", resolve)); t.after(() => runtime.close());
  // Keep the real socket. Advance the deadline only after the daemon owns the request.
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const pending = client(req("check"), store.root, { timeoutMs: 5 });
  await Promise.race([started.promise, pending]);
  assert.equal(runtime.service.busy, true);
  t.mock.timers.tick(5);
  await assert.rejects(pending, /timeout/);
  assert.equal(runtime.service.busy, true);
  assert.equal(finished, false);
  release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, true);
  assert.equal(runtime.service.busy, false);
});
test("Calendar IPC rejects malformed and oversized requests", async t => {
  const runtime = start(new Store(temporary(t)).open());
  const { store } = runtime.service;
  await new Promise(resolve => runtime.server.once("listening", resolve)); t.after(() => runtime.close());
  const connection = net.connect(path.join(store.root, "service.sock")); let output = ""; connection.setEncoding("utf8"); connection.on("data", chunk => { output += chunk; });
  await new Promise(resolve => connection.once("connect", resolve)); connection.write("invalid-json\n"); await new Promise(resolve => connection.once("end", resolve)); assert.match(output, /unavailable/);
  const big = net.connect(path.join(store.root, "service.sock")); await new Promise(resolve => big.once("connect", resolve)); big.write("x".repeat(17000)); await new Promise(resolve => big.once("close", resolve));
});
test("large previews fit IPC and native response limits with an explicit total and bounded result list", async t => {
  const store = new Store(temporary(t)).open(); store.update(s => { s.config = config; });
  const runtime = start(store); await new Promise(resolve => runtime.server.once("listening", resolve)); t.after(() => runtime.close());
  runtime.service.engine = () => ({ run: async () => ({ preview: true, error: null, results: Array.from({ length: 5000 }, (_, i) => ({ threadId: `${i}`.padEnd(200, "a"), count: 1 })) }) });
  const value = await client(req("preview"), store.root); assert.equal(value.run.totalResults, 5000); assert.equal(value.run.results.length, 100); assert.ok(host.frame({ ok: true, calendar: value }).length < 131072);
});
test("large completed-event details preserve receipts and fit IPC even alongside a bounded run result", async t => {
  const store = new Store(temporary(t)).open(), event = { summary: "会".repeat(240), location: "場".repeat(300), start: { date: "2026-11-05" }, end: { date: "2026-11-06" }, htmlLink: `https://www.google.com/calendar/event?eid=${"a".repeat(1900)}` };
  const entry = { eventId: "event1", payloadHash: payloadHash(event), state: "verified", adopted: true }; let reads = 0;
  store.update(s => { s.config = config; for (let i = 0; i < 200; i++) s.requests[i] = { threadId: String(i).padEnd(200, "a"), state: "done", reason: null, entries: [entry], updatedAt: i }; });
  const runtime = start(store, {}, { google: () => ({ call: async () => { reads++; return { ...event, id: entry.eventId }; } }) });
  await new Promise(resolve => runtime.server.once("listening", resolve)); t.after(() => runtime.close());
  const engine = runtime.service.engine.bind(runtime.service);
  runtime.service.engine = options => { const value = engine(options); value.run = async () => ({ preview: true, error: null, results: Array.from({ length: 5000 }, (_, i) => ({ threadId: String(i).padEnd(200, "a"), count: 1 })) }); return value; };
  const value = await client(req("preview"), store.root), shown = value.requests.reduce((n, item) => n + (item.events?.length || 0), 0);
  assert.equal(reads, 20); assert.ok(shown > 0 && shown < 20); assert.equal(value.requests.length, 200);
  assert.equal(value.requests.reduce((n, item) => n + item.eventsOmitted, 0), 200 - shown);
  assert.equal(value.run.totalResults, 5000); assert.equal(value.run.results.length, 100); assert.ok(host.frame({ ok: true, calendar: value }).length < 131072);
  assert.equal(Object.keys(store.load().requests).length, 200); assert.doesNotMatch(JSON.stringify(store.load()), /https?:|会|場/);
});
test("a detail-read deadline reports timeout without changing registration success or waiting for more reads", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close());
  store.update(s => { s.config = config; s.status.lastSuccess = 123; s.requests.one = { threadId: "t1", state: "done", reason: null, updatedAt: 1, entries: [{ eventId: "event1", payloadHash: "saved", state: "verified" }] }; });
  let reads = 0;
  const service = new Service(store, {}, { detailsTimeoutMs: 5, google: (settings, options) => new Google(settings, { ...options, vault: () => ({ refreshToken: "secret", account: config.account }), fetch: async (_url, request) => {
    reads++; return new Promise((_resolve, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true }));
  } }) });
  // Keep the event loop alive while AbortSignal.timeout's unref'ed timer runs.
  const timer = setTimeout(() => {}, 1000); t.after(() => clearTimeout(timer));
  const result = await service.handle(req("status")); assert.equal(result.lastSuccess, 123); assert.equal(result.error, null); assert.equal(result.requests[0].eventsError, "timeout"); assert.equal(reads, 1);
  assert.equal(store.load().requests.one.state, "done");
});
test("the first status response includes completed events while another registration is still running", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close());
  const event = { id: "event1", summary: "Registered meeting", start: { date: "2026-11-05" }, end: { date: "2026-11-06" }, htmlLink: "https://www.google.com/calendar/event?eid=event1" };
  store.update(s => { s.config = config; s.status.running = true; s.requests.one = { threadId: "t1", state: "done", reason: null, updatedAt: 1, entries: [{ eventId: event.id, state: "verified", adopted: true, payloadHash: payloadHash(event) }] }; });
  const before = store.load(); let reads = 0;
  const service = new Service(store, {}, { google: () => ({ call: async (method, resource) => { assert.equal(method, "GET"); assert.match(resource, /\/events\/event1$/); reads++; return event; } }) });
  service.busy = true;
  const first = protocol.response(await service.handle(req("status")));
  assert.equal(first.running, true); assert.equal(first.requests[0].events[0].title, event.summary); assert.match(first.requests[0].events[0].url, /eid=event1/); assert.equal(reads, 1);
  assert.deepEqual(store.load(), before); assert.equal(service.busy, true);
});
test("identical pending status reads coalesce, fresh reads reverify events, and total read concurrency stays bounded", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close()); const events = new Map();
  store.update(s => { s.config = config; for (let i = 0; i < 20; i++) {
    const id = `event${i}`, event = { id, summary: `Meeting ${i}`, start: { date: "2026-11-05" }, end: { date: "2026-11-06" }, htmlLink: `https://www.google.com/calendar/event?eid=${id}` }; events.set(id, event);
    s.requests[i] = { threadId: `t${i}`, state: "done", reason: null, updatedAt: 20 - i, entries: [{ eventId: id, state: "verified", adopted: true, payloadHash: payloadHash(event) }] };
  } });
  const before = store.load(); let tokens = 0, reads = 0, active = 0, peak = 0;
  const service = new Service(store, {}, { google: (settings, options) => new Google(settings, { ...options, vault: () => ({ refreshToken: "synthetic", account: config.account }), async fetch(url) {
    const token = url.endsWith("/token"); if (token) tokens++; else { reads++; active++; peak = Math.max(peak, active); }
    await new Promise(resolve => setTimeout(resolve, 2)); if (!token) active--;
    const event = events.get(new URL(url).pathname.split("/").at(-1)); return response(token ? { access_token: "synthetic", expires_in: 3600 } : event || {}, token || event ? 200 : 404);
  } }) });
  const [first, second] = await Promise.all([service.handle(req("status")), service.handle(req("status"))]);
  assert.equal(tokens, 1); assert.equal(reads, 20); assert.equal(peak, 4); assert.deepEqual(first, second);
  first.requests[0].events.pop(); assert.equal(second.requests[0].events.length, 1);
  events.get("event0").summary = "Changed in Calendar";
  const changed = await service.handle(req("status")); assert.equal(reads, 40); assert.equal(tokens, 1); assert.equal(changed.requests[0].eventsError, "event_changed"); assert.deepEqual(changed.requests[0].events, []);
  assert.ok(changed.requests.slice(1).every(item => item.events.length === 1 && !item.eventsError));
  events.delete("event0"); const removed = await service.handle(req("status")); assert.equal(removed.requests[0].eventsError, "event_changed"); assert.equal(reads, 60);
  assert.deepEqual(store.load(), before);
});
test("a status deadline cannot cancel the registration client's separate token refresh", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close());
  const event = { id: "event1", summary: "Meeting", start: { date: "2026-11-05" }, end: { date: "2026-11-06" }, htmlLink: "https://www.google.com/calendar/event?eid=event1" };
  store.update(s => { s.config = config; s.requests.one = { threadId: "t1", state: "done", reason: null, updatedAt: 1, entries: [{ eventId: event.id, state: "verified", adopted: true, payloadHash: payloadHash(event) }] }; });
  const service = new Service(store, {}, { detailsTimeoutMs: 5, google: (settings, options) => new Google(settings, { ...options, vault: () => ({ refreshToken: "synthetic", account: config.account }), fetch: async (_url, request) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(response({ access_token: "synthetic", expires_in: 3600 })), 25);
    request.signal.addEventListener("abort", () => { clearTimeout(timer); reject(request.signal.reason); }, { once: true });
  }) }) });
  const status = service.handle(req("status")), token = service.google().token("calendar");
  assert.equal((await status).requests[0].eventsError, "timeout"); assert.equal(await token, "synthetic"); assert.equal(await service.google().token("calendar"), "synthetic");
});
test("reusing a Google client never carries cached authority across account settings changes", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close()); store.update(s => { s.config = config; }); let tokens = 0;
  const service = new Service(store, {}, { google: (settings, options) => new Google(settings, { ...options, vault: () => ({ refreshToken: "synthetic", account: config.account }), fetch: async () => { tokens++; return response({ access_token: "old-account-token", expires_in: 3600 }); } }) });
  assert.equal(await service.google().token("calendar"), "old-account-token"); assert.equal(await service.google().token("calendar"), "old-account-token"); assert.equal(tokens, 1);
  await service.handle(req("save", { settings: { ...config, account: "other@example.test", calendarId: "other@example.test" }, revision: 0, ai: { provider: "codex", model: "", effort: "" } }));
  await assert.rejects(service.google().token("calendar"), /auth_required/); assert.equal(tokens, 1);
});
test("thread-scoped responses filter before receipt/detail limits and never read another mail's event", async t => {
  const store = new Store(temporary(t)).open(); t.after(() => store.close());
  const event = { id: "event1", summary: "Current mail", start: { date: "2026-11-05" }, end: { date: "2026-11-06" }, htmlLink: "https://www.google.com/calendar/event?eid=event1" };
  const entry = { eventId: event.id, state: "verified", adopted: true, payloadHash: payloadHash(event) };
  store.update(s => { s.config = config; s.requests.current = { threadId: "a1", state: "done", reason: null, updatedAt: 1, entries: [entry] }; for (let i = 0; i < 205; i++) s.requests[i] = { threadId: `foreign${i}`, state: "done", reason: null, updatedAt: i + 2, entries: [{ ...entry, eventId: "otherEvent" }] }; });
  const service = new Service(store, {}, { google: () => ({ call: async (_method, resource) => { assert.match(resource, /\/events\/event1$/); return event; } }) });
  const first = await service.handle(req("status", { threadId: "a1" })); assert.equal(first.requests.length, 1); assert.equal(first.requests[0].events[0].title, event.summary);
  assert.deepEqual((await service.handle(req("status", { threadId: "missing" }))).requests, []);
  const engine = service.engine.bind(service); service.engine = options => { const value = engine(options); value.run = async () => ({ preview: true, error: null, results: [{ threadId: "a1", count: 1 }, { threadId: "b2", count: 1 }] }); return value; };
  const preview = await service.handle(req("preview", { threadId: "a1" })); assert.equal(preview.run.totalResults, 1); assert.deepEqual(preview.run.results, [{ threadId: "a1", count: 1 }]);
  for (const threadId of [null, "", "a1/b2", "a".repeat(201)]) assert.throws(() => protocol.validate(req("status", { threadId })), /invalid_request/);
});
test("LaunchAgent packages stable absolute runtime, no mail logs and explicit load failures", t => {
  const home = temporary(t), file = installService({ home, node: "/absolute/node's path", platform: "darwin", activate: false });
  const xml = fs.readFileSync(file, "utf8"); assert.match(xml, /node&apos;s path/); assert.match(xml, /KeepAlive/); assert.match(xml, /\/dev\/null/); assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const commands = []; installService({ home, platform: "darwin", run(command, args) { commands.push({ command, args }); return { status: 0 }; } }); assert.equal(commands.length, 2); assert.equal(commands[1].args[0], "bootstrap");
  let loads = 0;
  installService({ home, platform: "darwin", run(_command, args) { return { status: args[0] === "bootstrap" && ++loads === 1 ? 5 : 0 }; } }); assert.equal(loads, 2, "successful bootout's temporary EIO must settle before loading the replacement");
  assert.throws(() => installService({ home, platform: "darwin", run(_command, args) { return { status: args[0] === "bootout" ? 113 : 5 }; } }), /helper_unavailable/);
  assert.throws(() => installService({ home, platform: "darwin", run(_command, args) { return { status: args[0] === "bootout" ? 0 : 5 }; } }), /helper_unavailable/, "persistent reload failure must remain a visible failure");
  assert.throws(() => installService({ home, platform: "darwin", run: () => ({ status: 1 }) }), /helper_unavailable/);
  assert.throws(() => installService({ home, platform: "linux" }), /invalid_request/);
});
test("Native Messaging exposes Calendar protocol only to registered origins and does not cancel daemon work on disconnect", async () => {
  const input = new PassThrough(), output = new PassThrough(), chunks = [], id = "a".repeat(32); output.on("data", value => chunks.push(value));
  let called = false, complete;
  host.serve({ input, output, config: { extensionIds: [id] }, origin: `chrome-extension://${id}/`, calendarManage: async () => { called = true; await new Promise(resolve => { complete = resolve; }); return { protocol: 1 }; } });
  input.write(host.frame(req("run"))); await new Promise(resolve => setImmediate(resolve)); assert.equal(called, true); const ended = new Promise(resolve => input.once("end", resolve)); input.end(); await ended; complete(); await new Promise(resolve => setImmediate(resolve)); assert.equal(chunks.length, 0);
  assert.throws(() => host.serve({ input: new PassThrough(), output, config: { extensionIds: [id] }, origin: "chrome-extension://untrusted/" }), /invalid_origin/);
});
