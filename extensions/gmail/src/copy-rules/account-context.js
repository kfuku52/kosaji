(() => {
  "use strict";

  const copyRulesApi = readGlobalProperty("KosajiCopyRules") || readGlobalProperty("CopyRulesForGmail");
  if (!copyRulesApi) {
    return;
  }

  const { emailComparisonKey, normalizeEmail, uniqueEmailCandidates } = copyRulesApi;
  const MAX_ACCOUNT_CONTROLS = 40;
  const MAX_ATTRIBUTE_LENGTH = 4096;
  const ACCOUNT_CONTROL_SELECTORS = Object.freeze([
    'a[href*="accounts.google.com"][aria-label]',
    'a[href*="accounts.google.com"][data-email]',
    '[data-ogsr-up] a[aria-label]',
    '[data-ogsr-up] [data-email]',
    '[data-ogsr-up][aria-label]'
  ]);
  const ACCOUNT_VALUE_ATTRIBUTES = Object.freeze([
    "data-email",
    "aria-label",
    "title",
    "href"
  ]);

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (error) {
      return undefined;
    }
  }

  function detectCurrentGmailAccount(doc = readGlobalProperty("document"), location = readGlobalProperty("location")) {
    const routeKey = gmailAccountRouteKey(location);
    const emails = new Map();

    for (const node of findAccountControls(doc)) {
      for (const email of accountEmailsFromControl(node)) {
        const key = emailComparisonKey(email);
        if (!emails.has(key)) emails.set(key, email);
      }
    }

    if (emails.size === 1) {
      return {
        status: "found",
        email: Array.from(emails.values())[0],
        routeKey
      };
    }

    return {
      status: emails.size > 1 ? "ambiguous" : "unknown",
      email: "",
      routeKey
    };
  }

  function findAccountControls(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") {
      return [];
    }

    const controls = new Set();
    for (const selector of ACCOUNT_CONTROL_SELECTORS) {
      let nodes;
      try {
        nodes = doc.querySelectorAll(selector);
      } catch (error) {
        continue;
      }

      try {
        for (const node of nodes || []) {
          controls.add(node);
          if (controls.size >= MAX_ACCOUNT_CONTROLS) {
            return Array.from(controls);
          }
        }
      } catch (error) {
        // Ignore malformed DOM collections and keep any controls already found.
      }
    }

    return Array.from(controls);
  }

  function accountEmailsFromControl(node) {
    const emails = new Set();

    for (const attributeName of ACCOUNT_VALUE_ATTRIBUTES) {
      const value = safeGetAttribute(node, attributeName);
      if (!value) {
        continue;
      }

      const candidates = attributeName === "href"
        ? hrefValueCandidates(value)
        : decodedAttributeVariants(value);
      for (const candidate of candidates) {
        for (const email of uniqueEmailCandidates(candidate)) {
          emails.add(normalizeEmail(email));
        }
      }
    }

    return Array.from(emails).filter(Boolean);
  }

  function hrefValueCandidates(value) {
    const candidates = [];

    for (const variant of decodedAttributeVariants(value)) {
      const parts = variant.split(/[?&#=]/);
      candidates.push(...parts.slice(1));
    }

    return candidates;
  }

  function decodedAttributeVariants(value) {
    const raw = boundedString(value);
    const variants = [raw];
    let decoded = raw;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const next = decodeURIComponent(decoded);
        if (next === decoded) {
          break;
        }
        decoded = next;
        variants.push(decoded);
      } catch (error) {
        break;
      }
    }

    return variants;
  }

  function boundedString(value) {
    try {
      return String(value ?? "").slice(0, MAX_ATTRIBUTE_LENGTH);
    } catch (error) {
      return "";
    }
  }

  function safeGetAttribute(node, attributeName) {
    try {
      if (!node || typeof node.getAttribute !== "function") {
        return "";
      }
      return boundedString(node.getAttribute(attributeName));
    } catch (error) {
      return "";
    }
  }

  function gmailAccountRouteKey(location) {
    const pathname = safeLocationValue(location, "pathname");
    const match = pathname.match(/^\/mail\/u\/(\d+)(?:\/|$)/i);
    return match ? `u:${match[1]}` : "";
  }

  function safeLocationValue(location, propertyName) {
    try {
      return boundedString(location && location[propertyName]);
    } catch (error) {
      return "";
    }
  }

  globalThis.KosajiGmailAccountContext = Object.freeze({
    ACCOUNT_CONTROL_SELECTORS,
    accountEmailsFromControl,
    detectCurrentGmailAccount,
    findAccountControls,
    gmailAccountRouteKey
  });
})();
