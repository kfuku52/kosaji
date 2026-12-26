import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { startNativeHost } from "../packages/bridge/src/native-host.js";
import { BRIDGE_CAPABILITIES, BRIDGE_PROTOCOL_VERSION, PRODUCT_VERSION } from "../packages/core/src/version.js";

function native() {
  const socket = new EventEmitter();
  const writes = [];
  const frames = [];
  const exits = [];
  Object.assign(socket, { setEncoding() {}, write: (data) => writes.push(JSON.parse(data)), end() {}, destroy() {} });
  const input = new EventEmitter();
  const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";
  const output = Object.assign(new EventEmitter(), { write: (data) => frames.push(data) });
  const options = { socket, input, output, origin, config: { allowedOrigins: [origin] }, capability: "synthetic",
    exit: (code) => exits.push(code) };
  return { socket, writes, frames, exits, input, output, options };
}
function frame(value) {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4); header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

test("native framing preserves partial messages and authenticates only the configured origin", () => {
  const h = native();
  const channel = startNativeHost(h.options);
  h.socket.emit("connect");
  assert.equal(h.writes[0].role, "extension");
  assert.equal(h.writes[0].origin, h.options.origin);
  const ready = { type: "ready", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES };
  h.socket.emit("data", JSON.stringify(ready) + "\n");
  assert.equal(JSON.parse(h.frames[0].subarray(4)).type, "kosaji.bridgeReady");
  const message = { id: "synthetic-request", ok: true, result: {} };
  const bytes = frame(message);
  h.input.emit("data", bytes.subarray(0, 6));
  assert.equal(h.writes.length, 1);
  h.input.emit("data", bytes.subarray(6));
  assert.deepEqual(h.writes[1], message);
  h.socket.emit("data", JSON.stringify(message) + "\n");
  assert.deepEqual(JSON.parse(h.frames[1].subarray(4)), message);
  h.input.emit("end");
  assert.equal(channel.closed, true);
  const denied = native();
  startNativeHost({ ...denied.options, origin: "chrome-extension://pppppppppppppppppppppppppppppppp/" });
  assert.deepEqual(denied.exits, [2]);
});

test("oversized, malformed, and incompatible native traffic fails closed", () => {
  const oversized = native(); startNativeHost(oversized.options);
  const header = Buffer.alloc(4); header.writeUInt32LE(1024 * 1024 + 1);
  oversized.input.emit("data", header);
  assert.deepEqual(oversized.exits, [3]);
  const malformed = native(); startNativeHost(malformed.options);
  malformed.input.emit("data", Buffer.from([1, 0, 0, 0, 123]));
  assert.deepEqual(malformed.exits, [4]);
  const incompatible = native(); startNativeHost(incompatible.options);
  incompatible.socket.emit("data", JSON.stringify({ type: "ready", productVersion: "0.2.5", protocolVersion: 2 }) + "\n");
  assert.deepEqual(incompatible.exits, [6]);
  const wrongRole = native(); startNativeHost(wrongRole.options);
  wrongRole.socket.emit("data", JSON.stringify({ type: "ready", role: "client", productVersion: PRODUCT_VERSION,
    protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES }) + "\n");
  assert.deepEqual(wrongRole.exits, [6]);
  assert.deepEqual(wrongRole.frames, []);
  const disconnected = native(); startNativeHost(disconnected.options);
  disconnected.socket.emit("error", new Error("synthetic disconnect"));
  assert.deepEqual(disconnected.exits, [5]);
});

test("daemon socket closure exits the native host so Chrome can reconnect", () => {
  const h = native();
  startNativeHost(h.options);
  h.socket.emit("close");
  assert.deepEqual(h.exits, [0]);
});

test("invalid UTF-8 in a native frame cannot be forwarded as changed JSON text", () => {
  const h = native();
  const channel = startNativeHost(h.options);
  const valid = { value: "literal �" };
  const corrupt = frame({ value: "x" });
  corrupt[corrupt.indexOf("x")] = 0xff;
  h.input.emit("data", Buffer.concat([frame(valid), corrupt, frame({ value: "later" })]));
  h.input.emit("data", frame({ value: "ignored" }));
  h.socket.emit("close");
  assert.deepEqual(h.writes, [valid]);
  assert.deepEqual(h.exits, [4]);
  assert.equal(channel.closed, true);
});

test("Chrome closing before connection skips the native handshake and any late writes", () => {
  const h = native();
  startNativeHost(h.options);
  h.input.emit("end");
  h.socket.emit("connect");
  h.socket.emit("data", '{"id":"late"}\n');
  h.socket.emit("close");
  assert.deepEqual(h.exits, [0]);
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.frames, []);
});

test("native stream and handshake failures shut the channel down once without leaking diagnostics", () => {
  for (const failure of ["input", "output", "send", "reply"]) {
    const h = native();
    const channel = startNativeHost(h.options);
    const fail = () => { throw new Error("synthetic private detail"); };
    if (failure === "send") {
      h.socket.write = fail;
      h.socket.emit("connect");
    } else if (failure === "reply") {
      h.output.write = fail;
      h.socket.emit("data", '{"id":"synthetic"}\n');
    } else h[failure].emit("error", new Error("synthetic private detail"));
    h.socket.emit("error", new Error("late failure"));
    h.socket.emit("close");
    assert.equal(channel.closed, true);
    assert.deepEqual(h.exits, [5]);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.frames, []);
  }
});

test("native framing accepts fragmented headers, UTF-8 bodies, and consecutive frames", () => {
  const values = [{ value: "synthetic 日🦊" }, { value: "second" }];
  const bytes = Buffer.concat(values.map(frame));
  for (const size of [1, 2, 3, 4, 5, bytes.length]) {
    const h = native();
    startNativeHost(h.options);
    h.input.emit("data", Buffer.alloc(0));
    for (let offset = 0; offset < bytes.length; offset += size) {
      h.input.emit("data", bytes.subarray(offset, offset + size));
    }
    assert.deepEqual(h.writes, values);
    assert.deepEqual(h.exits, []);
  }
});

test("native framing preserves the exact size boundary and rejects invalid fragmented frames", () => {
  const value = { value: "x".repeat(1024 * 1024 - 12) };
  const bytes = frame(value);
  assert.equal(bytes.length, 1024 * 1024 + 4);
  const accepted = native();
  startNativeHost(accepted.options);
  accepted.input.emit("data", bytes.subarray(0, 4));
  assert.deepEqual(accepted.writes, []);
  for (let offset = 4; offset < bytes.length; offset += 16384) {
    accepted.input.emit("data", bytes.subarray(offset, offset + 16384));
  }
  assert.deepEqual(accepted.writes, [value]);
  assert.deepEqual(accepted.exits, []);

  const oversized = Buffer.alloc(4);
  oversized.writeUInt32LE(1024 * 1024 + 1);
  for (const [bytes, expected] of [[oversized, 3], [Buffer.alloc(4), 4], [Buffer.from([1, 0, 0, 0, 123]), 4]]) {
    const h = native();
    startNativeHost(h.options);
    for (const byte of bytes) h.input.emit("data", Buffer.from([byte]));
    assert.deepEqual(h.exits, [expected]);
    assert.deepEqual(h.writes, []);
  }
});

test("native framing closes a disconnected channel with an incomplete frame", () => {
  const h = native();
  const channel = startNativeHost(h.options);
  h.input.emit("data", frame({ value: "synthetic" }).subarray(0, 7));
  h.input.emit("end");
  assert.equal(channel.closed, true);
  assert.deepEqual(h.writes, []);
  h.socket.emit("close");
  assert.deepEqual(h.exits, [0]);
});
