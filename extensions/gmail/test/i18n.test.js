const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const requiredLocales = [
  "de",
  "en",
  "es",
  "fr",
  "it",
  "ja",
  "ko",
  "nl",
  "pt_BR",
  "ru",
  "zh_CN",
  "zh_TW"
];

function discoverLocalePaths() {
  const localesRoot = path.join(root, "_locales");
  const localePaths = {};

  for (const entry of fs.readdirSync(localesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }

    const relativePath = path.join("_locales", entry.name, "messages.json");
    if (fs.existsSync(path.join(root, relativePath))) {
      localePaths[entry.name] = relativePath;
    }
  }

  return localePaths;
}

const localePaths = discoverLocalePaths();

function readText(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function readJson(relativePath) {
  return JSON.parse(readText(relativePath));
}

function messageKeysFromSource() {
  const keys = new Set();
  const sourcePaths = [
    "src/i18n.js",
    "src/options.js",
    "src/popup.js",
    "src/content.js",
    "src/copy-rules/options.js",
    "src/copy-rules/content.js",
    "src/calendar-registration/ui.js",
    "src/github-reactions/options.js",
    "src/github-reactions/content.js",
    "src/reply-draft/content.js",
    "src/reply-draft/options.js"
  ];
  const htmlPaths = [
    "src/options.html",
    "src/popup.html",
    "src/copy-rules/options.html"
  ];

  for (const sourcePath of sourcePaths) {
    const source = readText(sourcePath);
    for (const match of source.matchAll(/\bt\(\s*"([A-Za-z0-9_@]+)"/g)) {
      if (!match[1].startsWith("@@")) {
        keys.add(match[1]);
      }
    }
  }

  for (const htmlPath of htmlPaths) {
    const html = readText(htmlPath);
    for (const match of html.matchAll(/data-i18n(?:-[a-z-]+)?="([A-Za-z0-9_@]+)"/g)) {
      keys.add(match[1]);
    }
  }

  const manifest = readJson("manifest.json");
  const manifestText = JSON.stringify(manifest);
  for (const match of manifestText.matchAll(/__MSG_([A-Za-z0-9_@]+)__/g)) {
    keys.add(match[1]);
  }

  for (const reason of ["empty", "duplicate", "extra"]) {
    keys.add(`copy_rules_cleanup_${reason}_one`);
    keys.add(`copy_rules_cleanup_${reason}_other`);
  }
  const github = require("../src/github-reactions/shared.js");
  for (const key of Object.values(github.ERRORS)) keys.add(key);
  for (const reaction of Object.keys(github.EMOJI)) {
    keys.add("github_" + ({ "+1": "up", "-1": "down" }[reaction] || reaction));
  }
  const calendar = require("../src/calendar-registration/shared.js");
  for (const reason of Object.keys(calendar.REASONS)) {
    keys.add(`calendar_reason_${reason}`);
  }
  for (const match of readText("src/reply-draft/content.js").matchAll(/^    [a-z_]+: "(reply_draft_[a-z_]+)",?$/gm)) {
    keys.add(match[1]);
  }
  for (const alias of ["sonnet", "opus", "haiku", "fable", "auto"]) {
    keys.add(`reply_draft_model_${alias}`);
  }
  for (const effort of ["low", "medium", "high", "xhigh", "max"]) {
    keys.add(`reply_draft_effort_${effort}`);
  }

  return keys;
}

function placeholderNames(entry) {
  return Object.keys(entry.placeholders || {}).sort();
}

test("all required localization catalogs are present", () => {
  assert.deepEqual(Object.keys(localePaths).sort(), requiredLocales);
});

test("all localization catalogs have matching valid entries", () => {
  const catalogs = Object.fromEntries(
    Object.entries(localePaths).map(([locale, filePath]) => [locale, readJson(filePath)])
  );
  const englishKeys = Object.keys(catalogs.en).sort();

  for (const locale of Object.keys(catalogs)) {
    assert.deepEqual(
      Object.keys(catalogs[locale]).sort(),
      englishKeys,
      `${locale} should define the same message keys as English`
    );

    for (const [key, entry] of Object.entries(catalogs[locale])) {
      assert.match(key, /^[A-Za-z0-9_@]+$/);
      assert.equal(typeof entry.message, "string", `${locale}:${key} should contain a message`);
      assert.notEqual(entry.message, "", `${locale}:${key} should not be empty`);
      assert.deepEqual(
        placeholderNames(entry),
        placeholderNames(catalogs.en[key]),
        `${locale}:${key} should define the same placeholders as English`
      );

      for (const [placeholderName, placeholder] of Object.entries(entry.placeholders || {})) {
        assert.equal(typeof placeholder.content, "string", `${locale}:${key}:${placeholderName} needs content`);
        assert.match(
          entry.message.toLowerCase(),
          new RegExp(`\\$${placeholderName.toLowerCase()}\\$`),
          `${locale}:${key} should reference ${placeholderName}`
        );
      }
    }
  }
});

test("all localization keys used by extension surfaces exist in the default catalog", () => {
  const english = readJson(localePaths.en);
  const missing = Array.from(messageKeysFromSource())
    .filter((key) => !Object.hasOwn(english, key))
    .sort();

  assert.deepEqual(missing, []);
});

test("all four settings sections use the same localized Save action", () => {
  const buttons = readText("src/options.html").match(/<button\b[^>]*>/g);
  for (const id of ["save", "copy-rules-save", "reply-draft-save", "github-save"]) {
    const button = buttons.find(tag => tag.includes(`id="${id}"`));
    assert.match(button, /data-i18n="button_save"/, id);
  }
});

test("translations preserve Gmail label names, commands and keyboard shortcuts", () => {
  const terms = {
    calendar_heading: ["Calendar"],
    calendar_reason_already_registered: ["Calendared"],
    calendar_the_mac_checks_mail_periodically_while: ["Calendar", "Calendared"],
    reply_draft_error_not_authenticated: ["claude auth login"],
    reply_draft_reload_kosaji_at_chrome_extensions_and: ["chrome://extensions", "⌘R"],
    reply_draft_error_extension_reloaded: ["⌘R"],
    reply_draft_suggestion_applied_use_or_ctrl_to: ["⌘Z", "Ctrl+Z"],
    reply_draft_suggestion_selected_press_or_ctrl_to: ["⌘C", "Ctrl+C"],
    reply_draft_selected_copy_manually: ["⌘C", "Ctrl+C"],
    reply_draft_add_the_url_below_to_pkce: ["PKCE OAuth Redirect URL", "OAuth allow lists"]
  };
  for (const [locale, path] of Object.entries(localePaths)) {
    const catalog = readJson(path);
    for (const [key, values] of Object.entries(terms)) {
      for (const value of values) {
        assert.ok(catalog[key].message.includes(value), `${locale}:${key} should include ${value}`);
      }
    }
  }
});

function createElement(attributes = {}, textContent = "") {
  return {
    attributes: { ...attributes },
    textContent,
    getAttribute(name) {
      return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    }
  };
}

test("localization runtime translates text and attributes and sets locale direction", () => {
  const textElement = createElement({ "data-i18n": "button_save" }, "Save");
  const button = createElement({
    "aria-label": "Remove rule",
    "data-i18n-aria-label": "copy_rules_remove_aria_label"
  });
  const missingElement = createElement({ "data-i18n": "missing_key" }, "English fallback");
  const documentElement = createElement();
  const document = {
    documentElement,
    querySelectorAll() {
      return [textElement, button, missingElement];
    }
  };
  const messages = {
    "@@bidi_dir": "rtl",
    "@@ui_locale": "ja",
    button_save: "保存",
    copy_rules_remove_aria_label: "ルールを削除"
  };
  const context = {
    chrome: {
      i18n: {
        getMessage(key) {
          return messages[key] || "";
        },
        getUILanguage() {
          return "ja-JP";
        }
      }
    },
    document,
    location: { protocol: "chrome-extension:" }
  };

  vm.createContext(context);
  runSource("src/i18n.js", context);

  assert.equal(textElement.textContent, "保存");
  assert.equal(button.attributes["aria-label"], "ルールを削除");
  assert.equal(missingElement.textContent, "English fallback");
  assert.equal(documentElement.attributes.lang, "ja-JP");
  assert.equal(documentElement.attributes.dir, "rtl");
  assert.equal(context.KosajiI18n.t("missing_key", undefined, "fallback"), "fallback");
});

test("runtime messages reuse static strings and substitute fresh values", () => {
  const calls = [];
  const context = vm.createContext({ chrome: { i18n: { getMessage(key, values) {
    calls.push(key);
    if (key === "static") return "Static";
    if (key === "count") return values.join(", ");
    return "";
  } } } });
  runSource("src/i18n.js", context);
  const { message } = context.KosajiI18n;
  assert.equal(message("static"), "Static");
  assert.equal(message("static"), "Static");
  assert.equal(message("count", 1, "first"), "1, first");
  assert.equal(message("count", 2, "second"), "2, second");
  assert.equal(message("missing"), "");
  assert.equal(message("missing"), "");
  assert.deepEqual(calls, ["static", "count", "count", "missing", "missing"]);
});

test("localization runtime does not change Gmail document language metadata", () => {
  const documentElement = createElement({ lang: "ja", dir: "ltr" });
  const context = {
    chrome: {
      i18n: {
        getMessage(key) {
          return key === "@@bidi_dir" ? "rtl" : "";
        },
        getUILanguage() {
          return "ar";
        }
      }
    },
    document: {
      documentElement,
      querySelectorAll() {
        return [];
      }
    },
    location: { protocol: "https:" }
  };

  vm.createContext(context);
  runSource("src/i18n.js", context);

  assert.equal(documentElement.attributes.lang, "ja");
  assert.equal(documentElement.attributes.dir, "ltr");
});
