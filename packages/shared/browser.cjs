"use strict";
const { existsSync, mkdirSync, mkdtempSync, openSync, readSync, closeSync, rmSync, createWriteStream, renameSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { homedir, tmpdir } = require("node:os");
const { spawnSync } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const VERSION = "152.0.7977.64";
const PLATFORM = { "darwin-arm64": "mac-arm64", "darwin-x64": "mac-x64", "linux-x64": "linux64" }[`${process.platform}-${process.arch}`];
const cacheRoot = resolve(process.env.KOSAJI_DEV_CACHE || join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "kosaji-dev"));
function browserPath() {
  if (process.env.KOSAJI_TEST_BROWSER) return process.env.KOSAJI_TEST_BROWSER;
  if (!PLATFORM) throw new Error("Set KOSAJI_TEST_BROWSER to Chrome for Testing on this platform.");
  return join(cacheRoot, "chrome", VERSION, PLATFORM, `chrome-${PLATFORM}`, process.platform === "darwin" ? "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" : "chrome");
}
function verifyBrowser(path = browserPath()) {
  const result = spawnSync(path, ["--version"], { encoding: "utf8", timeout: 10000 });
  if (result.status !== 0 || !result.stdout.includes(VERSION)) throw new Error(`Chrome for Testing ${VERSION} is required. Run node packages/shared/browser.cjs --install.`);
  return path;
}
async function installBrowser() {
  if (existsSync(browserPath())) return verifyBrowser();
  if (process.env.KOSAJI_TEST_BROWSER) return verifyBrowser();
  const destination = join(cacheRoot, "chrome", VERSION, PLATFORM);
  mkdirSync(join(cacheRoot, "chrome", VERSION), { recursive: true });
  const staging = mkdtempSync(join(tmpdir(), "kosaji-browser-download-"));
  try {
    const response = await fetch(`https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/${PLATFORM}/chrome-${PLATFORM}.zip`, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw new Error(`Chrome for Testing download failed: HTTP ${response.status}`);
    const archive = join(staging, "chrome.zip");
    await pipeline(response.body, createWriteStream(archive));
    const header = Buffer.alloc(4);
    const fd = openSync(archive, "r");
    try { readSync(fd, header); } finally { closeSync(fd); }
    if (header.readUInt32LE(0) !== 0x04034b50) throw new Error("Invalid browser archive.");
    const unpacked = join(staging, "unpacked"); mkdirSync(unpacked);
    const unzip = spawnSync("unzip", ["-q", archive, "-d", unpacked], { stdio: "inherit" });
    if (unzip.status !== 0) throw new Error("unzip is required to install Chrome for Testing.");
    // Copy across filesystems, then rename inside the cache to avoid partial installs.
    const { cpSync } = require("node:fs");
    const pending = `${destination}.pending-${process.pid}`;
    try { cpSync(unpacked, pending, { recursive: true }); renameSync(pending, destination); }
    finally { rmSync(pending, { recursive: true, force: true }); }
    verifyBrowser();
  } finally { rmSync(staging, { recursive: true, force: true }); }
  process.stdout.write(`Chrome for Testing ${VERSION} installed in the development cache.\n`);
}
module.exports = { VERSION, cacheRoot, browserPath, verifyBrowser, installBrowser };
if (require.main === module) {
  if (process.argv[2] !== "--install") { process.stderr.write("Usage: node packages/shared/browser.cjs --install\n"); process.exitCode = 1; }
  else installBrowser().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
