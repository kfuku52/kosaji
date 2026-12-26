// Compare real Chrome MutationRecord/NodeList scanning with a Git ref, offline.
// Usage: node scripts/benchmark-quick-replies.cjs BASELINE_REF
"use strict";
const print = value => process.stdout.write(String(value) + "\n");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { cpus } = require("node:os");
const path = require("node:path");
const { launchExtension } = require("../../../packages/shared/extension-browser.cjs");

const root = path.resolve(__dirname, "..");
const baselineRef = process.argv[2] || "HEAD";
const baselineRevision = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${baselineRef}^{commit}`], {
  cwd: root, encoding: "utf8"
}).trim();
const baselineSource = execFileSync("git", ["show", `${baselineRevision}:./src/quick-replies.js`], {
  cwd: root, encoding: "utf8"
});
const candidateSource = readFileSync(path.join(root, "src/quick-replies.js"), "utf8");
const coreSource = readFileSync(path.join(root, "src/quick-replies-core.js"), "utf8");
const warmups = 10;
const cycles = 100;
const samples = 7;
const workloads = [
  { count: 1, targets: 1 },
  { count: 20, targets: 1 },
  { count: 200, targets: 1 },
  { count: 200, targets: 200 }
];

function mutationFunctions(source) {
  const helper = source.indexOf("  function someMutationNodes(");
  const start = helper < 0 ? source.indexOf("  function mutationTouchesToolbar(") : helper;
  const end = source.indexOf("  function installMutationObserver(", start);
  assert.ok(start >= 0 && end > start, "Cannot locate the mutation scanning functions");
  return source.slice(start, end);
}

async function main() {
  const browser = await launchExtension(root);
  try {
    const page = await browser.page("about:blank");
    const setup = await page.evaluate(`(() => {
      ${coreSource}
      const toolbar = document.createElement("div");
      // Older revisions use the DOM element directly. Recent scanners receive
      // a mounted toolbar and a separate (optional) Comment AI controller.
      const mounted = { root: toolbar, intact: () => true, attached: () => true };
      const make = source => new Function(
        "quickRepliesApi", "toolbar", "location", "currentUrl", "isEligiblePage", "NodeList", "commentAi",
        source + "; return shouldScanAfterMutations;"
      )(KosajiGithubQuickRepliesCore, source.includes("toolbar.root") ? mounted : toolbar,
        location, location.href, () => true, NodeList, null);
      const variants = {
        baseline: make(${JSON.stringify(mutationFunctions(baselineSource))}),
        candidate: make(${JSON.stringify(mutationFunctions(candidateSource))})
      };
      let assertions = 0;
      const check = (label, records, expected) => {
        if (!records.every(record => record instanceof MutationRecord &&
          record.addedNodes instanceof NodeList && record.removedNodes instanceof NodeList)) {
          throw new Error(label + ": expected native MutationRecord and NodeList values");
        }
        for (const [name, fn] of Object.entries(variants)) {
          if (fn(records) !== expected) throw new Error(name + " differs for " + label);
        }
        assertions += 1;
      };
      const composer = () => {
        const node = document.createElement("textarea");
        node.id = "new_comment_field";
        return node;
      };
      const nodeRecords = (nodes, removed = false) => {
        const target = document.createElement("div");
        const fragment = document.createDocumentFragment();
        fragment.append(...nodes);
        if (removed) target.append(fragment);
        const observer = new MutationObserver(() => {});
        observer.observe(target, { childList: true });
        if (removed) target.replaceChildren(); else target.append(fragment);
        const records = observer.takeRecords();
        observer.disconnect();
        // Keep the target free of composers so the node-list boundary is exercised.
        target.replaceChildren();
        if (records.length !== 1) throw new Error("Expected one child-list mutation");
        return records;
      };
      const batches = [];
      for (const { count, targets } of ${JSON.stringify(workloads)}) {
        const target = document.createElement("div");
        const parents = targets === 1 ? [target] : Array.from({ length: targets }, () => document.createElement("div"));
        if (targets > 1) target.append(...parents);
        const observer = new MutationObserver(() => {});
        observer.observe(target, { childList: true, subtree: true });
        for (let index = 0; index < count; index += 1) parents[index % targets].append(document.createElement("span"));
        const records = observer.takeRecords();
        observer.disconnect();
        if (records.length !== count || new Set(records.map(record => record.target)).size !== targets) {
          throw new Error("Unexpected mutation batch size or targets");
        }
        check(count + " irrelevant records", records, false);
        batches.push(records);
      }
      for (const index of [199, 200]) {
        const target = document.createElement("div");
        const children = Array.from({ length: 201 }, () => document.createElement("span"));
        target.append(...children);
        const observer = new MutationObserver(() => {});
        observer.observe(target, { childList: true, subtree: true });
        children.forEach((child, position) => child.append(
          position === index ? composer() : document.createTextNode("unrelated")
        ));
        const records = observer.takeRecords();
        observer.disconnect();
        check("record boundary " + index, records, index === 199);
        for (const removed of [false, true]) {
          const nodes = Array.from({ length: 201 }, (_, position) => (
            position === index ? composer() : document.createElement("span")
          ));
          check((removed ? "removed" : "added") + " node boundary " + index,
            nodeRecords(nodes, removed), index === 199);
        }
      }
      check("toolbar beyond node limit", nodeRecords([
        composer(), ...Array.from({ length: 199 }, () => document.createElement("span")), toolbar
      ]), false);
      const toolbarChild = document.createElement("span");
      toolbar.replaceChildren(toolbarChild);
      const observer = new MutationObserver(() => {});
      observer.observe(toolbar, { childList: true, subtree: true });
      toolbarChild.append(composer());
      const toolbarRecords = observer.takeRecords();
      observer.disconnect();
      check("toolbar descendant", toolbarRecords, false);
      const replacementTarget = document.createElement("div");
      replacementTarget.append(composer());
      observer.observe(replacementTarget, { childList: true });
      replacementTarget.replaceChildren(composer());
      const replacementRecords = observer.takeRecords();
      observer.disconnect();
      check("composer replacement", replacementRecords, true);
      globalThis.__KosajiQuickRepliesBenchmark = { variants, batches };
      return { assertions, userAgent: navigator.userAgent };
    })()`);

    const results = [];
    // One CDP evaluation per workload keeps each call within the 15-second timeout.
    for (const [index, { count, targets }] of workloads.entries()) {
      results.push(await page.evaluate(`(() => {
        const { variants, batches } = globalThis.__KosajiQuickRepliesBenchmark;
        const records = batches[${index}];
        for (let warmup = 0; warmup < ${warmups}; warmup += 1) {
          variants.baseline(records); variants.candidate(records);
        }
        const times = { baseline: [], candidate: [] };
        for (let sample = 0; sample < ${samples}; sample += 1) {
          const order = sample % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"];
          for (const name of order) {
            const fn = variants[name];
            const start = performance.now();
            for (let cycle = 0; cycle < ${cycles}; cycle += 1) {
              if (fn(records)) throw new Error("Unexpected composer in irrelevant workload");
            }
            times[name].push((performance.now() - start) / ${cycles});
          }
        }
        const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
        const baselineMs = median(times.baseline), candidateMs = median(times.candidate);
        return { count: ${count}, targets: ${targets}, baselineMs, candidateMs,
          reductionPercent: (1 - candidateMs / baselineMs) * 100, times };
      })()`));
    }
    assert.equal(browser.fixtureErrors.length, 0, "Browser fixture request failures");
    print(JSON.stringify({
      baselineRef, baselineRevision,
      environment: { node: process.version, platform: process.platform, arch: process.arch,
        cpu: cpus()[0]?.model, userAgent: setup.userAgent },
      warmups, cycles, samples, assertions: setup.assertions,
      metric: "milliseconds per mutation batch", results
    }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
