#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const SOURCE_ROOTS = Object.freeze(["scripts", "src", "test", "prototype/ai-reply/calendar"]);
const JAVASCRIPT_EXTENSIONS = new Set([".cjs", ".js", ".mjs"]);
const IGNORED_DIRECTORIES = new Set(["dist", "node_modules"]);

function collectFiles(directory, predicate, files = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".") || (entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name))) {
      continue;
    }

    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, predicate, files);
    } else if (entry.isFile() && predicate(fullPath)) {
      files.push(fullPath);
    }
  }

  return files;
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stderr.write(result.stdout || "");
    process.stderr.write(result.stderr || "");
    process.exit(result.status || 1);
  }
}

function main() {
  const javascriptFiles = SOURCE_ROOTS.flatMap((relativeRoot) =>
    collectFiles(path.join(root, relativeRoot), (filePath) => JAVASCRIPT_EXTENSIONS.has(path.extname(filePath)))
  );
  const shellFiles = collectFiles(path.join(root, "scripts"), (filePath) => path.extname(filePath) === ".sh");

  for (const filePath of javascriptFiles) {
    run(process.execPath, ["--check", filePath]);
  }
  for (const filePath of shellFiles) {
    run("bash", ["-n", filePath]);
  }

  process.stdout.write(`Syntax checked ${javascriptFiles.length} JavaScript and ${shellFiles.length} shell files.\n`);
}

if (require.main === module) main();

module.exports = { collectFiles };
