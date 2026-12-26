"use strict";
const assert = require("node:assert/strict");
const { cpSync, readFileSync, writeFileSync, mkdtempSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { createHash, generateKeyPairSync } = require("node:crypto");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { verifyBrowser } = require("./browser.cjs");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, label, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await predicate()) return; await delay(50); }
  throw new Error(`Timed out waiting for ${label}.`);
}
class CDP {
  constructor(socket) {
    this.socket = socket; this.nextId = 0; this.pending = new Map(); this.listeners = new Map();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id); clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(JSON.stringify(message.error))); else pending.resolve(message.result);
      } else {
        for (const fn of this.listeners.get(`${message.sessionId ?? ""}:${message.method}`) ?? []) fn(message.params);
      }
    });
    socket.addEventListener("close", () => {
      for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error("Browser connection closed.")); }
      this.pending.clear();
    });
  }
  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(method, fn, sessionId) {
    const key = `${sessionId ?? ""}:${method}`;
    const callbacks = this.listeners.get(key) ?? []; callbacks.push(fn); this.listeners.set(key, callbacks);
  }
  async evaluate(expression, sessionId) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
}

// Content scripts use an isolated navigator. Install and verify the stub there
// before any trusted Copy click, so the system clipboard is never touched.
async function stubClipboard(browser, page) {
  const contexts = [];
  browser.cdp.on("Runtime.executionContextCreated", ({ context }) => contexts.push(context), page.sessionId);
  await browser.cdp.send("Runtime.enable", {}, page.sessionId);
  const { frameTree } = await browser.cdp.send("Page.getFrameTree", {}, page.sessionId);
  const world = contexts.find(context => context.origin === browser.extensionUrl && context.auxData?.frameId === frameTree.frame.id);
  assert.ok(world, "extension content script context");
  const evaluate = async expression => {
    const result = await browser.cdp.send("Runtime.evaluate", { contextId: world.id, expression, returnByValue: true }, page.sessionId);
    assert.equal(result.exceptionDetails, undefined);
    return result.result.value;
  };
  assert.equal(await evaluate(`
    globalThis.copies = [];
    Object.defineProperty(navigator, "clipboard", { value: { async writeText(text) {
      if (globalThis.denyCopy) throw new Error("Denied");
      copies.push(text);
    } } });
    Object.hasOwn(navigator, "clipboard")
  `), true);
  return evaluate;
}

async function launchExtension(root) {
  const browser = verifyBrowser();
  const workspace = mkdtempSync(join(tmpdir(), "kosaji-loaded-extension-"));
  const extension = join(workspace, "extension");
  for (const name of ["src", "assets", "_locales"]) cpSync(join(root, name), join(extension, name), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  // A disposable public key gives the staged copy a known ID. No permissions,
  // entrypoints or product files are changed; the installed user profile is never used.
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = publicKey.export({ type: "spki", format: "der" });
  manifest.key = key.toString("base64");
  writeFileSync(join(extension, "manifest.json"), JSON.stringify(manifest));
  const extensionId = createHash("sha256").update(key).digest("hex").slice(0, 32).replace(/[0-9a-f]/g, (hex) => String.fromCharCode(97 + parseInt(hex, 16)));
  const child = spawn(browser, [
    "--headless=new", "--no-first-run", "--no-default-browser-check", "--lang=en-US",
    "--password-store=basic", "--use-mock-keychain",
    "--disable-background-networking", "--disable-component-update", "--disable-sync",
    "--host-resolver-rules=MAP * ~NOTFOUND", "--remote-debugging-port=0",
    ...(process.env.CI || process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    `--user-data-dir=${join(workspace, "profile")}`, `--load-extension=${extension}`,
    `--disable-extensions-except=${extension}`, "about:blank",
  ], { detached: process.platform !== "win32", stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "", websocketUrl, launchError;
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-8000);
    websocketUrl ??= /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr)?.[1];
  });
  child.on("error", (error) => { launchError = error; });
  let cdp;
  const stop = (signal) => {
    if (!child.pid) return;
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch { /* The owned browser group has already exited. */ }
  };
  const close = async () => {
    cdp?.socket.close();
    if (child.pid && child.exitCode === null) {
      const exited = once(child, "exit").catch(() => {});
      const timer = setTimeout(() => stop("SIGKILL"), 2000);
      try { stop("SIGTERM"); await exited; } finally { clearTimeout(timer); }
    }
    stop("SIGKILL");
    rmSync(workspace, { recursive: true, force: true });
  };
  try {
    await waitFor(() => { if (launchError) throw launchError; if (child.exitCode !== null) throw new Error(`Test browser exited: ${stderr}`); return websocketUrl; }, "isolated Chrome startup", 20000);
    const socket = new WebSocket(websocketUrl);
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
    cdp = new CDP(socket);
    const fixtureErrors = [];
    async function page(url, fixtures = {}) {
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      cdp.on("Fetch.requestPaused", (event) => {
        const html = fixtures[event.request.url];
        const result = html !== undefined
          ? cdp.send("Fetch.fulfillRequest", { requestId: event.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }], body: Buffer.from(html).toString("base64") }, sessionId)
          : cdp.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }, sessionId);
        result.catch((error) => fixtureErrors.push(error));
      }, sessionId);
      await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }] }, sessionId);
      const evaluate = (expression) => cdp.evaluate(expression, sessionId);
      const ready = () => waitFor(async () => await evaluate("document.readyState") === "complete", "page load");
      await cdp.send("Page.navigate", { url }, sessionId); await ready();
      return { targetId, sessionId, evaluate, ready, async reload() { await cdp.send("Page.reload", {}, sessionId); await ready(); } };
    }
    return { cdp, extensionId, extensionUrl: `chrome-extension://${extensionId}`, profilePath: join(workspace, "profile"), page, close, fixtureErrors };
  } catch (error) { await close(); throw error; }
}
module.exports = { launchExtension, waitFor, delay, stubClipboard };
