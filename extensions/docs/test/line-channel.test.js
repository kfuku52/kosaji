import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { LineChannel } from "../packages/bridge/src/line-channel.js";

class FakeSocket extends EventEmitter {
  setEncoding() {}

  write(value) {
    this.written = (this.written ?? "") + value;
  }

  end() {
    this.ended = true;
  }

  destroy(error) {
    this.destroyedWith = error;
    this.destroyed = true;
    this.emit("error", error);
  }
}

test("accepts multiple individually bounded messages in one large chunk", () => {
  const socket = new FakeSocket();
  const channel = new LineChannel(socket);
  const messages = [];
  channel.on("message", (message) => messages.push(message));
  const first = JSON.stringify({ value: "a".repeat(600_000) });
  const second = JSON.stringify({ value: "b".repeat(600_000) });
  socket.emit("data", `${first}\n${second}\n`);
  assert.equal(messages.length, 2);
  assert.equal(socket.destroyedWith, undefined);
});

test("a write-ahead failure prevents transmission and local size errors skip the callback", () => {
  const socket = new FakeSocket();
  const channel = new LineChannel(socket);
  let intents = 0;
  const prepare = () => { intents++; assert.equal(socket.written, undefined); };
  assert.throws(() => channel.send({ title: "文".repeat(350_000) }, prepare), { code: "MESSAGE_TOO_LARGE" });
  assert.equal(intents, 0);
  assert.throws(() => channel.send({ id: 1 }, () => { throw new Error("disk full"); }), /disk full/);
  channel.send({ id: 2 }, prepare);
  assert.equal(intents, 1);
  assert.equal(socket.written, '{"id":2}\n');
});

test("closes oversized and malformed local messages without crashing", () => {
  const oversizedSocket = new FakeSocket();
  new LineChannel(oversizedSocket);
  oversizedSocket.emit("data", "a".repeat(1024 * 1024 + 1));
  assert.equal(oversizedSocket.destroyedWith?.code, "MESSAGE_TOO_LARGE");

  const malformedSocket = new FakeSocket();
  new LineChannel(malformedSocket);
  malformedSocket.emit("data", "{broken}\n");
  assert.equal(malformedSocket.destroyedWith?.code, "INVALID_JSON");
});

test("malformed UTF-8 cannot silently change a field or discard an earlier complete line", async () => {
  const bytes = Buffer.concat([Buffer.from('{"value":"valid"}\n{"value":"'), Buffer.from([0xf0, 0x9f]), Buffer.from('"}\n{"value":"later"}\n')]);
  for (const size of [1, 4, bytes.length]) {
    const socket = new PassThrough();
    const channel = new LineChannel(socket);
    const messages = [], failures = [];
    channel.on("message", value => messages.push(value));
    channel.on("error", error => failures.push(error.code));
    const closed = new Promise(resolve => socket.once("close", resolve));
    for (let offset = 0; offset < bytes.length && !socket.destroyed; offset += size) {
      socket.write(bytes.subarray(offset, offset + size));
    }
    if (!socket.destroyed) socket.end();
    await closed;
    assert.deepEqual(messages, [{ value: "valid" }]);
    assert.deepEqual(failures, ["INVALID_JSON"]);
    assert.equal(channel.closed, true);
  }
});

test("byte fragments preserve literal replacement characters and bound incomplete UTF-8", () => {
  const socket = new FakeSocket();
  const channel = new LineChannel(socket);
  const messages = [];
  channel.on("message", value => messages.push(value));
  for (const byte of Buffer.from('"日本語🦊�"\n')) socket.emit("data", Buffer.from([byte]));
  assert.deepEqual(messages, ["日本語🦊�"]);
  socket.emit("data", Buffer.alloc(1024 * 1024, 0x61));
  socket.emit("data", Buffer.from([0xf0]));
  assert.equal(socket.destroyedWith?.code, "MESSAGE_TOO_LARGE");
  assert.equal(channel.closed, true);
  const truncated = new FakeSocket();
  new LineChannel(truncated);
  truncated.emit("data", Buffer.from([0x22, 0xe3, 0x81]));
  truncated.emit("end");
  assert.equal(truncated.destroyedWith?.code, "INVALID_JSON");
});

