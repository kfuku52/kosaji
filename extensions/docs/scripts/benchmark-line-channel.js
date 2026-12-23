const print = (value) => process.stdout.write(String(value) + "\n");
// Offline, independently authored synthetic messages; no service or user-data access.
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
import * as candidate from "../packages/bridge/src/line-channel.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "worst-case": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
if (values.help) {
  print("Usage: node scripts/benchmark-line-channel.js [baselineRef] [--worst-case]\n" +
    "Compare a Git baseline (default HEAD) with the working tree.\n" +
    "--worst-case also measures fine fragmentation and scaling with 1KiB chunks.");
  process.exit(0);
}
assert.ok(positionals.length <= 1, "Expected at most one baseline Git reference.");
const root = resolve(import.meta.dirname, "..");
const baselineRef = positionals[0] ?? "HEAD";
const baselineCommit = execFileSync("git", ["rev-parse", "--verify", `${baselineRef}^{commit}`], {
  cwd: root, encoding: "utf8",
}).trim();
const scratch = mkdtempSync(join(os.tmpdir(), "kosaji-line-channel-benchmark-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const archivePath = join(scratch, "baseline.tar");
writeFileSync(archivePath, execFileSync("git", [
  "archive", "--format=tar", baselineCommit,
  "packages/bridge/src/line-channel.js", "packages/core/src/errors.js",
], { cwd: root, maxBuffer: 4 * 1024 * 1024 }));
execFileSync("tar", ["-xf", archivePath, "-C", scratch]);
writeFileSync(join(scratch, "package.json"), JSON.stringify({ type: "module" }));
const baseline = await import(pathToFileURL(join(scratch, "packages/bridge/src/line-channel.js")).href);
const modules = { baseline, candidate };
const median = (samples) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];

function setup(module, capture = false) {
  const socket = new EventEmitter();
  const messages = [];
  const errors = [];
  let count = 0;
  Object.assign(socket, { setEncoding() {}, destroy(error) { errors.push(error?.code); } });
  const channel = new module.LineChannel(socket);
  channel.on("message", (value) => { count += 1; if (capture) messages.push(value); });
  return { socket, channel, messages, errors, get count() { return count; } };
}
function split(text, size) {
  const pieces = [];
  for (let offset = 0; offset < text.length; offset += size) pieces.push(text.slice(offset, offset + size));
  return pieces;
}
function verify(module, pieces, expected) {
  const h = setup(module, true);
  for (const piece of pieces) h.socket.emit("data", piece);
  assert.deepEqual(h.messages, expected);
  assert.deepEqual(h.errors, []);
  assert.equal(h.channel.buffer, "");
  return JSON.stringify(h.messages);
}
const messages = [{ value: "synthetic 日🦊" }, { value: "second" }];
const consecutive = `\n${messages.map((value) => JSON.stringify(value)).join("\n")}\n\n`;
for (const size of [1, 2, 3, 4, 5, consecutive.length]) {
  assert.equal(verify(candidate, split(consecutive, size), messages), verify(baseline, split(consecutive, size), messages));
}
const workloads = [[1024, 16384], [65536, 16384], [65536, 65536], [1048576, 16384], [1048576, 65536]];
if (values["worst-case"]) workloads.push([65536, 64], [65536, 1024], [262144, 1024], [1048576, 1024]);
const warmupTrials = 2;
const measuredTrials = 7;
const results = [];
for (const [messageBytes, chunkBytes] of workloads) {
  const value = { value: "x".repeat(messageBytes - 12) };
  const text = `${JSON.stringify(value)}\n`;
  assert.equal(Buffer.byteLength(text), messageBytes + 1);
  const pieces = split(text, chunkBytes);
  const output = verify(baseline, pieces, [value]);
  assert.equal(verify(candidate, pieces, [value]), output);
  const repeats = chunkBytes < 16384 ? 5 : messageBytes > 100000 ? 30 : messageBytes > 1024 ? 500 : 50000;
  const samples = { baseline: [], candidate: [] };
  const cpuSamples = { baseline: [], candidate: [] };
  for (let trial = 0; trial < warmupTrials + measuredTrials; trial += 1) {
    const labels = trial % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"];
    for (const label of labels) {
      const h = setup(modules[label]);
      const startCpu = process.cpuUsage();
      const start = performance.now();
      for (let repeat = 0; repeat < repeats; repeat += 1) {
        for (const piece of pieces) h.socket.emit("data", piece);
      }
      const elapsed = (performance.now() - start) / repeats;
      const usage = process.cpuUsage(startCpu);
      assert.equal(h.count, repeats);
      assert.deepEqual(h.errors, []);
      assert.equal(h.channel.buffer, "");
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
    outputDigest: createHash("sha256").update(output).digest("hex"),
  });
}
print(JSON.stringify({
  baselineRef, baselineCommit, node: process.version, platform: process.platform, arch: process.arch,
  cpu: os.cpus()[0].model, warmupTrials, measuredTrials, worstCase: values["worst-case"], results,
}, null, 2));
