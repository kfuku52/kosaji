import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { PRODUCT_VERSION, BRIDGE_PROTOCOL_VERSION, BRIDGE_CAPABILITIES } from "../packages/core/src/version.js";

test("background cancels a disconnected operation, rejects expired work, and ignores a stale port", async () => {
  const ports = [];
  let reconnect;
  let disconnectErrorReads = 0;
  let query = async () => [{ id: 7 }];
  const tabMessages = [];
  const originalChrome = globalThis.chrome;
  const originalTimer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => {
    if (delay === 1500) { reconnect = fn; return 1; }
    return originalTimer(fn, delay, ...args);
  };
  globalThis.chrome = {
    runtime: {
      get lastError() {
        disconnectErrorReads += 1;
        return { message: "Native host has exited." };
      },
      onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onMessage: { addListener() {} },
      connectNative() {
        const port = {
          closed: false, messages: [],
          onMessage: { addListener(fn) { port.receive = fn; } },
          onDisconnect: { addListener(fn) { port.disconnect = fn; } },
          postMessage(message) { if (port.closed) throw new Error("port closed"); port.messages.push(message); },
        };
        ports.push(port); return port;
      },
    },
    tabs: {
      query: () => query(),
      async sendMessage(_id, message) { tabMessages.push(message); return { ok: true, documentId: "1Abcdefghijklmnop", canInsert: true }; },
    },
  };
  const request = (id, method, params = {}) => ({ id, method, params, deadlineAt: Date.now() + 150_000 });
  try {
    await import(pathToFileURL(resolve("packages/extension/src/background.js")).href);
    const first = ports[0];
    const ready = { type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES };
    await first.receive(ready);
    let release;
    query = () => new Promise((resolve) => { release = () => resolve([{ id: 7 }]); });
    const active = first.receive(request("first", "extension.beginIntegration"));
    await new Promise((resolve) => setImmediate(resolve));
    await first.receive(request("busy", "extension.status"));
    assert.equal(first.messages.at(-1).error.code, "EXTENSION_BUSY");
    first.closed = true; first.disconnect();
    assert.equal(disconnectErrorReads, 1);
    await active; // Cancellation releases the command even before Chrome replies.
    release(); // Its late read cannot revive the cancelled operation.
    reconnect();
    const second = ports[1];
    query = async () => [{ id: 7 }];
    await first.receive(request("stale", "extension.beginIntegration"));
    assert.equal(second.messages.length, 0);
    await second.receive(ready);
    await second.receive({ ...request("expired", "extension.beginIntegration"), deadlineAt: Date.now() - 1 });
    assert.equal(second.messages.at(-1).error.code, "REQUEST_EXPIRED");
    await second.receive(request("begin", "extension.beginIntegration"));
    assert.equal(second.messages.at(-1).ok, true);
    await second.receive(request("canInsert", "extension.integrationCommand", { command: "Document.canInsertField", arguments: ["1Abcdefghijklmnop"] }));
    assert.equal(second.messages.at(-1).result, true);
    assert.ok(tabMessages.some((message) => message.type === "kosaji.canInsertField" && message.documentId === "1Abcdefghijklmnop"));
    await second.receive(request("end", "extension.endIntegration"));
  } finally { globalThis.chrome = originalChrome; globalThis.setTimeout = originalTimer; }
});
