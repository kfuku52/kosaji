const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function loadSettingsApi() {
  const context = {};
  vm.createContext(context);
  runSource("src/settings.js", context);
  return context.KosajiGithubSettings;
}

test("extension html contains no inline code or remote assets", () => {
  for (const relativePath of ["src/popup.html", "src/options.html"]) {
    const html = read(relativePath);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
    assert.doesNotMatch(html, /<style\b/i);
    assert.doesNotMatch(html, /\b(?:src|href)=["']https?:\/\//i);
  }
});

test("options controls represent every normalized setting value", () => {
  const api = loadSettingsApi();
  const options = read("src/options.html");
  const delayOptions = Array.from(
    options.matchAll(/<option value="(\d+)" data-i18n="delay_[^"]+">/g),
    (match) => Number(match[1])
  );

  assert.deepEqual(delayOptions, Array.from(api.LOAD_DELAY_OPTIONS_MS));

  for (const [id, defaultValue] of [
    ["auto-expand-item-limit", api.DEFAULT_SETTINGS.autoExpandItemLimit],
    ["manual-batch-size", api.DEFAULT_SETTINGS.manualBatchSize]
  ]) {
    const input = options.match(new RegExp(`<input id="${id}"[^>]*>`))[0];
    const min = Number(input.match(/\bmin="(\d+)"/)[1]);
    const max = Number(input.match(/\bmax="(\d+)"/)[1]);
    const step = Number(input.match(/\bstep="(\d+)"/)[1]);

    assert.equal(defaultValue >= min && defaultValue <= max, true);
    assert.equal((defaultValue - min) % step, 0);
  }
});

test("English and Japanese locale files are valid and complete for the manifest", () => {
  const manifest = JSON.parse(read("manifest.json"));
  const english = JSON.parse(read("_locales/en/messages.json"));
  const japanese = JSON.parse(read("_locales/ja/messages.json"));

  assert.deepEqual(Object.keys(japanese).sort(), Object.keys(english).sort());

  for (const key of ["extension_name", "extension_description", "action_title"]) {
    assert.equal(typeof english[key].message, "string");
    assert.equal(typeof japanese[key].message, "string");
  }
  for (const key of [
    "popup_auto_scroll_title",
    "popup_auto_scroll_description",
    "popup_attachment_filename_description",
    "options_auto_expand_limit",
    "options_auto_scroll_to_latest",
    "options_manual_batch_size",
    "module_quick_replies",
    "module_attachment_filenames",
    "options_quick_replies_description",
    "options_add_quick_reply",
    "quick_replies_toolbar_aria_label",
    "quick_reply_insert_aria_label",
    "timeline_control_from_top",
    "timeline_control_from_bottom",
    "timeline_control_all",
    "timeline_control_stop",
    "timeline_control_status_stopped",
    "timeline_control_settings_unavailable"
  ]) {
    assert.equal(typeof english[key].message, "string");
    assert.equal(typeof japanese[key].message, "string");
  }
  assert.equal(manifest.default_locale, "en");
});
