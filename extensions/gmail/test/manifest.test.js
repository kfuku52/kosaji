const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const iconSizes = ["16", "32", "48", "128"];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(path.join(root, filePath), "utf8"));
}

function readText(filePath) {
  return fs.readFileSync(path.join(root, filePath), "utf8");
}

function assertFileExists(relativePath) {
  const fullPath = path.join(root, relativePath);
  assert.equal(fs.existsSync(fullPath), true, `${relativePath} should exist`);
}

function assertPngDimensions(relativePath, expectedSize) {
  const buffer = fs.readFileSync(path.join(root, relativePath));

  assert.equal(buffer.subarray(1, 4).toString("ascii"), "PNG", `${relativePath} should be a PNG`);
  assert.equal(buffer.readUInt32BE(16), expectedSize, `${relativePath} should have the expected width`);
  assert.equal(buffer.readUInt32BE(20), expectedSize, `${relativePath} should have the expected height`);
}

function assertIconSet(iconSet, label) {
  const sizes = Object.keys(iconSet || {}).sort((a, b) => Number(a) - Number(b));

  assert.deepEqual(sizes, iconSizes, `${label} should declare the standard icon sizes`);

  for (const size of iconSizes) {
    const iconPath = iconSet[size];

    assert.match(iconPath, /^assets\/icon-\d+\.png$/, `${label} ${size}px icon should use a local PNG asset`);
    assertFileExists(iconPath);
    assertPngDimensions(iconPath, Number(size));
  }
}

function htmlAssetPaths(html, attribute) {
  const regex = new RegExp(`${attribute}="([^"]+)"`, "g");
  return Array.from(html.matchAll(regex), (match) => match[1]).filter((assetPath) => {
    return assetPath && !assetPath.includes("://") && !assetPath.startsWith("#");
  });
}

test("manifest references existing extension files", () => {
  const manifest = readJson("manifest.json");

  assert.equal(manifest.manifest_version, 3);
  assertFileExists(manifest.action.default_popup);
  assertFileExists(manifest.options_ui.page);

  for (const script of manifest.content_scripts) {
    for (const jsPath of script.js || []) {
      assertFileExists(jsPath);
    }

    for (const cssPath of script.css || []) {
      assertFileExists(cssPath);
    }
  }
});

test("manifest identifies the integrated Kosaji extension", () => {
  const manifest = readJson("manifest.json");

  assert.equal(manifest.default_locale, "en");
  assert.equal(manifest.name, "__MSG_extension_name__");
  assert.equal(manifest.short_name, "Kosaji Mail");
  assert.equal(manifest.description, "__MSG_extension_description__");
  assert.equal(manifest.action.default_title, "__MSG_action_title__");
});

test("manifest declares bundled local icons", () => {
  const manifest = readJson("manifest.json");

  assertIconSet(manifest.icons, "manifest");
  assertIconSet(manifest.action.default_icon, "action");
});

test("manifest keeps storage by default and native messaging optional", () => {
  const manifest = readJson("manifest.json");

  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.deepEqual(manifest.optional_permissions, ["nativeMessaging"]);
});

test("manifest does not request explicit host access", () => {
  const manifest = readJson("manifest.json");

  assert.equal(Object.hasOwn(manifest, "host_permissions"), false);
  assert.equal(Object.hasOwn(manifest, "optional_host_permissions"), false);
});

test("manifest does not expose remote-code or network surfaces", () => {
  const manifest = readJson("manifest.json");

  assert.equal(manifest.background.service_worker, "src/reply-draft/background.js");
  assertFileExists(manifest.background.service_worker);
  assert.equal(Object.hasOwn(manifest, "externally_connectable"), false);
  assert.equal(Object.hasOwn(manifest, "web_accessible_resources"), false);
});

