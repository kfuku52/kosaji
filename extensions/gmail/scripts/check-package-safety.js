#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const TEXT_EXTENSIONS = new Set([".cjs", ".css", ".html", ".js", ".json", ".md", ".mjs", ".sh", ".txt", ".xml", ".yaml", ".yml"]);
const SECRET_PATTERNS = Object.freeze([
  ["private key", /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/],
  ["Google API key", /AIza[0-9A-Za-z_-]{30,}/],
  ["GitHub token", /gh(?:p|o|s|u|r)_[0-9A-Za-z]{20,}/],
  ["AWS access key", /AKIA[0-9A-Z]{16}/],
  ["OAuth client secret", /client_secret\s*[=:]\s*["'][^"']{8,}["']/i],
  ["credential file", /gha-creds-[0-9A-Za-z_-]+\.json/],
  ["local filesystem path", /(?:^|[\s"'=(])\/(?:Users|home)\/[^\s"')]+/m],
  ["local file URL", /file:\/\/\/(?:Users|home)\//i]
]);

function findEmails(text) {
  return new Set(String(text || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []);
}

function privateIdentityPatterns(projectRoot) {
  const agentsPath = path.join(projectRoot, "AGENTS.md");
  if (!fs.existsSync(agentsPath)) return [];

  const publicText = ["PRIVACY.md", "manifest.json"]
    .filter((name) => fs.existsSync(path.join(projectRoot, name)))
    .map((name) => fs.readFileSync(path.join(projectRoot, name), "utf8"))
    .join("\n");
  const publicEmails = findEmails(publicText);
  return Array.from(findEmails(fs.readFileSync(agentsPath, "utf8")))
    .filter((email) => !publicEmails.has(email))
    .map((email) => ["private identity", email]);
}

function assertSafeReleaseFiles(projectRoot, files) {
  const findings = [];
  const patterns = SECRET_PATTERNS.concat(privateIdentityPatterns(projectRoot));

  const realRoot = fs.realpathSync(projectRoot);
  for (const relativePath of files) {
    const filePath = path.join(projectRoot, relativePath);
    if (fs.realpathSync(filePath) !== path.join(realRoot, relativePath)) {
      findings.push(`${relativePath}: symbolic links are not allowed`);
      continue;
    }
    if (!TEXT_EXTENSIONS.has(path.extname(relativePath).toLowerCase())) continue;

    const text = fs.readFileSync(filePath, "utf8");
    for (const [label, pattern] of patterns) {
      if (typeof pattern === "string" ? text.includes(pattern) : pattern.test(text)) {
        findings.push(`${relativePath}: ${label}`);
      }
    }
  }

  if (findings.length > 0) {
    throw new Error(`Package safety check failed:\n${findings.join("\n")}`);
  }
}

function main() {
  const { collectReleaseFiles } = require("./package-extension.js");
  const files = collectReleaseFiles(root);
  assertSafeReleaseFiles(root, files);
  process.stdout.write(`Package safety checked ${files.length} release files.\n`);
}

module.exports = { assertSafeReleaseFiles, privateIdentityPatterns };

if (require.main === module) main();
