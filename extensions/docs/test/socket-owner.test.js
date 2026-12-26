import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireSocketOwner } from "../packages/bridge/src/socket-owner.js";
import { startBridge } from "../packages/bridge/src/daemon.js";

const options = socket => ({ paths: { socket }, capability: "test", config: { allowedOrigins: [] }, idempotency: {}, writeIdempotency() {}, appendAudit() {} });
function location(t) {
  const dir = mkdtempSync(join(tmpdir(), "fdo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "b.sock");
}
test("a second bridge cannot replace a live socket, and shutdown permits restart", async t => {
  const socket = location(t);
  const first = startBridge(options(socket));
  await once(first.server, "listening");
  try {
    assert.throws(() => startBridge(options(socket)), { code: "BRIDGE_ALREADY_RUNNING" });
    assert.ok(existsSync(socket));
  } finally { const closed = once(first.server, "close"); first.shutdown(); await closed; }
  const next = startBridge(options(socket));
  await once(next.server, "listening");
  first.shutdown();
  assert.ok(existsSync(socket));
  const closed = once(next.server, "close"); next.shutdown(); await closed;
});
test("a killed owner leaves a socket that the next bridge safely recovers", async t => {
  const socket = location(t);
  const module = new URL("../packages/bridge/src/daemon.js", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import {startBridge} from ${JSON.stringify(module)}; const b=startBridge({paths:{socket:${JSON.stringify(socket)}},capability:'test',config:{allowedOrigins:[]},idempotency:{},writeIdempotency(){},appendAudit(){}});b.server.on('listening',()=>process.stdout.write('ready'));`], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  const exit = once(child, "exit"); child.kill("SIGKILL"); await exit;
  assert.ok(existsSync(socket));
  const next = startBridge(options(socket));
  await once(next.server, "listening");
  const closed = once(next.server, "close"); next.shutdown(); await closed;
});
test("ownership cleanup cannot erase a newer record and corrupt locks fail closed", t => {
  const socket = location(t);
  const release = acquireSocketOwner(socket);
  writeFileSync(`${socket}.owner`, JSON.stringify({ pid: process.pid, token: "replacement" }));
  release();
  assert.equal(JSON.parse(readFileSync(`${socket}.owner`)).token, "replacement");
  writeFileSync(`${socket}.owner`, "corrupt");
  assert.throws(() => acquireSocketOwner(socket), { code: "BRIDGE_LOCK_INVALID" });
});
test("shutdown tolerates an already removed runtime directory without recreating it", t => {
  const dir = mkdtempSync(join(tmpdir(), "fdo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const release = acquireSocketOwner(join(dir, "b.sock"));
  rmSync(dir, { recursive: true });
  assert.doesNotThrow(release);
  assert.equal(existsSync(dir), false);
});

test("unowned socket paths and interrupted startup gates are never deleted", t => {
  const socket = location(t);
  writeFileSync(socket, "unowned");
  assert.throws(() => acquireSocketOwner(socket), { code: "BRIDGE_SOCKET_IN_USE" });
  assert.equal(readFileSync(socket, "utf8"), "unowned");
  mkdirSync(`${socket}.startup`);
  assert.throws(() => acquireSocketOwner(socket), { code: "BRIDGE_STARTUP_BUSY" });
});

test("a failed socket bind releases ownership so startup can be retried", async t => {
  const socket = location(t);
  const opts = options(socket);
  Object.defineProperty(opts, "config", { get() {
    writeFileSync(socket, "occupied during startup");
    return { allowedOrigins: [] };
  } });
  const failed = startBridge(opts);
  const [error] = await once(failed.server, "error");
  assert.equal(error.code, "EADDRINUSE");
  failed.shutdown();
  assert.equal(existsSync(`${socket}.owner`), false);
  assert.equal(readFileSync(socket, "utf8"), "occupied during startup");
  rmSync(socket);
  const next = startBridge(options(socket));
  await once(next.server, "listening");
  const closed = once(next.server, "close"); next.shutdown(); await closed;
});