test("manifest keeps extension pages on a strict local CSP", () => {
  const manifest = readJson("manifest.json");
  const csp = manifest.content_security_policy && manifest.content_security_policy.extension_pages;

  assert.equal(typeof csp, "string");
  assert.match(csp, /(?:^|;\s*)script-src 'self'(?:;|$)/);
  assert.match(csp, /(?:^|;\s*)object-src 'self'(?:;|$)/);
  assert.match(csp, /(?:^|;\s*)base-uri 'self'(?:;|$)/);
  assert.match(csp, /(?:^|;\s*)form-action 'self'(?:;|$)/);
  assert.doesNotMatch(csp, /unsafe-eval|unsafe-inline|https?:|data:|blob:/);
});

test("extension html pages reference existing local assets", () => {
  for (const htmlPath of ["src/options.html", "src/popup.html", "src/copy-rules/options.html"]) {
    const html = readText(htmlPath);
    const baseDir = path.dirname(htmlPath);

    for (const assetPath of htmlAssetPaths(html, "src").concat(htmlAssetPaths(html, "href"))) {
      const filePath = assetPath.split("#", 1)[0];
      if (filePath) {
        assertFileExists(path.join(baseDir, filePath));
      }
    }
  }
});

test("extension html pages avoid inline scripts styles and remote assets", () => {
  for (const htmlPath of ["src/options.html", "src/popup.html", "src/copy-rules/options.html"]) {
    const html = readText(htmlPath);

    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, `${htmlPath} should not contain inline scripts`);
    assert.doesNotMatch(html, /<style\b/i, `${htmlPath} should not contain inline style blocks`);
    assert.doesNotMatch(html, /\b(?:src|href)=["']https?:\/\//i, `${htmlPath} should not reference remote assets`);
  }
});

test("copy rules runtime skips duplicate initialization", async () => {
  const settingsSource = readText("src/copy-rules/settings.js");
  const contentSource = readText("src/copy-rules/content.js");
  let documentListenerCount = 0;
  let observerCount = 0;
  let observerDisconnectCount = 0;
  let storageGetCount = 0;
  let storageListenerCount = 0;
  let storageChangeListener;

  const context = {
    chrome: {
      runtime: { lastError: null },
      storage: {
        sync: {
          get(defaults, callback) {
            storageGetCount += 1;
            callback(defaults);
          }
        },
        onChanged: {
          addListener(listener) {
            storageListenerCount += 1;
            storageChangeListener = listener;
          }
        }
      }
    },
    console,
    document: {
      documentElement: {},
      addEventListener() {
        documentListenerCount += 1;
      }
    },
    Element: class Element {},
    MutationObserver: class MutationObserver {
      observe() {
        observerCount += 1;
      }
      disconnect() {
        observerDisconnectCount += 1;
      }
    },
    window: {
      clearTimeout() {},
      getComputedStyle() {
        return { cursor: "auto", display: "block", visibility: "visible" };
      },
      setTimeout() {
        return 1;
      }
    }
  };

  vm.createContext(context);
  runSource("src/gmail-compose-body.js", context);
  runSource("src/copy-rules/settings.js", context);
  runSource("src/copy-rules/recipient-state.js", context);
  runSource("src/copy-rules/content.js", context);
  runSource("src/copy-rules/content.js", context);
  await Promise.resolve();

  assert.equal(context.__KosajiCopyRulesContentInstalled, true);
  assert.equal(storageGetCount, 1);
  assert.equal(storageListenerCount, 1);
  assert.equal(documentListenerCount, 3);
  assert.equal(observerCount, 0);

  storageChangeListener({
    copyRulesForGmailSettings: {
      newValue: {
        enabled: true,
        rules: [{ id: "rule-1", mode: "cc", recipient: "copy@example.com" }]
      }
    }
  }, "sync");
  assert.equal(observerCount, 1);

  storageChangeListener({
    copyRulesForGmailSettings: {
      newValue: { enabled: true, rules: [] }
    }
  }, "sync");
  assert.equal(observerDisconnectCount, 1);
});
