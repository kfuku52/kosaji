import { EventEmitter } from "node:events";
import { KosajiError } from "../../core/src/errors.js";

const MAX_MESSAGE_BYTES = 1024 * 1024;

export class LineChannel extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buffer = "";
    this.bufferBytes = 0;
    this.searchFrom = 0;
    this.trailingHighSurrogate = false;
    this.closed = false;
    this.on("error", () => undefined);
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => this.consume(chunk));
    socket.on("end", () => this.markClosed());
    socket.on("close", () => this.markClosed());
    socket.on("error", (error) => this.emit("error", error));
  }

  consume(chunk) {
    const previousLength = this.buffer.length;
    this.bufferBytes += Buffer.byteLength(chunk);
    // Account for a UTF-16 surrogate pair split across string chunks.
    if (this.trailingHighSurrogate && chunk.length &&
        chunk.charCodeAt(0) >= 0xdc00 && chunk.charCodeAt(0) <= 0xdfff) this.bufferBytes -= 2;
    if (chunk.length) {
      const last = chunk.charCodeAt(chunk.length - 1);
      this.trailingHighSurrogate = last >= 0xd800 && last <= 0xdbff;
    }
    this.buffer += chunk;
    // Scan only new input while the existing prefix is known to have no newline.
    // Reading the concatenated string here would flatten it on every chunk.
    let newline;
    if (this.searchFrom === previousLength) {
      const chunkNewline = chunk.indexOf("\n");
      newline = chunkNewline === -1 ? -1 : previousLength + chunkNewline;
    } else {
      newline = this.buffer.indexOf("\n", this.searchFrom);
    }
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      this.searchFrom = 0;
      const lineBytes = Buffer.byteLength(line);
      this.bufferBytes -= lineBytes + 1;
      if (!line) {
        newline = this.buffer.indexOf("\n", this.searchFrom);
        continue;
      }
      if (lineBytes > MAX_MESSAGE_BYTES) {
        this.socket.destroy(new KosajiError("MESSAGE_TOO_LARGE", "Local message is too large."));
        return;
      }
      try {
        this.emit("message", JSON.parse(line));
      } catch {
        this.socket.destroy(new KosajiError("INVALID_JSON", "Local message must be valid JSON."));
        return;
      }
      newline = this.buffer.indexOf("\n", this.searchFrom);
    }
    this.searchFrom = this.buffer.length;
    if (this.bufferBytes > MAX_MESSAGE_BYTES) {
      this.socket.destroy(new KosajiError("MESSAGE_TOO_LARGE", "Local message is too large."));
    }
  }

  send(value) {
    if (this.closed) throw new KosajiError("BRIDGE_DISCONNECTED", "The local connection is closed.");
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized) > MAX_MESSAGE_BYTES) {
      throw new KosajiError("MESSAGE_TOO_LARGE", "Local message is too large.");
    }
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
