const print = value => process.stdout.write(String(value) + "\n");
// Offline, independently authored fixtures; no Chrome, document, or library access.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as candidate from "../packages/bridge/src/native-host.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "worst-case": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
if (values.help) {
  print("Usage: node scripts/benchmark-native-framing.js [baselineRef] [--worst-case]\n" +
    "Compare a Git baseline (default HEAD) with the working tree.\n" +
    "--worst-case also measures a 64KiB message delivered one byte at a time.");
  process.exit(0);
}
assert.ok(positionals.length <= 1, "Expected at most one baseline Git reference.");

const root = resolve(import.meta.dirname, "..");
const baselineRef = positionals[0] ?? "HEAD";
const baselineCommit = execFileSync("git", ["rev-parse", "--verify", `${baselineRef}^{commit}`], {
  cwd: root, encoding: "utf8",
}).trim();
const scratch = mkdtempSync(join(os.tmpdir(), "kosaji-native-framing-benchmark-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
// Materialize the archive first: piping it to tar can produce stdin EPIPE on Node 22.
const archivePath = join(scratch, "baseline.tar");
writeFileSync(archivePath, execFileSync("git", [
  "archive", "--format=tar", baselineCommit, "packages/bridge/src", "packages/core/src",
], { cwd: root, maxBuffer: 16 * 1024 * 1024 }));
execFileSync("tar", ["-xf", archivePath, "-C", scratch]);
writeFileSync(join(scratch, "package.json"), JSON.stringify({ type: "module" }));
const baseline = await import(pathToFileURL(join(scratch, "packages/bridge/src/native-host.js")).href);
const modules = { baseline, candidate };
const median = (samples) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];

function setup(module, capture = false) {
  const socket = new EventEmitter();
  const input = new EventEmitter();
  const writes = [];
  const exits = [];
  let count = 0;
  Object.assign(socket, {
    setEncoding() {},
    write(data) { count += 1; if (capture) writes.push(data); },
    destroy() {},
    end() {},
  });
  const channel = module.startNativeHost({
    socket, input, origin: "synthetic", config: { allowedOrigins: ["synthetic"] },
    capability: "fixture", output: { write() {} }, exit: (code) => exits.push(code),
  });
  return { socket, input, writes, exits, channel, get count() { return count; } };
}

function frame(value) {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

function split(bytes, size) {
  const pieces = [];
  for (let offset = 0; offset < bytes.length; offset += size) pieces.push(bytes.subarray(offset, offset + size));
  return pieces;
}

function verifyMessages(module, pieces, expected) {
  const h = setup(module, true);
  h.input.emit("data", Buffer.alloc(0));
  for (const piece of pieces) h.input.emit("data", piece);
  assert.deepEqual(h.writes, expected.map((value) => `${JSON.stringify(value)}\n`));
  assert.deepEqual(h.exits, []);
  return h.writes;
}

// Compare byte-for-byte socket output independently of the measured loop.
const messages = [{ value: "synthetic 日🦊" }, { value: "second" }];
const consecutive = Buffer.concat(messages.map(frame));
for (const size of [1, 2, 3, 4, 5, consecutive.length]) {
  assert.deepEqual(
    verifyMessages(candidate, split(consecutive, size), messages),
    verifyMessages(baseline, split(consecutive, size), messages),
  );
}
for (const module of Object.values(modules)) {
  const oversized = Buffer.alloc(4);
  oversized.writeUInt32LE(1024 * 1024 + 1);
  for (const [bytes, expected] of [
    [oversized, 3], [Buffer.alloc(4), 4], [Buffer.from([1, 0, 0, 0, 123]), 4],
  ]) {
    const h = setup(module, true);
    for (const piece of split(bytes, 1)) h.input.emit("data", piece);
    assert.deepEqual(h.exits, [expected]);
    assert.deepEqual(h.writes, []);
  }
  const h = setup(module, true);
  h.input.emit("data", frame(messages[0]).subarray(0, 7));
  h.input.emit("end");
  assert.equal(h.channel.closed, true);
  assert.deepEqual(h.writes, []);
  h.socket.emit("close");
  assert.deepEqual(h.exits, [0]);
}

const workloads = [[1024, 16384], [65536, 16384], [65536, 65536], [1048576, 16384], [1048576, 65536]];
if (values["worst-case"]) workloads.push([65536, 1]);
const warmupTrials = 2;
const measuredTrials = 7;
const results = [];
for (const [messageBytes, chunkBytes] of workloads) {
  const value = { value: "x".repeat(messageBytes - 12) };
  const bytes = frame(value);
  assert.equal(bytes.length, messageBytes + 4);
  const pieces = split(bytes, chunkBytes);
  const output = verifyMessages(baseline, pieces, [value]);
  assert.deepEqual(verifyMessages(candidate, pieces, [value]), output);
  const repeats = chunkBytes === 1 ? 2 : messageBytes > 100000 ? 15 : 100;
  const samples = { baseline: [], candidate: [] };
  const cpuSamples = { baseline: [], candidate: [] };
  for (let trial = 0; trial < warmupTrials + measuredTrials; trial += 1) {
    const labels = trial % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"];
    for (const label of labels) {
      const h = setup(modules[label]);
      const startCpu = process.cpuUsage();
      const start = performance.now();
      for (let repeat = 0; repeat < repeats; repeat += 1) {
        for (const piece of pieces) h.input.emit("data", piece);
      }
      const elapsed = (performance.now() - start) / repeats;
      const usage = process.cpuUsage(startCpu);
      assert.equal(h.count, repeats);
      assert.deepEqual(h.exits, []);
      if (trial >= warmupTrials) {
        samples[label].push(elapsed);
        cpuSamples[label].push((usage.user + usage.system) / 1000 / repeats);
      }
    }
  }
  results.push({
    messageBytes, chunkBytes, chunks: pieces.length, repeats, samples, cpuSamples,
    medianMs: { baseline: median(samples.baseline), candidate: median(samples.candidate) },
    cpuMedianMs: { baseline: median(cpuSamples.baseline), candidate: median(cpuSamples.candidate) },
    outputDigest: createHash("sha256").update(output[0]).digest("hex"),
  });
}
print(JSON.stringify({
  baselineRef, baselineCommit, node: process.version, platform: process.platform, arch: process.arch,
  cpu: os.cpus()[0].model, warmupTrials, measuredTrials, worstCase: values["worst-case"], results,
}, null, 2));
