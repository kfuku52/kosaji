import { execFileSync as run } from "node:child_process";
import { resolve } from "node:path";

const [task, ...chosen] = process.argv.slice(2);
const products = ["gmail", "github", "calendar", "docs"];
if (!["setup", "validate", "validate:quick"].includes(task) ||
    !chosen.every(p => products.includes(p))) throw new Error("Unknown task or extension.");
const targets = chosen.length ? chosen : products;
if (task === "setup" && targets.some(p => ["gmail", "github"].includes(p))) {
  run(process.execPath, ["packages/shared/browser.cjs", "--install"], { stdio: "inherit" });
}
for (const product of targets) {
  const cwd = resolve("extensions", product);
  const options = { cwd, stdio: "inherit" };
  run("npm", task === "setup" ? ["ci", "--ignore-scripts", "--no-audit", "--no-fund"] : ["run", task], options);
  if (task === "validate" && product === "calendar") run("npm", ["run", "build"], options);
}
