import test from "node:test";
import assert from "node:assert/strict";
import { BRIDGE_CAPABILITIES, BRIDGE_PROTOCOL_VERSION, PRODUCT_VERSION } from "../packages/core/src/version.js";

test("Cite retries a failed native start and waits for a real handshake before reporting compatibility", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  const ports = [];
  let startup, onMessage, attempts = 0;
  globalThis.chrome = {
    tabs: { async query() { return []; } },
    identity: { async getAuthToken() { return {}; } },
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener(fn) { startup = fn; } },
      onMessage: { addListener(fn) { onMessage = fn; } },
      connectNative() {
        attempts++;
        if (attempts === 1) throw new Error("synthetic connection error");
        const port = {
          closed: false, replies: [],
          disconnect() { port.closed = true; },
          onMessage: { addListener(fn) { port.receive = fn; } },
          onDisconnect: { addListener(fn) {
            if (attempts === 2) throw new Error("synthetic listener failure");
            port.lost = fn;
          } },
          postMessage(message) { port.replies.push(message); },
        };
        ports.push(port);
        return port;
      },
    },
  };
  const status = () => new Promise(resolve => onMessage({ type: "kosaji.popupStatus" }, {}, resolve));
  const ready = { type: "kosaji.bridgeReady", protocolVersion: BRIDGE_PROTOCOL_VERSION,
    productVersion: PRODUCT_VERSION, capabilities: BRIDGE_CAPABILITIES };
  await import("../packages/extension/src/background.js");
  assert.equal(attempts, 1);
  startup();
  assert.equal(attempts, 1);
  t.mock.timers.tick(1500);
  assert.equal(attempts, 2);
  assert.equal(ports[0].closed, true);
  t.mock.timers.tick(1500);
  assert.equal(attempts, 3);
  startup();
  assert.equal(attempts, 3);

  let rendered;
  const check = status().then(value => { rendered = value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rendered, undefined);
  t.mock.timers.tick(5000);
  await check;
  assert.equal(rendered.connected, false);
  assert.equal(ports[1].closed, true);
  ports[1].lost();
  t.mock.timers.tick(1500);
  assert.equal(attempts, 4);
  const current = ports[2];
  const connecting = status();
  await ports[1].receive(ready);
  await current.receive(ready);
  const connected = await connecting;
  assert.equal(connected.connected, true);
  assert.equal(connected.bridgeVersionCompatible, true);
  t.mock.timers.tick(6500);
  assert.equal(current.closed, false);
  assert.equal(attempts, 4);

  current.lost();
  t.mock.timers.tick(1500);
  const disconnected = status();
  await new Promise(resolve => setImmediate(resolve));
  ports[3].lost();
  assert.equal((await disconnected).connected, false);
  t.mock.timers.tick(1500);
  await ports[4].receive({ ...ready, protocolVersion: -1 });
  const mismatch = await status();
  assert.equal(mismatch.connected, true);
  assert.equal(mismatch.bridgeVersionCompatible, false);

  ports[4].lost();
  t.mock.timers.tick(1500);
  const suspended = ports[5];
  const pending = status();
  await new Promise(resolve => setImmediate(resolve));
  // A native message may be delivered before overdue timers when Chrome wakes.
  t.mock.timers.setTime(Date.now() + 5000);
  await suspended.receive(ready);
  assert.equal((await pending).connected, false);
  assert.equal(suspended.closed, true);
  await suspended.receive({ id: "late", method: "extension.capabilities", deadlineAt: Date.now() + 1000 });
  assert.deepEqual(suspended.replies, []);
  t.mock.timers.tick(1500);
  assert.equal(attempts, 8);
  await ports[6].receive(ready);
  assert.equal((await status()).bridgeVersionCompatible, true);
});
