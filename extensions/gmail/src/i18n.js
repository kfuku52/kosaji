(function initKosajiI18n() {
  "use strict";

  if (readGlobalProperty("KosajiI18n")) {
    return;
  }

  const localizedAttributes = Object.freeze([
    ["data-i18n-aria-label", "aria-label"],
    ["data-i18n-placeholder", "placeholder"],
    ["data-i18n-title", "title"]
  ]);
  const messageCache = new Map();

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function readChromeI18n() {
    try {
      return globalThis.chrome && chrome.i18n;
    } catch (_error) {
      return null;
    }
  }

  function t(messageName, substitutions, fallback = "") {
    const i18n = readChromeI18n();

    try {
      if (i18n && typeof i18n.getMessage === "function") {
        const message = i18n.getMessage(messageName, substitutions);
        if (typeof message === "string" && message) {
          return message;
        }
      }
    } catch (_error) {
      // Fall back to the bundled English text when localization is unavailable.
    }

    return typeof fallback === "string" ? fallback : "";
  }

  function message(key, ...values) {
    if (values.length) return t(key, values.map(String));
    const cached = messageCache.get(key);
    if (cached !== undefined) return cached;
    const translated = t(key);
    if (translated) messageCache.set(key, translated);
    return translated;
  }

  function getUiLocale() {
    const i18n = readChromeI18n();

    try {
      if (i18n && typeof i18n.getUILanguage === "function") {
        const locale = i18n.getUILanguage();
        if (typeof locale === "string" && locale.trim()) {
          return locale.trim();
        }
      }
    } catch (_error) {
      // The predefined locale message below may still be available.
    }

    return t("@@ui_locale", undefined, "en");
  }

  function getTextDirection() {
    return t("@@bidi_dir", undefined, "ltr") === "rtl" ? "rtl" : "ltr";
  }

  function isExtensionPage() {
    try {
      return globalThis.location && globalThis.location.protocol === "chrome-extension:";
    } catch (_error) {
      return false;
    }
  }

  function safeGetAttribute(element, name) {
    try {
      return element && typeof element.getAttribute === "function"
        ? element.getAttribute(name)
        : null;
    } catch (_error) {
      return null;
    }
  }

  function safeSetAttribute(element, name, value) {
    try {
      if (element && typeof element.setAttribute === "function") {
        element.setAttribute(name, value);
      }
    } catch (_error) {
      // One inaccessible attribute should not block the rest of the page.
    }
  }

  function localizeElement(element) {
    const textKey = safeGetAttribute(element, "data-i18n");

    if (textKey) {
      try {
        element.textContent = t(textKey, undefined, element.textContent || "");
      } catch (_error) {
        // Attribute translations below may still be applied.
      }
    }

    localizedAttributes.forEach(([keyAttribute, targetAttribute]) => {
      const key = safeGetAttribute(element, keyAttribute);
      if (!key) {
        return;
      }

      const fallback = safeGetAttribute(element, targetAttribute) || "";
      safeSetAttribute(element, targetAttribute, t(key, undefined, fallback));
    });

    return element;
  }

  function matchingElements(root) {
    const selector = [
      "[data-i18n]",
      ...localizedAttributes.map(([keyAttribute]) => `[${keyAttribute}]`)
    ].join(",");
    const elements = [];

    try {
      if (root && typeof root.matches === "function" && root.matches(selector)) {
        elements.push(root);
      }
    } catch (_error) {
      // Continue with descendants when the root cannot be matched directly.
    }

    try {
      if (root && typeof root.querySelectorAll === "function") {
        elements.push(...root.querySelectorAll(selector));
      }
    } catch (_error) {
      // Return any root element collected above.
    }

    return elements;
  }

  function localizeDocument(root) {
    const target = root || readGlobalProperty("document");

    matchingElements(target).forEach(localizeElement);

    const documentObject = readGlobalProperty("document");
    const documentElement = isExtensionPage() && documentObject && documentObject.documentElement;
    if (documentElement) {
      safeSetAttribute(documentElement, "lang", getUiLocale());
      safeSetAttribute(documentElement, "dir", getTextDirection());
    }

    return target;
  }

  const api = Object.freeze({
    getTextDirection,
    getUiLocale,
    localizeDocument,
    localizeElement,
    message,
    t
  });

  try {
    globalThis.KosajiI18n = api;
  } catch (_error) {
    return;
  }

  localizeDocument(readGlobalProperty("document"));
})();
