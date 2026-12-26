(function initKosajiSenderRulesStorage(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && !root.KosajiSenderRulesStorage) root.KosajiSenderRulesStorage = api;
})(typeof globalThis === "object" ? globalThis : this, function createSenderRulesStorage() {
  "use strict";

  const BASE_KEY = "kosajiInboxGuardOptions";
  const INDEX_KEY = "kosajiInboxGuardSenderRulesIndex";
  const CHUNK_PREFIX = "kosajiInboxGuardSenderRules:";
  const FORMAT_VERSION = 1;
  const MAX_ITEM_BYTES = 7500;
  // Keep sender rules plus Copy Rules and small metadata below Chrome Sync's
  // 102,400-byte total quota. Superseded chunks are emptied in the same write,
  // so an update does not temporarily duplicate the sender-rule payload.
  const MAX_SENDER_STORAGE_BYTES = 90000;
  const RESERVED_OTHER_SYNC_BYTES = 10000;
  const CHROME_SYNC_TOTAL_BYTES = 102400;
  const STORAGE_GENERATION_TOKEN = "currentv1";
  const LIST_FIELDS = Object.freeze(["trustedSenders", "protectedSenders"]);

  function utf8ByteLength(value) {
    const text = String(value);
    if (typeof TextEncoder === "function") {
      try {
        return new TextEncoder().encode(text).byteLength;
      } catch (_error) {
        // Use the dependency-free fallback below.
      }
    }

    let bytes = 0;
    for (const character of text) {
      const codePoint = character.codePointAt(0);
      if (codePoint <= 0x7f) bytes += 1;
      else if (codePoint <= 0x7ff) bytes += 2;
      else if (codePoint <= 0xffff) bytes += 3;
      else bytes += 4;
    }
    return bytes;
  }

  function itemBytes(key, value) {
    return utf8ByteLength(key) + utf8ByteLength(JSON.stringify(value));
  }

  function safeObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function createToken() {
    try {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
        return globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 32);
      }
    } catch (_error) {
      // Fall through to the bounded local token.
    }
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`.slice(0, 32);
  }

  function chunkKey(token, field, index) {
    return `${CHUNK_PREFIX}${token}:${field}:${index}`;
  }

  function splitRules(token, field, values) {
    const rules = Array.isArray(values) ? values.map(String) : [];
    const chunks = [];
    let current = [];

    for (const rule of rules) {
      const candidate = [...current, rule];
      const key = chunkKey(token, field, chunks.length);
      if (itemBytes(key, candidate) <= MAX_ITEM_BYTES) {
        current = candidate;
        continue;
      }
      if (current.length === 0) {
        throw storageError("SENDER_RULE_TOO_LARGE", "A sender rule is too large for Chrome Sync.");
      }
      chunks.push(current);
      current = [rule];
      if (itemBytes(chunkKey(token, field, chunks.length), current) > MAX_ITEM_BYTES) {
        throw storageError("SENDER_RULE_TOO_LARGE", "A sender rule is too large for Chrome Sync.");
      }
    }

    if (current.length > 0) chunks.push(current);
    return chunks;
  }

  function buildEntries(options, token = createToken()) {
    const source = safeObject(options);
    const base = { ...source };
    for (const field of LIST_FIELDS) delete base[field];

    const entries = { [BASE_KEY]: base };
    const index = { version: FORMAT_VERSION, token, fields: {} };
    for (const field of LIST_FIELDS) {
      const chunks = splitRules(token, field, source[field]);
      index.fields[field] = [];
      chunks.forEach((chunk, chunkIndex) => {
        const key = chunkKey(token, field, chunkIndex);
        entries[key] = chunk;
        index.fields[field].push(key);
      });
    }
    entries[INDEX_KEY] = index;

    const bytes = Object.entries(entries)
      .reduce((total, [key, value]) => total + itemBytes(key, value), 0);
    if (bytes > MAX_SENDER_STORAGE_BYTES) {
      throw storageError(
        "SENDER_RULES_TOO_LARGE",
        `Sender rules need ${bytes} bytes; keep them below ${MAX_SENDER_STORAGE_BYTES} bytes.`,
      );
    }
    return { bytes, entries, index };
  }

  function validIndex(value) {
    const index = safeObject(value);
    const fields = safeObject(index.fields);
    return index.version === FORMAT_VERSION
      && typeof index.token === "string"
      && /^[A-Za-z0-9_-]{8,32}$/.test(index.token)
      && LIST_FIELDS.every((field) => (
        Array.isArray(fields[field])
        && fields[field].every((key, chunkIndex) => (
          key === chunkKey(index.token, field, chunkIndex)
        ))
      ));
  }

  function readStoredOptions(values) {
    const stored = safeObject(values);
    const base = { ...safeObject(stored[BASE_KEY]) };
    if (!Object.prototype.hasOwnProperty.call(stored, INDEX_KEY)) return base;

    const index = stored[INDEX_KEY];
    if (!validIndex(index)) {
      throw storageError("INVALID_SENDER_RULES_INDEX", "Stored sender-rule metadata is invalid.");
    }
    const settings = stored[BASE_KEY];
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      throw storageError("INCOMPLETE_SENDER_RULES", "Stored sender settings are incomplete.");
    }
    for (const field of LIST_FIELDS) {
      const rules = [];
      for (const key of index.fields[field]) {
        const chunk = stored[key];
        // An empty list has no index entries. Empty chunks belong only to
        // superseded generations and can arrive before the index during sync.
        if (!Array.isArray(chunk) || !chunk.length || !chunk.every((rule) => typeof rule === "string")) {
          throw storageError("INCOMPLETE_SENDER_RULES", "Stored sender rules are incomplete.");
        }
        rules.push(...chunk);
      }
      base[field] = rules;
    }
    return base;
  }

  function relevantStorageKeys(values) {
    return Object.keys(safeObject(values)).filter((key) => (
      key === BASE_KEY || key === INDEX_KEY || key.startsWith(CHUNK_PREFIX)
    ));
  }

  function isRelevantChange(changes) {
    return relevantStorageKeys(changes).length > 0;
  }

  function runtimeError(runtime) {
    try {
      const value = runtime && runtime.lastError;
      if (!value) return null;
      return value instanceof Error ? value : new Error(value.message || String(value));
    } catch (_error) {
      return new Error("Chrome Sync reported an unknown error.");
    }
  }

  function load(storage, runtime, callback) {
    try {
      storage.get(null, (values) => {
        const error = runtimeError(runtime);
        if (error) {
          callback(error);
          return;
        }
        try {
          callback(null, readStoredOptions(values));
        } catch (readError) {
          callback(readError);
        }
      });
    } catch (error) {
      callback(error);
    }
  }

  function save(storage, runtime, options, callback, canReplace) {
    try {
      storage.get(null, (before) => {
        const readError = runtimeError(runtime);
        if (readError) {
          callback(readError);
          return;
        }
        let built;
        try {
          const current = readStoredOptions(before);
          if (canReplace && !canReplace(current)) {
            throw storageError("SENDER_RULES_CHANGED", "Sender settings changed before saving.");
          }
          built = buildEntries(options, STORAGE_GENERATION_TOKEN);
        } catch (error) {
          callback(error);
          return;
        }

        // Empty superseded chunks in the same storage.set operation.
        // This avoids a second quota-counted write and prevents a concurrent
        // cleanup from deleting chunks published by a later save.
        const entries = { ...built.entries };
        for (const key of relevantStorageKeys(before)) {
          if (key.startsWith(CHUNK_PREFIX) && !Object.prototype.hasOwnProperty.call(entries, key)) {
            entries[key] = [];
          }
        }
        try {
          storage.set(entries, () => {
            const writeError = runtimeError(runtime);
            if (writeError) {
              callback(writeError);
              return;
            }
            callback(null, { bytes: built.bytes, cleanupError: null });
          });
        } catch (writeError) {
          callback(writeError);
        }
      });
    } catch (readError) {
      callback(readError);
    }
  }

  function storageError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  return Object.freeze({
    BASE_KEY,
    CHUNK_PREFIX,
    FORMAT_VERSION,
    INDEX_KEY,
    LIST_FIELDS,
    MAX_ITEM_BYTES,
    MAX_SENDER_STORAGE_BYTES,
    RESERVED_OTHER_SYNC_BYTES,
    CHROME_SYNC_TOTAL_BYTES,
    STORAGE_GENERATION_TOKEN,
    buildEntries,
    isRelevantChange,
    itemBytes,
    load,
    readStoredOptions,
    relevantStorageKeys,
    save,
    utf8ByteLength,
  });
});
