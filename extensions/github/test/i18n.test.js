const assert = require("node:assert/strict");
const test = require("node:test");
const { runSource } = require("../../../packages/shared/vm-source.cjs");

test("localization preserves fallbacks and updates accessible labels and text direction", () => {
  for (const failed of [false, true]) {
    const element = { textContent: "Fallback", attributes: { "data-i18n": "label", "data-i18n-title": "title",
      "data-i18n-placeholder": "placeholder", "data-i18n-aria-label": "accessible", title: "Original title" },
      getAttribute(key) { return this.attributes[key]; }, setAttribute(key, value) { this.attributes[key] = value; } };
    const context = { document: { documentElement: {}, querySelectorAll: () => [element] }, chrome: { i18n: {
      getMessage(key) { if (failed) throw new Error("unavailable"); return key === "@@bidi_dir" ? "rtl" : `Localized ${key}`; },
      getUILanguage() { if (failed) throw new Error("unavailable"); return "ar"; },
    } } };
    runSource("src/i18n.js", context, { newContext: true });
    assert.equal(element.textContent, failed ? "Fallback" : "Localized label");
    assert.equal(element.attributes.title, failed ? "Original title" : "Localized title");
    assert.equal(context.document.documentElement.lang, failed ? "en" : "ar");
    if (!failed) assert.equal(context.document.documentElement.dir, "rtl");
    const first = context.KosajiI18n;
    runSource("src/i18n.js", context, { newContext: true });
    assert.equal(context.KosajiI18n, first);
  }
});
