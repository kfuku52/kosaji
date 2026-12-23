"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { placeholderClientId } = require("../scripts/build-extension.js");

const root = path.resolve(__dirname, "..");

function manifest() {
  return JSON.parse(
    fs.readFileSync(path.join(root, "manifest.template.json"), "utf8")
      .replace("__OAUTH_CLIENT_ID__", placeholderClientId)
  );
}

test("manifest uses only the v0.1 permissions and read-only Calendar scope", () => {
  const value = manifest();

  assert.equal(value.manifest_version, 3);
  assert.deepEqual(value.permissions, ["alarms", "identity", "notifications", "storage"]);
  assert.deepEqual(value.host_permissions, ["https://www.googleapis.com/*"]);
  assert.deepEqual(value.oauth2.scopes, [
    "https://www.googleapis.com/auth/calendar.events.readonly"
  ]);
  assert.equal(value.permissions.includes("tabs"), false);
  assert.equal(Object.hasOwn(value, "content_scripts"), false);
});

test("manifest pages, service worker, locales, and icons exist", () => {
  const value = manifest();
  const files = [
    value.background.service_worker,
    value.action.default_popup,
    value.options_ui.page,
    "_locales/en/messages.json",
    "_locales/ja/messages.json"
  ];
  files.forEach((file) => {
    assert.equal(fs.existsSync(path.join(root, file)), true, `${file} should exist`);
  });

  for (const size of [16, 32, 48, 128]) {
    const file = `assets/icon-${size}.png`;
    const buffer = fs.readFileSync(path.join(root, file));
    assert.equal(buffer.readUInt32BE(16), size);
    assert.equal(buffer.readUInt32BE(20), size);
    assert.equal(value.icons[String(size)], file);
  }
});

test("extension pages use a strict local content security policy", () => {
  const csp = manifest().content_security_policy.extension_pages;
  assert.match(csp, /script-src 'self'/u);
  assert.match(csp, /object-src 'self'/u);
  assert.match(csp, /base-uri 'self'/u);
  assert.match(csp, /form-action 'self'/u);
  assert.doesNotMatch(csp, /unsafe-eval|unsafe-inline|https?:|data:|blob:/u);
});
