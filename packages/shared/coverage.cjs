"use strict";
const { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { join, relative, resolve } = require("node:path");
const { spawnSync } = require("node:child_process");

const root = process.cwd();
const config = JSON.parse(readFileSync(join(root, "coverage.config.json"), "utf8"));
const output = join(root, "coverage");
mkdirSync(output, { recursive: true });
const raw = join(output, "node-summary.json");
rmSync(raw, { force: true });
const tests = readdirSync(join(root, "test")).filter((name) => name.endsWith(".test.js")).sort().map((name) => `test/${name}`);
const result = spawnSync(process.execPath, [
  "--test", "--experimental-test-coverage",
  ...config.roots.map((name) => `--test-coverage-include=${name}/**`),
  ...Object.keys(config.exclusions ?? {}).map((name) => `--test-coverage-exclude=${name}`),
  "--test-reporter=tap", "--test-reporter=../../packages/shared/coverage-reporter.cjs",
  "--test-reporter-destination=stdout", `--test-reporter-destination=${raw}`,
  ...tests,
], { cwd: root, stdio: "inherit" });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
const summary = JSON.parse(readFileSync(raw, "utf8"));
const files = new Map(summary.files.map((file) => [relative(root, file.path).replaceAll("\\", "/"), file]));
if (files.size !== summary.files.length) {
  throw new Error("Duplicate source coverage entries. Import each ESM source by its canonical URL without cache-busting queries; do not discard one run's coverage.");
}
const inventory = [];
function collect(directory) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const name = `${directory}/${entry.name}`;
    if (config.exclusions?.[name]) continue;
    if (entry.isDirectory()) collect(name);
    else if (entry.isFile() && /\.[cm]?js$/.test(name)) inventory.push(name);
  }
}
config.roots.forEach(collect);
const missing = inventory.filter((name) => !files.has(name));
const runtime = inventory.filter((name) => files.has(name)).sort().map((name) => ({ ...files.get(name), path: name }));
const metrics = { lines: ["Line", "Line"], functions: ["Function", "Function"], branches: ["Branch", "Branch"] };
const percentages = {};
for (const [name, [total, covered]] of Object.entries(metrics)) {
  const count = runtime.reduce((sum, file) => sum + file[`total${total}Count`], 0);
  const hit = runtime.reduce((sum, file) => sum + file[`covered${covered}Count`], 0);
  percentages[name] = count ? hit / count * 100 : 100;
}
const report = { implementationOnly: true, completeInventory: missing.length === 0, missing, percentages, files: runtime };
writeFileSync(join(output, "implementation.json"), `${JSON.stringify(report, null, 2)}\n`);
for (const file of runtime) {
  process.stdout.write(`${file.path}: lines ${file.coveredLinePercent.toFixed(2)}%, functions ${file.coveredFunctionPercent.toFixed(2)}%, branches ${file.coveredBranchPercent.toFixed(2)}%\n`);
}
process.stdout.write(`Implementation coverage: ${Object.entries(percentages).map(([name, value]) => `${name} ${value.toFixed(2)}%`).join(", ")} (${runtime.length}/${inventory.length} files).\n`);
const failures = missing.map((name) => `Missing implementation coverage: ${name}`);
for (const [metric, minimum] of Object.entries(config.minimum)) {
  if (!(percentages[metric] >= minimum)) failures.push(`${metric} coverage is below ${minimum}%`);
}
const baselinePath = join(root, "coverage.baseline.json");
if (process.argv.includes("--record-baseline")) {
  if (process.env.CI) throw new Error("Coverage baselines must be reviewed locally, not rewritten in CI.");
  if (failures.length) throw new Error(failures.join("\n"));
  const baseline = Object.fromEntries(runtime.map((file) => [file.path, {
    lines: Math.floor(file.coveredLinePercent),
    functions: Math.floor(file.coveredFunctionPercent),
    branches: Math.floor(file.coveredBranchPercent),
  }]));
  writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
} else if (!process.argv.includes("--measure")) {
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  for (const file of runtime) {
    const expected = baseline[file.path];
    if (!expected) { failures.push(`New source needs reviewed coverage: ${file.path}`); continue; }
    for (const [metric, [kind]] of Object.entries(metrics)) {
      if (file[`covered${kind}Percent`] < expected[metric]) failures.push(`${file.path}: ${metric} fell below ${expected[metric]}%`);
    }
  }
}
if (failures.length) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exitCode = 1;
}
