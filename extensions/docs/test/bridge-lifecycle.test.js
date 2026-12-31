import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { bridgeRequest as sendBridgeRequest } from "../packages/bridge/src/client.js";
import { PRODUCT_VERSION, BRIDGE_PROTOCOL_VERSION, BRIDGE_CAPABILITIES, DOCUMENT_ITEM_REUSE_CAPABILITY, DOCUMENT_DISCOVERY_CAPABILITY, DOCUMENT_METADATA_CAPABILITY, BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY } from "../packages/core/src/version.js";
import { install } from "../packages/bridge/src/install.js";

// Replace only credential/config access; exercise production transport code.
function source(name, runtime) {
  const url = new URL(`../packages/bridge/src/${name}`, import.meta.url);
  return readFileSync(url, "utf8").replace(/^#!.*\n/, "")
    .replace(/import \{[^\n]+\} from "\.\/runtime.js";/, runtime)
    .replace(/from "(\.[^"]+)"/g, (_, path) => `from ${JSON.stringify(new URL(path, url).href)}`);
}
// Exercise the canonical module so lifecycle tests also measure shipped code.
function bridgeRequest(method, params, options) {
  return sendBridgeRequest(method, params, { capability: "test", ...options });
}
const ready = { type: "ready", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES };

async function serve(t, handler) {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    handler(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  return { host: "127.0.0.1", port: server.address().port };
}

test("bridge preserves handshake rejection and rejects incompatible ready", async (t) => {
  for (const message of [
    { type: "error", error: { code: "VERSION_MISMATCH", message: "Incompatible." } },
    { ...ready, protocolVersion: -1 },
  ]) {
    const socketPath = await serve(t, (socket) => socket.once("data", () => socket.end(`${JSON.stringify(message)}\n`)));
    await assert.rejects(bridgeRequest("status", {}, { socketPath, timeoutMs: 1000 }), { code: "VERSION_MISMATCH" });
  }
});

test("new client refuses default reuse tools before dispatch to an older companion", async (t) => {
  for (const method of ["previewCitation", "insertCitation", "auditDuplicateItems"]) {
    let received = false;
    const socketPath = await serve(t, socket => socket.once("data", () => {
      socket.on("data", () => { received = true; });
      socket.write(JSON.stringify({ ...ready, capabilities: BRIDGE_CAPABILITIES.filter(c => c !== DOCUMENT_ITEM_REUSE_CAPABILITY) }) + "\n");
    }));
    await assert.rejects(bridgeRequest(method, {}, { socketPath, timeoutMs: 1000 }), { code: "BRIDGE_UPDATE_REQUIRED" });
    assert.equal(received, false);
  }
});

test("bridge reports premature close promptly", async (t) => {
  const socketPath = await serve(t, (socket) => socket.once("data", () => socket.end()));
  await assert.rejects(bridgeRequest("status", {}, { socketPath, timeoutMs: 1000 }), { code: "BRIDGE_DISCONNECTED" });
});

test("a response cannot confirm a request before a compatible client handshake", async (t) => {
  for (const response of [
    { id: "known", ok: true, result: { done: true } }, { ...ready, role: "extension" },
    { type: "error", error: { code: "EXAMPLE", message: { toString: null } } }
  ]) {
    const socketPath = await serve(t, socket => socket.once("data", () => socket.end(JSON.stringify(response) + "\n")));
    await assert.rejects(bridgeRequest("insertCitation", {}, { socketPath, randomUUIDImpl: () => "known", timeoutMs: 1000 }),
      { code: "INVALID_BRIDGE_RESPONSE" });
  }
});

test("malformed responses cannot confirm a submitted write or expose arbitrary error details", async (t) => {
  for (const response of [
    { ok: "false", result: { done: true } }, { ok: true }, { ok: true, result: null },
    { id: "unrelated", ok: true, result: {} }, { ok: true, result: [] },
    { ok: true, result: {}, error: { code: "CONTRADICTORY", message: "private" } },
    { ok: false, error: { code: 123, message: "private" } },
    { ok: false, error: { code: "PRIVATE", message: { toString: null } } },
    { type: "error", error: { code: "UNRELATED", message: "private" } }
  ]) {
    const socketPath = await serve(t, socket => socket.once("data", () => {
      socket.once("data", data => {
        const { id } = JSON.parse(data);
        socket.end(JSON.stringify({ id, ...response }) + "\n");
      });
      socket.write(JSON.stringify(ready) + "\n");
    }));
    for (const method of ["status", "refreshCitations"]) {
      await assert.rejects(bridgeRequest(method, {}, { socketPath, timeoutMs: 1000 }), error => {
        assert.equal(error.code, method === "status" ? "INVALID_BRIDGE_RESPONSE" : "OPERATION_OUTCOME_UNKNOWN");
        assert.doesNotMatch(error.message, /private/i);
        return true;
      });
    }
  }
});

test("review tools refuse an older companion without disclosing selected documents", async (t) => {
  let received = false;
  const socketPath = await serve(t, socket => socket.once("data", () => {
    socket.on("data", () => { received = true; });
    socket.write(JSON.stringify({ ...ready, capabilities: BRIDGE_CAPABILITIES.filter(c => c !== "reference-panel-v1") }) + "\n");
  }));
  await assert.rejects(bridgeRequest("citationEvidence", { documentIds: ["test-document"] }, { socketPath, timeoutMs: 1000 }),
    { code: "BRIDGE_UPDATE_REQUIRED" });
  assert.equal(received, false);
});

test("ticket and AI responses stay private when a companion lacks the negotiated AI capability", async t => {
  let received = false;
  const socketPath = await serve(t, socket => socket.once("data", () => {
    socket.on("data", () => { received = true; });
    socket.write(JSON.stringify({ ...ready, capabilities: BRIDGE_CAPABILITIES.filter(c => c !== "ai-panel-v1") }) + "\n");
  }));
  for (const method of ["aiRequest", "aiReply"]) {
    await assert.rejects(bridgeRequest(method, { ticket: "private" }, { socketPath, timeoutMs: 1000 }), { code: "BRIDGE_UPDATE_REQUIRED" });
  }
  assert.equal(received, false);
});

test("bibliography markers refuse an older companion before dispatch", async (t) => {
  let received = false;
  const socketPath = await serve(t, socket => socket.once("data", () => {
    socket.on("data", () => { received = true; });
    socket.write(JSON.stringify({ ...ready, capabilities: BRIDGE_CAPABILITIES.filter(c => c !== BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY) }) + "\n");
  }));
  await assert.rejects(bridgeRequest("insertBibliography", { anchorText: "[Fixture bibliography]" }, { socketPath, timeoutMs: 1000 }), { code: "BRIDGE_UPDATE_REQUIRED" });
  assert.equal(received, false);
});

test("document discovery refuses an older companion before dispatch with an actionable update error", async (t) => {
  let received = false;
  const socketPath = await serve(t, socket => socket.once("data", () => {
    socket.on("data", () => { received = true; });
    socket.write(JSON.stringify({ ...ready, capabilities: BRIDGE_CAPABILITIES.filter(c => c !== DOCUMENT_DISCOVERY_CAPABILITY) }) + "\n");
  }));
  await assert.rejects(bridgeRequest("listDocuments", {}, { socketPath, timeoutMs: 1000 }), { code: "BRIDGE_UPDATE_REQUIRED" });
  assert.equal(received, false);
});

test("document metadata inspection refuses an older companion before a read is dispatched", async (t) => {
  let received = false;
  const socketPath = await serve(t, socket => socket.once("data", () => {
    socket.on("data", () => { received = true; });
    socket.write(JSON.stringify({ ...ready, capabilities: BRIDGE_CAPABILITIES.filter(c => c !== DOCUMENT_METADATA_CAPABILITY) }) + "\n");
  }));
  await assert.rejects(bridgeRequest("inspectDocument", {}, { socketPath, timeoutMs: 1000 }), { code: "BRIDGE_UPDATE_REQUIRED" });
  assert.equal(received, false);
});

test("submitted mutation timeout has unknown outcome, never ordinary failure", async (t) => {
  const socketPath = await serve(t, (socket) => socket.once("data", () => socket.write(`${JSON.stringify(ready)}\n`)));
  await assert.rejects(bridgeRequest("refreshCitations", { idempotencyKey: "test" }, { socketPath, timeoutMs: 100 }), { code: "OPERATION_OUTCOME_UNKNOWN" });
});

test("local setup consumes the original client deadline without leaving an expired socket open", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  let connections = 0, destroyed = 0;
  function connectImpl() {
    connections++;
    return Object.assign(new EventEmitter(), { setEncoding() {}, destroy() { destroyed++; } });
  }
  const delayed = duration => bridgeRequest("status", {}, {
    timeoutMs: 1000, socketPath: "fixture", connectImpl,
    randomUUIDImpl() { t.mock.timers.tick(duration); return "synthetic"; },
  });
  const expired = delayed(1000);
  t.mock.timers.tick(1000);
  await assert.rejects(expired, { code: "REQUEST_EXPIRED" });
  assert.equal(connections, 0);
  const pending = delayed(750);
  t.mock.timers.tick(249);
  assert.equal(destroyed, 0);
  t.mock.timers.tick(1);
  assert.equal(destroyed, 1);
  await assert.rejects(pending, { code: "BRIDGE_TIMEOUT" });
});

