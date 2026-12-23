#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const patterns = [
  /\bTODO\b/u,
  /\bFIXME\b/u,
  /console\.log/u,
  /\bdebugger\b/u
];
const scannedRoots = ["scripts", "src", "test"];
const extensions = new Set([".js", ".html", ".css", ".md", ".json"]);

function walk(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(fullPath));
    } else if (extensions.has(path.extname(entry.name))) {
      files.push(fullPath);
    }
  }
  return files;
}

const failures = [];
for (const scannedRoot of scannedRoots) {
  for (const filePath of walk(path.join(root, scannedRoot))) {
    const relativePath = path.relative(root, filePath);
    fs.readFileSync(filePath, "utf8").split(/\r?\n/u).forEach((line, index) => {
      if (patterns.some((pattern) => pattern.test(line))) {
        failures.push(`${relativePath}:${index + 1}: ${line.trim()}`);
      }
    });
  }
}

if (failures.length) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exit(1);
}
