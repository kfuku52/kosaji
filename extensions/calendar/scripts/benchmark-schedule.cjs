"use strict";
const print = value => process.stdout.write(String(value) + "\n");
// Synthetic normalized events only; compare the current checkout to a Git ref.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const baselineRef = process.argv[2] || "HEAD";
const source = execFileSync("git", ["show", `${baselineRef}:./src/core.js`], { cwd: root, encoding: "utf8" });
const baselineModule = { exports: {} };
new Function("module", "exports", source)(baselineModule, baselineModule.exports);
const baseline = baselineModule.exports;
const candidate = require("../src/core.js");
const now = new Date(2026, 9, 23, 9);
const settings = { workingDayStart: "09:00", workingDayEnd: "18:00", minimumFreeBlockMinutes: 30 };
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
function fixture(size, dense) {
  const origin = now.getTime();
  return Array.from({ length: size }, (_, i) => {
    const startMs = origin + i * (dense ? 1000 : 30 * 60_000);
    const endMs = dense ? origin + size * 1000 + 60 * 60_000 : startMs + 30 * 60_000;
    return { id: `event-${i}`, title: "Synthetic event", startMs, endMs,
      start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(),
      responseStatus: i % 19 === 0 ? "declined" : "accepted",
      transparency: i % 11 === 0 ? "transparent" : "opaque", flags: [] };
  });
}
const results = [];
for (const [size, dense, cycles] of [[24, false, 2000], [24, true, 2000], [200, true, 100], [1000, true, 10]]) {
  const input = fixture(size, dense), original = structuredClone(input);
  for (const operation of ["addScheduleFlags", "buildTodayDeck"]) {
    const run = api => operation === "addScheduleFlags" ? api[operation](input) : api[operation](input, now, settings);
    assert.deepEqual(run(candidate), run(baseline));
    assert.deepEqual(input, original);
    for (let i = 0; i < 100; i++) { run(baseline); run(candidate); }
    const samples = { baseline: [], candidate: [] }, cpuSamples = { baseline: [], candidate: [] };
    let checksum = 0;
    for (let trial = 0; trial < 11; trial++) {
      for (const name of trial % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"]) {
        const api = name === "baseline" ? baseline : candidate;
        const cpuStart = process.cpuUsage();
        const start = performance.now();
        for (let i = 0; i < cycles; i++) {
          const result = run(api);
          checksum += operation === "addScheduleFlags" ? result.length : result.eventCount;
        }
        samples[name].push((performance.now() - start) / cycles);
        const cpu = process.cpuUsage(cpuStart);
        cpuSamples[name].push((cpu.user + cpu.system) / 1000 / cycles);
      }
    }
    results.push({ operation, size, dense, cycles, medianMs: {
      baseline: median(samples.baseline), candidate: median(samples.candidate),
    }, cpuMedianMs: { baseline: median(cpuSamples.baseline), candidate: median(cpuSamples.candidate) }, samples, cpuSamples, checksum });
  }
}
print(JSON.stringify({ baselineRef, node: process.version, platform: process.platform,
  arch: process.arch, cpu: os.cpus()[0].model, warmups: 100, repeats: 11,
  equivalentOutput: true, results }, null, 2));
