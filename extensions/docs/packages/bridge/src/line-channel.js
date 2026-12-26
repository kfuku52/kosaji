import { EventEmitter } from "node:events";
import { KosajiError } from "../../core/src/errors.js";

const MAX_MESSAGE_BYTES = 1024 * 1024;

export class LineChannel extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buffer = "";
    this.bufferBytes = 0;
    this.decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    this.chunks = [];
    this.trailingHighSurrogate = false;
    this.closed = false;
    this.on("error", () => undefined);
    socket.on("data", (chunk) => this.consume(chunk));
    socket.on("end", () => {
      if (this.closed) return;
      try { this.decoder.decode(); }
      catch { this.fail("INVALID_JSON", "Local message must be valid UTF-8."); return; }
      this.markClosed();
    });
    socket.on("close", () => this.markClosed());
    socket.on("error", (error) => this.emit("error", error));
  }

  consume(chunk) {
    // A message listener can synchronously deliver more data. Finish the
    // current packet before feeding those bytes to the same decoder.
    this.chunks.push(chunk);
    if (this.chunks.length > 1) return;
    try {
      for (const pending of this.chunks) this.consumeChunk(pending);
    } finally { this.chunks.length = 0; }
  }

  consumeChunk(chunk) {
    // Decode one line at a time. A bad byte must not silently change a field,
    // or prevent delivery of a preceding complete message in the same packet.
    let offset = 0;
    while (!this.closed && offset < chunk.length) {
      const newline = chunk.indexOf("\n", offset);
      const end = newline === -1 ? chunk.length : newline;
      if (typeof chunk === "string") {
        const part = chunk.slice(offset, end);
        this.bufferBytes += Buffer.byteLength(part);
        // A text stream can split a UTF-16 surrogate pair between chunks.
        if (this.trailingHighSurrogate && /^[\uDC00-\uDFFF]/.test(part)) this.bufferBytes -= 2;
        this.trailingHighSurrogate = /[\uD800-\uDBFF]$/.test(part);
        this.buffer += part;
      } else {
        // Count wire bytes even when the decoder holds an incomplete character.
        this.bufferBytes += end - offset;
        try { this.buffer += this.decoder.decode(chunk.subarray(offset, end), { stream: newline === -1 }); }
        catch { this.fail("INVALID_JSON", "Local message must be valid UTF-8."); return; }
      }
      if (this.bufferBytes > MAX_MESSAGE_BYTES) {
        this.fail("MESSAGE_TOO_LARGE", "Local message is too large.");
        return;
      }
      if (newline === -1) return;
      offset = newline + 1;
      const line = this.buffer;
      this.buffer = "";
      this.bufferBytes = 0;
      this.trailingHighSurrogate = false;
      if (!line) continue;
      try {
        this.emit("message", JSON.parse(line));
      } catch {
        this.fail("INVALID_JSON", "Local message must be valid JSON.");
        return;
      }
    }
  }

  fail(code, message) {
    this.socket.destroy(new KosajiError(code, message));
    this.markClosed();
  }

  send(value, beforeWrite) {
    if (this.closed) throw new KosajiError("BRIDGE_DISCONNECTED", "The local connection is closed.");
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized) > MAX_MESSAGE_BYTES) {
      throw new KosajiError("MESSAGE_TOO_LARGE", "Local message is too large.");
    }
    // Synchronous write-ahead work belongs after local validation and before
    // the first byte can reach the peer.
    beforeWrite?.();
    this.socket.write(`${serialized}\n`);
  }

  close() {
    this.markClosed();
    this.socket.end();
  }

  destroy() {
    this.markClosed();
    this.socket.destroy();
  }

  markClosed() {
    if (this.closed) return;
    this.closed = true;
    this.emit("close");
  }
}
