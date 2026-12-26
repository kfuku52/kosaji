"use strict";
const fs = require("node:fs"), path = require("node:path"), net = require("node:net"), os = require("node:os");
const { Store } = require("./store.cjs"), { Google } = require("./google.cjs"), { Engine, safeError } = require("./engine.cjs"), { migrate } = require("./migration.cjs");
const protocol = require("../extension/calendar-shared.js");
const recentRequests = (state, threadId) => Object.values(state.requests).filter(job => !threadId || job.threadId === threadId).sort((a,b) => b.updatedAt-a.updatedAt).slice(0,200);
function fitDetails(value) {
  // Keep room for the native envelope within the existing 128 KiB IPC limit.
  for (const item of [...value.requests].reverse()) {
    while (item.events?.length && Buffer.byteLength(JSON.stringify(value)) > 120000) { item.events.pop(); item.eventsOmitted++; }
  }
  return value;
}
function status(store, state = store.load(), threadId) {
  return { protocol: 1, revision: state.revision, settings: state.config || protocol.DEFAULTS, ai: state.ai, ...state.status, migration: state.migration,
    requests: recentRequests(state, threadId).map(job => ({ threadId: job.threadId, state: job.state, reason: job.reason, count: job.entries.length, updatedAt: job.updatedAt })) };
}
class Service {
  constructor(store, hostConfig = {}, dependencies = {}) { Object.assign(this, { store, hostConfig, dependencies }); this.busy = false; this.snapshotReads = new Map(); }
  google(options = {}) {
    const config = this.store.load().config, key = JSON.stringify(config), create = this.dependencies.google || ((config, options) => new Google(config, options));
    if (!this.googleClient || this.googleConfig !== key) { this.googleClient = create(config, {}); this.googleConfig = key; }
    // Share successful tokens, but keep each read's deadline and pending refresh
    // separate so a status timeout cannot cancel a registration's authentication.
    return Object.keys(options).length ? create(config, { ...options, cached: this.googleClient.cached }) : this.googleClient;
  }
  engine(options = {}) { return new Engine(this.store, this.google(options), (prompt, ai, jsonSchema) => (this.dependencies.runText || require("../native-host.cjs").runText)(ai, prompt, this.hostConfig, undefined, { jsonSchema }), this.dependencies); }
  async snapshot(running = this.busy, threadId) {
    const state = this.store.load(), jobs = recentRequests(state, threadId);
    const key = JSON.stringify([threadId, running, state.revision, state.config, state.ai, state.status, state.migration, jobs]);
    let pending = this.snapshotReads.get(key);
    if (!pending) {
      pending = this.readSnapshot(state, jobs, running, threadId); this.snapshotReads.set(key, pending);
      const clear = () => { if (this.snapshotReads.get(key) === pending) this.snapshotReads.delete(key); };
      pending.then(clear, clear);
    }
    // Callers may trim details for their own IPC envelopes independently.
    return structuredClone(await pending);
  }
  async readSnapshot(state, jobs, running, threadId) {
    const value = status(this.store, state, threadId);
    value.running = running || state.status.running;
    if (!state.config) return value;
    const signal = AbortSignal.timeout(this.dependencies.detailsTimeoutMs || 15000), tasks = []; let remaining = 20, engine;
    for (let index = 0; index < jobs.length; index++) {
      const job = jobs[index], item = value.requests[index];
      if (job.state !== "done" || job.reason || !job.entries.length) continue;
      const entries = job.entries.slice(0, remaining); remaining -= entries.length;
      Object.assign(item, { events: [], eventsError: null, eventsOmitted: job.entries.length - entries.length });
      tasks.push(...entries.map(entry => ({ entry, item })));
    }
    const read = async ({ entry }) => {
      if (signal.aborted) throw new Error("timeout");
      engine ||= this.engine({ signal });
      const event = await engine.verify(entry);
      const details = protocol.eventDetails({ title: (event.summary || "").slice(0, 240), location: (event.location || "").slice(0, 300),
        start: event.start.date || event.start.dateTime, end: event.end.date || event.end.dateTime, allDay: Boolean(event.start.date),
        timezone: event.start.timeZone || state.config.timezone, url: event.htmlLink });
      const url = new URL(details.url); url.searchParams.set("authuser", state.config.calendarAccount || state.config.account);
      return protocol.eventDetails({ ...details, url: url.href });
    };
    for (let offset = 0; offset < tasks.length; offset += 4) {
      const group = tasks.slice(offset, offset + 4), results = await Promise.allSettled(group.map(read));
      results.forEach((result, index) => {
        const item = group[index].item;
        if (result.status === "fulfilled") item.events.push(result.value);
        else item.eventsError ||= result.reason.message === "invalid_request" ? "verification_failed" : safeError(result.reason);
      });
    }
    for (const item of value.requests) if (item.eventsError) item.events = [];
    return fitDetails(value);
  }
  async handle(input) {
    const req = protocol.validate(input), state = this.store.load();
    if (req.expectedAccount && state.config?.account !== req.expectedAccount.toLowerCase()) throw new Error("account_mismatch");
    if (req.action === "status") return this.snapshot(undefined, req.threadId);
    if (this.busy) throw new Error("busy");
    this.busy = true;
    try {
      if (req.action === "save") {
        const config = protocol.settings(req.settings);
        if (req.revision !== state.revision) throw new Error("settings_conflict");
        if (state.config && (Object.keys(state.requests).length || Object.keys(state.legacy).length) && ["account", "calendarAccount", "calendarId"].some(k => (config[k] || config.account) !== (state.config[k] || state.config.account))) throw new Error("account_locked");
        if (Object.values(state.requests).some(j => j.entries.length && j.state !== "done") && state.config && config.timezone !== state.config.timezone) throw new Error("busy");
        if (config.enabled && fs.existsSync(path.join(os.homedir(), ".local/state/kfauto/gmail-inbox-assistant/state.json")) && (!state.migration?.complete || state.migration.account !== config.account || state.migration.calendarId !== config.calendarId)) throw new Error("migration_required");
        if (config.enabled) { const google = (this.dependencies.google || (c => new Google(c)))(config); await google.identity(); }
        this.store.update(s => { s.config = config; s.ai = protocol.ai(req.ai); s.revision++; });
      } else if (req.action === "ai") this.store.update(s => { s.ai = protocol.ai(req.ai); });
      else {
        if (!state.config) throw new Error("invalid_request");
        if (req.action === "connect") await this.google().connect(req.clientId, req.clientSecret, req.role);
        if (req.action === "disconnect") { this.google().disconnect(); this.store.update(s => { s.config.enabled = false; s.revision++; }); }
        if (req.action === "check") await this.google().identity();
        if (req.action === "migrate") await migrate(this.store, this.google(), req.legacyRepo, req.legacyState, this.dependencies);
        if (req.action === "run" || req.action === "preview") {
          const run = await this.engine().run({ preview: req.action === "preview", retry: true, expectedAccount: req.expectedAccount, threadId: req.threadId,
            requestLabel: req.action === "run" && Boolean(req.threadId && req.expectedAccount) });
          const results = req.threadId ? run.results.filter(item => item.threadId === req.threadId) : run.results;
          // Bound the IPC/native reply independently of the queue size. All
          // request receipts remain intact; the UI explicitly shows the total.
          return fitDetails({ ...await this.snapshot(false, req.threadId), run: { ...run, totalResults: results.length, results: results.slice(0, 100) } });
        }
      }
      return status(this.store);
    } finally { this.busy = false; }
  }
  async tick() {
    const state = this.store.load();
    const lastSweep = Object.hasOwn(state.status, "lastSweepAttempt") ? state.status.lastSweepAttempt : state.status.lastAttempt;
    const elapsed = Date.now() - (lastSweep || 0);
    if (this.busy || !state.config?.enabled || elapsed >= 0 && elapsed < state.config.intervalMinutes * 60000) return;
    this.busy = true;
    try { await this.engine().run(); }
    catch (error) { this.store.update(s => { s.status.error = safeError(error); }); }
    finally { this.busy = false; }
  }
}
function start(store, hostConfig = {}, dependencies = {}) {
  // The OS releases SQLite's exclusive singleton lock on crashes/reboots.
  // Only its current owner may unlink a leftover Unix-domain socket.
  const service = new Service(store, hostConfig, dependencies), socket = path.join(store.root, "service.sock");
  if (fs.existsSync(socket)) { if (!fs.lstatSync(socket).isSocket()) throw new Error("storage_failed"); fs.unlinkSync(socket); }
  const connections = new Set();
  const server = net.createServer(connection => {
    connections.add(connection); connection.on("close", () => connections.delete(connection));
    let buffer = "", used = false; connection.setEncoding("utf8"); connection.setTimeout(660000, () => connection.destroy());
    connection.on("error", () => {});
    connection.on("data", chunk => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > 16384) { connection.destroy(); return; }
      if (used || !buffer.includes("\n")) return; used = true;
      Promise.resolve().then(() => service.handle(JSON.parse(buffer))).then(value => connection.end(JSON.stringify({ ok: true, calendar: value }) + "\n"))
        .catch(error => connection.end(JSON.stringify({ ok: false, error: safeError(error) }) + "\n"));
    });
  });
  server.listen(socket, () => { fs.chmodSync(socket, 0o600); service.tick(); });
  const timer = setInterval(() => service.tick(), 30000);
  const close = async () => { clearInterval(timer); for (const c of connections) c.destroy(); await new Promise(resolve => server.close(resolve)); if (fs.existsSync(socket)) fs.unlinkSync(socket); store.close(); };
  return { server, service, close };
}
function client(request, root = path.join(os.homedir(), "Library/Application Support/Kosaji/CalendarRegistration"), dependencies = {}) {
  protocol.validate(request);
  return new Promise((resolve, reject) => {
    let buffer = "", ended = false;
    const payload = JSON.stringify(request) + "\n";
    const now = dependencies.now || Date.now;
    const timeoutMs = dependencies.timeoutMs || (request.action === "connect" ? 640000 : ["run", "preview", "migrate"].includes(request.action) ? 650000 : 40000);
    const deadline = now() + timeoutMs;
    let connection;
    try { connection = (dependencies.connect || net.connect)(path.join(root, "service.sock")); }
    catch { reject(new Error("helper_unavailable")); return; }
    const timer = setTimeout(() => finish(new Error("timeout")), Math.max(0, deadline - now()));
    function finish(error, result) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      connection.destroy();
      error ? reject(error) : resolve(result);
    }
    function expired() {
      if (!ended && now() >= deadline) finish(new Error("timeout"));
      return ended;
    }
    function unavailable() { finish(new Error("helper_unavailable")); }
    connection.setEncoding("utf8");
    connection.once("connect", () => {
      if (expired()) return;
      try { connection.write(payload); } catch { unavailable(); }
    });
    connection.on("error", unavailable);
    connection.on("end", unavailable);
    connection.on("close", unavailable);
    connection.on("data", chunk => {
      if (expired()) return;
      buffer += chunk; if (Buffer.byteLength(buffer) > 131072) { finish(new Error("too_large")); return; }
      if (!buffer.includes("\n")) return;
      try {
        const result = protocol.readReply(JSON.parse(buffer));
        if (result.ok) finish(null, result.calendar);
        else finish(new Error(result.error));
      } catch { finish(new Error("helper_update_required")); }
    });
  });
}
module.exports = { Service, status, start, client };
if (require.main === module) {
  process.umask(0o077);
  try {
    const hostConfig = JSON.parse(fs.readFileSync(path.join(__dirname, "../config.json"), "utf8"));
    const runtime = start(new Store().open(), hostConfig);
    for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => { if (runtime.service.busy) process.exit(0); else runtime.close().then(() => process.exit(0)); });
    runtime.server.on("error", () => process.exit(1));
  } catch { process.stderr.write("Kosaji calendar service could not start.\n"); process.exitCode = 1; }
}
