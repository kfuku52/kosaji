(function initKosajiGithubSettings() {
  "use strict";

  if (readGlobalProperty("KosajiGithubSettings")) {
    return;
  }

  const STORAGE_KEY = "kosajiGithubSettings";
  const ATTACHMENT_FILENAME_STORAGE_KEY =
    "kosajiGithubAttachmentFilenamePreservationEnabled";
  const SYNC_SETTING_NAMES = Object.freeze([
    "timelineLoaderEnabled",
    "autoScrollToLatestEnabled",
    "loadDelayMs",
    "autoExpandItemLimit",
    "manualBatchSize"
  ]);
  const SYNC_STORAGE_KEYS = Object.freeze(Object.fromEntries(
    SYNC_SETTING_NAMES.map((name) => [name, `${STORAGE_KEY}.${name}`])
  ));
  const QUICK_REPLIES_INDEX_KEY = "kosajiGithubQuickReplyIndex";
  const QUICK_REPLY_STORAGE_PREFIX = "kosajiGithubQuickReply:";
  const QUICK_REPLY_INDEX_VERSION = 2;
  const MAX_QUICK_REPLIES = 10;
  const MAX_QUICK_REPLY_LABEL_LENGTH = 40;
  const MAX_QUICK_REPLY_BODY_LENGTH = 2000;
  const MAX_QUICK_REPLY_ITEM_BYTES = 7500;
  const LOAD_DELAY_OPTIONS_MS = Object.freeze([250, 500, 1000, 2000]);
  const DEFAULT_SETTINGS = Object.freeze({
    timelineLoaderEnabled: false,
    autoScrollToLatestEnabled: false,
    attachmentFilenamePreservationEnabled: false,
    loadDelayMs: 250,
    autoExpandItemLimit: 100,
    manualBatchSize: 50
  });
  const DEFAULT_QUICK_REPLIES = Object.freeze({
    en: Object.freeze([
      frozenQuickReply(
        "checking",
        "We'll check",
        "Thanks for reporting this. We'll take a look."
      ),
      frozenQuickReply(
        "details",
        "More details",
        "Could you share the steps to reproduce, the expected result, the actual result, and your environment?"
      ),
      frozenQuickReply(
        "duplicate",
        "Duplicate",
        "This issue appears to be a duplicate of #ISSUE_NUMBER. Please continue the discussion there."
      ),
      frozenQuickReply(
        "fixed",
        "Fixed",
        "This has been fixed and is planned for the next release."
      )
    ]),
    ja: Object.freeze([
      frozenQuickReply(
        "checking",
        "確認します",
        "ご報告ありがとうございます。内容を確認します。"
      ),
      frozenQuickReply(
        "details",
        "追加情報",
        "再現手順、期待した結果、実際の結果、実行環境をご共有いただけますか？"
      ),
      frozenQuickReply(
        "duplicate",
        "重複",
        "この Issue は #ISSUE_NUMBER と重複しているようです。以降の議論はそちらでお願いします。"
      ),
      frozenQuickReply(
        "fixed",
        "修正済み",
        "修正しました。次回リリースに含まれる予定です。"
      )
    ])
  });

  function frozenQuickReply(id, label, body) {
    return Object.freeze({ id, label, body });
  }

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function readProperty(value, propertyName) {
    try {
      return value == null ? undefined : value[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function hasOwn(value, propertyName) {
    try {
      return value != null && Object.prototype.hasOwnProperty.call(value, propertyName);
    } catch (_error) {
      return false;
    }
  }

  function localizedQuickReplyLanguage(languageTag) {
    return /^ja(?:-|$)/i.test(String(languageTag || "")) ? "ja" : "en";
  }

  function cloneQuickReply(reply) {
    return {
      id: reply.id,
      label: reply.label,
      body: reply.body
    };
  }

  function defaultQuickReplies(languageTag) {
    return DEFAULT_QUICK_REPLIES[localizedQuickReplyLanguage(languageTag)].map(cloneQuickReply);
  }

  function textUnitLength(value) {
    return String(value).length;
  }

  function sliceTextUnits(value, maximum) {
    // The editor limits UTF-16 units. Keep a pair together at the boundary.
    return String(value).slice(0, maximum).replace(/[\ud800-\udbff]$/u, "");
  }

  function invalidReplyText(value) {
    return /[\u0000\ud800-\udfff]/u.test(value);
  }

  function utf8ByteLength(value) {
    let bytes = 0;
    try {
      for (const character of String(value)) {
        const codePoint = character.codePointAt(0);
        if (codePoint <= 0x7f) bytes += 1;
        else if (codePoint <= 0x7ff) bytes += 2;
        else if (codePoint <= 0xffff) bytes += 3;
        else bytes += 4;
      }
    } catch (_error) {
      return String(value).length * 3;
    }
    return bytes;
  }

  function isValidQuickReplyId(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
  }

  function quickReplyStorageKey(id, token) {
    if (!isValidQuickReplyId(id)) return null;
    if (token === undefined || token === null) {
      return `${QUICK_REPLY_STORAGE_PREFIX}${id}`;
    }
    return isValidQuickReplyId(token)
      ? `${QUICK_REPLY_STORAGE_PREFIX}${id}:${token}`
      : null;
  }

  function uniqueQuickReplyId(value, index, usedIds) {
    const base = isValidQuickReplyId(value) ? String(value) : `reply-${index + 1}`;
    let candidate = base;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      const suffixText = `-${suffix}`;
      candidate = `${base.slice(0, 64 - suffixText.length)}${suffixText}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    return candidate;
  }

  function quickReplyItemBytes(reply) {
    const key = quickReplyStorageKey(reply && reply.id, "x".repeat(64)) || QUICK_REPLY_STORAGE_PREFIX;
    let serialized = "";
    try {
      serialized = JSON.stringify({
        label: String(readProperty(reply, "label") || ""),
        body: String(readProperty(reply, "body") || "")
      });
    } catch (_error) {
      serialized = "";
    }
    return utf8ByteLength(key) + utf8ByteLength(serialized);
  }

  function validateQuickReplies(value) {
    if (!Array.isArray(value)) {
      return { valid: false, reason: "not-array", index: -1 };
    }
    if (value.length > MAX_QUICK_REPLIES) {
      return { valid: false, reason: "too-many", index: -1 };
    }

    const usedIds = new Set();
    for (let index = 0; index < value.length; index += 1) {
      const reply = value[index];
      const id = readProperty(reply, "id");
      const label = readProperty(reply, "label");
      const body = readProperty(reply, "body");
      if (!isValidQuickReplyId(id) || usedIds.has(String(id))) {
        return { valid: false, reason: "invalid-id", index };
      }
      usedIds.add(String(id));
      if (typeof label !== "string" || !label.trim()) {
        return { valid: false, reason: "label-required", index };
      }
      if (textUnitLength(label.trim()) > MAX_QUICK_REPLY_LABEL_LENGTH) {
        return { valid: false, reason: "label-too-long", index };
      }
      if (invalidReplyText(label)) return { valid: false, reason: "label-invalid", index };
      if (typeof body !== "string" || !body.trim()) {
        return { valid: false, reason: "body-required", index };
      }
      if (textUnitLength(body) > MAX_QUICK_REPLY_BODY_LENGTH) {
        return { valid: false, reason: "body-too-long", index };
      }
      if (invalidReplyText(body)) return { valid: false, reason: "body-invalid", index };
      if (quickReplyItemBytes({ id, label: label.trim(), body }) > MAX_QUICK_REPLY_ITEM_BYTES) {
        return { valid: false, reason: "item-too-large", index };
      }
    }
    return { valid: true, reason: "", index: -1 };
  }

  function normalizeQuickReplies(value, languageTag = "en", useDefaults = true) {
    if (!Array.isArray(value)) {
      return useDefaults ? defaultQuickReplies(languageTag) : [];
    }

    const usedIds = new Set();
    const result = [];
    value.slice(0, MAX_QUICK_REPLIES).forEach((reply, index) => {
      const labelValue = readProperty(reply, "label");
      const bodyValue = readProperty(reply, "body");
      if (typeof labelValue !== "string" || typeof bodyValue !== "string"
        || invalidReplyText(labelValue) || invalidReplyText(bodyValue)) {
        return;
      }
      const label = sliceTextUnits(labelValue.trim(), MAX_QUICK_REPLY_LABEL_LENGTH);
      const body = sliceTextUnits(bodyValue, MAX_QUICK_REPLY_BODY_LENGTH);
      if (!label || !body.trim()) {
        return;
      }
      const normalized = {
        id: uniqueQuickReplyId(readProperty(reply, "id"), index, usedIds),
        label,
        body
      };
      if (quickReplyItemBytes(normalized) <= MAX_QUICK_REPLY_ITEM_BYTES) {
        result.push(normalized);
      }
    });
    return result;
  }

  function normalizedStorageRefs(storageRefs, replies) {
    if (!Array.isArray(storageRefs) || storageRefs.length !== replies.length) return null;
    const usedKeys = new Set();
    const result = [];
    for (let index = 0; index < replies.length; index += 1) {
      const reference = storageRefs[index];
      const id = readProperty(reference, "id");
      const token = readProperty(reference, "token");
      const key = quickReplyStorageKey(id, token);
      if (id !== replies[index].id || !key || usedKeys.has(key)) return null;
      usedKeys.add(key);
      result.push({ id, token });
    }
    return result;
  }

  function quickReplyStorageEntries(value, languageTag = "en", storageRefs) {
    const replies = normalizeQuickReplies(value, languageTag, false);
    const references = normalizedStorageRefs(storageRefs, replies);
    const entries = {};
    if (references) {
      entries[QUICK_REPLIES_INDEX_KEY] = {
        version: QUICK_REPLY_INDEX_VERSION,
        replies: references.map((reference) => ({ ...reference }))
      };
    } else {
      entries[QUICK_REPLIES_INDEX_KEY] = replies.map((reply) => reply.id);
    }
    replies.forEach((reply, index) => {
      const reference = references && references[index];
      entries[quickReplyStorageKey(reply.id, reference && reference.token)] = {
        label: reply.label,
        body: reply.body
      };
    });
    return entries;
  }

  function storedQuickReplyRefs(storageValues) {
    if (!hasOwn(storageValues, QUICK_REPLIES_INDEX_KEY)) {
      return [];
    }
    const index = readProperty(storageValues, QUICK_REPLIES_INDEX_KEY);
    if (Array.isArray(index)) {
      return index.filter((id, position) => (
        isValidQuickReplyId(id) && index.indexOf(id) === position
      )).slice(0, MAX_QUICK_REPLIES).map((id) => ({ id, token: null }));
    }
    if (readProperty(index, "version") !== QUICK_REPLY_INDEX_VERSION) return [];
    const references = readProperty(index, "replies");
    if (!Array.isArray(references)) return [];

    const usedIds = new Set();
    const usedKeys = new Set();
    const result = [];
    references.slice(0, MAX_QUICK_REPLIES).forEach((reference) => {
      const id = readProperty(reference, "id");
      const token = readProperty(reference, "token");
      const key = quickReplyStorageKey(id, token);
      if (!key || usedIds.has(id) || usedKeys.has(key)) return;
      usedIds.add(id);
      usedKeys.add(key);
      result.push({ id, token });
    });
    return result;
  }

  function storedQuickReplyIds(storageValues) {
    return storedQuickReplyRefs(storageValues).map((reference) => reference.id);
  }

  function storedQuickReplyStorageKeys(storageValues) {
    return storedQuickReplyRefs(storageValues)
      .map((reference) => quickReplyStorageKey(reference.id, reference.token))
      .filter(Boolean);
  }

  function repliesForReferences(storageValues, references) {
    return references.map((reference) => {
      const stored = readProperty(
        storageValues,
        quickReplyStorageKey(reference.id, reference.token)
      );
      return {
        id: reference.id,
        label: readProperty(stored, "label"),
        body: readProperty(stored, "body")
      };
    });
  }

  function readStoredQuickReplies(storageValues, languageTag = "en") {
    if (!hasOwn(storageValues, QUICK_REPLIES_INDEX_KEY)) {
      return defaultQuickReplies(languageTag);
    }
    const replies = repliesForReferences(storageValues, storedQuickReplyRefs(storageValues));
    return normalizeQuickReplies(replies, languageTag, false);
  }

  // A successful read with no stored preferences returns an empty object.
  function isStorageResult(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  // Chrome Sync can deliver the index and individual bodies in either order.
  // Never turn a partially received list into a deletion or a truncated draft.
  function readQuickReplySnapshot(storageValues, languageTag = "en") {
    if (!isStorageResult(storageValues)) return null;
    if (!hasOwn(storageValues, QUICK_REPLIES_INDEX_KEY)) {
      if (Object.keys(storageValues).some(key =>
        key.startsWith(QUICK_REPLY_STORAGE_PREFIX) && storageValues[key] != null)) return null;
      return { references: [], replies: defaultQuickReplies(languageTag) };
    }
    const index = readProperty(storageValues, QUICK_REPLIES_INDEX_KEY);
    const legacy = Array.isArray(index);
    const entries = legacy ? index : index?.version === QUICK_REPLY_INDEX_VERSION ? index.replies : null;
    if (!Array.isArray(entries) || entries.length > MAX_QUICK_REPLIES) return null;
    const references = storedQuickReplyRefs(storageValues);
    if (references.length !== entries.length || (!legacy && references.some(ref => !ref.token))) return null;
    const replies = repliesForReferences(storageValues, references);
    if (!validateQuickReplies(replies).valid) return null;
    return { references, replies: normalizeQuickReplies(replies, languageTag, false) };
  }

  function isQuickReplyStorageKey(key) {
    const text = String(key || "");
    return text === QUICK_REPLIES_INDEX_KEY || text.startsWith(QUICK_REPLY_STORAGE_PREFIX);
  }

  function boundedInteger(value, fallback, minimum, maximum) {
    if (value === null || value === undefined || value === "") {
      return fallback;
    }

    const number = Number(value);
    if (!Number.isFinite(number)) {
      return fallback;
    }

    return Math.min(maximum, Math.max(minimum, Math.round(number)));
  }

  function allowedNumber(value, fallback, allowedValues) {
    if (value === null || value === undefined || value === "") {
      return fallback;
    }

    const number = Number(value);
    return allowedValues.includes(number) ? number : fallback;
  }

  function normalizeSettings(value) {
    return {
      timelineLoaderEnabled: typeof readProperty(value, "timelineLoaderEnabled") === "boolean"
        ? readProperty(value, "timelineLoaderEnabled")
        : DEFAULT_SETTINGS.timelineLoaderEnabled,
      autoScrollToLatestEnabled: typeof readProperty(value, "autoScrollToLatestEnabled") === "boolean"
        ? readProperty(value, "autoScrollToLatestEnabled")
        : DEFAULT_SETTINGS.autoScrollToLatestEnabled,
      attachmentFilenamePreservationEnabled:
        typeof readProperty(value, "attachmentFilenamePreservationEnabled") === "boolean"
          ? readProperty(value, "attachmentFilenamePreservationEnabled")
          : DEFAULT_SETTINGS.attachmentFilenamePreservationEnabled,
      loadDelayMs: allowedNumber(
        readProperty(value, "loadDelayMs"),
        DEFAULT_SETTINGS.loadDelayMs,
        LOAD_DELAY_OPTIONS_MS
      ),
      autoExpandItemLimit: boundedInteger(
        readProperty(value, "autoExpandItemLimit"),
        DEFAULT_SETTINGS.autoExpandItemLimit,
        1,
        5000
      ),
      manualBatchSize: boundedInteger(
        readProperty(value, "manualBatchSize"),
        DEFAULT_SETTINGS.manualBatchSize,
        1,
        5000
      )
    };
  }

  function syncStorageGetKeys() {
    return [STORAGE_KEY, ...SYNC_SETTING_NAMES.map((name) => SYNC_STORAGE_KEYS[name])];
  }

  function settingsFromStorage(syncResult, localResult = null) {
    const combined = normalizeSettings(readProperty(syncResult, STORAGE_KEY));
    for (const name of SYNC_SETTING_NAMES) {
      const storageKey = SYNC_STORAGE_KEYS[name];
      if (hasOwn(syncResult, storageKey)) {
        combined[name] = readProperty(syncResult, storageKey);
      }
    }
    combined.attachmentFilenamePreservationEnabled =
      readProperty(localResult, ATTACHMENT_FILENAME_STORAGE_KEY) === true;
    return normalizeSettings(combined);
  }

  function syncStorageEntries(settings, settingNames = SYNC_SETTING_NAMES) {
    const normalized = normalizeSettings(settings);
    const entries = {};
    for (const name of settingNames) {
      if (SYNC_SETTING_NAMES.includes(name)) {
        entries[SYNC_STORAGE_KEYS[name]] = normalized[name];
      }
    }
    return entries;
  }

  function localStorageEntries(settings, settingNames = [
    "attachmentFilenamePreservationEnabled"
  ]) {
    if (!settingNames.includes("attachmentFilenamePreservationEnabled")) {
      return {};
    }
    return {
      [ATTACHMENT_FILENAME_STORAGE_KEY]: normalizeSettings(settings)
        .attachmentFilenamePreservationEnabled
    };
  }

  function hasSyncSettingChange(changes) {
    if (!changes) return false;
    return Boolean(
      changes[STORAGE_KEY] ||
      SYNC_SETTING_NAMES.some((name) => changes[SYNC_STORAGE_KEYS[name]])
    );
  }

  const api = Object.freeze({
    ATTACHMENT_FILENAME_STORAGE_KEY,
    DEFAULT_QUICK_REPLIES,
    DEFAULT_SETTINGS,
    LOAD_DELAY_OPTIONS_MS,
    MAX_QUICK_REPLIES,
    MAX_QUICK_REPLY_BODY_LENGTH,
    MAX_QUICK_REPLY_ITEM_BYTES,
    MAX_QUICK_REPLY_LABEL_LENGTH,
    QUICK_REPLY_INDEX_VERSION,
    QUICK_REPLIES_INDEX_KEY,
    QUICK_REPLY_STORAGE_PREFIX,
    STORAGE_KEY,
    SYNC_SETTING_NAMES,
    SYNC_STORAGE_KEYS,
    defaultQuickReplies,
    hasSyncSettingChange,
    isQuickReplyStorageKey,
    isStorageResult,
    localStorageEntries,
    normalizeQuickReplies,
    normalizeSettings,
    quickReplyItemBytes,
    quickReplyStorageEntries,
    quickReplyStorageKey,
    readQuickReplySnapshot,
    readStoredQuickReplies,
    storedQuickReplyIds,
    storedQuickReplyRefs,
    storedQuickReplyStorageKeys,
    settingsFromStorage,
    syncStorageEntries,
    syncStorageGetKeys,
    validateQuickReplies
  });

  try {
    globalThis.KosajiGithubSettings = api;
  } catch (_error) {
    return;
  }
})();
