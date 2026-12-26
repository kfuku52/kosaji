(function initKosajiInboxGuard(root, factory) {
  const defaults = typeof module === "object" && module.exports
    ? require("./guard-defaults.js")
    : root.KosajiGuardDefaults;
  const api = factory(defaults);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.Kosaji = api;
  root.KosajiInboxGuard = api;
})(typeof globalThis !== "undefined" ? globalThis : window, function buildKosajiInboxGuard(defaults) {
  "use strict";

  if (!defaults) throw new Error("Kosaji guard defaults are unavailable.");
  const { BOOLEAN_OPTION_KEYS, DEFAULT_OPTIONS, OPTION_KEYS, SETTINGS_VERSION, STORAGE_KEY } = defaults;

  const DELETE_COMMAND_LABEL_RE = /^(delete forever|move to trash|move to bin|mover a la papelera|d[ée]placer vers la corbeille|in den papierkorb verschieben|sposta nel cestino|naar de prullenbak verplaatsen|verplaatsen naar prullenbak|mover para a lixeira|переместить в корзину|delete|trash|bin|eliminar|supprimer|löschen|elimina(?:re)?|verwijderen|excluir|удалить|papierkorb)(?:\s+\([^)]*\))?$/i;
  const LOCALIZED_DELETE_LABEL_RE = /(削除|ゴミ箱|ごみ箱|删除|刪除|垃圾|휴지통|삭제)/i;
  const NOT_DELETE_LABEL_PATTERNS = [
    /(?:undo|restore|cancel|do not|don't|not)\s+(?:delete|trash|bin)/i,
    /(?:delete|trash|bin).*(?:undo|restore|cancel)/i,
    /(?:deleted|trashed|move\s+(?:from|out of)\s+(?:trash|bin)|remove\s+from\s+(?:trash|bin))/i,
    /(?:label|tag).*(?:delete|remove)|(?:delete|remove).*(?:label|tag)/i,
    /(?:削除|ゴミ箱|ごみ箱).*(?:元に戻す|取り消す|取消|キャンセル|しない|済み)/i,
    /(?:元に戻す|取り消す|取消|キャンセル|しない).*(?:削除|ゴミ箱|ごみ箱)/i,
    /(?:ラベル|タグ).*(?:削除)|(?:削除).*(?:ラベル|タグ)/i,
    /(?:标签|標籤|標簽).*(?:删除|刪除)|(?:删除|刪除).*(?:标签|標籤|標簽)/i,
    /(?:ゴミ箱|ごみ箱).*から/i,
    /(?:删除|刪除|垃圾).*(?:撤消|撤銷|取消|还原|還原|恢复|恢復)/i,
    /(?:撤消|撤銷|取消|还原|還原|恢复|恢復).*(?:删除|刪除|垃圾)/i,
    /(?:已|已經|已经).*(?:删除|刪除)/i,
    /垃圾(?:邮件|郵件|信件?)/i,
    /(?:移出|从|從).*(?:垃圾箱|垃圾)/i,
    /(?:垃圾箱|垃圾).*(?:移出|从|從)/i,
    /(?:삭제|휴지통).*(?:취소|복원|실행\s*취소)/i,
    /(?:취소|복원|실행\s*취소).*(?:삭제|휴지통)/i,
    /(?:라벨|태그).*(?:삭제)|(?:삭제).*(?:라벨|태그)/i,
    /삭제(?:됨|된)/i,
    /휴지통에서/i
  ];
  const ARCHIVE_COMMAND_LABEL_RE = /^(archive|archivar|archiver|archivieren|arquivar|archivia|archiveren|архивировать)(?:\s+\([^)]*\))?$/i;
  const LOCALIZED_ARCHIVE_LABEL_RE = /^(アーカイブ|归档|歸檔|封存|보관(?:처리)?)(?:\s+\([^)]*\))?$/i;
  const NOT_ARCHIVE_LABEL_PATTERNS = [
    /(?:unarchive|undo|restore|cancel|remove|move\s+(?:from|out of))[^\n]*(?:archive)/i,
    /(?:archive)[^\n]*(?:undo|restore|cancel|removed|moved\s+(?:from|out of))/i,
    /(?:アーカイブ).*(?:解除|元に戻す|取り消す|取消|キャンセル|しない|済み)/i,
    /(?:解除|元に戻す|取り消す|取消|キャンセル|しない).*(?:アーカイブ)/i,
    /(?:取消|撤消|撤銷|移出).*(?:归档|歸檔|封存)/i,
    /(?:归档|歸檔|封存).*(?:取消|撤消|撤銷|移出)/i,
    /(?:보관).*(?:취소|해제|복원|됨|된)/i,
    /(?:취소|해제|복원).*(?:보관)/i
  ];
  const UNREAD_RE = /(^|\b)unread(\b|$)|未読|未讀|未读|읽지\s*않음/i;
  const NOT_UNREAD_RE = /(mark as unread|未読にする|未読として|標記為未讀|標示為未讀|标记为未读|标为未读|읽지\s*않음으로\s*표시)/i;
  const STARRED_RE = /(starred|markiert|mit stern|destacad[oa]|con estrella|suivi|avec une [ée]toile|speciale|contrassegnat[oa]|met ster|com estrela|помечен|отмечен|со звезд|スター付き|已加星标|已加星號|별표)/i;
  const NOT_STARRED_RE = /(not starred|unstarred|add star|star this|nicht markiert|stern (?:hinzufügen|setzen)|als markiert kennzeichnen|no destacad[oa]|destacar|a[nñ]adir estrella|non suivi|activer le suivi|ajouter une [ée]toile|non speciale|aggiungi stella|contrassegna come speciale|geen ster|ster toevoegen|sem estrela|adicionar estrela|без звезд|добавить звезд|пометить звезд|スターなし|スターを付ける|スターを追加|星标なし|添加星标|加注星标|加上星號|添加星號|별표 없음|별표\s*(?:추가|표시))/i;
  const IMPORTANT_RE = /(important|wichtig|importante|belangrijk|важн|重要|重要メール|중요)/i;
  const NOT_IMPORTANT_RE = /(not important|mark as important|nicht wichtig|als wichtig markieren|marcar como importante|non important|marquer comme important|contrassegna come importante|niet belangrijk|markeren als belangrijk|n[aã]o importante|неважн|пометить как важн|重要ではない|重要マークなし|重要マークを付ける|重要にする|重要としてマーク|标记为重要|標記為重要|标为重要|標示為重要|중요하지 않음|중요로 표시|중요하게 표시)/i;
  const ATTACHMENT_RE = /(attachment|attached|has attachments|添付|附件|附加|anhang|adjunto|pi[eè]ce jointe|allegat[oa]|bijlage|anexo|вложени|прикреплен|첨부)/i;
  const NOT_ATTACHMENT_RE = /(no attachment|no attachments|without attachment|add attachment|kein anhang|anhang hinzufügen|sin adjuntos?|sin archivos adjuntos|a[nñ]adir adjunto|sans pi[eè]ce jointe|aucune pi[eè]ce jointe|ajouter une pi[eè]ce jointe|nessun allegato|aggiungi allegato|geen bijlage|bijlage toevoegen|sem anexo|adicionar anexo|нет вложени|добавить вложени|прикрепить файл|添付なし|添付無し|添付ファイルなし|添付ファイル無し|添付されていません|ファイルを添付|附件なし|附件無し|没有附件|沒有附件|无附件|無附件|添加附件|新增附件|첨부(?:파일)?\s*(?:없음|없습니다|추가)|파일\s*첨부)/i;
  const EMAIL_GLOBAL_RE = /[^\s<>()\[\],;:"\\]+@[^\s<>()\[\],;:"\\@]+\.[^\s<>()\[\],;:"\\@.]+/gu;
  const DOMAIN_RULE_RE = /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}])?)+$/iu;
  const RULE_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
  const INTERACTIVE_CONTROL_SELECTOR = [
    "button",
    "a[href]",
    "input[type=\"button\"]",
    "input[type=\"submit\"]",
    "[role=\"button\"]",
    "[role=\"menuitem\"]",
    "li[data-tooltip]",
    "li[aria-label]",
    "li[title]"
  ].join(",");
  const STRUCTURAL_MESSAGE_ROW_SELECTORS = [
    "tr[role=\"row\"][data-legacy-thread-id]",
    "tr[role=\"row\"][data-legacy-message-id]",
    "div[role=\"row\"][data-legacy-thread-id]",
    "div[role=\"row\"][data-legacy-message-id]",
    "tr.zA"
  ];
  const GENERIC_MESSAGE_ROW_SELECTORS = [
    "tr[role=\"row\"]",
    "div[role=\"row\"]"
  ];
  const FALLBACK_MESSAGE_ROW_SELECTORS = [
    "[data-legacy-thread-id]",
    "[data-legacy-message-id]"
  ];
  const STRUCTURAL_MESSAGE_ROW_SELECTOR = STRUCTURAL_MESSAGE_ROW_SELECTORS.join(",");
  const GENERIC_MESSAGE_ROW_SELECTOR = GENERIC_MESSAGE_ROW_SELECTORS.join(",");
  const FALLBACK_MESSAGE_ROW_SELECTOR = FALLBACK_MESSAGE_ROW_SELECTORS.join(",");
  const MESSAGE_ROW_SELECTOR = STRUCTURAL_MESSAGE_ROW_SELECTORS.concat(GENERIC_MESSAGE_ROW_SELECTORS, FALLBACK_MESSAGE_ROW_SELECTORS).join(",");
  const STATUS_LABEL_SELECTOR = "[aria-label],[aria-labelledby],[data-tooltip],[title]";
  const SENDER_ATTRIBUTES = [
    "email",
    "data-email",
    "data-hovercard-id",
    "data-sender-email"
  ];
  const SENDER_SELECTOR = SENDER_ATTRIBUTES.map((attribute) => `[${attribute}]`).join(",");
  const SUBJECT_ATTRIBUTES = [
    "data-subject",
    "data-thread-subject",
    "data-message-subject"
  ];
  const SUBJECT_ATTRIBUTE_SELECTOR = SUBJECT_ATTRIBUTES.map((attribute) => `[${attribute}]`).join(",");
  const SUBJECT_TEXT_SELECTORS = [
    ".bog",
    ".bqe",
    ".y6"
  ];
  const ROW_ID_ATTRIBUTES = [
    "data-legacy-thread-id",
    "data-legacy-message-id",
    "data-thread-id",
    "data-message-id",
    "data-id"
  ];
  const TEXT_NODE_TYPE = 3;
  const MAX_QUERY_ALL_RESULTS = 1000;
  const MAX_ARIA_LABEL_REFERENCES = 20;
  const MAX_ARIA_LABEL_ID_LENGTH = 512;
  const MAX_LABEL_ANCESTORS = 100;
  const MAX_CLASS_TOKENS = 1000;
  const MAX_ROW_ID_LENGTH = 512;
  const MAX_WHITESPACE_TOKEN_TEXT_LENGTH = 100000;
  const MAX_TEXT_NORMALIZE_INPUT_LENGTH = 100000;
  const MAX_EMAIL_SCAN_INPUT_LENGTH = 4096;
  const MAX_TEXT_FALLBACK_CHILDREN = 500;
  const MAX_TEXT_FALLBACK_DEPTH = 20;
  const MAX_TEXT_FALLBACK_TEXT_LENGTH = 100000;
  const MAX_ROW_CHANGE_NODES = 1000;
  const MAX_PENDING_ALLOWED_ROW_REMOVALS = 50;
  const ALLOWED_ROW_REMOVAL_TTL_MS = 5000;
  const SELF_ACTION_REPLENISHMENT_WINDOW_MS = 1000;
  const MAX_SENDER_RULE_ITEMS = 1000;
  const MAX_SENDER_RULE_TEXT_LENGTH = 100000;
  const MAX_SENDER_RULE_SCAN_INPUT_LENGTH = 4096;
  const MAX_SENDER_RULE_ITEM_LENGTH = 1000;
  const ROW_SIGNATURE_TEXT_LIMIT = 240;
  const ROW_SIGNATURE_HEAD_LENGTH = 160;
  const ROW_SIGNATURE_TAIL_LENGTH = 80;

  function mergeOptions(options) {
    const merged = Object.assign({}, DEFAULT_OPTIONS);

    if (options && (typeof options === "object" || typeof options === "function")) {
      for (const key of OPTION_KEYS) {
        const value = readProperty(options, key);

        if (value !== undefined) {
          merged[key] = value;
        }
      }
    }

    for (const key of BOOLEAN_OPTION_KEYS) {
      merged[key] = normalizeBoolean(merged[key], DEFAULT_OPTIONS[key]);
    }

    merged.trustedSenders = normalizeRuleList(merged.trustedSenders);
    merged.protectedSenders = normalizeRuleList(merged.protectedSenders);
    merged.settingsVersion = Math.floor(clampNumber(merged.settingsVersion, 1, 100000, SETTINGS_VERSION));
    merged.secondClickWindowMs = clampNumber(merged.secondClickWindowMs, 500, 15000, DEFAULT_OPTIONS.secondClickWindowMs);
    merged.rapidDeleteThreshold = clampNumber(merged.rapidDeleteThreshold, 1, 50, DEFAULT_OPTIONS.rapidDeleteThreshold);
    merged.rapidDeleteWindowMs = clampNumber(merged.rapidDeleteWindowMs, 1000, 120000, DEFAULT_OPTIONS.rapidDeleteWindowMs);
    merged.recentInsertionBlockMs = clampNumber(merged.recentInsertionBlockMs, 0, 10000, DEFAULT_OPTIONS.recentInsertionBlockMs);
    merged.recentRemovalBlockMs = clampNumber(merged.recentRemovalBlockMs, 0, 10000, DEFAULT_OPTIONS.recentRemovalBlockMs);
    merged.pointerIntentTtlMs = clampNumber(merged.pointerIntentTtlMs, 250, 10000, DEFAULT_OPTIONS.pointerIntentTtlMs);
    merged.pointerCoordinateTolerancePx = clampNumber(merged.pointerCoordinateTolerancePx, 0, 50, DEFAULT_OPTIONS.pointerCoordinateTolerancePx);
    merged.duplicatePressWindowMs = clampNumber(merged.duplicatePressWindowMs, 0, 2000, DEFAULT_OPTIONS.duplicatePressWindowMs);
    merged.suppressFollowupMs = clampNumber(merged.suppressFollowupMs, 0, 5000, DEFAULT_OPTIONS.suppressFollowupMs);

    return merged;
  }

  function migrateStoredOptions(options) {
    if (!options || (typeof options !== "object" && typeof options !== "function")) {
      return options;
    }

    const storedVersion = clampNumber(readProperty(options, "settingsVersion"), 0, 100000, 0);
    if (storedVersion >= SETTINGS_VERSION) {
      return options;
    }

    const migrated = {};
    for (const key of OPTION_KEYS) {
      const value = readProperty(options, key);
      if (value !== undefined) {
        migrated[key] = value;
      }
    }

    const previousCooldown = clampNumber(
      readProperty(options, "recentInsertionBlockMs"),
      0,
      10000,
      DEFAULT_OPTIONS.recentInsertionBlockMs
    );

    if (storedVersion === 4) {
      migrated.recentInsertionBlockMs = previousCooldown;
      migrated.recentRemovalBlockMs = clampNumber(
        readProperty(options, "recentRemovalBlockMs"),
        0,
        10000,
        DEFAULT_OPTIONS.recentRemovalBlockMs
      );
    } else if (storedVersion === 3) {
      const previousRemovalCooldown = clampNumber(
        readProperty(options, "recentRemovalBlockMs"),
        0,
        10000,
        DEFAULT_OPTIONS.recentRemovalBlockMs
      );
      migrated.recentInsertionBlockMs = previousCooldown;
      migrated.recentRemovalBlockMs =
        previousCooldown === DEFAULT_OPTIONS.recentInsertionBlockMs &&
        previousRemovalCooldown === DEFAULT_OPTIONS.recentInsertionBlockMs
          ? DEFAULT_OPTIONS.recentRemovalBlockMs
          : previousRemovalCooldown;
    } else if (storedVersion === 2) {
      migrated.recentInsertionBlockMs = previousCooldown || DEFAULT_OPTIONS.recentInsertionBlockMs;
      migrated.recentRemovalBlockMs = previousCooldown;
    } else {
      migrated.recentInsertionBlockMs = previousCooldown === 900
        ? DEFAULT_OPTIONS.recentInsertionBlockMs
        : previousCooldown;
      migrated.recentRemovalBlockMs = DEFAULT_OPTIONS.recentRemovalBlockMs;
    }

    migrated.settingsVersion = SETTINGS_VERSION;
    return migrated;
  }

  function clampNumber(value, min, max, fallback) {
    let number;

    try {
      number = Number(value);
    } catch (_error) {
      return fallback;
    }

    if (!Number.isFinite(number)) {
      return fallback;
    }

    return Math.min(max, Math.max(min, number));
  }

  function normalizeBoolean(value, fallback) {
    if (typeof value === "boolean") {
      return value;
    }

    if (typeof value === "number") {
      if (value === 1) {
        return true;
      }

      if (value === 0) {
        return false;
      }
    }

    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();

      if (["true", "1", "yes", "on"].includes(normalized)) {
        return true;
      }

      if (["false", "0", "no", "off"].includes(normalized)) {
        return false;
      }
    }

    return fallback;
  }

  function safeClosest(node, selector) {
    const closest = readProperty(node, "closest");

    if (typeof closest !== "function") {
      return null;
    }

    try {
      return closest.call(node, selector);
    } catch (_error) {
      return null;
    }
  }

  function safeMatches(node, selector) {
    const matches = readProperty(node, "matches");

    if (typeof matches !== "function") {
      return false;
    }

    try {
      return matches.call(node, selector);
    } catch (_error) {
      return false;
    }
  }

  function safeQuery(node, selector) {
    const querySelector = readProperty(node, "querySelector");

    if (typeof querySelector !== "function") {
      return null;
    }

    try {
      return querySelector.call(node, selector);
    } catch (_error) {
      return null;
    }
  }

  function safeQueryAll(node, selector) {
    const querySelectorAll = readProperty(node, "querySelectorAll");

    if (typeof querySelectorAll !== "function") {
      return [];
    }

    try {
      return readCollectionNodes(querySelectorAll.call(node, selector), MAX_QUERY_ALL_RESULTS).nodes;
    } catch (_error) {
      return [];
    }
  }

  function readProperty(node, name) {
    if (!node) {
      return undefined;
    }

    try {
      return node[name];
    } catch (_error) {
      return undefined;
    }
  }

  function readAttribute(node, name) {
    const getAttribute = readProperty(node, "getAttribute");

    if (typeof getAttribute !== "function") {
      return "";
    }

    try {
      return toSafeString(getAttribute.call(node, name));
    } catch (_error) {
      return "";
    }
  }

  function hasAttribute(node, name) {
    const hasAttributeFn = readProperty(node, "hasAttribute");

    if (typeof hasAttributeFn === "function") {
      try {
        return Boolean(hasAttributeFn.call(node, name));
      } catch (_error) {
        // Fall through to getAttribute-based detection below.
      }
    }

    const getAttribute = readProperty(node, "getAttribute");

    if (typeof getAttribute !== "function") {
      return false;
    }

    try {
      const value = getAttribute.call(node, name);
      return value !== null && value !== undefined;
    } catch (_error) {
      return false;
    }
  }

  function getReferenceRoot(node) {
    if (!node) {
      return null;
    }

    const getRootNode = readProperty(node, "getRootNode");

    if (typeof getRootNode === "function") {
      try {
        const root = getRootNode.call(node);

        if (root) {
          return root;
        }
      } catch (_error) {
        return null;
      }
    }

    return readProperty(node, "ownerDocument") || null;
  }

  function safeGetElementById(node, id) {
    const normalizedId = normalizeElementReferenceId(id);
    const roots = [getReferenceRoot(node), readProperty(node, "ownerDocument")].filter(Boolean);

    if (!normalizedId) {
      return null;
    }

    for (const root of roots) {
      const getElementById = readProperty(root, "getElementById");

      if (typeof getElementById !== "function") {
        continue;
      }

      try {
        const reference = getElementById.call(root, normalizedId);

        if (reference) {
          return reference;
        }
      } catch (_error) {
        continue;
      }
    }

    return null;
  }

  function normalizeElementReferenceId(value) {
    return normalizeBoundedIdentifier(value, MAX_ARIA_LABEL_ID_LENGTH);
  }

  function normalizeText(value) {
    return toBoundedTextInput(value, MAX_TEXT_NORMALIZE_INPUT_LENGTH)
      .replace(/\s+/g, " ")
      .trim();
  }

  function toBoundedTextInput(value, maxLength) {
    const text = typeof value === "string" ? value : toSafeString(value);
    const limit = Math.max(0, Number(maxLength) || 0);

    if (!limit) {
      return "";
    }

    if (text.length <= limit) {
      return text;
    }

    const headLength = Math.ceil(limit * 0.7);
    const tailLength = Math.max(0, limit - headLength - 1);
    const tail = tailLength ? text.slice(-tailLength) : "";

    return `${text.slice(0, headLength)} ${tail}`;
  }

  function toSafeString(value) {
    try {
      return String(value || "");
    } catch (_error) {
      return "";
    }
  }

  function getErrorMessage(error) {
    try {
      if (error && error.message) {
        return error.message;
      }
    } catch (_innerError) {
      // Fall back to safe stringification below.
    }

    return toSafeString(error);
  }

  function getNodeText(node) {
    if (!node) {
      return "";
    }

    let text = "";

    try {
      text = node.innerText || "";
    } catch (_error) {
      text = "";
    }

    if (!text) {
      text = getVisibleTextFallback(node);
    }

    return normalizeText(text);
  }

  function readTextContent(node) {
    try {
      return node.textContent || "";
    } catch (_error) {
      return "";
    }
  }

  function readNodeCollection(node, name) {
    try {
      const collection = node[name];
      const indexed = readIndexedCollectionByLength(collection, MAX_TEXT_FALLBACK_CHILDREN);

      if (!indexed.available) {
        return { available: false, failed: false, nodes: [] };
      }

      return { available: true, failed: indexed.failed, nodes: indexed.nodes };
    } catch (_error) {
      return { available: true, failed: true, nodes: [] };
    }
  }

  function readCollectionNodes(collection, maxItems) {
    const indexed = readIndexedCollectionByLength(collection, maxItems);

    if (indexed.available && !indexed.failed) {
      return indexed;
    }

    const iterableNodes = readIterableCollection(collection, maxItems);

    if (iterableNodes.length || !indexed.available) {
      return {
        available: Boolean(collection),
        failed: false,
        nodes: iterableNodes
      };
    }

    return {
      available: true,
      failed: true,
      nodes: indexed.nodes
    };
  }

  function readIndexedCollectionByLength(collection, maxItems) {
    if (!collection) {
      return { available: false, failed: false, nodes: [] };
    }

    let length = 0;

    try {
      length = Number(collection.length);
    } catch (_error) {
      return { available: true, failed: true, nodes: [] };
    }

    if (!Number.isFinite(length)) {
      return { available: true, failed: true, nodes: [] };
    }

    const indexed = readIndexedCollection(collection, length, maxItems);
    return { available: true, failed: indexed.failed, nodes: indexed.nodes };
  }

  function readIndexedCollection(collection, length, maxItems) {
    const nodes = [];
    const limit = Math.min(Math.max(0, length), toCollectionLimit(maxItems, MAX_TEXT_FALLBACK_CHILDREN));

    for (let index = 0; index < limit; index += 1) {
      try {
        const node = collection[index];

        if (node) {
          nodes.push(node);
        }
      } catch (_error) {
        return { failed: true, nodes };
      }
    }

    return { failed: false, nodes };
  }

  function readIterableCollection(collection, maxItems) {
    const nodes = [];
    const limit = toCollectionLimit(maxItems, 0);
    let iterator;

    try {
      const iteratorMethod = collection && collection[Symbol.iterator];

      if (typeof iteratorMethod !== "function") {
        return nodes;
      }

      iterator = iteratorMethod.call(collection);
    } catch (_error) {
      return nodes;
    }

    for (let reads = 0; reads < limit; reads += 1) {
      let step;

      try {
        step = iterator.next();
      } catch (_error) {
        break;
      }

      try {
        if (!step || step.done) {
          break;
        }

        if (step.value) {
          nodes.push(step.value);
        }
      } catch (_error) {
        break;
      }
    }

    return nodes;
  }

  function toCollectionLimit(value, fallback) {
    const number = Number(value);

    if (Number.isFinite(number)) {
      return Math.max(0, Math.floor(number));
    }

    return Math.max(0, Math.floor(Number(fallback) || 0));
  }

  function getChildNodes(node) {
    const childNodes = readNodeCollection(node, "childNodes");

    if (childNodes.available && !childNodes.failed) {
      return { reliable: true, nodes: childNodes.nodes };
    }

    const children = readNodeCollection(node, "children");

    if (children.available && !children.failed) {
      return { reliable: !childNodes.failed, nodes: children.nodes };
    }

    if (childNodes.failed || children.failed) {
      return { reliable: false, nodes: [] };
    }

    return { reliable: true, nodes: [] };
  }

  function readBoundedFallbackTextContent(node, state) {
    const text = toSafeString(readTextContent(node));

    if (!text) {
      return "";
    }

    if (text.length > state.remaining) {
      const visible = text.slice(0, Math.max(0, state.remaining));
      state.remaining = 0;
      state.truncated = true;
      return visible;
    }

    state.remaining -= text.length;
    return text;
  }

  function collectVisibleTextFallback(node, boundary, depth, state) {
    if (!node || depth > MAX_TEXT_FALLBACK_DEPTH || state.remaining <= 0) {
      return "";
    }

    if (node !== boundary && isHiddenFromLabels(node, boundary)) {
      return "";
    }

    if (readProperty(node, "nodeType") === TEXT_NODE_TYPE) {
      return readBoundedFallbackTextContent(node, state);
    }

    const children = getChildNodes(node);

    if (!children.nodes.length) {
      if (!children.reliable) {
        return "";
      }

      return readBoundedFallbackTextContent(node, state);
    }

    const parts = [];

    for (let index = 0; index < children.nodes.length; index += 1) {
      const text = collectVisibleTextFallback(children.nodes[index], boundary, depth + 1, state);

      if (text) {
        parts.push(text);
      }

      if (state.truncated) {
        break;
      }

      if (state.remaining <= 0 && index < children.nodes.length - 1) {
        state.truncated = true;
        break;
      }
    }

    return parts.join(" ");
  }

  function getVisibleTextFallback(node) {
    const state = {
      remaining: MAX_TEXT_FALLBACK_TEXT_LENGTH,
      truncated: false
    };
    const text = collectVisibleTextFallback(node, node, 0, state);

    return state.truncated ? "" : text;
  }

  function getFilteredText(node) {
    return normalizeText(getVisibleTextFallback(node));
  }

  function getLabelText(node) {
    return getFilteredText(node);
  }

  function getReferencedLabels(node) {
    const ids = splitWhitespaceTokens(readAttribute(node, "aria-labelledby"), MAX_ARIA_LABEL_REFERENCES);
    const parts = [];

    for (const id of ids) {
      const reference = safeGetElementById(node, id);

      if (reference && reference !== node && !isHiddenFromLabels(reference)) {
        parts.push(getLabelText(reference));
      }
    }

    const label = normalizeText(parts.join(" "));
    return label ? [label] : [];
  }

  function getLabels(node) {
    const labels = [
      readAttribute(node, "aria-label"),
      readAttribute(node, "data-tooltip"),
      readAttribute(node, "title"),
      ...getReferencedLabels(node),
      getLabelText(node)
    ];

    return labels.map(normalizeText).filter(Boolean);
  }

  function getAttributeLabels(node, includeReferences = true) {
    const labels = [
      readAttribute(node, "aria-label"),
      readAttribute(node, "data-tooltip"),
      readAttribute(node, "title")
    ];

    if (includeReferences) {
      labels.push(...getReferencedLabels(node));
    }

    return labels.map(normalizeText).filter(Boolean);
  }

  function getClassTokens(node) {
    return splitWhitespaceTokens(readAttribute(node, "class"), MAX_CLASS_TOKENS);
  }

  function splitWhitespaceTokens(value, maxItems) {
    const text = toSafeString(value)
      .slice(0, MAX_WHITESPACE_TOKEN_TEXT_LENGTH)
      .replace(/\s+/g, " ")
      .trim();
    const tokens = [];
    const limit = Math.max(0, Number(maxItems) || Infinity);
    let start = -1;

    for (let index = 0; index <= text.length && tokens.length < limit; index += 1) {
      const char = text[index];
      const atEnd = index === text.length;

      if (start === -1 && !atEnd && char !== " ") {
        start = index;
      }

      if (start !== -1 && (atEnd || char === " ")) {
        tokens.push(text.slice(start, index));
        start = -1;
      }
    }

    return tokens;
  }

  function hasClass(node, className) {
    return getClassTokens(node).includes(className);
  }

  function getParentNode(node) {
    return readProperty(node, "parentElement") || readProperty(node, "parentNode") || readProperty(node, "parent") || null;
  }

  function isHiddenFromLabels(node, boundary) {
    let current = node;
    let ancestors = 0;

    while (current && ancestors < MAX_LABEL_ANCESTORS) {
      if (normalizeText(readAttribute(current, "aria-hidden")).toLowerCase() === "true" || hasAttribute(current, "hidden")) {
        return true;
      }

      if (current === boundary) {
        break;
      }

      const parent = getParentNode(current);

      if (parent === current) {
        return true;
      }

      current = parent;
      ancestors += 1;
    }

    return Boolean(current && ancestors >= MAX_LABEL_ANCESTORS);
  }

  function reachesBoundary(node, boundary) {
    if (!boundary) {
      return true;
    }

    let current = node;
    let ancestors = 0;

    while (current && ancestors < MAX_LABEL_ANCESTORS) {
      if (current === boundary) {
        return true;
      }

      const parent = getParentNode(current);

      if (parent === current) {
        return false;
      }

      if (!parent) {
        return ancestors === 0;
      }

      current = parent;
      ancestors += 1;
    }

    return false;
  }

  function isVisibleBoundedCandidate(node, boundary) {
    return reachesBoundary(node, boundary) && !isHiddenFromLabels(node, boundary);
  }

  function getDescendantControlLabels(control) {
    const labels = [];

    for (const node of safeQueryAll(control, STATUS_LABEL_SELECTOR)) {
      if (safeClosest(node, INTERACTIVE_CONTROL_SELECTOR) === control && isVisibleBoundedCandidate(node, control)) {
        labels.push(...getAttributeLabels(node));
      }
    }

    return labels;
  }

  function getControlLabels(control, target) {
    const labels = [];
    let node = target;
    let ancestors = 0;

    while (node && node !== control && ancestors < MAX_LABEL_ANCESTORS) {
      if (!isHiddenFromLabels(node, control)) {
        labels.push(...getLabels(node));
      }

      const parent = getParentNode(node);

      if (parent === node) {
        return [];
      }

      node = parent;
      ancestors += 1;
    }

    if (node !== control) {
      return [];
    }

    if (!isHiddenFromLabels(control)) {
      labels.push(...getLabels(control));
    }

    labels.push(...getDescendantControlLabels(control));
    return Array.from(new Set(labels));
  }

  function isDeleteLabel(label) {
    const normalized = normalizeText(label);

    return Boolean(
      normalized &&
      !NOT_DELETE_LABEL_PATTERNS.some((pattern) => pattern.test(normalized)) &&
      (DELETE_COMMAND_LABEL_RE.test(normalized) || LOCALIZED_DELETE_LABEL_RE.test(normalized))
    );
  }

  function isNotDeleteLabel(label) {
    const normalized = normalizeText(label);
    return Boolean(normalized && NOT_DELETE_LABEL_PATTERNS.some((pattern) => pattern.test(normalized)));
  }

  function isArchiveLabel(label) {
    const normalized = normalizeText(label);

    return Boolean(
      normalized &&
      !NOT_ARCHIVE_LABEL_PATTERNS.some((pattern) => pattern.test(normalized)) &&
      (ARCHIVE_COMMAND_LABEL_RE.test(normalized) || LOCALIZED_ARCHIVE_LABEL_RE.test(normalized))
    );
  }

  function isNotArchiveLabel(label) {
    const normalized = normalizeText(label);
    return Boolean(normalized && NOT_ARCHIVE_LABEL_PATTERNS.some((pattern) => pattern.test(normalized)));
  }

  function getGuardedActionControl(target, requiredActionType) {
    const control = safeClosest(target, INTERACTIVE_CONTROL_SELECTOR);

    if (!control) {
      return null;
    }

    const labels = getControlLabels(control, target);
    const actionTypes = requiredActionType ? [requiredActionType] : ["delete", "archive"];

    for (const actionType of actionTypes) {
      const isNegativeLabel = actionType === "delete" ? isNotDeleteLabel : isNotArchiveLabel;
      const isPositiveLabel = actionType === "delete" ? isDeleteLabel : isArchiveLabel;

      if (labels.some(isNegativeLabel)) {
        continue;
      }

      const matchedLabel = labels.find(isPositiveLabel);

      if (matchedLabel) {
        return { actionType, control, labels, matchedLabel };
      }
    }

    return null;
  }

  function isDeleteControl(target) {
    return getGuardedActionControl(target, "delete");
  }

  function isArchiveControl(target) {
    return getGuardedActionControl(target, "archive");
  }

  function findMessageRow(target) {
    const row = safeClosest(target, STRUCTURAL_MESSAGE_ROW_SELECTOR);

    if (row) {
      return row;
    }

    const genericRow = safeClosest(target, GENERIC_MESSAGE_ROW_SELECTOR);

    if (genericRow) {
      return genericRow;
    }

    return safeClosest(target, FALLBACK_MESSAGE_ROW_SELECTOR);
  }

  function getRowId(row) {
    for (const attribute of ROW_ID_ATTRIBUTES) {
      const value = normalizeRowIdValue(readAttribute(row, attribute));

      if (value) {
        return { kind: attribute, value };
      }
    }

    for (const attribute of ROW_ID_ATTRIBUTES) {
      const value = getUniqueDescendantRowId(row, attribute);

      if (value) {
        return { kind: attribute, value };
      }
    }

    const id = normalizeRowIdValue(readProperty(row, "id"));

    if (id) {
      return { kind: "id", value: id };
    }

    return null;
  }

  function getUniqueDescendantRowId(row, attribute) {
    const values = [];

    for (const node of safeQueryAll(row, `[${attribute}]`)) {
      if (safeClosest(node, INTERACTIVE_CONTROL_SELECTOR)) {
        continue;
      }

      const value = normalizeRowIdValue(readAttribute(node, attribute));

      if (value && !values.includes(value)) {
        values.push(value);
      }

      if (values.length > 1) {
        return "";
      }
    }

    return values[0] || "";
  }

  function normalizeRowIdValue(value) {
    return normalizeBoundedIdentifier(value, MAX_ROW_ID_LENGTH);
  }

  function normalizeBoundedIdentifier(value, maxLength) {
    const text = typeof value === "string" ? value : toSafeString(value);

    if (text.length > maxLength) {
      return "";
    }

    return text.trim();
  }

  function getRowSignature(row, rowText) {
    if (!row) {
      return null;
    }

    const rowId = getRowId(row);

    if (rowId) {
      return `${rowId.kind}:${rowId.value}`;
    }

    const text = rowText === undefined ? getNodeText(row) : rowText;

    if (!text) {
      return null;
    }

    if (text.length <= ROW_SIGNATURE_TEXT_LIMIT) {
      return `text:${text}`;
    }

    return `text:${text.slice(0, ROW_SIGNATURE_HEAD_LENGTH)}|len:${text.length}|tail:${text.slice(-ROW_SIGNATURE_TAIL_LENGTH)}`;
  }

  function rectContainsPoint(rect, x, y, tolerancePx) {
    if (!rect || typeof rect.left !== "number") {
      return true;
    }

    return (
      x >= rect.left - tolerancePx &&
      x <= rect.right + tolerancePx &&
      y >= rect.top - tolerancePx &&
      y <= rect.bottom + tolerancePx
    );
  }

  function readRectSnapshot(rect) {
    if (!rect) {
      return {
        rect: null,
        failed: true
      };
    }

    try {
      const snapshot = {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom
      };

      return {
        rect: snapshot,
        failed:
          !Number.isFinite(snapshot.left) ||
          !Number.isFinite(snapshot.right) ||
          !Number.isFinite(snapshot.top) ||
          !Number.isFinite(snapshot.bottom)
      };
    } catch (_error) {
      return {
        rect: null,
        failed: true
      };
    }
  }

  function readRowRect(row) {
    const getBoundingClientRect = readProperty(row, "getBoundingClientRect");

    if (!row || typeof getBoundingClientRect !== "function") {
      return {
        rect: null,
        failed: Boolean(row)
      };
    }

    try {
      return readRectSnapshot(getBoundingClientRect.call(row));
    } catch (_error) {
      return {
        rect: null,
        failed: true
      };
    }
  }

  function collectSenderAttributeValues(row) {
    const nodes = [row].concat(safeQueryAll(row, SENDER_SELECTOR));
    const values = [];

    for (const node of nodes) {
      if (node !== row && !isVisibleBoundedCandidate(node, row)) {
        continue;
      }

      for (const attribute of SENDER_ATTRIBUTES) {
        const value = readAttribute(node, attribute);

        if (value) {
          values.push(value);
        }
      }
    }

    return Array.from(new Set(values));
  }

  function extractSender(row, rowText) {
    if (!row) {
      return "";
    }

    const values = collectSenderAttributeValues(row);

    for (const value of values) {
      const email = extractFirstEmail(value);

      if (email) {
        return email;
      }
    }

    return extractSingleEmail(rowText === undefined ? getNodeText(row) : rowText);
  }

  function extractFirstEmail(value) {
    const text = toBoundedTextInput(value, MAX_EMAIL_SCAN_INPUT_LENGTH);
    EMAIL_GLOBAL_RE.lastIndex = 0;
    let match;
    while ((match = EMAIL_GLOBAL_RE.exec(text))) {
      if (isValidEmailAddress(match[0])) {
        EMAIL_GLOBAL_RE.lastIndex = 0;
        return normalizeEmailAddress(match[0]);
      }
    }
    EMAIL_GLOBAL_RE.lastIndex = 0;
    return "";
  }

  function utf8ByteLength(value) {
    let bytes = 0;
    for (const character of toSafeString(value)) {
      const codePoint = character.codePointAt(0);
      if (codePoint <= 0x7f) bytes += 1;
      else if (codePoint <= 0x7ff) bytes += 2;
      else if (codePoint <= 0xffff) bytes += 3;
      else bytes += 4;
    }
    return bytes;
  }

  function normalizeEmailAddress(value) {
    const email = toSafeString(value).trim();
    const parts = email.split("@");
    if (parts.length !== 2) return email;
    const domain = typeof parts[1].normalize === "function"
      ? parts[1].normalize("NFC").toLowerCase()
      : parts[1].toLowerCase();
    return `${parts[0]}@${domain}`;
  }

  function isValidEmailAddress(value) {
    const email = toSafeString(value).trim();
    if (utf8ByteLength(email) > 254 || email.includes("..")) return false;
    const parts = email.split("@");
    if (parts.length !== 2) return false;
    const [localPart, domain] = parts;
    const labels = domain.split(".");
    if (
      !localPart ||
      utf8ByteLength(localPart) > 64 ||
      localPart.startsWith(".") ||
      localPart.endsWith(".") ||
      labels.length < 2 ||
      labels.some((label) => !label || utf8ByteLength(label) > 63)
    ) return false;
    const localPartIsValid = /^[^\p{C}\p{Z}<>\(\)\[\]:;@\\,"]+$/u.test(localPart) &&
      Array.from(localPart).every((character) => (
        character.codePointAt(0) > 0x7f || /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]/i.test(character)
      ));
    const labelsAreValid = labels.every((label) => (
      /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}])?$/u.test(label)
    ));
    return localPartIsValid && labelsAreValid && Array.from(labels[labels.length - 1]).length >= 2;
  }

  function cleanSubject(value) {
    return normalizeText(value).replace(/^(subject|件名|主題|主题|제목)\s*[:：]\s*/i, "");
  }

  function collectSubjectAttributeValues(row) {
    const nodes = [row].concat(safeQueryAll(row, SUBJECT_ATTRIBUTE_SELECTOR));
    const values = [];

    for (const node of nodes) {
      if (node !== row && !isVisibleBoundedCandidate(node, row)) {
        continue;
      }

      for (const attribute of SUBJECT_ATTRIBUTES) {
        const value = cleanSubject(readAttribute(node, attribute));

        if (value) {
          values.push(value);
        }
      }
    }

    return Array.from(new Set(values));
  }

  function collectSubjectTextValues(row) {
    const values = [];

    for (const selector of SUBJECT_TEXT_SELECTORS) {
      for (const node of safeQueryAll(row, selector)) {
        if (!isVisibleBoundedCandidate(node, row)) {
          continue;
        }

        const value = cleanSubject(getFilteredText(node));

        if (value) {
          values.push(value);
        }
      }
    }

    return Array.from(new Set(values));
  }

  function extractSubject(row) {
    if (!row) {
      return "";
    }

    return collectSubjectAttributeValues(row).concat(collectSubjectTextValues(row))[0] || "";
  }

  function getStatusLabels(row) {
    const labels = [];

    if (!isHiddenFromLabels(row)) {
      labels.push(...getAttributeLabels(row, false));
    }

    for (const node of safeQueryAll(row, STATUS_LABEL_SELECTOR)) {
      if (isVisibleBoundedCandidate(node, row)) {
        labels.push(...getAttributeLabels(node));
      }
    }

    return labels;
  }

  function hasPositiveStatus(row, positiveRe, negativeRe) {
    return getStatusLabels(row).some((label) => {
      if (!positiveRe.test(label)) {
        return false;
      }

      return !negativeRe || !negativeRe.test(label);
    });
  }

  function extractRowMetadata(row, rowText) {
    if (!row) {
      return {
        sender: "",
        subject: "",
        isUnread: false,
        isStarred: false,
        isImportant: false,
        hasAttachment: false
      };
    }

    const classUnread = hasClass(row, "zE") || hasClass(row, "unread");

    return {
      sender: extractSender(row, rowText),
      subject: extractSubject(row),
      isUnread: classUnread || hasPositiveStatus(row, UNREAD_RE, NOT_UNREAD_RE),
      isStarred: hasPositiveStatus(row, STARRED_RE, NOT_STARRED_RE),
      isImportant: hasPositiveStatus(row, IMPORTANT_RE, NOT_IMPORTANT_RE),
      hasAttachment: hasPositiveStatus(row, ATTACHMENT_RE, NOT_ATTACHMENT_RE)
    };
  }

  function buildActionContext(actionControl) {
    if (!actionControl) {
      return null;
    }

    const row = findMessageRow(actionControl.control);
    const deleteControl = actionControl.actionType === "delete" ? actionControl : null;

    if (!row) {
      return {
        actionType: actionControl.actionType,
        actionControl,
        deleteControl,
        row: null,
        rowSignature: null,
        rowText: "",
        metadata: extractRowMetadata(null)
      };
    }

    const rowText = getNodeText(row);

    return {
      actionType: actionControl.actionType,
      actionControl,
      deleteControl,
      row,
      rowSignature: getRowSignature(row, rowText),
      rowText: rowText.slice(0, 180),
      metadata: extractRowMetadata(row, rowText)
    };
  }

  function getActionContext(target) {
    return buildActionContext(getGuardedActionControl(target));
  }

  function getDeleteContext(target) {
    return buildActionContext(isDeleteControl(target));
  }

  function containsMessageRow(node) {
    if (!node) {
      return false;
    }

    if (safeMatches(node, MESSAGE_ROW_SELECTOR)) {
      return true;
    }

    return Boolean(safeQuery(node, MESSAGE_ROW_SELECTOR));
  }

  function cancelEvent(event) {
    callEventMethod(event, "preventDefault");

    if (!callEventMethod(event, "stopImmediatePropagation")) {
      callEventMethod(event, "stopPropagation");
    }
  }

  function callEventMethod(event, methodName) {
    if (!event) {
      return false;
    }

    let method = null;

    try {
      method = event[methodName];
    } catch (_error) {
      return false;
    }

    if (typeof method !== "function") {
      return false;
    }

    try {
      method.call(event);
      return true;
    } catch (_error) {
      return false;
    }
  }

  function createSnapshot(event, context, now) {
    const rowRect = readRowRect(context.row).rect;
    const clientX = readProperty(event, "clientX");
    const clientY = readProperty(event, "clientY");
    const hasPointerCoordinates = Number.isFinite(clientX) && Number.isFinite(clientY);

    return {
      at: now,
      actionType: context.actionType,
      eventType: readProperty(event, "type"),
      clientX: hasPointerCoordinates ? clientX : null,
      clientY: hasPointerCoordinates ? clientY : null,
      hasPointerCoordinates,
      row: context.row,
      rowSignature: context.rowSignature,
      rowText: context.rowText,
      rowRect,
      metadata: context.metadata
    };
  }

  function normalizeRuleList(value) {
    const rawRules = [];

    if (Array.isArray(value)) {
      for (const item of readArrayItems(value, MAX_SENDER_RULE_ITEMS)) {
        appendRuleText(rawRules, item, MAX_SENDER_RULE_ITEMS);
        if (rawRules.length >= MAX_SENDER_RULE_ITEMS) {
          break;
        }
      }
    } else if (typeof value === "string") {
      appendRuleText(rawRules, value, MAX_SENDER_RULE_ITEMS);
    }

    const rules = rawRules.map(normalizeRule).filter(Boolean);
    const seen = new Set();
    return rules.filter((rule) => {
      const comparisonKey = rule.toLocaleLowerCase();
      if (seen.has(comparisonKey)) return false;
      seen.add(comparisonKey);
      return true;
    });
  }

  function readArrayItems(value, maxItems) {
    const items = [];
    let length = 0;

    try {
      length = Number(value.length) || 0;
    } catch (_error) {
      return [];
    }

    const limit = Math.min(Math.max(0, length), maxItems);

    for (let index = 0; index < limit; index += 1) {
      try {
        items.push(value[index]);
      } catch (_error) {
        // Skip unreadable entries while keeping later sender rules usable.
      }
    }

    return items;
  }

  function appendRuleText(rawRules, value, maxItems) {
    const remaining = maxItems - rawRules.length;
    if (remaining <= 0) {
      return;
    }

    rawRules.push(...splitRuleText(value, remaining));
  }

  function splitRuleText(value, maxItems) {
    const text = toSafeString(value).slice(0, MAX_SENDER_RULE_TEXT_LENGTH);
    const limit = Math.max(0, Math.floor(Number(maxItems)) || 0);
    const rules = [];
    let start = 0;

    if (!limit) {
      return rules;
    }

    for (let index = 0; index < text.length && rules.length < limit; index += 1) {
      const char = text[index];
      if (char === "\n" || char === "," || char === ";") {
        const end = char === "\n" && index > start && text[index - 1] === "\r" ? index - 1 : index;
        rules.push(sliceRuleText(text, start, end));
        start = index + 1;
      }
    }

    if (rules.length < limit) {
      rules.push(sliceRuleText(text, start, text.length));
    }

    return rules;
  }

  function sliceRuleText(text, start, end) {
    return normalizeRuleInputText(text.slice(start, end));
  }

  function normalizeRule(value) {
    const raw = normalizeRuleInputText(value);

    if (RULE_SCHEME_RE.test(raw) && !/^mailto:/i.test(raw)) {
      return "";
    }

    const isMailtoRule = /^mailto:/i.test(raw);
    const mailRule = raw.replace(/^mailto:/i, "");
    const addressRule = isMailtoRule ? mailRule.split(/[?#]/, 1)[0] : mailRule;
    const extractedEmail = extractSingleEmail(addressRule);
    const normalized = extractedEmail || (
      addressRule.includes("@")
        ? normalizeEmailAddress(addressRule)
        : (typeof addressRule.normalize === "function" ? addressRule.normalize("NFC") : addressRule).toLowerCase()
    );

    if (
      !normalized ||
      normalized === "*" ||
      normalized === "@" ||
      normalized === "*." ||
      normalized.startsWith(".") ||
      normalized.endsWith(".") ||
      normalized.includes("..") ||
      !isValidRuleSyntax(normalized)
    ) {
      return "";
    }

    return normalized;
  }

  function normalizeRuleInputText(value) {
    return toBoundedTextInput(value, MAX_SENDER_RULE_SCAN_INPUT_LENGTH)
      .trim()
      .slice(0, MAX_SENDER_RULE_ITEM_LENGTH)
      .trim();
  }

  function extractSingleEmail(value) {
    const text = toBoundedTextInput(value, MAX_EMAIL_SCAN_INPUT_LENGTH);
    let firstMatch = "";
    let matchCount = 0;

    EMAIL_GLOBAL_RE.lastIndex = 0;

    while (matchCount < 2) {
      const match = EMAIL_GLOBAL_RE.exec(text);

      if (!match) {
        break;
      }

      if (!isValidEmailAddress(match[0])) {
        continue;
      }

      matchCount += 1;

      if (matchCount === 1) {
        firstMatch = normalizeEmailAddress(match[0]);
      }
    }

    EMAIL_GLOBAL_RE.lastIndex = 0;

    return matchCount === 1 ? firstMatch : "";
  }

  function isValidRuleSyntax(rule) {
    if (rule.startsWith("*.")) {
      return DOMAIN_RULE_RE.test(rule.slice(2));
    }

    if (rule.startsWith("*")) {
      return false;
    }

    if (rule.startsWith("@")) {
      return DOMAIN_RULE_RE.test(rule.slice(1));
    }

    if (rule.includes("@")) {
      return isValidEmailAddress(rule);
    }

    return DOMAIN_RULE_RE.test(rule);
  }

  function getSenderDomain(sender) {
    const normalizedSender = toSafeString(sender);
    const at = normalizedSender.lastIndexOf("@");
    return at === -1 ? "" : normalizedSender.slice(at + 1).toLowerCase();
  }

  function senderMatchesRule(sender, rule) {
    const normalizedSender = normalizeRule(sender);
    const normalizedRule = normalizeRule(rule);

    if (!normalizedSender || !normalizedRule) {
      return false;
    }

    return normalizedSenderMatchesRule(normalizedSender, normalizedRule);
  }

  function normalizedSenderMatchesRule(normalizedSender, normalizedRule) {
    if (!normalizedRule) {
      return false;
    }

    const domain = getSenderDomain(normalizedSender);

    if (normalizedRule.startsWith("@")) {
      return normalizedSender.endsWith(normalizedRule);
    }

    if (normalizedRule.startsWith("*")) {
      return normalizedSender.endsWith(normalizedRule.slice(1));
    }

    if (normalizedRule.includes("@")) {
      return addressKey(normalizedSender) === addressKey(normalizedRule);
    }

    return domain === normalizedRule || domain.endsWith(`.${normalizedRule}`);
  }

  function classifySender(sender, options) {
    return classifySenderWithRules(sender, options);
  }

  function addressKey(address) {
    return (typeof address.normalize === "function" ? address.normalize("NFC") : address).toLowerCase();
  }

  function prepareSenderRules(options) {
    if (!options.senderRulesEnabled) return null;
    const addresses = new Map();
    const patterns = [];
    // Protected rules precede trusted ones. A pattern before an exact hit
    // must still win, including when both rules are in the same list.
    for (const isProtected of [true, false]) {
      for (const rule of isProtected ? options.protectedSenders : options.trustedSenders) {
        const normalized = normalizeRule(rule);
        const match = { isProtected, isTrusted: !isProtected, matchedRule: rule };
        if (normalized.includes("@") && !normalized.startsWith("@") && !normalized.startsWith("*")) {
          const key = addressKey(normalized);
          if (!addresses.has(key)) addresses.set(key, { match, preceding: patterns.length });
        } else {
          patterns.push({ normalized, match });
        }
      }
    }
    return { addresses, patterns };
  }

  function matchPreparedSender(sender, { addresses, patterns }) {
    const normalized = normalizeRule(sender);
    if (!normalized) return null;
    const exact = addresses.get(addressKey(normalized));
    const limit = exact ? exact.preceding : patterns.length;
    for (let index = 0; index < limit; index++) {
      const pattern = patterns[index];
      if (normalizedSenderMatchesRule(normalized, pattern.normalized)) return pattern.match;
    }
    return exact?.match;
  }

  function classifySenderWithRules(sender, options, preparedRules) {
    if (!options.senderRulesEnabled || !sender) {
      return {
        isTrusted: false,
        isProtected: false,
        matchedRule: ""
      };
    }

    if (preparedRules && typeof sender === "string") {
      const match = matchPreparedSender(sender, preparedRules);
      // Callbacks may modify their result. Keep the controller's index private.
      return match ? { ...match } : { isTrusted: false, isProtected: false, matchedRule: "" };
    }

    let normalizedSender;
    const matchesRule = (rule) => {
      if (typeof sender !== "string") {
        return senderMatchesRule(sender, rule);
      }

      if (normalizedSender === undefined) {
        normalizedSender = normalizeRule(sender);
      }

      return Boolean(normalizedSender) && normalizedSenderMatchesRule(normalizedSender, normalizeRule(rule));
    };
    const protectedRule = options.protectedSenders.find(matchesRule);

    if (protectedRule) {
      return {
        isTrusted: false,
        isProtected: true,
        matchedRule: protectedRule
      };
    }

    const trustedRule = options.trustedSenders.find(matchesRule);

    return {
      isTrusted: Boolean(trustedRule),
      isProtected: false,
      matchedRule: trustedRule || ""
    };
  }

  function compactRecentActions(recentActions, now, windowMs, maxItems) {
    const compacted = recentActions.filter((actionRecord) => now - actionRecord.at <= windowMs);
    const limit = Math.max(0, Math.floor(Number(maxItems)) || 0);

    if (limit && compacted.length > limit) {
      return compacted.slice(-limit);
    }

    return compacted;
  }

  function createGuardController(config) {
    const configuredClock = readConfigProperty("now");
    const configuredOnBlocked = readConfigProperty("onBlocked");
    const configuredOnAllowed = readConfigProperty("onAllowed");
    const configuredConfirmDelete = readConfigProperty("confirmDelete");
    let options = mergeOptions(readConfigProperty("options"));
    let preparedSenderRules = prepareSenderRules(options);
    const rawClock = typeof configuredClock === "function" ? configuredClock : (() => performance.now());
    const onBlocked = typeof configuredOnBlocked === "function" ? configuredOnBlocked : function noop() {};
    const onAllowed = typeof configuredOnAllowed === "function" ? configuredOnAllowed : function noop() {};
    const confirmDelete = typeof configuredConfirmDelete === "function" ? configuredConfirmDelete : function allowDelete() { return true; };

    let fallbackNow = 0;
    let lastRowListChangeAt = Number.NEGATIVE_INFINITY;
    let lastRowInsertionAt = Number.NEGATIVE_INFINITY;
    let lastRowRemovalAt = Number.NEGATIVE_INFINITY;
    let lastPointerPosition = null;
    let awaitingPointerMovementAfterInsertion = false;
    let pointerIntent = null;
    let suppressDeleteClicksUntil = Number.NEGATIVE_INFINITY;
    let pendingSecondClick = null;
    let recentActions = [];
    let pendingAllowedRowRemovals = [];
    let replenishmentInsertionAllowanceUntil = Number.NEGATIVE_INFINITY;
    let nextRowElementKey = 1;
    const rowElementKeys = typeof WeakMap === "function" ? new WeakMap() : null;

    function readConfigProperty(propertyName) {
      try {
        return config && config[propertyName];
      } catch (_error) {
        return undefined;
      }
    }

    function readNow() {
      try {
        const now = Number(rawClock());

        if (Number.isFinite(now)) {
          fallbackNow = now;
          return now;
        }
      } catch (_error) {
        // Timing failures should not stop the guard from evaluating a risky delete.
      }

      fallbackNow += 1;
      return fallbackNow;
    }

    function setOptions(nextOptions) {
      options = mergeOptions(nextOptions);
      preparedSenderRules = prepareSenderRules(options);

      if (
        !options.enabled ||
        !options.guardListShifts ||
        !options.guardUntilPointerMovesAfterInsertion
      ) {
        awaitingPointerMovementAfterInsertion = false;
      }

      recentActions = compactRecentActions(
        recentActions,
        readNow(),
        options.rapidDeleteWindowMs,
        options.rapidDeleteThreshold
      );
      pointerIntent = null;
      suppressDeleteClicksUntil = Number.NEGATIVE_INFINITY;
      pendingSecondClick = null;
      pendingAllowedRowRemovals = [];
      replenishmentInsertionAllowanceUntil = Number.NEGATIVE_INFINITY;
    }

    function getOptions() {
      return Object.assign({}, options, {
        trustedSenders: options.trustedSenders.slice(),
        protectedSenders: options.protectedSenders.slice()
      });
    }

    function compactPendingAllowedRowRemovals(now) {
      const compacted = pendingAllowedRowRemovals.filter((record) => (
        now - record.at <= ALLOWED_ROW_REMOVAL_TTL_MS
      ));

      return compacted.length > MAX_PENDING_ALLOWED_ROW_REMOVALS
        ? compacted.slice(-MAX_PENDING_ALLOWED_ROW_REMOVALS)
        : compacted;
    }

    function changeNodeContainsRow(node, row) {
      if (!node || !row) {
        return false;
      }

      if (node === row) {
        return true;
      }

      const contains = readProperty(node, "contains");

      if (typeof contains === "function") {
        try {
          if (contains.call(node, row)) {
            return true;
          }
        } catch (_error) {
          // Fall back to selector-based descendant matching below.
        }
      }

      return safeQueryAll(node, MESSAGE_ROW_SELECTOR).includes(row);
    }

    function takeAllowedRowRemoval(changedNodes, now) {
      pendingAllowedRowRemovals = compactPendingAllowedRowRemovals(now);
      let matchIndex = pendingAllowedRowRemovals.findIndex((record) => (
        changedNodes.some((node) => changeNodeContainsRow(node, record.row))
      ));

      if (matchIndex < 0 && changedNodes.some(containsMessageRow)) {
        matchIndex = pendingAllowedRowRemovals.findIndex((record) => !record.row);
      }

      if (matchIndex < 0) {
        return null;
      }

      return pendingAllowedRowRemovals.splice(matchIndex, 1)[0];
    }

    function shouldConsumeReplenishmentInsertion(now) {
      if (now > replenishmentInsertionAllowanceUntil) {
        replenishmentInsertionAllowanceUntil = Number.NEGATIVE_INFINITY;
        return false;
      }

      replenishmentInsertionAllowanceUntil = Number.NEGATIVE_INFINITY;
      return true;
    }

    function noteRowsChangedByType(nodes, changeType) {
      const changedNodes = readRowChangeNodes(nodes);

      if (!changedNodes.length) {
        return false;
      }

      const containsChangedMessageRow = changedNodes.some(containsMessageRow);

      if (
        !containsChangedMessageRow &&
        (changeType !== "removal" || !pendingAllowedRowRemovals.length)
      ) {
        return false;
      }

      const changedAt = readNow();
      const allowedRemoval = changeType === "removal"
        ? takeAllowedRowRemoval(changedNodes, changedAt)
        : null;

      if (!containsChangedMessageRow && !allowedRemoval) {
        return false;
      }

      lastRowListChangeAt = changedAt;

      if (changeType === "insertion") {
        if (!shouldConsumeReplenishmentInsertion(changedAt)) {
          lastRowInsertionAt = changedAt;
          awaitingPointerMovementAfterInsertion = Boolean(
            options.enabled &&
            options.guardListShifts &&
            options.guardUntilPointerMovesAfterInsertion
          );
        }
      } else if (changeType === "removal") {
        lastRowRemovalAt = changedAt;

        if (allowedRemoval) {
          const insertionAlreadyObserved =
            lastRowInsertionAt >= allowedRemoval.at &&
            lastRowInsertionAt <= changedAt;

          if (insertionAlreadyObserved) {
            lastRowInsertionAt = Number.NEGATIVE_INFINITY;
            awaitingPointerMovementAfterInsertion = false;
            replenishmentInsertionAllowanceUntil = Number.NEGATIVE_INFINITY;
          } else {
            replenishmentInsertionAllowanceUntil = changedAt + SELF_ACTION_REPLENISHMENT_WINDOW_MS;
          }
        }
      }

      pendingSecondClick = null;
      return options.enabled;
    }

    function noteRowsChanged(nodes) {
      return noteRowsChangedByType(nodes, "change");
    }

    function readRowChangeNodes(nodes) {
      if (!nodes) {
        return [];
      }

      if (containsMessageRow(nodes)) {
        return [nodes];
      }

      return readCollectionNodes(nodes, MAX_ROW_CHANGE_NODES).nodes;
    }

    function noteRowsInserted(nodes) {
      return noteRowsChangedByType(nodes, "insertion");
    }

    function noteRowsRemoved(nodes) {
      return noteRowsChangedByType(nodes, "removal");
    }

    function getLastRowChangeAt() {
      return lastRowListChangeAt;
    }

    function getLastRowInsertionAt() {
      return lastRowInsertionAt;
    }

    function getLastRowRemovalAt() {
      return lastRowRemovalAt;
    }

    function block(event, reason, context, extra) {
      const details = extra || {};
      cancelEvent(event);

      if (details.suppressFollowup !== false) {
        suppressDeleteClicksUntil = readNow() + options.suppressFollowupMs;
      }

      if (reason !== "second-click-required") {
        pendingSecondClick = null;
      }

      safeNotify(onBlocked, Object.assign({
        reason,
        actionType: context && context.actionType,
        eventType: readProperty(event, "type"),
        rowText: context && context.rowText,
        rowSignature: context && context.rowSignature,
        metadata: context && context.metadata,
        matchedLabel:
          context &&
          context.actionControl &&
          context.actionControl.matchedLabel
      }, details));

      return { blocked: true, reason };
    }

    function safeNotify(callback, detail) {
      try {
        callback(detail);
      } catch (_error) {
        // Event cancellation has already happened; notification failures must not re-open the delete.
      }
    }

    function getContextKey(context) {
      const actionPrefix = `${context.actionType || "delete"}:`;

      if (context.rowSignature && context.row && getRowId(context.row)) {
        return `${actionPrefix}signature:${context.rowSignature}`;
      }

      if (context.row && rowElementKeys) {
        if (!rowElementKeys.has(context.row)) {
          rowElementKeys.set(context.row, nextRowElementKey);
          nextRowElementKey += 1;
        }

        return `${actionPrefix}element:${rowElementKeys.get(context.row)}`;
      }

      return `${actionPrefix}text:${context.rowText || ""}`;
    }

    function shouldBlockAfterRecentRowChange(now) {
      return (
        options.guardListShifts &&
        (
          (
            now - lastRowInsertionAt >= 0 &&
            now - lastRowInsertionAt < options.recentInsertionBlockMs
          ) ||
          (
            now - lastRowRemovalAt >= 0 &&
            now - lastRowRemovalAt < options.recentRemovalBlockMs
          )
        )
      );
    }

    function shouldBlockUntilPointerMoves() {
      return Boolean(
        options.guardListShifts &&
        options.guardUntilPointerMovesAfterInsertion &&
        awaitingPointerMovementAfterInsertion
      );
    }

    function handlePointerMove(event) {
      const isTrusted = readProperty(event, "isTrusted");
      const pointerType = readProperty(event, "pointerType");
      const clientX = readProperty(event, "clientX");
      const clientY = readProperty(event, "clientY");

      if (
        isTrusted === false ||
        (pointerType && pointerType !== "mouse") ||
        typeof clientX !== "number" ||
        typeof clientY !== "number" ||
        !Number.isFinite(clientX) ||
        !Number.isFinite(clientY)
      ) {
        return { blocked: false, reason: "ignored-pointer-move" };
      }

      const moved = !lastPointerPosition ||
        lastPointerPosition.clientX !== clientX ||
        lastPointerPosition.clientY !== clientY;

      lastPointerPosition = { clientX, clientY };

      if (!moved) {
        return { blocked: false, reason: "pointer-unchanged" };
      }

      awaitingPointerMovementAfterInsertion = false;
      return { blocked: false, reason: "pointer-moved" };
    }

    function isPrimaryPress(event) {
      const button = readProperty(event, "button");
      return typeof button !== "number" || button === 0;
    }

    function handlePress(event) {
      const context = getActionContext(readProperty(event, "target"));

      if (!context || !context.row) {
        pointerIntent = null;
        pendingSecondClick = null;
        return { blocked: false, reason: "not-row-delete" };
      }

      if (!isPrimaryPress(event)) {
        pointerIntent = null;
        pendingSecondClick = null;
        return { blocked: false, reason: "non-primary-press" };
      }

      const now = readNow();

      if (isDuplicateMousePress(event, now)) {
        return { blocked: false, reason: "duplicate-press-ignored" };
      }

      pointerIntent = createSnapshot(event, context, now);
      pointerIntent.contextKey = getContextKey(context);

      if (shouldBlockUntilPointerMoves()) {
        pointerIntent = null;
        return block(event, "pointer-not-moved-after-insertion", context);
      }

      if (shouldBlockAfterRecentRowChange(now)) {
        pointerIntent = null;
        return block(event, "recent-row-list-change", context);
      }

      return { blocked: false, reason: "armed" };
    }

    function isDuplicateMousePress(event, now) {
      return (
        readProperty(event, "type") === "mousedown" &&
        pointerIntent &&
        pointerIntent.eventType === "pointerdown" &&
        now - pointerIntent.at >= 0 &&
        now - pointerIntent.at <= options.duplicatePressWindowMs
      );
    }

    function verifyHardGuards(event, context, now, intent, eventDetail) {
      if (now < suppressDeleteClicksUntil) {
        return block(event, "follow-up-after-block", context);
      }

      if (!options.guardListShifts) {
        return null;
      }

      if (!intent && shouldBlockAfterRecentRowChange(now)) {
        return block(event, "recent-row-list-change", context);
      }

      if (eventDetail === 0 && !intent) {
        return null;
      }

      if (!intent) {
        return block(event, "missing-pointer-intent", context);
      }

      if (now - intent.at > options.pointerIntentTtlMs) {
        return block(event, "stale-pointer-intent", context);
      }

      if (lastRowListChangeAt >= intent.at) {
        return block(event, "row-list-changed-during-click", context);
      }

      if (intent.actionType !== context.actionType) {
        return block(event, "row-identity-changed", context);
      }

      if (intent.rowSignature !== context.rowSignature && (intent.rowSignature || context.rowSignature)) {
        return block(event, "row-signature-changed", context);
      }

      if (intent.contextKey && intent.contextKey !== getContextKey(context)) {
        return block(event, "row-identity-changed", context);
      }

      if (!intent.hasPointerCoordinates) {
        return block(event, "row-moved-under-pointer", context);
      }

      if (intent.clientX !== null && intent.clientY !== null) {
        const rectResult = readRowRect(context.row);

        if (
          rectResult.failed ||
          !rectContainsPoint(rectResult.rect, intent.clientX, intent.clientY, options.pointerCoordinateTolerancePx)
        ) {
          return block(event, "row-moved-under-pointer", context);
        }
      }

      return null;
    }

    function verifySecondClick(event, context, senderClass, now) {
      if (!options.requireSecondClickDeletes || senderClass.isTrusted) {
        return null;
      }

      const contextKey = getContextKey(context);
      const samePending =
        pendingSecondClick &&
        pendingSecondClick.contextKey === contextKey &&
        now <= pendingSecondClick.expiresAt;

      if (samePending) {
        pendingSecondClick = null;
        return null;
      }

      pendingSecondClick = {
        contextKey,
        rowSignature: context.rowSignature,
        expiresAt: now + options.secondClickWindowMs
      };

      return block(event, "second-click-required", context, {
        suppressFollowup: false,
        expiresAt: pendingSecondClick.expiresAt
      });
    }

    function collectConfirmationReasons(context, senderClass, now) {
      const reasons = [];
      const metadata = context.metadata || {};

      recentActions = compactRecentActions(recentActions, now, options.rapidDeleteWindowMs, options.rapidDeleteThreshold);

      if (senderClass.isProtected) {
        reasons.push("protected-sender");
      }

      if (!senderClass.isTrusted) {
        if (options.confirmListDeletes) {
          reasons.push("list-delete");
        }

        if (options.confirmUnreadDeletes && metadata.isUnread) {
          reasons.push("unread");
        }

        if (options.confirmStarredImportantDeletes && (metadata.isStarred || metadata.isImportant)) {
          reasons.push(metadata.isStarred && metadata.isImportant ? "starred-important" : metadata.isStarred ? "starred" : "important");
        }

        if (options.confirmAttachmentDeletes && metadata.hasAttachment) {
          reasons.push("attachment");
        }

        if (options.rapidDeleteGuard && recentActions.length >= options.rapidDeleteThreshold) {
          reasons.push("rapid-delete");
        }
      }

      return Array.from(new Set(reasons));
    }

    function requestConfirmation(event, context, senderClass, reasons) {
      if (!reasons.length) {
        return null;
      }

      let confirmed = false;
      const detail = {
        actionType: context.actionType,
        reasons,
        rowText: context.rowText,
        rowSignature: context.rowSignature,
        metadata: context.metadata,
        senderClass
      };

      try {
        confirmed = confirmDelete(detail);
      } catch (error) {
        return block(event, "confirmation-error", context, {
          reasons,
          senderClass,
          errorMessage: getErrorMessage(error)
        });
      }

      if (confirmed === true) {
        return null;
      }

      return block(event, "confirmation-declined", context, {
        reasons,
        senderClass
      });
    }

    function recordPendingAllowedRowRemoval(context, now) {
      pendingAllowedRowRemovals = compactPendingAllowedRowRemovals(now);
      pendingAllowedRowRemovals.push({
        at: now,
        row: context.row || null
      });
      pendingAllowedRowRemovals = compactPendingAllowedRowRemovals(now);
    }

    function recordAllowedAction(context, now) {
      pendingSecondClick = null;
      recordPendingAllowedRowRemoval(context, now);
      recentActions = compactRecentActions(recentActions, now, options.rapidDeleteWindowMs, options.rapidDeleteThreshold);
      recentActions.push({
        at: now,
        actionType: context.actionType,
        rowSignature: context.rowSignature,
        sender: context.metadata && context.metadata.sender
      });
      recentActions = compactRecentActions(recentActions, now, options.rapidDeleteWindowMs, options.rapidDeleteThreshold);
      const recentDeleteCount = recentActions.filter((record) => record.actionType !== "archive").length;

      safeNotify(onAllowed, {
        reason: "verified",
        actionType: context.actionType,
        rowText: context.rowText,
        rowSignature: context.rowSignature,
        metadata: context.metadata,
        recentActionCount: recentActions.length,
        recentDeleteCount
      });
    }

    function verifyClick(event) {
      const context = getActionContext(readProperty(event, "target"));

      if (!context || !context.row) {
        if (context && readProperty(event, "isTrusted") !== false) {
          // Toolbar actions bypass row guards, but their Gmail row mutations are still user-initiated.
          recordPendingAllowedRowRemoval(context, readNow());
        }

        pointerIntent = null;
        pendingSecondClick = null;
        return { blocked: false, reason: "not-row-delete" };
      }

      const now = readNow();
      const eventDetail = readProperty(event, "detail");
      const intentForClick = pointerIntent;
      pointerIntent = null;
      const hardResult = verifyHardGuards(event, context, now, eventDetail === 0 ? null : intentForClick, eventDetail);

      if (hardResult) {
        return hardResult;
      }

      const senderClass = classifySenderWithRules(context.metadata && context.metadata.sender, options, preparedSenderRules);
      const secondClickResult = verifySecondClick(event, context, senderClass, now);

      if (secondClickResult) {
        return secondClickResult;
      }

      const reasons = collectConfirmationReasons(context, senderClass, now);
      const confirmationResult = requestConfirmation(event, context, senderClass, reasons);

      if (confirmationResult) {
        return confirmationResult;
      }

      recordAllowedAction(context, now);
      return { blocked: false, reason: "verified" };
    }

    function handleEvent(event) {
      const eventType = readProperty(event, "type");

      if (!event || !eventType) {
        return { blocked: false, reason: "invalid-event" };
      }

      if (eventType === "pointermove") {
        return handlePointerMove(event);
      }

      if (!options.enabled) {
        return { blocked: false, reason: "disabled" };
      }

      if (eventType === "pointerdown" || eventType === "mousedown") {
        return handlePress(event);
      }

      if (eventType === "click") {
        return verifyClick(event);
      }

      return { blocked: false, reason: "ignored-event" };
    }

    return {
      handleEvent,
      noteRowsInserted,
      noteRowsRemoved,
      noteRowsChanged,
      getActionContext,
      getDeleteContext,
      getLastRowChangeAt,
      getLastRowInsertionAt,
      getLastRowRemovalAt,
      getOptions,
      setOptions
    };
  }

  return {
    DEFAULT_OPTIONS,
    STORAGE_KEY,
    createGuardController,
    getActionContext,
    getDeleteContext,
    getRowSignature,
    containsMessageRow,
    extractRowMetadata,
    classifySender,
    senderMatchesRule,
    isArchiveControl,
    isDeleteControl,
    normalizeBoolean,
    migrateStoredOptions,
    mergeOptions
  };
});
