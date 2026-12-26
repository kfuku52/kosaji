(function startKosajiReplyView() {
  "use strict";

  const INSTALL_KEY = "__KosajiReplyViewInstalled";
  const TEST_MODE_KEY = "KosajiReplyViewTestMode";
  const TEST_API_KEY = "KosajiReplyViewTest";
  const STATUS_ATTRIBUTE = "data-kosaji-reply-view";
  const TRIMMED_CONTENT_SELECTOR = ".ajR";
  const TRIMMED_TOGGLE_SELECTOR = ".ajT,.uC";
  const COMPOSE_EDITOR_SELECTOR = [
    'div[aria-label="Message Body"][contenteditable="true"]',
    'div[g_editable="true"][role="textbox"]',
    '.editable[contenteditable="true"]',
    '[contenteditable="true"][role="textbox"]'
  ].join(",");
  const COMPOSE_ROOT_SELECTOR = [
    '[role="dialog"]',
    '[gh="cm"]',
    ".M9",
    ".aoP"
  ].join(",");
  const SCAN_DELAY_MS = 60;
  const RETRY_SCAN_DELAY_MS = 180;
  const MAX_TOGGLES_PER_SCAN = 50;
  const MAX_EXPAND_ATTEMPTS = 3;
  const MAX_NEARBY_COMPOSE_ANCESTORS = 3;
  const MAX_MUTATION_RECORDS = 100;
  const MAX_MUTATION_NODES = 300;
  const fallbackOptions = Object.freeze({ autoExpandQuotedText: true, autoEditReplySubject: true });
  const toggleAttempts = typeof WeakMap === "function" ? new WeakMap() : null;
  let enabled = true;
  let quotedTextEnabled = true;
  let subjectEnabled = false;
  let subjectStatus = "disabled";
  let subjectController = null;
  let settingsReady = false;
  let settingsLimited = false;
  let settingsLoadRevision = 0;
  let observer = null;
  let observerAvailable = false;
  let scanTimer = null;
  let fullScanQueued = false;
  const pendingScanRoots = new Set();

  const testApi = Object.freeze({
    COMPOSE_EDITOR_SELECTOR,
    COMPOSE_ROOT_SELECTOR,
    TRIMMED_CONTENT_SELECTOR,
    TRIMMED_TOGGLE_SELECTOR,
    expandTrimmedContent,
    findClickTarget,
    findComposeEditor,
    isVisible,
    scanForTrimmedContent
  });

  if (readGlobalProperty(TEST_MODE_KEY)) {
    writeGlobalProperty(TEST_API_KEY, testApi);
    return;
  }

  if (readGlobalProperty(INSTALL_KEY)) {
    return;
  }

  writeGlobalProperty(INSTALL_KEY, true);
  initializeSubjectController();
  loadSettings();
  watchSettings();
  startObserver();

  function initializeSubjectController() {
    try {
      const api = readGlobalProperty("KosajiReplySubject");
      if (api && typeof api.createController === "function") {
        subjectController = api.createController({
          document,
          scheduleScan,
          onStatus(status) {
            subjectStatus = status;
            syncStatus();
          }
        });
      }
    } catch (_error) {
      subjectController = null;
    }
  }

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function writeGlobalProperty(propertyName, value) {
    try {
      globalThis[propertyName] = value;
      return true;
    } catch (_error) {
      return false;
    }
  }

  function readProperty(value, propertyName) {
    try {
      return value && value[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function getGuardApi() {
    return readGlobalProperty("Kosaji") || readGlobalProperty("KosajiInboxGuard");
  }

  function getStorageKey() {
    return readProperty(getGuardApi(), "STORAGE_KEY") || "kosajiInboxGuardOptions";
  }

  function replyOption(value, key) {
    try {
      if (value === undefined) return fallbackOptions[key];
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const option = value[key];
      if (option === undefined) return fallbackOptions[key];
      if (typeof option === "boolean") return option;
      const normalize = readProperty(getGuardApi(), "normalizeBoolean");
      return typeof normalize === "function" ? normalize(option, null) : null;
    } catch (_error) {
      return null;
    }
  }

  function applySettings(value) {
    // Missing settings use defaults. An unreadable opt-out suspends just its action.
    const quotes = replyOption(value, "autoExpandQuotedText");
    const subject = replyOption(value, "autoEditReplySubject");
    settingsLimited = quotes === null || subject === null;
    quotedTextEnabled = quotes === true;
    subjectEnabled = subject === true;
    enabled = quotedTextEnabled || subjectEnabled;
    settingsReady = true;
    if (subjectController) {
      subjectController.setEnabled(subjectEnabled);
    }
    if (subject === null || (subjectEnabled && !subjectController)) {
      subjectStatus = "limited";
    } else if (!subjectEnabled) {
      subjectStatus = "disabled";
    }

    if (enabled || hasPendingSubjectCleanup()) {
      scheduleScan(0);
    } else {
      cancelScheduledScan();
    }

    syncStatus();
  }

  function loadSettings() {
    const loadRevision = ++settingsLoadRevision;
    const storageKey = getStorageKey();

    try {
      const storage = globalThis.chrome && chrome.storage && chrome.storage.sync;

      if (!storage || typeof storage.get !== "function") {
        applySettings(null);
        return;
      }

      storage.get({ [storageKey]: fallbackOptions }, (items) => {
        const failed = hasRuntimeError();
        if (loadRevision !== settingsLoadRevision) return;
        let value;
        try {
          value = failed || !items || typeof items !== "object" || Array.isArray(items) ? null : items[storageKey];
        } catch (_error) {
          value = null;
        }
        applySettings(value);
      });
    } catch (_error) {
      applySettings(null);
    }
  }

  function watchSettings() {
    const storageKey = getStorageKey();

    try {
      const changes = globalThis.chrome && chrome.storage && chrome.storage.onChanged;

      if (!changes || typeof changes.addListener !== "function") {
        return;
      }

      changes.addListener((changeSet, areaName) => {
        try {
          if (areaName !== "sync" || !changeSet || !changeSet[storageKey]) {
            return;
          }

          const value = changeSet[storageKey].newValue;
          settingsLoadRevision += 1;
          applySettings(value);
        } catch (_error) {
          // Keep the last valid setting if Chrome delivers a malformed change.
        }
      });
    } catch (_error) {
      // Settings remain usable even if live updates are unavailable.
    }
  }

  function hasRuntimeError() {
    try {
      return Boolean(globalThis.chrome && chrome.runtime && chrome.runtime.lastError);
    } catch (_error) {
      return true;
    }
  }

  function startObserver() {
    const root = getObservationRoot();

    if (!root || typeof MutationObserver !== "function") {
      observerAvailable = false;
      syncStatus();
      return;
    }

    try {
      observer = new MutationObserver((mutations) => {
        if (!settingsReady || (!enabled && !hasPendingSubjectCleanup())) return;
        const roots = quotedTextEnabled ? scanRootsFromMutations(mutations) : [];
        if (!roots || roots.length || subjectEnabled || hasPendingSubjectCleanup()) scheduleScan(SCAN_DELAY_MS, roots);
      });
      observer.observe(root, { childList: true, subtree: true, attributes: true,
        attributeFilter: ["data-kosaji-copy-rules-pending", "hidden", "inert", "aria-hidden", "disabled", "aria-disabled"] });
      observerAvailable = true;
      syncStatus();
    } catch (_error) {
      observer = null;
      observerAvailable = false;
      syncStatus();
    }
  }

  function getObservationRoot() {
    try {
      return document.documentElement || document.body || null;
    } catch (_error) {
      return null;
    }
  }

  function scheduleScan(delay, roots) {
    queueScanRoots(roots);
    if (!settingsReady || (!enabled && !hasPendingSubjectCleanup()) || scanTimer ||
        (!hasQueuedScan() && !subjectEnabled && !hasPendingSubjectCleanup())) {
      return;
    }

    try {
      scanTimer = setTimeout(() => {
        scanTimer = null;

        if (!settingsReady || (!enabled && !hasPendingSubjectCleanup())) {
          return;
        }

        if (subjectController && observerAvailable) subjectController.scan();
        const queuedRoots = takeQueuedScanRoots();
        if (quotedTextEnabled && (!subjectController || !subjectController.isBusy())) {
          scanForTrimmedContentRoots(queuedRoots === null ? [document] : queuedRoots);
        }
      }, delay);
    } catch (_error) {
      scanTimer = null;
      setStatus("limited");
    }
  }

  function hasPendingSubjectCleanup() {
    return Boolean(subjectController && typeof subjectController.hasPendingCleanup === "function" &&
      subjectController.hasPendingCleanup());
  }

  function cancelScheduledScan() {
    const timer = scanTimer;
    scanTimer = null;
    fullScanQueued = false;
    pendingScanRoots.clear();

    if (!timer) {
      return;
    }

    try {
      if (typeof clearTimeout === "function") {
        clearTimeout(timer);
      }
    } catch (_error) {
      // The callback also rechecks the setting before touching Gmail.
    }
  }

  function scanForTrimmedContent(root) {
    return scanForTrimmedContentRoots(root ? [root] : []);
  }

  function scanForTrimmedContentRoots(roots) {
    const toggles = [];
    const seen = new Set();

    for (const root of roots) {
      appendToggle(root, toggles, seen, false);
      for (const toggle of safeQueryAll(root, TRIMMED_CONTENT_SELECTOR, MAX_TOGGLES_PER_SCAN)) {
        appendToggle(toggle, toggles, seen, true);
        if (toggles.length >= MAX_TOGGLES_PER_SCAN) break;
      }
      if (toggles.length >= MAX_TOGGLES_PER_SCAN) break;
    }

    let expanded = 0;

    for (const toggle of toggles) {
      if (expandTrimmedContent(toggle)) {
        expanded += 1;
      }
    }

    if (expanded) {
      scheduleScan(RETRY_SCAN_DELAY_MS, roots);
    }

    return expanded;
  }

  function appendToggle(value, toggles, seen, knownMatch) {
    if (
      toggles.length >= MAX_TOGGLES_PER_SCAN
      || seen.has(value)
      || (!knownMatch && !safeMatches(value, TRIMMED_CONTENT_SELECTOR))
    ) {
      return;
    }
    seen.add(value);
    toggles.push(value);
  }

  function queueScanRoots(roots) {
    if (roots === undefined) {
      fullScanQueued = true;
      pendingScanRoots.clear();
      return;
    }
    if (fullScanQueued) return;
    for (const root of Array.isArray(roots) ? roots : []) {
      if (root) pendingScanRoots.add(root);
    }
  }

  function hasQueuedScan() {
    return fullScanQueued || pendingScanRoots.size > 0;
  }

  function takeQueuedScanRoots() {
    if (fullScanQueued) {
      fullScanQueued = false;
      pendingScanRoots.clear();
      return null;
    }
    const roots = Array.from(pendingScanRoots);
    pendingScanRoots.clear();
    return roots;
  }

  function scanRootsFromMutations(mutations) {
    // A truncated batch can hide the only draft. Request one bounded document scan.
    if (readProperty(mutations, "length") > MAX_MUTATION_RECORDS) return undefined;
    const roots = new Set();
    for (const mutation of boundedItems(mutations, MAX_MUTATION_RECORDS)) {
      const target = readProperty(mutation, "target");
      const addedNodes = readProperty(mutation, "addedNodes");
      if (readProperty(addedNodes, "length") > MAX_MUTATION_NODES) return undefined;
      const toggle = safeClosest(target, TRIMMED_CONTENT_SELECTOR);
      if (toggle) roots.add(toggle);
      if (
        safeMatches(target, TRIMMED_CONTENT_SELECTOR)
        || safeQuery(target, TRIMMED_CONTENT_SELECTOR)
      ) {
        roots.add(target);
      }
      for (const node of boundedItems(addedNodes, MAX_MUTATION_NODES)) {
        if (
          safeMatches(node, TRIMMED_CONTENT_SELECTOR)
          || safeQuery(node, TRIMMED_CONTENT_SELECTOR)
        ) {
          roots.add(node);
        }
      }
    }
    return Array.from(roots);
  }

  function boundedItems(value, maximum) {
    if (!value) return [];
    const result = [];
    try {
      const length = Number(value.length);
      if (Number.isFinite(length)) {
        for (let index = 0; index < Math.min(Math.max(0, length), maximum); index += 1) {
          const item = value[index];
          if (item) result.push(item);
        }
        return result;
      }
    } catch (_error) {
      // Fall back to a bounded iterator below.
    }
    try {
      const iterator = value[Symbol.iterator]();
      for (let index = 0; index < maximum; index += 1) {
        const step = iterator.next();
        if (!step || step.done) break;
        if (step.value) result.push(step.value);
      }
    } catch (_error) {
      return result;
    }
    return result;
  }

  function canExpand(element) {
    try {
      return isVisible(element) && !element.hasAttribute("disabled") &&
        element.getAttribute("aria-disabled") !== "true" &&
        element.getAttribute("aria-expanded") !== "true" &&
        !safeClosest(element, '.a3s,.gmail_quote,blockquote,a[href]');
    } catch (_error) {
      return false;
    }
  }

  function expandTrimmedContent(toggle) {
    if (!toggle || wasAttempted(toggle) || !canExpand(toggle) || !isVisible(findComposeEditor(toggle))) {
      return false;
    }

    try {
      const clickTarget = findClickTarget(toggle);
      if (clickTarget !== toggle && !canExpand(clickTarget)) return false;
      const click = readProperty(clickTarget, "click");

      if (typeof click !== "function") {
        return false;
      }

      markAttempted(toggle);
      click.call(clickTarget);
      return true;
    } catch (_error) {
      return false;
    }
  }

  function findClickTarget(toggle) {
    try {
      const querySelector = readProperty(toggle, "querySelector");

      if (typeof querySelector !== "function") {
        return toggle;
      }

      return querySelector.call(toggle, TRIMMED_TOGGLE_SELECTOR) || toggle;
    } catch (_error) {
      return toggle;
    }
  }

  function findComposeEditor(toggle) {
    const directEditor = safeClosest(toggle, COMPOSE_EDITOR_SELECTOR);

    if (directEditor) {
      return directEditor;
    }

    const composeRoot = safeClosest(toggle, COMPOSE_ROOT_SELECTOR);
    if (composeRoot) {
      const editor = safeQuery(composeRoot, COMPOSE_EDITOR_SELECTOR);
      const boundary = '[role="dialog"],[gh="cm"]';
      return safeClosest(editor, boundary) === safeClosest(toggle, boundary) ? editor : null;
    }
    return findNearbyComposeEditor(toggle);
  }

  function findNearbyComposeEditor(toggle) {
    let ancestor = readProperty(toggle, "parentElement") || readProperty(toggle, "parentNode");

    for (let depth = 0; ancestor && depth < MAX_NEARBY_COMPOSE_ANCESTORS; depth += 1) {
      if (safeMatches(ancestor, "body,html")) break;
      const editor = safeQuery(ancestor, COMPOSE_EDITOR_SELECTOR);

      if (editor) {
        return safeClosest(editor, COMPOSE_ROOT_SELECTOR) ? null : editor;
      }

      ancestor = readProperty(ancestor, "parentElement") || readProperty(ancestor, "parentNode");
    }

    return null;
  }

  function wasAttempted(toggle) {
    try {
      return readAttemptCount(toggle) >= MAX_EXPAND_ATTEMPTS;
    } catch (_error) {
      return true;
    }
  }

  function markAttempted(toggle) {
    try {
      const attempts = readAttemptCount(toggle) + 1;

      if (toggleAttempts) {
        toggleAttempts.set(toggle, attempts);
      } else {
        toggle.__kosajiReplyAttempts = attempts;
      }
    } catch (_error) {
      // A failed marker still leaves the click attempt safely contained.
    }
  }

  function readAttemptCount(toggle) {
    try {
      const value = toggleAttempts
        ? toggleAttempts.get(toggle)
        : readProperty(toggle, "__kosajiReplyAttempts");
      const count = Number(value);
      return Number.isFinite(count) ? Math.max(0, count) : 0;
    } catch (_error) {
      return MAX_EXPAND_ATTEMPTS;
    }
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
      return Boolean(matches.call(node, selector));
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

  function isVisible(element) {
    if (!element || readProperty(element, "isConnected") === false ||
        safeClosest(element, '[hidden],[inert],[aria-hidden="true"]')) {
      return false;
    }

    try {
      if (typeof element.getAttribute === "function" && element.getAttribute("aria-hidden") === "true") {
        return false;
      }

      if (typeof element.hasAttribute === "function" && element.hasAttribute("hidden")) {
        return false;
      }

      const style = typeof getComputedStyle === "function" ? getComputedStyle(element) : null;

      if (style && (style.display === "none" || style.visibility === "hidden")) {
        return false;
      }

      if (typeof element.getBoundingClientRect === "function") {
        const rect = element.getBoundingClientRect();
        return Number(rect.width) > 0 && Number(rect.height) > 0;
      }

      return true;
    } catch (_error) {
      return false;
    }
  }

  function safeQueryAll(root, selector, maxItems) {
    try {
      if (!root || typeof root.querySelectorAll !== "function") {
        return [];
      }

      const collection = root.querySelectorAll(selector);
      const length = Math.min(Math.max(0, Number(collection && collection.length) || 0), maxItems);
      const items = [];

      for (let index = 0; index < length; index += 1) {
        if (collection[index]) {
          items.push(collection[index]);
        }
      }

      return items;
    } catch (_error) {
      return [];
    }
  }

  function setStatus(status) {
    try {
      if (document.documentElement && typeof document.documentElement.setAttribute === "function") {
        document.documentElement.setAttribute(STATUS_ATTRIBUTE, status);
      }
    } catch (_error) {
      // Diagnostics must not affect Gmail behavior.
    }
  }

  function syncStatus() {
    try {
      if (document.documentElement && typeof document.documentElement.setAttribute === "function") {
        document.documentElement.setAttribute("data-kosaji-reply-subject", subjectEnabled || subjectStatus === "limited"
          ? observerAvailable ? subjectStatus : "limited"
          : "disabled");
      }
    } catch (_error) {
      // Diagnostics never include the draft or subject contents.
    }
    if (settingsLimited) {
      setStatus("limited");
      return;
    }
    if (settingsReady && !enabled) {
      setStatus("disabled");
      return;
    }

    setStatus(observerAvailable && (!subjectEnabled || subjectStatus === "active") ? "active" : "limited");
  }
})();
