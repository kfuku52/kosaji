"use strict";
// Synthetic, deterministic workload. No Google connection or user state.
const { performance } = require("node:perf_hooks"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { Store, hash } = require("../prototype/ai-reply/calendar/store.cjs"), { Engine } = require("../prototype/ai-reply/calendar/engine.cjs");
const NOW = Date.parse("2026-10-23T08:00:00Z");
async function workload(latencyMs = 2, scoped = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-bench-")), store = new Store(root).open();
  const config = { enabled: true, account: "source@example.test", calendarAccount: "owner@example.test", calendarId: "owner@example.test", timezone: "Asia/Tokyo", intervalMinutes: 10 };
  store.update(s => { s.config = config; });
  const events = new Map(), labels = [[], [], ["request"]], counts = {};
  const occurrences = Array.from({ length: 20 }, (_, index) => {
    const start = new Date(Date.parse("2026-11-05T02:00:00Z") + index * 3600000).toISOString(), end = new Date(Date.parse(start) + 1800000).toISOString();
    return { kind: "event", title: `Session ${index}`, start, end, timezone: "Asia/Tokyo", summary: "Confirmed session", instructions: "Join using the link", location: "", joinUrls: ["https://join.example.test/session"], eventUrls: [], evidence: [{ messageId: "m2", text: "Confirmed timetable" }] };
  });
  const google = { identity: async () => {}, async call(method, resource, params = {}, data) {
    const category = resource.endsWith("/events") ? method === "GET" ? "calendarLists" : "calendarWrites" : resource.includes("/events/") ? "calendarReads" : resource.includes("/threads/") ? "threadReads" : "mailCalls";
    counts[category] = (counts[category] || 0) + 1;
    if (latencyMs) await new Promise(resolve => setTimeout(resolve, latencyMs));
    if (resource.endsWith("/labels")) return { labels: [{ id: "request", name: "Calendar" }, { id: "done", name: "Calendared" }] };
    if (resource.endsWith("/messages")) {
      const page = Number(params.pageToken || 0);
      if (scoped && page < 30) return {
        messages: Array.from({ length: 100 }, (_, index) => ({ id: `mail-${page}-${index}`, threadId: `thread-${page}-${index}` })),
        nextPageToken: String(page + 1)
      };
      return { messages: labels[2].includes("done") ? [] : [{ id: "m2", threadId: "t1" }] };
    }
    if (resource.endsWith("/threads/t1")) return { id: "t1", messages: labels.map((labelIds, index) => ({ id: `m${index}`, threadId: "t1", internalDate: String(NOW - 3000 + index * 1000), labelIds, payload: { mimeType: "text/plain", headers: [], body: { data: Buffer.from("Confirmed timetable https://join.example.test/session\n" + "Schedule details. ".repeat(1800)).toString("base64url") } } })) };
    if (resource.endsWith("/messages/batchModify")) { labels[2] = [...new Set([...labels[2], ...data.addLabelIds])].filter(label => !data.removeLabelIds.includes(label)); return {}; }
    if (resource.endsWith("/messages/m2")) return { id: "m2", labelIds: labels[2] };
    if (resource.endsWith("/events")) {
      if (method === "POST") { events.set(data.id, structuredClone(data)); return data; }
      return { items: [...events.values()].filter(event => params.privateExtendedProperty
        ? `kosajiThread=${event.extendedProperties.private.kosajiThread}` === params.privateExtendedProperty
        : Date.parse(event.end.dateTime) > Date.parse(params.timeMin) && Date.parse(event.start.dateTime) < Date.parse(params.timeMax)) };
    }
    const event = events.get(resource.split("/").at(-1));
    if (!event) { const error = new Error("unavailable"); error.httpStatus = 404; throw error; } return structuredClone(event);
  } };
  const started = performance.now();
  try {
    const options = scoped ? { threadId: "t1" } : {};
    const result = await new Engine(store, google, async () => JSON.stringify({ status: "confirmed", complete: true, latestMessageId: "m2", occurrences }), { now: () => NOW }).run(options);
    if (result.error || events.size !== 20 || !labels[2].includes("done") || labels[2].includes("request")) throw new Error("Benchmark output mismatch");
    return { milliseconds: performance.now() - started, counts, output: hash({ events: [...events].sort(), requests: store.load().requests, labels }) };
  } finally { store.close(); fs.rmSync(root, { recursive: true, force: true }); }
}
async function main() {
  const iterations = 5, latencyMs = Number(process.argv[2] ?? 2), scoped = process.argv[3] === "--scoped";
  if (!Number.isFinite(latencyMs) || latencyMs < 0 || latencyMs > 100) throw new Error("Invalid latency");
  await workload(latencyMs, scoped);
  const runs = []; for (let i = 0; i < iterations; i++) runs.push(await workload(latencyMs, scoped));
  if (new Set(runs.map(r => r.output)).size !== 1) throw new Error("Unstable benchmark output");
  const times = runs.map(r => r.milliseconds).sort((a, b) => a - b);
  const description = "20 confirmed sessions, 3 messages, 97 KB source, empty calendar";
  process.stdout.write(JSON.stringify({ node: process.version, platform: `${process.platform}/${process.arch}`, workload: scoped ? `${description}, selected thread behind 3,000 unrelated queued messages` : description, iterations, latencyMs, medianMs: times[2], minMs: times[0], maxMs: times[4], counts: runs[0].counts, output: runs[0].output, peakRssBytes: process.resourceUsage().maxRSS * 1024 }, null, 2) + "\n");
}
module.exports = { workload };
if (require.main === module) main().catch(() => { process.stderr.write("Calendar benchmark failed\n"); process.exitCode = 1; });
