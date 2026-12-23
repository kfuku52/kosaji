import { execFile, execFileSync as run } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";

const [task, ...chosen] = process.argv.slice(2);
const products = ["gmail", "github", "calendar", "docs"];
if (!["setup", "validate", "validate:quick"].includes(task) ||
    !chosen.every(p => products.includes(p))) throw new Error("Unknown task or extension.");
const targets = chosen.length ? [...new Set(chosen)] : products;
if (task === "setup" && targets.some(p => ["gmail", "github"].includes(p))) {
  run(process.execPath, ["packages/shared/browser.cjs", "--install"], { stdio: "inherit" });
}
// Keep browser and coverage runs serial. Setup and quick checks only use
// per-product directories, so their logs can be grouped by product.
if (task === "validate") {
  for (const product of targets) {
    const options = { cwd: resolve("extensions", product), stdio: "inherit" };
    run("npm", ["run", task], options);
    if (product === "calendar") run("npm", ["run", "build"], options);
  }
} else {
  const runAsync = promisify(execFile);
  const args = task === "setup" ? ["ci", "--ignore-scripts", "--no-audit", "--no-fund"] : ["run", task];
  await Promise.all(targets.map(async product => {
    const cwd = resolve("extensions", product);
    try {
      const { stdout, stderr } = await runAsync("npm", args, { cwd });
      process.stdout.write(`\n[${product}]\n${stdout}`);
      process.stderr.write(stderr);
    } catch (error) {
      process.stderr.write(`\n[${product}]\n${error.stdout ?? ""}${error.stderr || error.message}\n`);
      process.exitCode = 1;
    }
  }));
}
