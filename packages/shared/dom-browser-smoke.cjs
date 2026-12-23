#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn, spawnSync } = require("node:child_process");

const root = process.cwd();
const fixture = path.join(root, "test", "browser", "smoke.html");
const candidates = [
  process.env.KOSAJI_BROWSER_BIN,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "google-chrome",
  "chromium",
  "chromium-browser"
].filter(Boolean);

function findBrowser() {
  for (const candidate of candidates) {
    if (candidate.includes(path.sep) && fs.existsSync(candidate)) return candidate;
    if (!candidate.includes(path.sep)) {
      const probe = spawnSync("sh", ["-c", "command -v \"$1\"", "sh", candidate], { encoding: "utf8" });
      if (probe.status === 0 && probe.stdout.trim()) return probe.stdout.trim();
    }
  }
  throw new Error("Chrome or Chromium was not found. Set KOSAJI_BROWSER_BIN to its executable path.");
}

function stopBrowser(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === "win32") child.kill("SIGKILL");
    else process.kill(-child.pid, "SIGKILL");
  } catch (_error) {
    // The browser may already have exited after producing the DOM.
  }
}

function dumpDom(browser, profile) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(browser, [
      "--headless=new",
      "--password-store=basic",
      "--use-mock-keychain",
      "--disable-gpu",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--no-first-run",
      "--no-default-browser-check",
      "--no-sandbox",
      "--allow-file-access-from-files",
      `--user-data-dir=${profile}`,
      "--dump-dom",
      pathToFileURL(fixture).href
    ], { detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });

    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopBrowser(child);
      if (error) reject(error);
      else resolve(stdout);
    };
    const timer = setTimeout(() => finish(new Error(`Browser smoke test timed out.\n${stderr.slice(-1000)}`)), 30000);
    child.on("error", finish);
    child.on("exit", (code) => {
      if (/data-kosaji-smoke="passed"/.test(stdout)) finish();
      else finish(new Error(`Browser exited with status ${code}.\n${stdout.slice(-2000)}\n${stderr.slice(-1000)}`));
    });
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (/data-kosaji-smoke="passed"/.test(stdout)) finish();
    });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
  });
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-browser-smoke-"));
  try {
    await dumpDom(findBrowser(), profile);
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
  process.stdout.write("Browser smoke test passed in Chrome/Chromium.\n");
}

if (require.main === module) main().catch((error) => {
  process.stderr.write(`${error && error.stack || error}\n`);
  process.exitCode = 1;
});

module.exports = { main };
