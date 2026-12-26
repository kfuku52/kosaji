(function startKosajiInboxGuard() {
  "use strict";

  const INSTALL_KEY = "__KosajiInboxGuardContentInstalled";
  const CONTENT_STATUS_ATTRIBUTE = "data-kosaji-inbox-guard-status";
  const COPY_RULES_STATUS_ATTRIBUTE = "data-kosaji-copy-rules";
  const DIAGNOSTICS_MESSAGE_TYPE = "kosaji:get-diagnostics";
  const DIAGNOSTICS_RESPONSE_SOURCE = "kosaji:gmail-diagnostics";
  const GMAIL_ACCOUNT_STATUS_ATTRIBUTE = "data-kosaji-gmail-account-detection";
  const REPLY_VIEW_STATUS_ATTRIBUTE = "data-kosaji-reply-view";

  if (isAlreadyInstalled()) {
    return;
  }

  installDiagnosticsListener();

  const guardApi = readGlobalProperty("Kosaji") || readGlobalProperty("KosajiInboxGuard");

  if (!guardApi || typeof guardApi.createGuardController !== "function") {
    return;
  }

  const TOAST_SELECTOR = "[data-kosaji-inbox-guard-toast=\"true\"]";
  const NOTIFICATION_STACK_SELECTOR = "[data-kosaji-notification-stack=\"true\"]";
  const ACTIVITY_INDICATOR_SELECTOR = "[data-kosaji-inbox-guard-activity-indicator=\"true\"]";
  const HELD_NEW_ROW_ATTRIBUTE = "data-kosaji-inbox-guard-held-new-row";
  const MESSAGE_ROW_SELECTOR = [
    "tr[role=\"row\"][data-legacy-thread-id]",
    "tr[role=\"row\"][data-legacy-message-id]",
    "div[role=\"row\"][data-legacy-thread-id]",
    "div[role=\"row\"][data-legacy-message-id]",
    "tr.zA"
  ].join(",");
  const MAX_OBSERVE_RETRIES = 200;
  const OBSERVE_RETRY_DELAY_MS = 50;
  const CONFIRM_VALUE_LIMIT = 180;
  const MAX_CONFIRM_VALUE_INPUT_LENGTH = 4096;
  const MAX_CONFIRM_REASONS = 20;
  const MAX_MUTATION_RECORDS = 1000;
  const MAX_MUTATION_NODES = 1000;
  const MAX_TRACKED_MESSAGE_ROWS = 500;
  const MAX_MESSAGE_ROWS_FROM_MUTATION_NODE = 200;
  const MAX_NEW_ROW_HOLD_BATCH = 25;
  const MAX_HELD_NEW_ROWS = 100;
  const ROW_IDENTITY_ATTRIBUTES = [
    "data-legacy-thread-id",
    "data-legacy-message-id",
    "data-thread-id",
    "data-message-id"
  ];
  const STORAGE_KEY = readObjectProperty(guardApi, "STORAGE_KEY");
  const guardStorage = readGlobalProperty("KosajiSenderRulesStorage");
  const controller = guardApi.createGuardController({
    onBlocked: safeShowBlockedNotice,
    confirmDelete: confirmDelete
  });

  let activeOptions = mergeContentOptions(null);
  let optionsLoadRevision = 0;
  let toastTimer = null;
  let toastTimerGeneration = 0;
  let observer = null;
  let observerUnavailable = false;
  let observeRetryTimer = null;
  let observeRetryAttempts = 0;
  let rowHoldInitialized = false;
  let baselineRowKeys = new Set();
  const heldNewRows = new Map();
  let newRowHoldBar = null;
  let activityIndicator = null;
  let nextRowElementKey = 1;
  const rowElementKeys = typeof WeakMap === "function" ? new WeakMap() : null;

  function showBlockedNotice(detail) {
    const message = buildNoticeMessage(detail);
    let toast = document.querySelector(TOAST_SELECTOR);

    if (!toast) {
      toast = document.createElement("div");
      toast.setAttribute("data-kosaji-inbox-guard-toast", "true");
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      const notificationHost = getNotificationStack() || document.documentElement;
      notificationHost.appendChild(toast);
    }

    toast.textContent = message;
    toast.classList.add("is-visible");

    if (toastTimer) {
      try {
        clearTimeout(toastTimer);
      } catch (_error) {
        // A stale timer should not block the newer notice.
      }
    }

    toastTimerGeneration += 1;
    const timerGeneration = toastTimerGeneration;

    try {
      toastTimer = setTimeout(() => {
        if (timerGeneration !== toastTimerGeneration) {
          return;
        }

        try {
          toast.classList.remove("is-visible");
        } catch (_error) {
          // Notice cleanup should not leak an async exception into Gmail.
        } finally {
          toastTimer = null;
        }
      }, 3200);
    } catch (_error) {
      toastTimer = null;
    }
  }

  function safeShowBlockedNotice(detail) {
    try {
      if (shouldPreserveVisibleBlockedNotice(detail)) {
        return;
      }

      showBlockedNotice(detail);
    } catch (_error) {
      // Event cancellation must not depend on notice rendering.
    }
  }

  function shouldPreserveVisibleBlockedNotice(detail) {
    if (readObjectProperty(detail, "reason") !== "follow-up-after-block") {
      return false;
    }

    try {
      const toast = document.querySelector(TOAST_SELECTOR);
      const classList = toast && toast.classList;

      return Boolean(
        classList &&
        typeof classList.contains === "function" &&
        classList.contains("is-visible")
      );
    } catch (_error) {
      return false;
    }
  }

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function getNotificationStack() {
    try {
      let stack = document.querySelector(NOTIFICATION_STACK_SELECTOR);

      if (!stack) {
        stack = document.createElement("div");
        stack.setAttribute("data-kosaji-notification-stack", "true");
        document.documentElement.appendChild(stack);
      }

      return stack;
    } catch (_error) {
      return null;
    }
  }

  function isAlreadyInstalled() {
    return Boolean(readGlobalProperty(INSTALL_KEY));
  }

  function markInstalled() {
    try {
      globalThis[INSTALL_KEY] = true;
    } catch (_error) {
      try {
        Object.defineProperty(globalThis, INSTALL_KEY, {
          configurable: true,
          value: true,
          writable: true
        });
      } catch (_innerError) {
        // The guard is active even if the idempotency marker cannot be written.
      }
    }
  }

  function readObjectProperty(object, propertyName) {
    try {
      return object && object[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function readDocumentStatus(attributeName, allowedStatuses) {
    try {
      const root = document.documentElement;
      const value = root && typeof root.getAttribute === "function"
        ? root.getAttribute(attributeName)
        : "";
      return allowedStatuses.includes(value) ? value : "unknown";
    } catch (_error) {
      return "unknown";
    }
  }

  function collectDiagnosticsResponse() {
    return {
      source: DIAGNOSTICS_RESPONSE_SOURCE,
      inboxGuard: readDocumentStatus(CONTENT_STATUS_ATTRIBUTE, ["active", "limited", "disabled"]),
      replyView: readDocumentStatus(REPLY_VIEW_STATUS_ATTRIBUTE, ["active", "limited", "disabled"]),
      replySubject: readDocumentStatus("data-kosaji-reply-subject", ["active", "limited", "disabled"]),
      copyRules: readDocumentStatus(COPY_RULES_STATUS_ATTRIBUTE, ["active", "limited", "disabled"]),
      gmailAccountDetection: readDocumentStatus(
        GMAIL_ACCOUNT_STATUS_ATTRIBUTE,
        ["found", "ambiguous", "unknown"]
      )
    };
  }

  function installDiagnosticsListener() {
    try {
      const runtime = globalThis.chrome && chrome.runtime;
      const onMessage = runtime && runtime.onMessage;

      if (!onMessage || typeof onMessage.addListener !== "function") {
        return false;
      }

      onMessage.addListener((message, _sender, sendResponse) => {
        if (readObjectProperty(message, "type") !== DIAGNOSTICS_MESSAGE_TYPE) {
          return undefined;
        }

        try {
          if (typeof sendResponse === "function") {
            sendResponse(collectDiagnosticsResponse());
          }
        } catch (_error) {
          // A diagnostics request must never affect Gmail protections.
        }

        return false;
      });
      return true;
    } catch (_error) {
      return false;
    }
  }

  function t(messageName, fallback, substitutions) {
    const i18n = readGlobalProperty("KosajiI18n");
    const translate = readObjectProperty(i18n, "t");

    try {
      return typeof translate === "function"
        ? translate.call(i18n, messageName, substitutions, fallback)
        : fallback;
    } catch (_error) {
      return fallback;
    }
  }

  function mergeContentOptions(options) {
    try {
      const mergeOptions = readObjectProperty(guardApi, "mergeOptions");
      const migrateStoredOptions = readObjectProperty(guardApi, "migrateStoredOptions");

      if (typeof mergeOptions === "function") {
        const migrated = typeof migrateStoredOptions === "function"
          ? migrateStoredOptions.call(guardApi, options)
          : options;
        return mergeOptions.call(guardApi, migrated);
      }
    } catch (_error) {
      // Fall back to a local merge so the content script can still start.
    }

    return Object.assign({}, readObjectProperty(guardApi, "DEFAULT_OPTIONS") || {}, options || {});
  }

  function buildNoticeMessage(detail) {
    const isArchive = readObjectProperty(detail, "actionType") === "archive";
    const action = isArchive
      ? t("action_archive", "archive")
      : t("action_delete", "delete");

    switch (readObjectProperty(detail, "reason")) {
      case "pointer-not-moved-after-insertion":
        return t("inbox_notice_pointer_not_moved", `Kosaji: the pointer has not moved since new mail arrived, so ${action} was cancelled.`, [action]);
      case "recent-row-list-change":
        return t("inbox_notice_recent_update", `Kosaji: inbox updated just now, so ${action} was cancelled.`, [action]);
      case "row-list-changed-during-click":
        return t("inbox_notice_changed_during_click", `Kosaji: the inbox changed during the click, so ${action} was cancelled.`, [action]);
      case "row-signature-changed":
      case "row-identity-changed":
      case "row-moved-under-pointer":
        return t("inbox_notice_target_moved", `Kosaji: the target row moved, so ${action} was cancelled.`, [action]);
      case "missing-pointer-intent":
        return t("inbox_notice_missing_click", `Kosaji: ${action} was not matched to a fresh click, so it was cancelled.`, [action]);
      case "stale-pointer-intent":
        return t("inbox_notice_stale_click", `Kosaji: the ${action} click was too old, so it was cancelled.`, [action]);
      case "second-click-required":
        return t("inbox_notice_second_click", `Kosaji: click ${action} again to confirm this row.`, [action]);
      case "confirmation-error":
        return t("inbox_notice_confirmation_error", `Kosaji: confirmation could not be completed, so ${action} was cancelled.`, [action]);
      case "guard-error":
        return t("inbox_notice_guard_error", `Kosaji: an internal guard error occurred, so ${action} was cancelled.`, [action]);
      case "confirmation-declined":
        return t("inbox_notice_cancelled", `Kosaji: ${action} was cancelled.`, [action]);
      case "follow-up-after-block":
        return t("inbox_notice_wait_after_block", `Kosaji: waiting a moment after a blocked ${action}.`, [action]);
      default:
        return t("inbox_notice_cancelled_for_safety", `Kosaji: ${action} was cancelled for safety.`, [action]);
    }
  }

  function confirmDelete(detail) {
    return window.confirm(buildConfirmMessage(detail));
  }

  function buildConfirmMessage(detail) {
    const reasons = readReasonList(detail);
    const metadata = readPlainObjectProperty(detail, "metadata");
    const isArchive = readObjectProperty(detail, "actionType") === "archive";
    const actionType = isArchive ? "archive" : "delete";
    const actionLabel = isArchive
      ? t("action_archive", "archive")
      : t("action_delete", "delete");
    const confirmPrompt = t("inbox_confirm_prompt", `Confirm ${actionLabel} for this Gmail row?`, [actionLabel]);
    const lines = ["Kosaji", "", confirmPrompt];
    const reasonText = Array.from(new Set(reasons.map((reason) => formatReason(reason, actionType)).filter(Boolean)));

    if (reasonText.length) {
      lines.push("", reasonText.length === 1
        ? t("inbox_confirm_reason", "Reason:")
        : t("inbox_confirm_reasons", "Reasons:"));
      reasonText.forEach((reason) => lines.push(`- ${reason}`));
    }

    appendConfirmFieldBlock(lines, [
      [t("inbox_confirm_sender", "Sender"), readDetailProperty(metadata, "sender")],
      [t("inbox_confirm_subject", "Subject"), readDetailProperty(metadata, "subject")]
    ]);

    const rowText = formatConfirmValue(readDetailProperty(detail, "rowText"));

    if (rowText) {
      lines.push("", t("inbox_confirm_row", `Row: ${rowText}`, [rowText]));
    }

    return lines.join("\n");
  }

  function readReasonList(detail) {
    const reasons = readDetailProperty(detail, "reasons");

    try {
      if (!Array.isArray(reasons)) {
        return [];
      }
    } catch (_error) {
      return [];
    }

    const readableReasons = [];
    let length = 0;

    try {
      length = Number(reasons.length) || 0;
    } catch (_error) {
      return [];
    }

    length = Math.min(Math.max(0, length), MAX_CONFIRM_REASONS);

    for (let index = 0; index < length; index += 1) {
      try {
        readableReasons.push(reasons[index]);
      } catch (_error) {
        // Keep the rest of the prompt readable if one reason entry is broken.
      }
    }

    return readableReasons;
  }

  function readPlainObjectProperty(object, propertyName) {
    const value = readDetailProperty(object, propertyName);
    return value && typeof value === "object" ? value : {};
  }

  function readDetailProperty(object, propertyName) {
    try {
      return object && object[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function appendConfirmFieldBlock(lines, fields) {
    const formattedFields = fields
      .map(([label, value]) => [label, formatConfirmValue(value)])
      .filter(([_label, value]) => value);

    if (!formattedFields.length) {
      return;
    }

    lines.push("");
    formattedFields.forEach(([label, value]) => lines.push(`${label}: ${value}`));
  }

  function formatConfirmValue(value) {
    const normalized = toBoundedConfirmInput(value)
      .replace(/\s+/g, " ")
      .trim();

    const characters = Array.from(normalized);

    if (characters.length <= CONFIRM_VALUE_LIMIT) {
      return normalized;
    }

    return `${characters.slice(0, CONFIRM_VALUE_LIMIT - 3).join("")}...`;
  }

  function toBoundedConfirmInput(value) {
    const text = toSafeString(value);

    if (text.length <= MAX_CONFIRM_VALUE_INPUT_LENGTH) {
      return text;
    }

    const headLength = Math.ceil(MAX_CONFIRM_VALUE_INPUT_LENGTH * 0.75);
    const tailLength = MAX_CONFIRM_VALUE_INPUT_LENGTH - headLength - 1;
    const head = trimDanglingHighSurrogate(text.slice(0, headLength));
    const tail = trimLeadingLowSurrogate(text.slice(-tailLength));

    return `${head} ${tail}`;
  }

  function trimDanglingHighSurrogate(text) {
    if (!text) {
      return "";
    }

    const lastCode = text.charCodeAt(text.length - 1);
    return lastCode >= 0xd800 && lastCode <= 0xdbff ? text.slice(0, -1) : text;
  }

  function trimLeadingLowSurrogate(text) {
    if (!text) {
      return "";
    }

    const firstCode = text.charCodeAt(0);
    return firstCode >= 0xdc00 && firstCode <= 0xdfff ? text.slice(1) : text;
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

  function formatReason(reason, actionType) {
    switch (reason) {
      case "list-delete":
        return actionType === "archive"
          ? t("inbox_reason_archive_from_list", "Archiving from the message list without opening the email")
          : t("inbox_reason_delete_from_list", "Deleting from the message list without opening the email");
      case "unread":
        return t("inbox_reason_unread", "The email appears to be unread");
      case "starred":
        return t("inbox_reason_starred", "The email appears to be starred");
      case "important":
        return t("inbox_reason_important", "The email appears to be marked important");
      case "starred-important":
        return t("inbox_reason_starred_important", "The email appears to be starred and marked important");
      case "attachment":
        return t("inbox_reason_attachment", "The email appears to have an attachment");
      case "rapid-delete":
        return actionType === "archive"
          ? t("inbox_reason_rapid_archive", "Several protected row actions happened in a short time")
          : t("inbox_reason_rapid_delete", "Several emails were deleted in a short time");
      case "protected-sender":
        return t("inbox_reason_protected_sender", "The sender matches a protected sender rule");
      default:
        return formatConfirmValue(reason);
    }
  }

  function safeSetOptions(nextOptions) {
    try {
      const mergedOptions = mergeContentOptions(nextOptions);

      controller.setOptions(mergedOptions);
      activeOptions = mergedOptions;
      syncNewRowHoldState();
      syncContentStatus();
    } catch (_error) {
      // Keep the current protections if stored settings cannot be applied.
    }
  }

  function getStorageSync() {
    try {
      const storageSync = globalThis.chrome && chrome.storage && chrome.storage.sync;
      return storageSync && typeof storageSync.get === "function" ? storageSync : null;
    } catch (_error) {
      return null;
    }
  }

  function getStorageOnChanged() {
    try {
      const storageOnChanged = globalThis.chrome && chrome.storage && chrome.storage.onChanged;
      return storageOnChanged && typeof storageOnChanged.addListener === "function" ? storageOnChanged : null;
    } catch (_error) {
      return null;
    }
  }

  function hasRuntimeLastError() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.lastError);
    } catch (_error) {
      return true;
    }
  }

  function loadOptions() {
    const loadRevision = ++optionsLoadRevision;
    if (!STORAGE_KEY) {
      return;
    }

    const storageSync = getStorageSync();

    if (!storageSync) {
      return;
    }

    const loadSharded = readObjectProperty(guardStorage, "load");
    if (typeof loadSharded === "function") {
      loadSharded.call(guardStorage, storageSync, chrome.runtime, (error, options) => {
        if (!error && loadRevision === optionsLoadRevision) safeSetOptions(options);
      });
      return;
    }

    try {
      storageSync.get(STORAGE_KEY, (result) => {
        try {
          if (loadRevision !== optionsLoadRevision) return;
          if (hasRuntimeLastError()) {
            return;
          }

          safeSetOptions(result && result[STORAGE_KEY]);
        } catch (_error) {
          // Keep default options if a malformed storage load payload is delivered.
        }
      });
    } catch (_error) {
      // Keep default options if extension storage is unavailable.
    }
  }

  function watchOptions() {
    if (!STORAGE_KEY) {
      return;
    }

    const storageOnChanged = getStorageOnChanged();

    if (!storageOnChanged) {
      return;
    }

    try {
      storageOnChanged.addListener((changes, areaName) => {
        try {
          if (!changes || areaName !== "sync") {
            return;
          }

          const isRelevantChange = readObjectProperty(guardStorage, "isRelevantChange");
          if (typeof isRelevantChange === "function" && isRelevantChange.call(guardStorage, changes)) {
            loadOptions();
            return;
          }

          const change = changes[STORAGE_KEY];

          if (
            !change ||
            !Object.prototype.hasOwnProperty.call(change, "newValue")
          ) {
            return;
          }

          optionsLoadRevision += 1;
          safeSetOptions(change.newValue);
        } catch (_error) {
          // Keep current options if a malformed storage change is delivered.
        }
      });
    } catch (_error) {
      // Keep current options if storage change watching is unavailable.
    }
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

  function handleEvent(event) {
    try {
      controller.handleEvent(event);
    } catch (error) {
      if (readObjectProperty(event, "type") === "pointermove") {
        return;
      }

      cancelEvent(event);
      safeShowBlockedNotice({
        actionType: getEventActionType(event),
        reason: "guard-error",
        errorMessage: getErrorMessage(error)
      });
    }
  }

  function getEventActionType(event) {
    try {
      const getActionContext = readObjectProperty(guardApi, "getActionContext");
      const context = typeof getActionContext === "function"
        ? getActionContext.call(guardApi, readObjectProperty(event, "target"))
        : null;

      return readObjectProperty(context, "actionType") === "archive" ? "archive" : "delete";
    } catch (_error) {
      return "delete";
    }
  }

  function notifyRowListChange(nodes, preferredMethodName) {
    if (!nodes.length) {
      return;
    }

    try {
      const preferredMethod = readObjectProperty(controller, preferredMethodName);
      const changedMethod = readObjectProperty(controller, "noteRowsChanged");
      const legacyInsertedMethod = readObjectProperty(controller, "noteRowsInserted");

      if (typeof preferredMethod === "function") {
        preferredMethod.call(controller, nodes);
      } else if (typeof changedMethod === "function") {
        changedMethod.call(controller, nodes);
      } else if (typeof legacyInsertedMethod === "function") {
        legacyInsertedMethod.call(controller, nodes);
      }
    } catch (_error) {
      // Keep the observer alive if row-change bookkeeping fails.
    }
  }

  function toNodeArray(nodeList) {
    return toIndexedCollectionArray(nodeList, MAX_MUTATION_NODES);
  }

  function readMutationNodes(mutation, propertyName) {
    try {
      return toNodeArray(mutation && mutation[propertyName]);
    } catch (_error) {
      return [];
    }
  }

  function collectIdentityChangeNodes(mutation) {
    const nodes = [];
    const attributeName = readProperty(mutation, "attributeName");

    if (ROW_IDENTITY_ATTRIBUTES.includes(attributeName)) {
      appendUniqueNode(nodes, readProperty(mutation, "target"));
    }

    return nodes;
  }

  function isNewRowHoldEnabled() {
    return Boolean(
      activeOptions &&
      activeOptions.enabled &&
      activeOptions.holdNewRowsUntilLoaded
    );
  }

  function syncNewRowHoldState() {
    if (!isNewRowHoldEnabled()) {
      if (heldNewRows.size || newRowHoldBar) {
        releaseHeldNewRows();
      }
      return;
    }

    if (!rowHoldInitialized) {
      refreshNewRowBaseline();
    }
  }

  function handleNewRowHoldChanges(addedRows, removedRows, topInsertedRows, identityChanged) {
    if (!isNewRowHoldEnabled()) {
      return;
    }

    if (!rowHoldInitialized) {
      refreshNewRowBaseline();
      return;
    }

    pruneHeldNewRows(identityChanged || addedRows.length > 0);

    if (addedRows.length > MAX_NEW_ROW_HOLD_BATCH || removedRows.length > MAX_NEW_ROW_HOLD_BATCH) {
      releaseHeldNewRows();
      return;
    }

    holdInsertedTopRows(topInsertedRows);
    // A removal can share a batch with a bottom-row replacement. Update
    // the count even when none of the additions should be held.
    if (!updateNewRowHoldBar()) {
      releaseHeldNewRows();
    }
  }

  function holdInsertedTopRows(candidates) {
    if (!baselineRowKeys.size) {
      return;
    }

    if (!candidates.length) {
      return;
    }

    const remainingSlots = MAX_HELD_NEW_ROWS - heldNewRows.size;

    if (remainingSlots <= 0 || candidates.length > remainingSlots) {
      releaseHeldNewRows();
      return;
    }

    for (const row of candidates) {
      if (markNewRowHeld(row)) {
        heldNewRows.set(row, { key: getMessageRowKey(row), container: getMessageRowListContainer(row) });
      }
    }
  }

  function collectInsertedTopRowCandidates(addedRows) {
    const candidates = [];

    for (const group of groupRowsByListContainer(addedRows)) {
      const currentRows = readCurrentMessageRows(group.container);

      if (!currentRows.length) {
        continue;
      }

      const firstKnownIndex = findFirstBaselineRowIndex(currentRows);

      if (firstKnownIndex <= 0) {
        continue;
      }

      const addedRowSet = new Set(group.rows);
      for (let index = 0; index < firstKnownIndex; index += 1) {
        const row = currentRows[index];
        if (
          addedRowSet.has(row) &&
          !isHeldNewRow(row) &&
          isVisibleInboxRow(row) &&
          !baselineRowKeys.has(getMessageRowKey(row))
        ) {
          appendUniqueNode(candidates, row);
        }
      }
    }

    return candidates;
  }

  function groupRowsByListContainer(rows) {
    const groups = [];

    for (const row of rows) {
      const container = getMessageRowListContainer(row);
      let group = groups.find((candidate) => candidate.container === container);

      if (!group) {
        group = { container, rows: [] };
        groups.push(group);
      }

      appendUniqueNode(group.rows, row);
    }

    return groups;
  }

  function getMessageRowListContainer(row) {
    return readProperty(row, "parentElement") || readProperty(row, "parentNode") || getDocumentBody();
  }

  function isVisibleInboxRow(row) {
    // A visible list may contain collapsed rows. Quoted or editable tables
    // can also carry copied Gmail row attributes.
    try {
      if (row.closest?.('[hidden], [inert], [aria-hidden="true" i], [contenteditable="true"], .a3s, .gmail_quote, blockquote')) {
        return false;
      }
    } catch (_error) {
      return false;
    }
    const visible = readNodeLayoutVisibility(row);
    return visible ?? (readNodeLayoutVisibility(getMessageRowListContainer(row)) !== false);
  }

  function readNodeLayoutVisibility(node) {
    const getClientRects = readProperty(node, "getClientRects");

    if (typeof getClientRects !== "function") {
      return null;
    }

    try {
      const rects = getClientRects.call(node);
      const length = Number(rects && rects.length);
      return Number.isFinite(length) ? length > 0 : null;
    } catch (_error) {
      return null;
    }
  }

  function findFirstBaselineRowIndex(rows) {
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];

      if (!isHeldNewRow(row) && baselineRowKeys.has(getMessageRowKey(row)) && isVisibleInboxRow(row)) {
        return index;
      }
    }

    return -1;
  }

  function refreshNewRowBaseline() {
    const nextBaselineRowKeys = new Set();
    const rows = readCurrentMessageRows();
    clearUntrackedHolds(rows);

    for (const row of rows) {
      if (isHeldNewRow(row)) {
        continue;
      }

      const key = getMessageRowKey(row);

      if (key) {
        nextBaselineRowKeys.add(key);
      }
    }

    baselineRowKeys = nextBaselineRowKeys;
    rowHoldInitialized = true;
  }

  function updateNewRowBaseline(addedRows, removedRows, identityChanged) {
    if (!rowHoldInitialized || identityChanged) {
      refreshNewRowBaseline();
      return;
    }

    for (const row of removedRows) {
      const key = getMessageRowKey(row);
      if (key) {
        baselineRowKeys.delete(key);
      }
    }

    for (const row of addedRows) {
      if (isHeldNewRow(row) || !isNodeConnected(row)) {
        continue;
      }
      const key = getMessageRowKey(row);
      if (key) {
        baselineRowKeys.add(key);
      }
    }
  }

  function readCurrentMessageRows(container) {
    try {
      const root = container && typeof container.querySelectorAll === "function" ? container : document;
      const rows = toIndexedCollectionArray(root.querySelectorAll(MESSAGE_ROW_SELECTOR), MAX_TRACKED_MESSAGE_ROWS);

      if (!container) {
        return rows;
      }

      return rows.filter((row) => getMessageRowListContainer(row) === container);
    } catch (_error) {
      return [];
    }
  }

  function syncContentStatus() {
    const status = activeOptions && activeOptions.enabled === false
      ? "disabled"
      : observerUnavailable
        ? "limited"
        : "active";

    try {
      if (document.documentElement && typeof document.documentElement.setAttribute === "function") {
        document.documentElement.setAttribute(CONTENT_STATUS_ATTRIBUTE, status);
      }
    } catch (_error) {
      // The visible indicator below can still report status.
    }

    const indicator = ensureActivityIndicator();

    if (!indicator) {
      return;
    }

    try {
      indicator.setAttribute("data-state", status);
      indicator.setAttribute(
        "title",
        status === "active"
          ? t("inbox_indicator_active_title", "Kosaji is active for delete and archive actions")
          : status === "limited"
            ? t("inbox_indicator_limited_title", "Kosaji has reduced delete and archive protection because Gmail row monitoring is unavailable")
            : t("inbox_indicator_disabled_title", "Kosaji is disabled")
      );
      indicator.textContent = status === "active"
        ? t("inbox_indicator_on", "Inbox guard on")
        : status === "limited"
          ? t("inbox_indicator_limited", "Inbox guard limited")
          : t("inbox_indicator_off", "Inbox guard off");
    } catch (_error) {
      // Status markers are diagnostic and must not affect guarding.
    }
  }

  function ensureActivityIndicator() {
    try {
      if (activityIndicator && isNodeConnected(activityIndicator)) {
        return activityIndicator;
      }

      const existing = document.querySelector(ACTIVITY_INDICATOR_SELECTOR);

      if (existing) {
        activityIndicator = existing;
        return activityIndicator;
      }

      if (!document.documentElement) {
        return null;
      }

      const indicator = document.createElement("div");
      indicator.setAttribute("data-kosaji-inbox-guard-activity-indicator", "true");
      indicator.setAttribute("role", "status");
      indicator.setAttribute("aria-live", "polite");
      const notificationHost = getNotificationStack() || document.documentElement;
      notificationHost.appendChild(indicator);
      activityIndicator = indicator;
      return activityIndicator;
    } catch (_error) {
      activityIndicator = null;
      return null;
    }
  }

  function collectMessageRowsFromNodes(nodes) {
    const rows = [];

    for (const node of nodes) {
      appendUniqueNode(rows, getMessageRowFromNode(node));
      appendUniqueNodes(rows, safeQueryMessageRows(node));
    }

    return rows;
  }

  function getMessageRowFromNode(node) {
    if (safeMatches(node, MESSAGE_ROW_SELECTOR)) {
      return node;
    }

    const closest = readProperty(node, "closest");

    if (typeof closest !== "function") {
      return null;
    }

    try {
      return closest.call(node, MESSAGE_ROW_SELECTOR);
    } catch (_error) {
      return null;
    }
  }

  function safeQueryMessageRows(node) {
    const querySelectorAll = readProperty(node, "querySelectorAll");

    if (typeof querySelectorAll !== "function") {
      return [];
    }

    try {
      return toIndexedCollectionArray(querySelectorAll.call(node, MESSAGE_ROW_SELECTOR), MAX_MESSAGE_ROWS_FROM_MUTATION_NODE);
    } catch (_error) {
      return [];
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

  function readProperty(object, propertyName) {
    try {
      return object && object[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function appendUniqueNodes(target, nodes) {
    for (const node of nodes) {
      appendUniqueNode(target, node);
    }
  }

  function appendUniqueNode(target, node) {
    if (node && !target.includes(node)) {
      target.push(node);
    }
  }

  function getMessageRowKey(row) {
    try {
      const getRowSignature = readObjectProperty(guardApi, "getRowSignature");

      if (typeof getRowSignature === "function") {
        const signature = getRowSignature.call(guardApi, row);

        if (signature) {
          return `signature:${signature}`;
        }
      }
    } catch (_error) {
      // Fall back to element identity below.
    }

    if (!rowElementKeys) {
      return "";
    }

    if (!rowElementKeys.has(row)) {
      rowElementKeys.set(row, nextRowElementKey);
      nextRowElementKey += 1;
    }

    return `element:${rowElementKeys.get(row)}`;
  }

  function isHeldNewRow(row) {
    try {
      return Boolean(
        row &&
        typeof row.getAttribute === "function" &&
        row.getAttribute(HELD_NEW_ROW_ATTRIBUTE) === "true"
      );
    } catch (_error) {
      return false;
    }
  }

  function markNewRowHeld(row) {
    try {
      if (!row || typeof row.setAttribute !== "function") {
        return false;
      }

      row.setAttribute(HELD_NEW_ROW_ATTRIBUTE, "true");
      return true;
    } catch (_error) {
      return false;
    }
  }

  function unmarkNewRowHeld(row) {
    try {
      if (!row) {
        return;
      }

      if (typeof row.removeAttribute === "function") {
        row.removeAttribute(HELD_NEW_ROW_ATTRIBUTE);
        return;
      }

      if (typeof row.setAttribute === "function") {
        row.setAttribute(HELD_NEW_ROW_ATTRIBUTE, "false");
      }
    } catch (_error) {
      // Releasing other rows matters more than a single unreadable row.
    }
  }

  function clearUntrackedHolds(rows) {
    // Restored pages and cloned Gmail rows can inherit the CSS marker
    // without the corresponding entry in this script's Load queue.
    for (const row of rows) {
      if (!heldNewRows.has(row) && isHeldNewRow(row)) unmarkNewRowHeld(row);
    }
  }

  function pruneHeldNewRows(checkIdentity) {
    for (const [row, original] of heldNewRows) {
      // Gmail may reuse a connected element for a different thread or list.
      if (isNodeConnected(row) && isHeldNewRow(row)
        && getMessageRowListContainer(row) === original.container
        && (!checkIdentity || getMessageRowKey(row) === original.key)) continue;
      unmarkNewRowHeld(row);
      heldNewRows.delete(row);
    }
  }

  function isNodeConnected(node) {
    try {
      if (!node) {
        return false;
      }

      if (typeof node.isConnected === "boolean") {
        return node.isConnected;
      }

      const contains = document.documentElement && document.documentElement.contains;

      if (typeof contains === "function") {
        return contains.call(document.documentElement, node);
      }
    } catch (_error) {
      return true;
    }

    return true;
  }

  function releaseHeldNewRows() {
    const released = Array.from(heldNewRows.keys());
    for (const row of released) unmarkNewRowHeld(row);
    heldNewRows.clear();

    removeNewRowHoldBar();
    refreshNewRowBaseline();
    // The original cooldown may have elapsed before Load moved the rows
    // under a stationary pointer, for example after keyboard activation.
    notifyRowListChange(released.filter(row => isNodeConnected(row)
      && isVisibleInboxRow(row)), "noteRowsInserted");
  }

  function updateNewRowHoldBar() {
    if (!heldNewRows.size) {
      removeNewRowHoldBar();
      return true;
    }

    const controls = ensureNewRowHoldBar();
    if (!controls) return false;

    try {
      const count = heldNewRows.size;
      const label = count === 1
        ? t("inbox_one_new_message_hidden", "1 new message hidden")
        : t("inbox_new_messages_hidden", `${count} new messages hidden`, [String(count)]);
      // The bar lives inside the observed body. Avoid triggering the observer
      // again when the count has not changed.
      if (controls.count.textContent !== label) controls.count.textContent = label;
      return true;
    } catch (_error) {
      return false;
    }
  }

  function ensureNewRowHoldBar() {
    try {
      if (newRowHoldBar) {
        const { bar, count, loadButton } = newRowHoldBar;
        // If Gmail redraws the controls, reveal the mail rather than leaving
        // it hidden behind a detached button or adopting unrelated markup.
        return bar.parentNode === document.body && count.parentNode === bar
          && loadButton.parentNode === bar && !loadButton.disabled ? newRowHoldBar : null;
      }

      const bar = document.createElement("div");
      const count = document.createElement("span");
      const loadButton = document.createElement("button");

      bar.setAttribute("data-kosaji-inbox-guard-new-row-bar", "true");
      bar.setAttribute("role", "status");
      bar.setAttribute("aria-live", "polite");
      count.setAttribute("data-kosaji-inbox-guard-new-row-count", "true");
      loadButton.setAttribute("data-kosaji-inbox-guard-load-new-rows", "true");
      loadButton.setAttribute("type", "button");
      loadButton.textContent = t("button_load", "Load");

      if (typeof loadButton.addEventListener !== "function") {
        return null;
      }

      loadButton.addEventListener("click", event => {
        if (newRowHoldBar?.loadButton === loadButton && loadButton.parentNode === bar
          && bar.parentNode === document.body) handleLoadHeldRowsClick(event);
      });
      bar.appendChild(count);
      bar.appendChild(loadButton);
      document.body.appendChild(bar);
      newRowHoldBar = { bar, count, loadButton };
      return newRowHoldBar;
    } catch (_error) {
      newRowHoldBar = null;
      return null;
    }
  }

  function removeNewRowHoldBar() {
    const bar = newRowHoldBar?.bar;
    newRowHoldBar = null;

    if (!bar) {
      return;
    }

    try {
      if (typeof bar.remove === "function") {
        bar.remove();
        return;
      }

      if (bar.parentNode && typeof bar.parentNode.removeChild === "function") {
        bar.parentNode.removeChild(bar);
      }
    } catch (_error) {
      // A stale bar should not keep rows hidden.
    }
  }

  function handleLoadHeldRowsClick(event) {
    try {
      if (event && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
    } catch (_error) {
      // Loading hidden rows should continue even if event handling is odd.
    }

    releaseHeldNewRows();
  }

  function getDocumentBody() {
    try {
      return document.body || null;
    } catch (_error) {
      return null;
    }
  }

  function getDocumentReadyState() {
    try {
      return document.readyState || "";
    } catch (_error) {
      return "";
    }
  }

  function toMutationArray(mutations) {
    return toIndexedCollectionArray(mutations, MAX_MUTATION_RECORDS);
  }

  function toIndexedCollectionArray(collection, maxItems) {
    if (!collection) {
      return [];
    }

    const indexedItems = readIndexedCollectionItems(collection, maxItems);
    if (indexedItems) {
      return indexedItems;
    }

    return readIterableCollectionItems(collection, maxItems);
  }

  function readIndexedCollectionItems(collection, maxItems) {
    try {
      const length = Number(collection.length);

      if (!Number.isFinite(length)) {
        return null;
      }

      const items = [];
      const limit = Math.min(Math.max(0, length), toCollectionLimit(maxItems));

      for (let index = 0; index < limit; index += 1) {
        try {
          const item = collection[index];

          if (item) {
            items.push(item);
          }
        } catch (_error) {
          return items.length ? items : null;
        }
      }

      return items;
    } catch (_error) {
      return null;
    }
  }

  function readIterableCollectionItems(collection, maxItems) {
    let iterator;
    try {
      const iteratorMethod = collection[Symbol.iterator];

      if (typeof iteratorMethod !== "function") {
        return [];
      }

      iterator = iteratorMethod.call(collection);
    } catch (_error) {
      return [];
    }

    const items = [];
    const limit = toCollectionLimit(maxItems);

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
          items.push(step.value);
        }
      } catch (_error) {
        break;
      }
    }

    return items;
  }

  function toCollectionLimit(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
  }

  function observeRows() {
    const body = getDocumentBody();

    if (!body || observer || observerUnavailable) {
      return;
    }

    observeRetryAttempts = 0;

    try {
      observer = new MutationObserver((mutations) => {
        const mutationRecords = toMutationArray(mutations);
        const addedRows = [];
        const unclassifiedAddedNodes = [];
        const removedNodes = [];
        const removedRows = [];
        const identityChangeNodes = [];
        let rescan = mutationRecords.length === MAX_MUTATION_RECORDS;

        for (const mutation of mutationRecords) {
          const mutationAddedNodes = readMutationNodes(mutation, "addedNodes");
          const mutationAddedRows = collectMessageRowsFromNodes(mutationAddedNodes);

          appendUniqueNodes(addedRows, mutationAddedRows);
          if (!mutationAddedRows.length) {
            appendUniqueNodes(unclassifiedAddedNodes, mutationAddedNodes);
          }

          const mutationRemovedNodes = readMutationNodes(mutation, "removedNodes");
          const mutationRemovedRows = collectMessageRowsFromNodes(mutationRemovedNodes);
          if (mutationAddedNodes.length === MAX_MUTATION_NODES
            || mutationRemovedNodes.length === MAX_MUTATION_NODES
            || mutationAddedRows.length >= MAX_MESSAGE_ROWS_FROM_MUTATION_NODE
            || mutationRemovedRows.length >= MAX_MESSAGE_ROWS_FROM_MUTATION_NODE) rescan = true;
          appendUniqueNodes(removedNodes, mutationRemovedNodes);
          appendUniqueNodes(removedRows, mutationRemovedRows);
          appendUniqueNodes(identityChangeNodes, collectIdentityChangeNodes(mutation));
        }

        // A Gmail redraw can exhaust the mutation budget before the inbox
        // insertion arrives. Compare the bounded live list with the old baseline.
        const candidates = rescan ? readCurrentMessageRows() : addedRows;
        if (rescan) appendUniqueNodes(candidates, addedRows);
        clearUntrackedHolds(candidates);
        const topInsertedRows = collectInsertedTopRowCandidates(candidates);
        if (rescan) appendUniqueNodes(addedRows, topInsertedRows);
        notifyRowListChange(topInsertedRows.concat(unclassifiedAddedNodes), "noteRowsInserted");
        notifyRowListChange(removedNodes, "noteRowsRemoved");
        notifyRowListChange(identityChangeNodes, "noteRowsChanged");
        const refresh = rescan || identityChangeNodes.length > 0;
        handleNewRowHoldChanges(addedRows, removedRows, topInsertedRows, refresh);
        updateNewRowBaseline(addedRows, removedRows, refresh);
      });

      observer.observe(body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ROW_IDENTITY_ATTRIBUTES
      });
      refreshNewRowBaseline();
      syncNewRowHoldState();
    } catch (_error) {
      observer = null;
      markObserverUnavailable();
    }
  }

  function markObserverUnavailable() {
    observerUnavailable = true;
    syncContentStatus();
  }

  function scheduleObserveRows() {
    if (observer || observerUnavailable) {
      return;
    }

    if (getDocumentBody()) {
      observeRows();
      return;
    }

    if (observeRetryTimer) {
      return;
    }

    if (observeRetryAttempts >= MAX_OBSERVE_RETRIES) {
      markObserverUnavailable();
      return;
    }

    observeRetryAttempts += 1;

    try {
      observeRetryTimer = setTimeout(() => {
        observeRetryTimer = null;
        scheduleObserveRows();
      }, OBSERVE_RETRY_DELAY_MS);
    } catch (_error) {
      observeRetryTimer = null;
      observeRetryAttempts = MAX_OBSERVE_RETRIES;
      markObserverUnavailable();
    }
  }

  function install() {
    const eventTypes = ["pointerdown", "mousedown", "click", "pointermove"];
    const installedEventTypes = [];

    try {
      eventTypes.forEach((eventType) => {
        document.addEventListener(eventType, handleEvent, true);
        installedEventTypes.push(eventType);
      });
    } catch (error) {
      uninstallEventListeners(installedEventTypes);
      throw error;
    }

    loadOptions();
    watchOptions();
    syncContentStatus();
    scheduleObserveRows();
  }

  function uninstallEventListeners(eventTypes) {
    let removeEventListener = null;

    try {
      removeEventListener = document.removeEventListener;
    } catch (_error) {
      return;
    }

    if (typeof removeEventListener !== "function") {
      return;
    }

    eventTypes.forEach((eventType) => {
      try {
        removeEventListener.call(document, eventType, handleEvent, true);
      } catch (_error) {
        // A failed cleanup should not hide the original install failure.
      }
    });
  }

  install();

  if (getDocumentReadyState() === "loading") {
    try {
      document.addEventListener("DOMContentLoaded", scheduleObserveRows, { once: true });
    } catch (_error) {
      // The retry loop from install() still attempts to attach the row observer.
    }
  } else {
    scheduleObserveRows();
  }

  markInstalled();
})();