test("late socket events cannot beat the absolute client deadline even before timeout callbacks", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const phase of ["connect", "ready", "result"]) {
    for (const method of ["status", "insertCitation"]) {
      const writes = [];
      const socket = Object.assign(new EventEmitter(), {
        setEncoding() {}, write(data) { writes.push(JSON.parse(data)); }, destroy() {}, end() {}
      });
      const pending = bridgeRequest(method, {}, { socketPath: "fixture", connectImpl: () => socket, timeoutMs: 1000 });
      if (phase === "connect") t.mock.timers.tick(1000);
      socket.emit("connect");
      if (phase === "ready") t.mock.timers.tick(1000);
      socket.emit("data", JSON.stringify(ready) + "\n");
      if (phase === "result") t.mock.timers.tick(1000);
      socket.emit("data", JSON.stringify({ id: writes.at(-1)?.id, ok: true, result: { done: true } }) + "\n");
      const submitted = phase === "result";
      await assert.rejects(pending, { code: submitted && method === "insertCitation" ? "OPERATION_OUTCOME_UNKNOWN" : "BRIDGE_TIMEOUT" });
      assert.equal(writes.length, phase === "connect" ? 0 : submitted ? 2 : 1);
    }
  }
});

test("bridge completes a response and sends a request only once", async (t) => {
  let requests = 0;
  const socketPath = await serve(t, (socket) => {
    socket.once("data", () => {
      socket.on("data", (data) => {
        for (const line of data.toString().trim().split("\n")) {
          const request = JSON.parse(line);
          requests += 1;
          socket.write(`${JSON.stringify({ id: request.id, ok: true, result: { done: true } })}\n`);
        }
      });
      socket.write(`${JSON.stringify(ready)}\n${JSON.stringify(ready)}\n`);
    });
  });
  assert.deepEqual(await bridgeRequest("status", {}, { socketPath }), { done: true });
  assert.equal(requests, 1);
});

