(function initEditorModel() {
  "use strict";
  const { MAX_RULES, normalizeSettings, normalizeEmail, emailComparisonKey, isEmail, jsonByteLength, SETTINGS_KEY } = globalThis.KosajiCopyRules || globalThis.CopyRulesForGmail;
  const SYNC_STORAGE_SOFT_LIMIT_BYTES = 7600;

  function settingsSignature(value) {
    return JSON.stringify(normalizeSettings(value));
  }

  function settingsStorageBudget(value) {
    const bytes = jsonByteLength({ [SETTINGS_KEY]: value });
    const notSerializable = !Number.isFinite(bytes);
    return {
      bytes,
      limit: SYNC_STORAGE_SOFT_LIMIT_BYTES,
      notSerializable,
      tooLarge: notSerializable || bytes > SYNC_STORAGE_SOFT_LIMIT_BYTES
    };
  }

  function isAutoSaveCandidate(result) {
    return Boolean(result && !result.invalid.length);
  }

  function reconcileAutoSaveState(currentSettings, persistedSettings) {
    const savedSettingsSignature = settingsSignature(persistedSettings);

    return {
      // Rendered rule controls close over objects in currentSettings. Preserve
      // that identity until an explicit render replaces both model and DOM.
      settings: currentSettings,
      savedSettingsSignature,
      dirty: settingsSignature(currentSettings) !== savedSettingsSignature
    };
  }

  function sanitizeSettings(value) {
    const normalized = normalizeSettings(value, { maxRules: false });
    const validation = validateRules(normalized.rules);
    const deduped = dedupeRules(validation.valid);
    const extraCount = Math.max(0, deduped.rules.length - MAX_RULES);
    const sanitized = {
      ...normalized,
      rules: deduped.rules.slice(0, MAX_RULES)
    };
    const cleanup = {
      emptyCount: normalized.rules.filter((rule) => (
        rule.recipientType !== "self" && !rule.recipient
      )).length,
      duplicateCount: deduped.duplicateCount,
      extraCount
    };

    return {
      cleanup,
      invalid: validation.invalid,
      invalidFields: validation.invalidFields,
      removedCount: cleanup.emptyCount + cleanup.duplicateCount + cleanup.extraCount,
      settings: sanitized
    };
  }

  function prepareAutoSaveSettings(value) {
    const normalized = normalizeSettings(value);
    const validation = validateRules(normalized.rules);

    return {
      invalid: validation.invalid,
      invalidFields: validation.invalidFields,
      settings: normalized
    };
  }

  function validateRules(rules) {
    const valid = [];
    const invalid = [];
    const invalidFields = [];

    for (const rule of rules) {
      const isSelf = rule.recipientType === "self";
      if (!isSelf && !rule.recipient) {
        continue;
      }

      const recipientInvalid = !isSelf && !isEmail(rule.recipient);
      const accountEmailInvalid = Boolean(rule.accountEmail) && !isEmail(rule.accountEmail);
      if (recipientInvalid || accountEmailInvalid) {
        invalid.push(rule);
        invalidFields.push({
          id: rule.id,
          accountEmail: accountEmailInvalid,
          recipient: recipientInvalid
        });
        continue;
      }

      const normalizedRule = isSelf
        ? { ...rule, recipient: "", recipientType: "self" }
        : { ...rule, recipient: normalizeEmail(rule.recipient) };
      if (rule.accountEmail) {
        normalizedRule.accountEmail = normalizeEmail(rule.accountEmail);
      }
      valid.push(normalizedRule);
    }

    return { valid, invalid, invalidFields };
  }

  function dedupeRules(rules) {
    const byKey = new Map();
    const deduped = [];
    let duplicateCount = 0;

    for (const rule of rules) {
      const accountKey = emailComparisonKey(rule.accountEmail || "*");
      const recipientKey = rule.recipientType === "self"
        ? "self"
        : emailComparisonKey(rule.recipient);
      const key = `${accountKey}:${rule.mode}:${recipientKey}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.enabled = existing.enabled || rule.enabled;
        duplicateCount += 1;
        continue;
      }

      byKey.set(key, rule);
      deduped.push(rule);
    }

    return { duplicateCount, rules: deduped };
  }

  globalThis.KosajiCopyRulesEditorModel = Object.freeze({ settingsSignature, settingsStorageBudget, isAutoSaveCandidate, reconcileAutoSaveState, sanitizeSettings, prepareAutoSaveSettings });
})();
