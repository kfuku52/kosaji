"use strict";
// Synthetic, offline benchmark: real CLI subprocess startup, fixed model output
// and in-memory Zoom responses. No installed helper, account or network is used.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { execFileSync } = require("node:child_process"), { randomBytes } = require("node:crypto");
const root = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const api = require(path.join(root, "src/reply-draft/shared.js")), host = require(path.join(root, "prototype/ai-reply/native-host.cjs")), zoomApi = require(path.join(root, "prototype/ai-reply/zoom.cjs"));
const time = Date.parse("2030-10-18T03:00:00Z"), plan = { topic: "Fixture meeting", type: 2, start_time: "2030-10-23T15:00:00+09:00", duration: 30, timezone: "Asia/Tokyo" };
const meeting = { ...api.zoomPlan(plan), id: "12345678901", join_url: "https://example.zoom.us/j/12345678901?pwd=fixture" };
async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-zoom-benchmark-")), counter = path.join(directory, "calls"), binary = path.join(directory, "cli");
  const source = `let text='';process.stdin.setEncoding('utf8');process.stdin.on('data',x=>text+=x);process.stdin.on('end',()=>{const planning=text.startsWith('Return ONLY JSON');require('node:fs').appendFileSync(${JSON.stringify(counter)},planning?'plan\\n':'draft\\n');process.stdout.write(planning?${JSON.stringify(JSON.stringify({ requested: true, meeting: plan }))}:${JSON.stringify(`Fixture reply\n${meeting.join_url}`)})});`;
  fs.writeFileSync(binary, `#!${process.execPath}\n${source}`, { mode: 0o700 });
  try {
    const results = [];
    for (const messages of [1, 30]) {
      const request = api.nativeRequest({ version: 1, type: "draft", id: "fixture", provider: "copilot", model: "", effort: "", instructions: "Create a Zoom meeting and reply with its link", zoomContext: "a".repeat(64), timezone: "Asia/Tokyo", userEmail: "owner@example.test", subject: "Fixture", messages: Array.from({ length: messages }, () => ({ sender: "reader@example.test", body: "Fixture source. ".repeat(64) })) });
      const samples = [];
      for (let iteration = 0; iteration < 9; iteration++) {
        let data = { records: {}, credentials: { accessToken: "fixture", expires: time + 3600000, user: { id: "fixture-host", email: "host@example.test" } } }, posts = 0;
        const store = { load: () => structuredClone(data), save: value => { data = structuredClone(value); }, locked: action => action() };
        const zoom = { store, now: () => time, fetch: async (url, args) => { if (args.method === "POST") posts++; return Response.json(url.endsWith("/users/me") ? data.credentials.user : meeting); } };
        const run = () => host.runReply(request, { executables: { copilot: binary } }, undefined, { zoom });
        await run(); fs.writeFileSync(counter, "");
        const start = performance.now();
        for (let retry = 0; retry < 3; retry++) { const result = await run(); assert.deepEqual(result.zoomMeeting, meeting); assert.equal(result.body, `Fixture reply\n${meeting.join_url}`); }
        const ms = performance.now() - start, calls = fs.readFileSync(counter, "utf8").trim().split("\n");
        assert.equal(posts, 1);
        if (iteration >= 2) samples.push({ ms, plannerStarts: calls.filter(value => value === "plan").length, draftStarts: calls.filter(value => value === "draft").length });
      }
      const times = samples.map(value => value.ms).sort((a, b) => a - b);
      results.push({ messages, sourceCharacters: request.messages.reduce((sum, value) => sum + value.body.length, 0), retries: 3, trials: samples.length, medianMs: Number(times[3].toFixed(1)), minMs: Number(times[0].toFixed(1)), maxMs: Number(times.at(-1).toFixed(1)), plannerStarts: samples[0].plannerStarts, draftStarts: samples[0].draftStarts, equivalentOutput: true, meetingPosts: 1 });
    }
    // Real AES-GCM, fsync and atomic rename; a harmless subprocess stands in for
    // each Keychain lookup. These timings do not measure macOS Keychain itself.
    const storageSamples = [];
    for (let iteration = 0; iteration < 9; iteration++) {
      const storageRoot = path.join(directory, `storage-${iteration}`); fs.mkdirSync(storageRoot);
      const key = randomBytes(32); let lookups = 0;
      const store = new zoomApi.Store(storageRoot, () => { lookups++; execFileSync("/usr/bin/true"); return key; });
      store.save({ records: {}, credentials: { accessToken: "fixture", expires: time + 3600000, user: { id: "fixture-host", email: "host@example.test" } } }); lookups = 0;
      const input = api.nativeRequest({ version: 1, type: "draft", id: "storage", provider: "copilot", model: "", instructions: "Create a Zoom meeting", zoomContext: "a".repeat(64), timezone: "Asia/Tokyo", subject: "Fixture", messages: [{ sender: "fixture@example.test", body: "Fixture source" }] });
      let posts = 0; const start = performance.now();
      const result = await zoomApi.prepare(input, async () => JSON.stringify({ requested: true, meeting: plan }), undefined, { store, now: () => time, fetch: async (url, options) => { if (options.method === "POST") posts++; return Response.json(url.endsWith("/users/me") ? { id: "fixture-host", email: "host@example.test" } : meeting); } });
      const ms = performance.now() - start; assert.deepEqual(result.meeting, meeting); assert.equal(posts, 1);
      if (iteration >= 2) storageSamples.push({ ms, lookups });
    }
    const storageTimes = storageSamples.map(value => value.ms).sort((a, b) => a - b);
    assert.ok(storageSamples.every(value => value.lookups === storageSamples[0].lookups));
    const storage = { trials: storageSamples.length, medianMs: Number(storageTimes[3].toFixed(1)), minMs: Number(storageTimes[0].toFixed(1)), maxMs: Number(storageTimes.at(-1).toFixed(1)), keyLookups: storageSamples[0].lookups, equivalentOutput: true, meetingPosts: 1 };
    process.stdout.write(JSON.stringify({ node: process.version, platform: `${process.platform}-${process.arch}`, warmups: 2, results, storage }, null, 2) + "\n");
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
