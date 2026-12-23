"use strict";
const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { execFileSync } = require("node:child_process");

function parts(version) {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) {
    throw new Error(`Invalid extension version: ${version}`);
  }
  return version.split(".").map(Number);
}

function compare(left, right) {
  const a = parts(left), b = parts(right);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const difference = (a[i] || 0) - (b[i] || 0);
    if (difference) return difference;
  }
  return 0;
}

function checkVersion(root, { manifest = "manifest.json", productVersion, release = false } = {}) {
  const { version, name } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const prefix = name ? name + "-v" : "v";
  const manifestVersion = JSON.parse(readFileSync(join(root, manifest), "utf8")).version;
  parts(version);
  if (version !== manifestVersion || (productVersion !== undefined && productVersion !== version)) {
    throw new Error(`Version mismatch: package=${version}, manifest=${manifestVersion}, product=${productVersion ?? version}`);
  }
  if (existsSync(join(root, "package-lock.json"))) {
    const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
    if (lock.version !== version || lock.packages?.[""]?.version !== version) {
      throw new Error("Version mismatch: package-lock.json must match package.json.");
    }
  }
  if (!release) return version;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  if (git("rev-parse", "--is-shallow-repository") === "true") {
    throw new Error("Release validation requires complete Git history and release tags.");
  }
  const tags = git("tag", "--list", prefix + "*").split("\n")
    .map((tag) => "v" + tag.slice(prefix.length))
    .filter((tag) => /^v\d+\.\d+\.\d+(?:\.\d+)?$/.test(tag))
    .sort((a, b) => compare(b.slice(1), a.slice(1)));
  const latest = tags[0];
  const headTags = new Set(git("tag", "--points-at", "HEAD").split("\n"));
  if (latest && (compare(version, latest.slice(1)) < 0
    || (compare(version, latest.slice(1)) === 0 && !headTags.has(prefix + version)))) {
    throw new Error(`Version ${version} must be newer than released tag ${latest}.`);
  }
  return version;
}

module.exports = { checkVersion, compare };
