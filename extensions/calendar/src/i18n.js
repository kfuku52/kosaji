(function initKosajiI18n() {
  "use strict";

  if (globalThis.KosajiI18n) {
    return;
  }

  const localizedAttributes = Object.freeze([
    ["data-i18n-aria-label", "aria-label"],
    ["data-i18n-placeholder", "placeholder"],
    ["data-i18n-title", "title"]
  ]);

  function t(messageName, substitutions, fallback = "") {
    try {
      const message = chrome.i18n.getMessage(messageName, substitutions);
      return message || fallback;
    } catch (_error) {
      return fallback;
    }
  }

  function localizeElement(element) {
    const messageName = element.getAttribute("data-i18n");
    if (messageName) {
      element.textContent = t(messageName, undefined, element.textContent || "");
    }
    localizedAttributes.forEach(([source, target]) => {
      const key = element.getAttribute(source);
      if (key) {
        element.setAttribute(target, t(key, undefined, element.getAttribute(target) || ""));
      }
    });
  }

  function localizeDocument(root = document) {
    const selectors = [
      "[data-i18n]",
      ...localizedAttributes.map(([source]) => `[${source}]`)
    ].join(",");
    root.querySelectorAll(selectors).forEach(localizeElement);
    try {
      document.documentElement.lang = chrome.i18n.getUILanguage() || "en";
      document.documentElement.dir = chrome.i18n.getMessage("@@bidi_dir") === "rtl" ? "rtl" : "ltr";
    } catch (_error) {
      document.documentElement.lang = "en";
    }
  }

  globalThis.KosajiI18n = Object.freeze({ localizeDocument, t });
  localizeDocument();
})();