test("daemon-reported transport loss has the same mutation outcome as local timeout", async (t) => {
  for (const code of ["EXTENSION_TIMEOUT", "EXTENSION_DISCONNECTED"]) {
    for (const method of ["insertCitation", "status"]) {
      const socketPath = await serve(t, (socket) => {
        socket.once("data", () => {
          socket.on("data", data => {
            for (const line of data.toString().trim().split("\n")) {
              const request = JSON.parse(line);
              socket.write(JSON.stringify({ id: request.id, ok: false, error: { code, message: "Transport ended." } }) + "\n");
            }
          });
          socket.write(JSON.stringify(ready) + "\n");
        });
      });
      await assert.rejects(bridgeRequest(method, {}, { socketPath, timeoutMs: 1000 }), {
        code: method === "insertCitation" ? "OPERATION_OUTCOME_UNKNOWN" : code,
      });
    }
  }
});

test("native host exits after daemon close even while Chrome stdin stays open", async (t) => {
  const socketPath = await serve(t, (socket) => socket.once("data", () => socket.end(`${JSON.stringify(ready)}\n`)));
  const code = source("native-host.js", `const getCapability = () => "test"; const readConfig = () => ({allowedOrigins:[undefined]}); const runtimePaths = () => ({socket:${JSON.stringify(socketPath)}});`);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `${code}\nstartNativeHost();`], { stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill());
  child.stdout.resume();
  child.stderr.resume();
  const [status] = await once(child, "exit", { signal: AbortSignal.timeout(3000) });
  assert.equal(status, 0);
});

test("installer rejects invalid IDs before touching runtime or files", () => {
  for (const id of [undefined, "INVALID", "a".repeat(31), "q".repeat(32)]) {
    assert.throws(() => install(id), /valid Chrome extension ID/);
  }
});
