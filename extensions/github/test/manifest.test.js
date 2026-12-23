const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(root, relativePath), "utf8"));
}

function topLevelJsonKeys(relativePath) {
  const text = fs.readFileSync(path.join(root, relativePath), "utf8");
  return Array.from(text.matchAll(/^  "([^"]+)":/gm), (match) => match[1]);
}

function assertFile(relativePath) {
  assert.equal(fs.existsSync(path.join(root, relativePath)), true, `${relativePath} should exist`);
}

function assertPng(relativePath, size) {
  const buffer = fs.readFileSync(path.join(root, relativePath));
  assert.equal(buffer.subarray(1, 4).toString("ascii"), "PNG");
  assert.equal(buffer.readUInt32BE(16), size);
  assert.equal(buffer.readUInt32BE(20), size);
}

test("manifest is narrowly scoped to github.com", () => {
  const manifest = readJson("manifest.json");

  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.equal(Object.hasOwn(manifest, "host_permissions"), false);
  assert.equal(Object.hasOwn(manifest, "optional_host_permissions"), false);
  assert.deepEqual(manifest.optional_permissions, ["downloads", "nativeMessaging"]);
  assert.deepEqual(manifest.background, { service_worker: "src/background.js" });
  assert.equal(manifest.minimum_chrome_version, "102");
  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0], {
    matches: ["https://github.com/*"],
    css: ["src/content.css"],
    js: [
      "src/settings.js",
      "src/timeline-core.js",
      "src/attachment-core.js",
      "src/quick-replies-core.js",
      "src/content.js",
      "src/attachment-content.js",
      "src/comment-ai/shared.js",
      "src/comment-ai/client.js",
      "src/comment-ai/content.js",
      "src/quick-replies.js"
    ],
    run_at: "document_start"
  });
});

test("manifest references local extension files and icons", () => {
  const manifest = readJson("manifest.json");

  assertFile(manifest.action.default_popup);
  assertFile(manifest.options_ui.page);
  assertFile(manifest.background.service_worker);
  for (const script of manifest.content_scripts[0].js) {
    assertFile(script);
  }
  for (const stylesheet of manifest.content_scripts[0].css) {
    assertFile(stylesheet);
  }

  for (const size of [16, 32, 48, 128]) {
    const relativePath = `assets/icon-${size}.png`;
    assert.equal(manifest.icons[String(size)], relativePath);
    assert.equal(manifest.action.default_icon[String(size)], relativePath);
    assertPng(relativePath, size);
  }
});

test("extension pages use a strict local content security policy", () => {
  const manifest = readJson("manifest.json");
  const csp = manifest.content_security_policy.extension_pages;

  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /object-src 'self'/);
  assert.match(csp, /base-uri 'self'/);
  assert.match(csp, /form-action 'self'/);
  assert.doesNotMatch(csp, /unsafe-eval|unsafe-inline|https?:|data:|blob:/);
});

test("locale catalogs do not contain duplicate message keys", () => {
  for (const locale of ["en", "ja"]) {
    const relativePath = `_locales/${locale}/messages.json`;
    const keys = topLevelJsonKeys(relativePath);
    assert.equal(keys.length, new Set(keys).size, `${relativePath} should have unique message keys`);
    assert.equal(keys.length, Object.keys(readJson(relativePath)).length);
  }
});