test("closing a channel while handling a line discards coalesced and later messages", () => {
  for (const close of ["close", "destroy"]) {
    const socket = new FakeSocket();
    const channel = new LineChannel(socket);
    const messages = [];
    channel.on("message", value => { messages.push(value); channel[close](); });
    socket.emit("data", "1\n2\n");
    socket.emit("data", "3\n");
    assert.deepEqual(messages, [1]);
    assert.throws(() => channel.send({}), { code: "BRIDGE_DISCONNECTED" });
  }
});

test("a synchronous response cannot overtake unread lines or split a pending character", () => {
  const socket = new FakeSocket();
  const channel = new LineChannel(socket);
  const messages = [];
  const bytes = Buffer.from('1\n2\n"🦊"\n');
  channel.on("message", value => {
    messages.push(value);
    if (value === 1) socket.emit("data", bytes.subarray(7));
  });
  socket.emit("data", bytes.subarray(0, 7));
  assert.deepEqual(messages, [1, 2, "🦊"]);
  assert.equal(socket.destroyed, undefined);
});

test("supports graceful close and forced shutdown", () => {
  const gracefulSocket = new FakeSocket();
  const graceful = new LineChannel(gracefulSocket);
  graceful.close();
  assert.equal(gracefulSocket.ended, true);

  const forcedSocket = new FakeSocket();
  const forced = new LineChannel(forcedSocket);
  forced.destroy();
  assert.equal(forcedSocket.destroyed, true);
});

test("fragmented lines preserve UTF-8, split surrogates, empty lines, and the public buffer", () => {
  const expected = [{ value: "日本語🦊" }, { value: "second" }];
  const text = `\n${expected.map((value) => JSON.stringify(value)).join("\n")}\n\n`;
  for (const size of [1, 2, 3, 7, 16]) {
    const socket = new FakeSocket();
    const channel = new LineChannel(socket);
    const messages = [];
    channel.on("message", (value) => messages.push(value));
    socket.emit("data", "");
    for (let offset = 0; offset < text.length; offset += size) {
      const chunk = text.slice(offset, offset + size);
      socket.emit("data", chunk);
      const consumed = text.slice(0, offset + chunk.length);
      assert.equal(channel.buffer, consumed.slice(consumed.lastIndexOf("\n") + 1));
    }
    assert.deepEqual(messages, expected);
    assert.equal(channel.buffer, "");
    assert.equal(socket.destroyed, undefined);
  }
});

test("fragmented lines preserve exact UTF-8 byte limits across a split surrogate pair", () => {
  const limit = 1024 * 1024;
  for (const extra of [0, 1]) {
    const socket = new FakeSocket();
    const channel = new LineChannel(socket);
    const messages = [];
    channel.on("message", (value) => messages.push(value));
    const text = `"${"x".repeat(limit - 6 + extra)}🦊"`;
    assert.equal(Buffer.byteLength(text), limit + extra);
    // The first chunk ends with a high surrogate; the next starts with its low surrogate.
    const highSurrogate = text.indexOf("🦊");
    socket.emit("data", text.slice(0, highSurrogate + 1));
    socket.emit("data", "");
    socket.emit("data", `${text.slice(highSurrogate + 1)}\n`);
    if (extra) {
      assert.equal(socket.destroyedWith?.code, "MESSAGE_TOO_LARGE");
      assert.deepEqual(messages, []);
    } else {
      assert.equal(socket.destroyed, undefined);
      assert.deepEqual(messages, [JSON.parse(text)]);
    }
  }
});

test("partial multi-byte lines fail at the existing byte limit before a newline", () => {
  const socket = new FakeSocket();
  const channel = new LineChannel(socket);
  const text = `"${"日".repeat(349_525)}`;
  assert.equal(Buffer.byteLength(text), 1024 * 1024);
  for (let offset = 0; offset < text.length; offset += 16384) {
    socket.emit("data", text.slice(offset, offset + 16384));
  }
  assert.equal(socket.destroyed, undefined);
  assert.equal(channel.buffer, text);
  socket.emit("data", "x");
  assert.equal(socket.destroyedWith?.code, "MESSAGE_TOO_LARGE");
});
