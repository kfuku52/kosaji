import { execFileSync as run } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import policy from "../packages/shared/version-policy.cjs";

const product = process.argv[2];
if (!["gmail", "github", "calendar", "docs"].includes(product)) throw new Error("Select one extension.");
const cwd = resolve("extensions", product);
const { name, version } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
const tag = name + "-v" + version;
const git = (...args) => run("git", args, { encoding: "utf8" }).trim();
if (git("status", "--porcelain")) throw new Error("Build from a clean checkout.");
if (process.env.GITHUB_ACTIONS && process.env.GITHUB_REF !== "refs/tags/" + tag) throw new Error("Wrong product tag.");
const build = (...args) => run("npm", ["run", ...args], { cwd, stdio: "inherit" });
if (product === "calendar") policy.checkVersion(cwd, { manifest: "manifest.template.json", release: true });
else build("check:release-version");
const output = resolve("dist", tag);
mkdirSync(resolve("dist"), { recursive: true });
mkdirSync(output);
const scratch = mkdtempSync(join(tmpdir(), "kosaji-bundle-"));
try {
  const prefix = name + "-" + version;
  // A tracked snapshot includes native helper sources without local state.
  git("archive", "--format=zip", "--prefix=" + prefix + "/", "-o", join(output, prefix + "-source.zip"),
    "HEAD", "extensions/" + product, "packages", "scripts", ".node-version", "package.json",
    ".github/workflows/validate.yml", "LICENSE", "docs", "CONTRIBUTING.md", "SECURITY.md", "PRIVACY.md", "README.md", "README.ja.md");
  if (product === "gmail" || product === "github") {
    build("package:build");
    const file = prefix + ".zip";
    copyFileSync(join(cwd, "dist", file), join(output, file));
  }
  if (product === "gmail") {
    const { packageHelper } = await import("../extensions/gmail/scripts/package-mac-helper.cjs");
    const root = join(scratch, "mail");
    mkdirSync(root);
    const source = join(scratch, "mail.tar");
    git("archive", "--format=tar", "-o", source, "HEAD:extensions/gmail");
    run("tar", ["-xf", source, "-C", root]);
    copyFileSync(packageHelper(root), join(output, name + "-mac-helper-" + version + ".zip"));
  }
  if (product === "docs") {
    const { packageManualCompanion } = await import("../extensions/docs/scripts/package-manual-companion.js");
    packageManualCompanion(output);
  }
  const checksums = readdirSync(output).sort().map(file => {
    run("unzip", ["-tqq", join(output, file)]);
    return createHash("sha256").update(readFileSync(join(output, file))).digest("hex") + "  " + file;
  });
  writeFileSync(join(output, "SHA256SUMS"), checksums.join("\n") + "\n");
  console.log("Prepared", output);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
