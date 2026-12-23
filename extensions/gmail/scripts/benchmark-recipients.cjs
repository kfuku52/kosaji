#!/usr/bin/env node
"use strict";
const print = value => process.stdout.write(String(value) + "\n");

// Usage: node scripts/benchmark-recipients.cjs [baseline-git-ref]
// Requires the pinned Chrome for Testing already installed by development setup.
// Uses synthetic recipient DOM and a disposable profile; no Gmail account access.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { launchExtension } = require("../../../packages/shared/extension-browser.cjs");

const root = path.resolve(__dirname, "..");
const baselineRef = process.argv[2] || "HEAD";
const recipientPath = "src/copy-rules/recipient-state.js";

function benchmark(settingsSource, sources) {
  new Function(settingsSource)();
  const readers = sources.map((source) => {
    new Function(source)();
    return globalThis.KosajiRecipientState.createRecipientReader(globalThis.KosajiCopyRules).hasCommittedRecipient;
  });
  const element = (tag, attributes = {}, children = [], text = "") => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    if (text) node.textContent = text;
    return node;
  };
  const fixture = (count, depth = 2) => element("div", {}, Array.from({ length: count }, (_, index) => {
    let label = element("span", {}, [], "Same Name <misleading@example.com>");
    for (let level = 1; level < depth; level += 1) label = element("span", {}, [label]);
    return element("div", { "data-hovercard-id": `p${index}@example.com`, "data-name": "Same Name" }, [label]);
  }));
  let equivalenceChecks = 0;
  const verify = (scope, target, expected) => {
    for (const read of readers) {
      if (read(scope, target) !== expected) throw new Error(`Recipient result differs: ${target}`);
      equivalenceChecks += 1;
    }
  };
  const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
  const configuration = { warmup: 20, samples: 9, iterations: 200 };
  const workloads = [];
  for (const count of [1, 5, 20]) {
    for (const hit of ["first", "last", "missing"]) {
      workloads.push({ count, depth: 2, hit });
    }
  }
  workloads.push({ count: 5, depth: 12, hit: "misleading" });
  const results = [];
  for (const { count, depth, hit } of workloads) {
    const scope = fixture(count, depth);
    const target = hit === "missing" ? "absent@example.com"
      : hit === "misleading" ? "misleading@example.com"
        : `p${hit === "first" ? 0 : count - 1}@example.com`;
    const expected = hit === "first" || hit === "last";
    verify(scope, target, expected);
    for (let warmup = 0; warmup < configuration.warmup; warmup += 1) {
      for (const read of readers) read(scope, target);
    }
    const times = [[], []];
    for (let sample = 0; sample < configuration.samples; sample += 1) {
      // Alternate order to limit systematic warmup and machine-load bias.
      for (const index of sample % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now();
        for (let iteration = 0; iteration < configuration.iterations; iteration += 1) {
          if (readers[index](scope, target) !== expected) throw new Error("Recipient result changed during timing.");
        }
        times[index].push((performance.now() - start) / configuration.iterations);
      }
    }
    const beforeMs = median(times[0]);
    const afterMs = median(times[1]);
    results.push({ count, depth, hit, beforeMs, afterMs,
      changePct: (afterMs / beforeMs - 1) * 100,
      beforeRangeMs: [Math.min(...times[0]), Math.max(...times[0])],
      afterRangeMs: [Math.min(...times[1]), Math.max(...times[1])], samplesMs: times });
  }

  const changingChip = element("div", { email: "before@example.com" }, [element("span", {}, [], "Same Name")]);
  const changingScope = element("div", {}, [changingChip]);
  verify(changingScope, "before@example.com", true);
  changingChip.setAttribute("email", "after@example.com");
  verify(changingScope, "before@example.com", false);
  verify(changingScope, "after@example.com", true);
  changingChip.setAttribute("data-email", "after@example.com other@example.com");
  verify(changingScope, "after@example.com", false);
  const boundedScope = element("div", {}, Array.from({ length: 249 }, (_, index) =>
    element("span", { email: index === 248 ? "last@example.com" : "other@example.com" })));
  verify(boundedScope, "last@example.com", true);
  boundedScope.append(element("span", { email: "extra@example.com" }));
  verify(boundedScope, "last@example.com", false);
  return { configuration, equivalenceChecks, browser: navigator.userAgent, results };
}

async function main() {
  if (process.argv.length > 3) throw new Error("Usage: node scripts/benchmark-recipients.cjs [baseline-git-ref]");
  const baselineCommit = execFileSync("git", ["rev-parse", "--verify", `${baselineRef}^{commit}`],
    { cwd: root, encoding: "utf8" }).trim();
  const baseline = execFileSync("git", ["show", `${baselineCommit}:./${recipientPath}`], { cwd: root, encoding: "utf8" });
  const current = fs.readFileSync(path.join(root, recipientPath), "utf8");
  // Keep address parsing identical so this benchmark isolates recipient DOM reads.
  const settings = fs.readFileSync(path.join(root, "src/copy-rules/settings.js"), "utf8");
  const browser = await launchExtension(root);
  try {
    const page = await browser.page("about:blank");
    const result = await page.evaluate(`(${benchmark.toString()})(${JSON.stringify(settings)}, ${JSON.stringify([baseline, current])})`);
    print(JSON.stringify({ baselineRef, baselineCommit, settings: "current for both readers",
      environment: { node: process.version, platform: process.platform, arch: process.arch }, ...result }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
