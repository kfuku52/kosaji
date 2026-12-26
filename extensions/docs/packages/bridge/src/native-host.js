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
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const inputHeader = Buffer.alloc(4);
  let inputHeaderBytes = 0;
  let inputBody = null;
  let inputBodyBytes = 0;
  let stopped = false;

  function stop(code) {
    if (stopped) return;
    stopped = true;
    if (!channel.closed) channel.destroy();
    exit(code);
  }

  socket.on("connect", () => {
    if (channel.closed) return;
    try {
      channel.send({
        type: "hello",
        role: "extension",
        token: options.capability ?? getCapability(),
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        productVersion: PRODUCT_VERSION,
        capabilities: BRIDGE_CAPABILITIES,
        origin,
      });
    } catch { stop(5); }
  });

  channel.on("message", (message) => {
    if (message.type === "ready") {
      if (!compatibleBridgePeer(message) || (message.role !== undefined && message.role !== "extension")) {
        stop(6);
        return;
      }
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
    try { output.write(Buffer.concat([header, body])); }
    catch { stop(5); }
  }

  input.on("data", (chunk) => {
    let offset = 0;
    while (!channel.closed && offset < chunk.length) {
      if (!inputBody) {
        const count = Math.min(4 - inputHeaderBytes, chunk.length - offset);
        chunk.copy(inputHeader, inputHeaderBytes, offset, offset + count);
        inputHeaderBytes += count;
        offset += count;
        if (inputHeaderBytes < 4) return;
        const length = inputHeader.readUInt32LE(0);
        if (length > MAX_NATIVE_MESSAGE) return stop(3);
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
        channel.send(JSON.parse(decoder.decode(body)));
      } catch {
        return stop(4);
      }
    }
  });

  input.on("end", () => { if (!channel.closed) channel.close(); });
  input.on("error", () => stop(5));
  output.on?.("error", () => stop(5));
  socket.on("error", () => stop(5));
  socket.on("close", () => stop(0));
  return channel;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startNativeHost();
