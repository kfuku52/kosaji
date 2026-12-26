(() => {
  "use strict";

  const SETTINGS_KEY = "copyRulesForGmailSettings";
  const MAX_RULES = 50;
  const MAX_RULE_ID_LENGTH = 80;
  const EMAIL_CANDIDATE_PATTERN = /[^\s<>()\[\],;:"\\]+@[^\s<>()\[\],;:"\\@]+\.[^\s<>()\[\],;:"\\@.]+/gu;
  const INVISIBLE_EMAIL_CONTROL_PATTERN = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    guardBeforeSend: false,
    showStatus: true,
    rules: Object.freeze([])
  });
  let fallbackIdCounter = 0;

  function normalizeSettings(value, options = {}) {
    const normalizedOptions = options && typeof options === "object" ? options : {};
    const keepEmptyRules = safeGetProperty(normalizedOptions, "keepEmptyRules", undefined) !== false;
    const maxRules = safeGetProperty(normalizedOptions, "maxRules", undefined) === false ? Infinity : MAX_RULES;
    const raw = value && typeof value === "object" ? value : DEFAULT_SETTINGS;
    const rawRules = safeGetProperty(raw, "rules", []);
    const rules = Array.isArray(rawRules) ? rawRules : [];
    const seenRuleIds = new Set();
    const normalizedRules = rules.map((rule) => normalizeRule(rule, seenRuleIds));
    const visibleRules = keepEmptyRules
      ? normalizedRules
      : normalizedRules.filter(hasConfiguredRecipient);

    return {
      enabled: normalizeBoolean(safeGetProperty(raw, "enabled", undefined), true),
      guardBeforeSend: normalizeBoolean(safeGetProperty(raw, "guardBeforeSend", undefined), false),
      showStatus: normalizeBoolean(safeGetProperty(raw, "showStatus", undefined), true),
      rules: visibleRules.slice(0, maxRules)
    };
  }

  function normalizeRule(rule, seenRuleIds) {
    const rawRule = rule && typeof rule === "object" ? rule : {};
    const recipientType = normalizeRecipientType(safeGetProperty(rawRule, "recipientType", undefined));
    const normalizedRule = {
      id: normalizeRuleId(safeGetProperty(rawRule, "id", undefined), seenRuleIds),
      enabled: normalizeBoolean(safeGetProperty(rawRule, "enabled", undefined), true),
      mode: normalizeRuleMode(safeGetProperty(rawRule, "mode", undefined)),
      recipient: recipientType === "self"
        ? ""
        : normalizeEmailInput(safeGetProperty(rawRule, "recipient", undefined))
    };
    const accountEmail = normalizeEmailInput(safeGetProperty(rawRule, "accountEmail", ""));

    if (accountEmail) {
      normalizedRule.accountEmail = accountEmail;
    }
    if (recipientType === "self") {
      normalizedRule.recipientType = "self";
    }

    return normalizedRule;
  }

  function hasConfiguredRecipient(rule) {
    return Boolean(rule && (rule.recipientType === "self" || rule.recipient));
  }

  function normalizeRuleId(value, seenRuleIds) {
    const raw = safeString(value, "").trim();
    const id = isSafeRuleId(raw) && !seenRuleIds.has(raw)
      ? raw
      : createUniqueRuleId(seenRuleIds);

    seenRuleIds.add(id);
    return id;
  }

  function createUniqueRuleId(seenRuleIds) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = createId();
      if (isSafeRuleId(id) && !seenRuleIds.has(id)) {
        return id;
      }
    }

    let fallbackId = createFallbackId();
    while (seenRuleIds.has(fallbackId)) {
      fallbackId = createFallbackId();
    }
    return fallbackId;
  }

  function isSafeRuleId(value) {
    const raw = safeString(value, "");
    return raw.length <= MAX_RULE_ID_LENGTH && /^[A-Za-z0-9_-]+$/.test(raw);
  }

  function normalizeRuleMode(value) {
    return safeString(value || "bcc", "bcc").trim().toLowerCase() === "cc" ? "cc" : "bcc";
  }

  function normalizeRecipientType(value) {
    return safeString(value || "email", "email").trim().toLowerCase() === "self" ? "self" : "email";
  }

  function normalizeBoolean(value, defaultValue) {
    if (value === true || value === false) {
      return value;
    }

    if (value === 1 || value === 0) {
      return value === 1;
    }

    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (normalized === "true" || normalized === "1") {
        return true;
      }
      if (normalized === "false" || normalized === "0") {
        return false;
      }
    }

    return defaultValue;
  }

  function createId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
      try {
        const id = globalThis.crypto.randomUUID();
        if (isSafeRuleId(id)) {
          return id;
        }
      } catch (error) {
        // Fall through to the local fallback.
      }
    }

    return createFallbackId();
  }

  function createFallbackId() {
    fallbackIdCounter += 1;
    return `${Date.now()}-${fallbackIdCounter}-${Math.random().toString(16).slice(2)}`;
  }

  function isEmail(value) {
    const email = safeString(value || "", "").trim();

    if (utf8ByteLength(email) > 254 || email.includes("..")) {
      return false;
    }

    const parts = email.split("@");
    if (parts.length !== 2) {
      return false;
    }

    const [localPart, domain] = parts;
    const labels = domain.split(".");
    if (
      localPart.length < 1 ||
      utf8ByteLength(localPart) > 64 ||
      localPart.startsWith(".") ||
      localPart.endsWith(".") ||
      labels.length < 2 ||
      labels.some((label) => label.length < 1)
    ) {
      return false;
    }

    const localPartIsValid = /^[^\p{C}\p{Z}<>\(\)\[\]:;@\\,"]+$/u.test(localPart) &&
      Array.from(localPart).every((character) => (
        character.codePointAt(0) > 0x7f || /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]/i.test(character)
      ));
    const labelsAreValid = labels.every((label) => (
      utf8ByteLength(label) <= 63 &&
      /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}])?$/u.test(label)
    ));
    const finalLabel = labels[labels.length - 1];
    return localPartIsValid && labelsAreValid && Array.from(finalLabel).length >= 2;
  }

  function normalizeEmail(value) {
    const email = stripInvisibleEmailControls(value).trim();
    const parts = email.split("@");
    if (parts.length !== 2) return email;
    const domain = typeof parts[1].normalize === "function"
      ? parts[1].normalize("NFC").toLowerCase()
      : parts[1].toLowerCase();
    return `${parts[0]}@${domain}`;
  }

  function emailComparisonKey(value) {
    const normalized = normalizeEmail(value);
    const canonical = typeof normalized.normalize === "function"
      ? normalized.normalize("NFC")
      : normalized;
    return canonical.toLowerCase();
  }

  function uniqueNormalizedEmails(values) {
    const seen = new Set();
    const unique = [];
    for (const value of values) {
      const normalized = normalizeEmail(value);
      const comparisonKey = emailComparisonKey(normalized);
      if (!seen.has(comparisonKey)) {
        seen.add(comparisonKey);
        unique.push(normalized);
      }
    }
    return unique;
  }

  function normalizeEmailInput(value) {
    const raw = stripInvisibleEmailControls(value).trim();
    const direct = normalizeEmail(raw);

    if (isEmail(direct)) {
      return direct;
    }

    if (/^mailto:/i.test(raw)) {
      const mailto = raw.slice("mailto:".length).split("#", 1)[0];
      const decodedMailto = decodeMailtoAddress(mailto.split("?", 1)[0].trim());
      if (decodedMailto === null) {
        return raw;
      }

      const decodedMailtoValue = decodedMailto.trim();
      const mailtoCandidates = [];
      if (isEmail(decodedMailtoValue)) {
        mailtoCandidates.push(normalizeEmail(decodedMailtoValue));
      } else {
        mailtoCandidates.push(...uniqueEmailCandidates(decodedMailtoValue));
      }

      const queryCandidates = extractMailtoQueryCandidates(mailto);
      if (queryCandidates === null) {
        return raw;
      }

      mailtoCandidates.push(...queryCandidates);

      const uniqueMailtoCandidates = uniqueNormalizedEmails(mailtoCandidates);
      if (uniqueMailtoCandidates.length === 1) {
        return uniqueMailtoCandidates[0];
      }

      return raw;
    }

    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
    const candidates = uniqueEmailCandidates(raw);
    if (candidates.length === 1) {
      return candidates[0];
    }

    return raw;
  }

  function extractEmailCandidates(value) {
    return (stripInvisibleEmailControls(value).match(EMAIL_CANDIDATE_PATTERN) || [])
      .filter(isEmail);
  }

  function uniqueEmailCandidates(value) {
    return uniqueNormalizedEmails(extractEmailCandidates(value));
  }

  function extractMailtoQueryCandidates(value) {
    const raw = safeString(value || "", "");
    const queryIndex = raw.indexOf("?");
    if (queryIndex === -1) {
      return [];
    }

    const query = raw.slice(queryIndex + 1);
    const candidates = [];

    for (const part of query.split("&")) {
      const equalsIndex = part.indexOf("=");
      if (equalsIndex === -1) {
        continue;
      }

      const decodedKey = decodeMailtoAddress(part.slice(0, equalsIndex));
      if (decodedKey === null) {
        continue;
      }

      const key = decodedKey.trim().toLowerCase();
      if (!["to", "cc", "bcc"].includes(key)) {
        continue;
      }

      // A literal plus belongs to the mailbox, just like a percent-encoded plus.
      const decodedValue = decodeMailtoAddress(part.slice(equalsIndex + 1));
      if (decodedValue === null) {
        return null;
      }

      candidates.push(...uniqueEmailCandidates(decodedValue));
    }

    return Array.from(new Set(candidates));
  }

  function decodeMailtoAddress(value) {
    try {
      return decodeURIComponent(value);
    } catch (error) {
      return null;
    }
  }

  function stripInvisibleEmailControls(value) {
    return safeString(value, "").replace(INVISIBLE_EMAIL_CONTROL_PATTERN, "");
  }


  function activeRulesForSettings(value, currentAccountEmail = "") {
    const normalized = normalizeSettings(value, { keepEmptyRules: false });
    if (!normalized.enabled) {
      return [];
    }

    const accountEmail = normalizeEmail(currentAccountEmail);
    const hasKnownAccount = isEmail(accountEmail);
    const seen = new Set();
    const activeRules = [];

    for (const rule of normalized.rules) {
      const recipient = rule.recipientType === "self"
        ? accountEmail
        : normalizeEmail(rule.recipient);
      const ruleAccountEmail = normalizeEmail(rule.accountEmail || "");
      if (!rule.enabled || !isEmail(recipient)) {
        continue;
      }
      if (ruleAccountEmail && (
        !isEmail(ruleAccountEmail) ||
        !hasKnownAccount ||
        emailComparisonKey(ruleAccountEmail) !== emailComparisonKey(accountEmail)
      )) {
        continue;
      }

      const key = `${rule.mode}:${emailComparisonKey(recipient)}`;
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      activeRules.push({
        id: rule.id,
        mode: rule.mode,
        recipient
      });
    }

    return activeRules;
  }

  function hasActiveAccountScopedRules(value) {
    const normalized = normalizeSettings(value, { keepEmptyRules: false });
    if (!normalized.enabled) {
      return false;
    }

    return normalized.rules.some((rule) => (
      rule.enabled &&
      (rule.recipientType === "self" || isEmail(normalizeEmail(rule.recipient))) &&
      isEmail(normalizeEmail(rule.accountEmail || ""))
    ));
  }

  function hasActiveAccountDependentRules(value) {
    const normalized = normalizeSettings(value, { keepEmptyRules: false });
    if (!normalized.enabled) {
      return false;
    }

    return normalized.rules.some((rule) => {
      if (!rule.enabled) {
        return false;
      }

      if (rule.recipientType === "self") {
        return true;
      }

      return isEmail(normalizeEmail(rule.recipient)) &&
        isEmail(normalizeEmail(rule.accountEmail || ""));
    });
  }

  function jsonByteLength(value) {
    try {
      const serialized = JSON.stringify(value);
      if (typeof serialized === "string") {
        return utf8ByteLength(serialized);
      }
    } catch (error) {
      return Number.POSITIVE_INFINITY;
    }

    return Number.POSITIVE_INFINITY;
  }

  function utf8ByteLength(value) {
    let bytes = 0;

    for (const char of safeString(value, "")) {
      const codePoint = char.codePointAt(0);
      if (codePoint <= 0x7f) {
        bytes += 1;
      } else if (codePoint <= 0x7ff) {
        bytes += 2;
      } else if (codePoint <= 0xffff) {
        bytes += 3;
      } else {
        bytes += 4;
      }
    }

    return bytes;
  }

  function safeGetProperty(value, property, fallbackValue) {
    try {
      if (!value || typeof value !== "object") {
        return fallbackValue;
      }

      const result = value[property];
      return result === undefined ? fallbackValue : result;
    } catch (error) {
      return fallbackValue;
    }
  }

  function safeString(value, fallbackValue) {
    try {
      return String(value ?? fallbackValue);
    } catch (error) {
      return String(fallbackValue ?? "");
    }
  }

  function cloneSettings(value) {
    try {
      const serialized = JSON.stringify(value ?? DEFAULT_SETTINGS);
      if (typeof serialized === "string") {
        return JSON.parse(serialized);
      }
    } catch (error) {
      return JSON.parse(JSON.stringify(normalizeSettings(value)));
    }

    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }

  const api = Object.freeze({
    SETTINGS_KEY,
    MAX_RULES,
    DEFAULT_SETTINGS,
    activeRulesForSettings,
    cloneSettings,
    createId,
    emailComparisonKey,
    extractEmailCandidates,
    isEmail,
    hasActiveAccountDependentRules,
    hasActiveAccountScopedRules,
    jsonByteLength,
    normalizeBoolean,
    normalizeEmail,
    normalizeEmailInput,
    normalizeSettings,
    uniqueEmailCandidates,
    utf8ByteLength
  });

  globalThis.KosajiCopyRules = api;
  globalThis.CopyRulesForGmail = api;
})();
