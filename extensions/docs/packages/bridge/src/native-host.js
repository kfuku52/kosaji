#!/usr/bin/env node
import { connect } from "node:net";
import { pathToFileURL } from "node:url";
import { LineChannel } from "./line-channel.js";
import { getCapability, readConfig, runtimePaths } from "./runtime.js";
import { BRIDGE_PROTOCOL_VERSION, PRODUCT_VERSION, BRIDGE_CAPABILITIES, compatibleBridgePeer } from "../../core/src/version.js";

const MAX_NATIVE_MESSAGE = 1024 * 1024;
export function startNativeHost(options = {}) {
  const origin = options.origin ?? process.argv[2];
  const exit = options.exit ?? ((code) => process.exit(code));
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const config = options.config ?? readConfig();
  if (!config.allowedOrigins.includes(origin)) return exit(2);

  const socket = options.socket ?? connect(runtimePaths().socket);
  const channel = new LineChannel(socket);
  const inputHeader = Buffer.alloc(4);
  let inputHeaderBytes = 0;
  let inputBody = null;
  let inputBodyBytes = 0;

  socket.on("connect", () => {
    channel.send({
      type: "hello",
      role: "extension",
      token: options.capability ?? getCapability(),
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      productVersion: PRODUCT_VERSION,
      capabilities: BRIDGE_CAPABILITIES,
      origin,
    });
  });

  channel.on("message", (message) => {
    if (message.type === "ready") {
      if (!compatibleBridgePeer(message)) { channel.destroy(); exit(6); return; }
      writeNativeMessage({
        type: "kosaji.bridgeReady",
        productVersion: message.productVersion,
        protocolVersion: message.protocolVersion,
        capabilities: message.capabilities,
      });
      return;
    }
    writeNativeMessage(message);
  });

  function writeNativeMessage(message) {
    const body = Buffer.from(JSON.stringify(message));
    if (body.length > MAX_NATIVE_MESSAGE) return;
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length, 0);
    output.write(Buffer.concat([header, body]));
  }

  input.on("data", (chunk) => {
    let offset = 0;
    while (offset < chunk.length) {
      if (!inputBody) {
        const count = Math.min(4 - inputHeaderBytes, chunk.length - offset);
        chunk.copy(inputHeader, inputHeaderBytes, offset, offset + count);
        inputHeaderBytes += count;
        offset += count;
        if (inputHeaderBytes < 4) return;
        const length = inputHeader.readUInt32LE(0);
        if (length > MAX_NATIVE_MESSAGE) return exit(3);
        inputBody = Buffer.allocUnsafe(length);
        inputBodyBytes = 0;
        inputHeaderBytes = 0;
      }
      const count = Math.min(inputBody.length - inputBodyBytes, chunk.length - offset);
      chunk.copy(inputBody, inputBodyBytes, offset, offset + count);
      inputBodyBytes += count;
      offset += count;
      if (inputBodyBytes < inputBody.length) return;
      const body = inputBody;
      inputBody = null;
      try {
        channel.send(JSON.parse(body.toString("utf8")));
      } catch {
        return exit(4);
      }
    }
  });

  input.on("end", () => channel.close());
  socket.on("error", () => exit(5));
  socket.on("close", () => exit(0));
  return channel;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startNativeHost();
