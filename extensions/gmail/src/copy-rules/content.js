(() => {
  "use strict";

  const INSTALL_KEY = "__KosajiCopyRulesContentInstalled";
  const TEST_MODE_KEY = "CopyRulesForGmailContentTestMode";
  const NOTIFICATION_STACK_SELECTOR = "[data-kosaji-notification-stack=\"true\"]";
  const STATUS_ATTRIBUTE = "data-kosaji-copy-rules";
  const ACCOUNT_STATUS_ATTRIBUTE = "data-kosaji-gmail-account-detection";
  const REPLY_SUBJECT_PENDING_ATTRIBUTE = "data-kosaji-reply-subject-pending";

  if (!readGlobalProperty(TEST_MODE_KEY) && isAlreadyInstalled()) {
    return;
  }

  const copyRulesApi = readGlobalProperty("KosajiCopyRules") || readGlobalProperty("CopyRulesForGmail");

  if (!copyRulesApi) {
    return;
  }

  const {
    SETTINGS_KEY,
    DEFAULT_SETTINGS,
    activeRulesForSettings,
    emailComparisonKey,
    hasActiveAccountDependentRules,
    isEmail,
    normalizeEmail,
    normalizeSettings,
    uniqueEmailCandidates
  } = copyRulesApi;
  const accountContextApi = readGlobalProperty("KosajiGmailAccountContext");
  const recipientReader = readGlobalProperty("KosajiRecipientState")?.createRecipientReader(copyRulesApi);
  if (!recipientReader) return;

  let settings = DEFAULT_SETTINGS;
  let settingsRevision = 0;
  let accountRevision = 0;
  let accountContext = Object.freeze({ status: "unknown", email: "", routeKey: "" });
  let accountContextSignature = "";
  let accountWarningSignature = "";
  let scanTimer = 0;
  let scanInProgress = false;
  let scanQueued = false;
  let statusTimer = 0;
  let statusMessageId = 0;
  let observer = null;
  let lastActiveComposeRoot = null;

  const SEND_CONTROL_SELECTORS = Object.freeze([
    'div[role="button"]',
    '[role="menuitem"]',
    '[role="menuitemradio"]',
    "button",
    "[aria-label]",
    "[data-tooltip]"
  ]);
  const SEND_CONTROL_SELECTOR = SEND_CONTROL_SELECTORS.join(", ");
  const SEND_COMMAND_LABEL_RE = /^(?:send|senden|enviar|envoyer|invia(?:re)?|verzenden|отправить|보내기|发送|傳送|送信(?:する)?)$/iu;
  const SEND_AND_ARCHIVE_LABEL_RE = /^(?:send\s*(?:&|and)\s*archive|senden\s+und\s+archivieren|enviar\s+(?:y\s+archivar|e\s+arquivar)|envoyer\s+et\s+archiver|invia(?:re)?\s+e\s+archivia(?:re)?|verzenden\s+en\s+archiveren|отправить\s+и\s+архивировать|보내기\s*(?:및|후)\s*(?:보관처리|보관)|发送并归档|傳送並封存|送信してアーカイブ(?:する)?)$/iu;
  const SCHEDULE_SEND_LABEL_RE = /^(?:schedule send|send later|senden planen|programar env[ií]o|programmer l['’]envoi|programma invio|verzenden plannen|запланировать отправку|보내기 예약|定时发送|排定傳送時間|送信日時を設定|予約送信|送信予約)$/iu;
  const SEND_SHORTCUT_SUFFIX_RE = /\s*[\(（][^()（）]*[\)）]\s*$/u;
  const COMPOSE_BODY_SELECTOR = [
    'div[aria-label="Message Body"][contenteditable="true"]',
    'div[g_editable="true"][role="textbox"]'
  ].join(",");
  const RECIPIENT_AREA_SELECTOR = '[name="to"], [name="cc"], [name="bcc"]';
  const MESSAGE_CONTENT_SELECTOR = '.a3s, .gmail_quote, blockquote, [contenteditable="true"], [g_editable="true"]';
  const COMPOSE_ANCHOR_SELECTOR = [
    RECIPIENT_AREA_SELECTOR,
    'input[name="subjectbox"]',
    COMPOSE_BODY_SELECTOR
  ].join(",");
  const COMPOSE_DISCOVERY_SELECTOR = `${COMPOSE_ANCHOR_SELECTOR},div[role="dialog"]`;
  const MAX_COMPOSE_ANCESTOR_DEPTH = 24;
  const MAX_COMPOSE_MUTATION_RECORDS = 100;
  const MAX_COMPOSE_MUTATION_NODES = 300;
  const MAX_RECIPIENT_DISCLOSURE_CANDIDATES = 300;
  const MAX_AUTOMATIC_APPLY_ATTEMPTS = 3;
  const AUTOMATIC_RETRY_DELAY_MS = 1200;

  const composeState = new WeakMap();
  const approvedSendControls = new WeakSet();
  const guardedComposeRoots = new WeakSet();
  const draftRecipientRoots = new WeakSet();
  const draftRecipientAddresses = new WeakMap();
  const immediatelyFocusedComposeRoots = new WeakSet();
  const pendingComposeRoots = new Set();
  let fullComposeScanQueued = false;

  if (readGlobalProperty(TEST_MODE_KEY)) {
    globalThis.CopyRulesForGmailContentTest = Object.freeze({
      addDraftRecipient,
      applyRulesToCompose,
      blockSendEvent,
      clickRecipientDisclosure,
      clickElementSafely,
      clearRecipientInput,
      dispatchRecipientInput,
      elementFromEventTarget,
      ensureRecipient,
      extractEmails,
      clickRecipientToggle,
      composeStateKey,
      findClickedSendControl,
      findComposeRoots,
      findComposeRootsFromMutations,
      findRecipientDisclosure,
      findRecipientInput,
      findPrimaryRecipientInput,
      findRecipientToggle,
      findSendControl,
      focusComposeBody,
      focusComposeRootsImmediately,
      focusComposeStartField,
      hasPrimaryRecipient,
      hasComposeBody,
      hasRecipientArea,
      isCollapsedRecipientSummary,
      isBeforeComposeBody,
      isComposeLike,
      isSendControlApproved,
      isRecipientInputDescriptor,
      isRecipientDisclosureLabel,
      isRecipientTextToggleLabel,
      isRecipientToggleLabel,
      isDisabled,
      isClickable,
      isKeyboardSendEvent,
      isSendClickEvent,
      isVisible,
      loadContentSettingsFrom,
      hasConfiguredRules,
      diagnosticStatus,
      nearestComposeRoot,
      pressEnter,
      recipientExistsForMode,
      replaySendControl,
      resolveComposeRootForSendControl,
      restoreComposeStartFocus,
      refreshAccountContext,
      runtimeLastError,
      rulesSignature,
      shouldFocusPrimaryRecipient,
      startPrimaryRecipientFocusGuard,
      shouldBlockSendForUnknownAccount,
      sleep,
      startComposeObserver,
      takeQueuedComposeRoots,
      startSendGuardListeners,
      startSettingsChangeListener,
      waitFor,
      isSendControlLabel,
      sendControlLabelKind
    });
  } else {
    globalThis.KosajiGmailRecipients = Object.freeze({ add: addDraftRecipient });
    markInstalled();
    init();
  }

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (error) {
      return undefined;
    }
  }

  function safeString(value) {
    try {
      return String(value ?? "");
    } catch (error) {
      return "";
    }
  }

  function t(messageName, fallback, substitutions) {
    try {
      const i18n = readGlobalProperty("KosajiI18n");
      return i18n && typeof i18n.t === "function"
        ? i18n.t(messageName, substitutions, fallback)
        : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function isAlreadyInstalled() {
    return Boolean(readGlobalProperty(INSTALL_KEY));
  }

  function markInstalled() {
    try {
      globalThis[INSTALL_KEY] = true;
      return true;
    } catch (error) {
      try {
        Object.defineProperty(globalThis, INSTALL_KEY, {
          configurable: true,
          value: true,
          writable: true
        });
        return true;
      } catch (innerError) {
        return false;
      }
    }
  }

  async function init() {
    startSettingsChangeListener(chrome.storage.onChanged);
    startSendGuardListeners(document);
    const loadedRevision = settingsRevision;
    const loadedSettings = await loadSettings();
    if (settingsRevision === loadedRevision) settings = loadedSettings;
    refreshAccountContext();

    syncComposeObserver();
    syncDiagnosticStatus();
    if (observer) {
      scheduleScan(100);
    }
  }

  function loadSettings() {
    return loadContentSettingsFrom(chrome.storage.sync, chrome.runtime);
  }

  function loadContentSettingsFrom(storageSync, runtime) {
    return new Promise((resolve) => {
      try {
        storageSync.get({ [SETTINGS_KEY]: DEFAULT_SETTINGS }, (items) => {
          const error = runtimeLastError(runtime);
          if (error) {
            console.warn("Copy Rules could not load settings.", error);
            resolve(normalizeContentSettings(DEFAULT_SETTINGS));
            return;
          }

          resolve(normalizeContentSettings(items && items[SETTINGS_KEY]));
        });
      } catch (error) {
        console.warn("Copy Rules could not load settings.", error);
        resolve(normalizeContentSettings(DEFAULT_SETTINGS));
      }
    });
  }

  function normalizeContentSettings(value) {
    return normalizeSettings(value, { keepEmptyRules: false });
  }

  function runtimeLastError(runtime) {
    try {
      return runtime && runtime.lastError;
    } catch (error) {
      return error;
    }
  }

  function activeRules() {
    return activeRulesForSettings(settings, accountContext.email);
  }

  function refreshAccountContext() {
    const nextContext = detectAccountContext();
    const nextSignature = `${nextContext.status}:${nextContext.email}:${nextContext.routeKey}`;

    if (nextSignature !== accountContextSignature) {
      accountContext = Object.freeze(nextContext);
      accountContextSignature = nextSignature;
      accountRevision += 1;
      accountWarningSignature = "";
    }

    setDiagnosticAttribute(ACCOUNT_STATUS_ATTRIBUTE, accountContext.status);

    return accountContext;
  }

  function setDiagnosticAttribute(attributeName, value) {
    try {
      if (document.documentElement && typeof document.documentElement.setAttribute === "function") {
        document.documentElement.setAttribute(attributeName, value);
      }
    } catch (error) {
      // Diagnostics must not affect recipient handling.
    }
  }

  function syncDiagnosticStatus() {
    setDiagnosticAttribute(STATUS_ATTRIBUTE, diagnosticStatus(settings, observer));
  }

  function diagnosticStatus(settingsValue, observerValue) {
    if (settingsValue && settingsValue.enabled === false) return "disabled";
    if (!hasConfiguredRules(settingsValue)) return "active";
    return observerValue ? "active" : "limited";
  }

  function hasConfiguredRules(settingsValue = settings) {
    const normalized = normalizeSettings(settingsValue, { keepEmptyRules: false });
    return Boolean(normalized.enabled && normalized.rules.some((rule) => rule.enabled));
  }

  function detectAccountContext() {
    try {
      if (!accountContextApi || typeof accountContextApi.detectCurrentGmailAccount !== "function") {
        return { status: "unknown", email: "", routeKey: "" };
      }

      const detected = accountContextApi.detectCurrentGmailAccount(document, globalThis.location);
      const email = normalizeEmail(detected && detected.email);
      const routeKey = safeString(detected && detected.routeKey);
      if (detected && detected.status === "found" && isEmail(email)) {
        return { status: "found", email, routeKey };
      }

      return {
        status: detected && detected.status === "ambiguous" ? "ambiguous" : "unknown",
        email: "",
        routeKey
      };
    } catch (error) {
      return { status: "unknown", email: "", routeKey: "" };
    }
  }

  function currentRuntimeRevision() {
    return `${settingsRevision}.${accountRevision}`;
  }

  function shouldBlockSendForUnknownAccount(settingsValue = settings, context = accountContext) {
    const normalized = normalizeSettings(settingsValue, { keepEmptyRules: false });
    return Boolean(
      normalized.enabled &&
      normalized.guardBeforeSend &&
      (!context || context.status !== "found") &&
      hasActiveAccountDependentRules(normalized)
    );
  }

  function scheduleScan(delay, roots) {
    queueComposeScan(roots);

    if (!fullComposeScanQueued && !pendingComposeRoots.size) {
      return;
    }

    safeClearTimeout(scanTimer, "Copy Rules could not clear compose scan timer.");
    scanTimer = safeSetTimeout(runQueuedScan, delay, "Copy Rules could not schedule compose scan.");
  }

  function queueComposeScan(roots) {
    if (roots === undefined) {
      fullComposeScanQueued = true;
      pendingComposeRoots.clear();
      return;
    }

    if (fullComposeScanQueued) {
      return;
    }

    for (const root of Array.isArray(roots) ? roots : []) {
      if (root) {
        pendingComposeRoots.add(root);
      }
    }
  }

  function takeQueuedComposeRoots() {
    if (fullComposeScanQueued) {
      fullComposeScanQueued = false;
      pendingComposeRoots.clear();
      return null;
    }

    const roots = Array.from(pendingComposeRoots);
    pendingComposeRoots.clear();
    return roots;
  }

  function hasQueuedComposeScan() {
    return fullComposeScanQueued || pendingComposeRoots.size > 0;
  }

  function startSettingsChangeListener(storageChanges) {
    return safeAddListener(
      storageChanges,
      "addListener",
      handleSettingsChanged,
      "Copy Rules could not listen for settings changes."
    );
  }

  function handleSettingsChanged(changes, areaName) {
    if (areaName !== "sync" || !changes[SETTINGS_KEY]) {
      return;
    }
    settings = normalizeContentSettings(changes[SETTINGS_KEY].newValue);
    settingsRevision += 1;
    accountWarningSignature = "";
    syncComposeObserver();
    syncDiagnosticStatus();
    if (observer) {
      scheduleScan(100);
    }
  }

  function syncComposeObserver() {
    if (!hasConfiguredRules()) {
      stopComposeObserver();
      return null;
    }
    if (!observer) {
      observer = startComposeObserver(document, globalThis.MutationObserver);
    }
    return observer;
  }

  function stopComposeObserver() {
    if (observer && typeof observer.disconnect === "function") {
      try {
        observer.disconnect();
      } catch (error) {
        console.warn("Copy Rules could not stop observing Gmail compose changes.", error);
      }
    }
    observer = null;
    safeClearTimeout(scanTimer, "Copy Rules could not clear compose scan timer.");
    scanTimer = 0;
    scanQueued = false;
    fullComposeScanQueued = false;
    pendingComposeRoots.clear();
  }

  function startSendGuardListeners(doc) {
    const clickListenerStarted = safeAddListener(
      doc,
      "addEventListener",
      "click",
      handleSendClick,
      true,
      "Copy Rules could not listen for Gmail send clicks."
    );
    const keydownListenerStarted = safeAddListener(
      doc,
      "addEventListener",
      "keydown",
      handleSendKeydown,
      true,
      "Copy Rules could not listen for Gmail send shortcuts."
    );
    const focusListenerStarted = safeAddListener(
      doc,
      "addEventListener",
      "focusin",
      rememberActiveComposeRoot,
      true,
      "Copy Rules could not track the active Gmail compose window."
    );

    return clickListenerStarted || keydownListenerStarted || focusListenerStarted;
  }

  function rememberActiveComposeRoot(event) {
    const root = nearestComposeRoot(event && event.target);
    if (root && isComposeLike(root)) {
      lastActiveComposeRoot = root;
    } else if (!safeClosest(event?.target, '[role="menu"], [role="menuitem"], [role="menuitemradio"]')) {
      lastActiveComposeRoot = null;
    }
  }

  function resolveComposeRootForSendControl(sendControl, doc = document) {
    const directRoot = nearestComposeRoot(sendControl);
    if (directRoot && isComposeLike(directRoot)) return directRoot;

    // Gmail renders its Schedule send menu outside the originating draft.
    const available = root => isVisible(root) && isComposeLike(root);
    const activeRoot = nearestComposeRoot(doc && doc.activeElement);
    if (available(activeRoot)) return activeRoot;
    if (available(lastActiveComposeRoot)) return lastActiveComposeRoot;

    const roots = findComposeRoots(doc).filter(available);
    return roots.length === 1 ? roots[0] : null;
  }

  function safeAddListener(target, methodName, ...args) {
    const warningMessage = args.pop();
    try {
      if (!target || typeof target[methodName] !== "function") {
        throw new Error("Listener target is unavailable.");
      }

      target[methodName](...args);
      return true;
    } catch (error) {
      console.warn(warningMessage, error);
      return false;
    }
  }

  function startComposeObserver(
    doc,
    ObserverConstructor,
    focusImmediately = focusComposeStartsImmediately
  ) {
    try {
      if (!doc || !doc.documentElement || typeof ObserverConstructor !== "function") {
        throw new Error("MutationObserver is unavailable.");
      }

      const nextObserver = new ObserverConstructor((mutations) => {
        if (boundedCollectionItems(mutations, MAX_COMPOSE_MUTATION_RECORDS).some(mutation => (
          safeReadProperty(mutation, "target") === doc.documentElement &&
          safeReadProperty(mutation, "attributeName") === REPLY_SUBJECT_PENDING_ATTRIBUTE
        ))) {
          if (!isSubjectTransitionPending()) {
            scheduleScan(0);
          }
          return;
        }
        const roots = findComposeRootsFromMutations(mutations);
        if (!roots.length) {
          return;
        }

        // Focus synchronously in the mutation callback. Even a zero-delay timer
        // leaves a task where immediate typing can reach Gmail's body editor.
        focusImmediately(roots);
        scheduleScan(0, roots);
      });
      if (!nextObserver || typeof nextObserver.observe !== "function") {
        throw new Error("MutationObserver observe is unavailable.");
      }

      nextObserver.observe(doc.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [REPLY_SUBJECT_PENDING_ATTRIBUTE]
      });
      if (typeof doc.addEventListener === "function") {
        doc.addEventListener("focusout", (event) => {
          if (safeMatches(event && event.target, 'input[name="subjectbox"]')) {
            // Subject editing pauses every draft, so resume every draft on blur.
            scheduleScan(0);
          }
        }, true);
      }
      return nextObserver;
    } catch (error) {
      console.warn("Copy Rules could not observe Gmail compose changes.", error);
      return null;
    }
  }

  async function runQueuedScan() {
    if (scanInProgress) {
      scanQueued = true;
      return;
    }

    scanInProgress = true;

    try {
      do {
        scanQueued = false;
        const roots = takeQueuedComposeRoots();
        await scanComposeWindows(roots);
      } while (scanQueued || hasQueuedComposeScan());
    } catch (error) {
      console.error("Copy Rules scan failed.", error);
      scheduleScan(1200);
    } finally {
      scanInProgress = false;
    }
  }

  async function scanComposeWindows(candidateRoots) {
    refreshAccountContext();
    const revision = currentRuntimeRevision();
    const roots = Array.isArray(candidateRoots) ? candidateRoots : findComposeRoots();
    warnIfAccountRulesCannotBeResolved(roots);
    const rules = activeRules();
    if (!rules.length) {
      return;
    }

    const signatureWithRevision = rulesSignature(revision, rules);

    for (const root of roots) {
      if (!isRuntimeRevisionCurrent(revision)) {
        return;
      }

      await applyRulesToCompose(root, rules, signatureWithRevision, revision);
    }
  }

  async function applyRulesToCompose(root, rules, signature, revision) {
    const stateKey = composeStateKey(root);

    if (!isRuntimeRevisionCurrent(revision) || !isVisible(root) || guardedComposeRoots.has(stateKey) || draftRecipientRoots.has(stateKey) ||
        isSubjectTransitionPending() || isSubjectEditing()) {
      return;
    }

    const state = composeState.get(stateKey);
    const sameSignature = state && state.signature === signature;
    if (sameSignature && (!state.retryAt || state.attempts >= MAX_AUTOMATIC_APPLY_ATTEMPTS ||
        Date.now() < state.retryAt)) {
      return;
    }
    if (state) {
      safeClearTimeout(state.retryTimer, "Copy Rules could not clear automatic retry timer.");
    }

    const focusPrimaryRecipient = shouldFocusPrimaryRecipient(root);
    const added = [];
    const failed = [];
    const stopFocusGuard = startPrimaryRecipientFocusGuard(
      root,
      focusPrimaryRecipient,
      () => isRuntimeRevisionCurrent(revision) && !guardedComposeRoots.has(stateKey)
    );
    const shouldContinue = () => (
      isRuntimeRevisionCurrent(revision) && !guardedComposeRoots.has(stateKey) &&
      isVisible(root) && composeStateKey(root) === stateKey && !isSubjectTransitionPending() && !isSubjectEditing()
    );
    const shouldRestoreFocus = () => (
      shouldContinue() && !stopFocusGuard.userInteracted()
    );

    setCopyRulesPending(true);
    try {
      for (const rule of rules) {
        if (!shouldContinue()) {
          return;
        }

        const result = await ensureRecipient(
          root,
          rule.mode,
          rule.recipient,
          shouldContinue,
          focusPrimaryRecipient,
          shouldRestoreFocus
        );

        if (!shouldContinue()) {
          return;
        }

        if (result === "added") {
          added.push(`${rule.mode.toUpperCase()} ${rule.recipient}`);
        } else if (result === "failed") {
          failed.push(`${rule.mode.toUpperCase()} ${rule.recipient}`);
        } else if (result === "cancelled") {
          return;
        }
      }

      await restoreComposeStartFocus(
        root,
        focusPrimaryRecipient,
        shouldRestoreFocus
      );
    } finally {
      stopFocusGuard();
      setCopyRulesPending(false);
    }

    if (!isRuntimeRevisionCurrent(revision)) {
      return;
    }

    if (!failed.length) {
      composeState.set(stateKey, { signature, at: Date.now() });
    } else {
      const attempts = sameSignature ? state.attempts + 1 : 1;
      const at = Date.now();
      const retryState = {
        signature,
        attempts,
        at,
        retryAt: at + AUTOMATIC_RETRY_DELAY_MS
      };
      composeState.set(stateKey, retryState);
      if (attempts < MAX_AUTOMATIC_APPLY_ATTEMPTS) {
        // Do not queue this root until the delay expires. Mutation-driven scans
        // can replace the ordinary scan timer or drain its queue immediately.
        retryState.retryTimer = safeSetTimeout(() => {
          if (composeState.get(stateKey) === retryState && isRuntimeRevisionCurrent(revision)) {
            scheduleScan(0, [root]);
          }
        }, AUTOMATIC_RETRY_DELAY_MS, "Copy Rules could not schedule automatic retry.");
      }
    }

    if (settings.showStatus && added.length) {
      const recipients = added.join(", ");
      showStatus(t("copy_rules_added_recipients", `Copy Rules added ${recipients}`, [recipients]));
    }
  }

  function warnIfAccountRulesCannotBeResolved(roots) {
    if (
      !roots.length ||
      accountContext.status === "found" ||
      !hasActiveAccountDependentRules(settings)
    ) {
      return;
    }

    const warningSignature = `${settingsRevision}:${accountContextSignature}`;
    if (warningSignature === accountWarningSignature) {
      return;
    }

    accountWarningSignature = warningSignature;
    showStatus(t(
      "copy_rules_account_detection_failed",
      "Copy Rules could not identify the current Gmail account. Account-specific rules were skipped."
    ));
  }

  async function ensureRecipient(
    root,
    mode,
    recipient,
    shouldContinue = alwaysContinue,
    focusPrimaryRecipient = shouldFocusPrimaryRecipient(root),
    shouldRestoreFocus = shouldContinue
  ) {
    if (!shouldContinue()) {
      return "cancelled";
    }

    if (recipientExistsForMode(root, mode, recipient)) {
      const existingInput = findRecipientInput(root, mode);
      if (
        existingInput &&
        inputValueMatchesRecipient(existingInput, recipient) &&
        !clearRecipientInput(existingInput)
      ) {
        return "failed";
      }
      return "exists";
    }

    const originalAccount = accountRevision;
    const input = await openRecipientInput(root, mode, shouldContinue, () => recipientExistsForMode(root, mode, recipient));

    // Opening a collapsed row can span a Gmail account or draft switch.
    // Refresh the cached account before exposing the configured address.
    if (accountContextSignature) refreshAccountContext();
    if (originalAccount !== accountRevision || !shouldContinue()) {
      return "cancelled";
    }

    if (recipientExistsForMode(root, mode, recipient)) {
      return "exists";
    }

    if (!input || findRecipientInput(root, mode) !== input) {
      return "failed";
    }

    if (!shouldContinue()) {
      return "cancelled";
    }

    // Do not replace an unrelated address the user is still typing.
    const pendingValue = safeGetValue(input).trim();
    if (pendingValue && !inputValueMatchesRecipient(input, recipient)) return "failed";
    if (!pendingValue && !dispatchRecipientInput(input, recipient, recipient)) return "failed";
    // Gmail can commit a chip, replace the field or change its value in an
    // input handler. Never confirm or blur a different pending recipient.
    const stillPending = () => input.isConnected !== false && inputValueMatchesRecipient(input, recipient)
      && findRecipientInput(root, mode) === input;
    if (!shouldContinue()) return "cancelled";
    if (!recipientExistsForMode(root, mode, recipient)) {
      if (!stillPending() || !pressEnter(input, () => shouldContinue() && stillPending())) return "failed";
    }

    if (focusPrimaryRecipient && shouldRestoreFocus()) {
      const primaryRecipient = findPrimaryRecipientInput(root);
      if (primaryRecipient) {
        safeFocus(primaryRecipient);
      }
    }

    await waitFor(
      () => recipientExistsForMode(root, mode, recipient),
      160,
      shouldContinue
    );

    if (!shouldContinue()) {
      return "cancelled";
    }

    let recipientCommitted = recipientExistsForMode(root, mode, recipient);

    if (!recipientCommitted && stillPending()) {
      safeBlur(input);
      await sleep(160);

      if (!shouldContinue()) {
        return "cancelled";
      }

      recipientCommitted = recipientExistsForMode(root, mode, recipient);
    }

    // A successful commit can collapse the whole row. Clear the residual
    // address only if the original input is still part of this draft.
    if (
      recipientCommitted && input.isConnected !== false &&
      inputValueMatchesRecipient(input, recipient) &&
      safeQuerySelectorAll(root, "textarea, input").includes(input) &&
      !clearRecipientInput(input)
    ) {
      return "failed";
    }

    const added = recipientCommitted;
    if (added && shouldRestoreFocus()) {
      await restoreComposeStartFocus(root, focusPrimaryRecipient, shouldRestoreFocus);
    }

    return added ? "added" : "failed";
  }

  async function openRecipientInput(root, mode, current, committed = () => false) {
    let input = findRecipientInput(root, mode);
    if (!input && current() && clickRecipientDisclosure(root)) {
      await waitFor(() => committed() || findRecipientInput(root, mode) || findRecipientToggle(root, mode), 1000, current);
      input = findRecipientInput(root, mode);
    }
    if (!input && current() && !committed() && clickRecipientToggle(root, mode)) {
      input = await waitFor(() => findRecipientInput(root, mode), 1000, current);
    }
    return input;
  }

  async function addDraftRecipient(editor, { mode, target }, current) {
    const root = nearestComposeRoot(editor);
    if (!root || root.querySelector(".a3s, .adn")) return "failed";
    const editors = root.querySelectorAll(globalThis.KosajiGmailComposeBodySelector);
    if (editors.length !== 1 || editors[0] !== editor) return "failed";
    const key = composeStateKey(root);
    const active = () => current() && root.isConnected && root.contains(editor) && !isSubjectTransitionPending() && !isSubjectEditing();
    if (!await waitFor(() => !root.ownerDocument.documentElement.hasAttribute("data-kosaji-copy-rules-pending"), 1500, active)) return "failed";
    draftRecipientRoots.add(key);
    try {
      if (isEmail(target)) return await ensureRecipient(root, mode, target, active, false, () => false);
      if (target.includes("@")) return "failed";
      const known = draftRecipientAddresses.get(editor) || new Map();
      const lookup = `${mode}:${target}`, email = known.get(lookup);
      if (email && recipientExistsForMode(root, mode, email)) return "exists";
      const input = await openRecipientInput(root, mode, active);
      if (!active() || !input || safeGetValue(input).trim()) return "failed";
      safeFocus(input);
      try {
        if (!dispatchRecipientInput(input, target, target)) return "failed";
        // Wait for suggestions to settle before deciding whether a name is unique.
        let previous = "", since = 0;
        const match = await waitFor(() => {
          if (safeGetValue(input) !== target) return null;
          const options = matchingRecipientOptions(root, input, mode, target);
          const identity = [...options.keys()].sort().join(",");
          if (identity !== previous) { previous = identity; since = Date.now(); }
          return options.size === 1 && Date.now() - since >= 300 ? options.values().next().value : null;
        }, 2000, active);
        if (!match || !active()) return "failed";
        const committed = () => recipientExistsForMode(root, mode, match.email);
        const exists = committed();
        if (!exists) {
          dispatchMousePrelude(match.option);
          if (!active()) return "cancelled";
          match.option.click();
          if (!await waitFor(committed, 1000, active)) return "failed";
        }
        known.set(lookup, match.email);
        draftRecipientAddresses.set(editor, known);
        return exists ? "exists" : "added";
      } finally {
        if (input.isConnected && safeGetValue(input) === target) clearRecipientInput(input);
      }
    } finally {
      draftRecipientRoots.delete(key);
    }
  }

  function matchingRecipientOptions(root, input, mode, target) {
    const linked = [input.getAttribute("aria-controls"), input.getAttribute("aria-owns")].filter(Boolean).join(" ").split(/\s+/).filter(Boolean);
    const row = closestRecipientRow(root, findRecipientField(root, mode) || input, mode);
    const lists = new Set([...row.querySelectorAll('[role="listbox"]'), ...linked.map(id => input.ownerDocument.getElementById(id))]);
    const nameKey = name => normalizeLabel(name.normalize("NFKC"));
    const name = nameKey(target), matches = new Map();
    const surname = /^\p{Script=Han}{2,}$/u.test(name);
    for (const list of lists) {
      if (!list?.matches('[role="listbox"]') || !isVisible(list) || list.contains(input) || list.closest('.a3s, [contenteditable="true"]') ||
          list.matches('[aria-multiselectable="true"][aria-orientation="horizontal"]')) continue;
      for (const option of list.querySelectorAll('[role="option"]')) {
        if (!isVisible(option) || isDisabled(option)) continue;
        const labels = [option.getAttribute("data-name"), option.getAttribute("aria-label"), ...(option.innerText || "").split("\n")].filter(Boolean);
        const nodes = [option, ...option.querySelectorAll('[email], [data-email], [data-hovercard-id]')];
        const emails = uniqueEmailCandidates([...nodes.flatMap(node => ["email", "data-email", "data-hovercard-id"].map(attr => node.getAttribute(attr))), ...labels].join(" "));
        if (emails.length !== 1 || !labels.some(label => {
          const key = nameKey(label);
          return key === name || key.split(" ").includes(name) || surname && key.startsWith(name);
        })) continue;
        matches.set(emailComparisonKey(emails[0]), { email: emails[0], option });
      }
    }
    return matches;
  }

  function needsSendVerification(event, root, repeat = false) {
    if (!root || !isComposeLike(root)) return false;
    refreshAccountContext();
    const checking = guardedComposeRoots.has(composeStateKey(root));
    const unknownAccount = shouldBlockSendForUnknownAccount();
    const rules = activeRules();
    // Gmail may receive later keydowns in the recipient input as focus moves.
    // Only the original press may start a check or reach Gmail's send handler.
    if (repeat) {
      if (checking || unknownAccount || rules.length) blockSendEvent(event);
      return false;
    }
    if (unknownAccount) {
      blockSendEvent(event);
      showUnknownAccountSendBlockedStatus();
      return false;
    }
    if (checking) {
      blockSendEvent(event);
      showStatus(t(
        "copy_rules_still_checking_before_send",
        "Copy Rules is still checking CC/BCC before sending..."
      ));
      return false;
    }
    if (!missingRules(root, rules).length) return false;
    blockSendEvent(event);
    return true;
  }

  function handleSendClick(event) {
    if (!settings.enabled || !settings.guardBeforeSend) {
      return;
    }

    if (!isSendClickEvent(event)) {
      return;
    }

    const sendControl = findClickedSendControl(event.target);
    if (!sendControl) {
      return;
    }

    if (approvedSendControls.has(sendControl)) {
      approvedSendControls.delete(sendControl);
      return;
    }

    const root = resolveComposeRootForSendControl(sendControl, document);
    if (!root && sendControlKind(sendControl) === "schedule" && findComposeRoots().length) {
      refreshAccountContext();
      if (shouldBlockSendForUnknownAccount() || activeRules().length) {
        blockSendEvent(event);
        showStatus(t("copy_rules_could_not_verify", "Copy Rules blocked send: could not verify CC/BCC."));
      }
      return;
    }
    if (!needsSendVerification(event, root)) return;

    const command = sendControlKind(sendControl);
    guardAndReplaySend(root, () => {
      if (sendControl.isConnected === false || findClickedSendControl(sendControl) !== sendControl ||
          sendControlKind(sendControl) !== command || resolveComposeRootForSendControl(sendControl) !== root ||
          !replaySendControl(sendControl)) {
        showStatus(t(
          "copy_rules_send_button_could_not_be_clicked",
          "Copy Rules blocked send: send button could not be clicked."
        ));
        return false;
      }
      return true;
    });
  }

  function handleSendKeydown(event) {
    if (!settings.enabled || !settings.guardBeforeSend) {
      return;
    }

    if (!isKeyboardSendEvent(event, { includeRepeat: true })) {
      return;
    }

    const root = nearestComposeRoot(event.target);
    if (!needsSendVerification(event, root, event.repeat)) return;

    guardAndReplaySend(root, () => {
      const sendControl = findSendControl(root);
      if (!sendControl || resolveComposeRootForSendControl(sendControl) !== root) {
        showStatus(t(
          "copy_rules_send_button_not_found",
          "Copy Rules blocked send: send button was not found."
        ));
        return false;
      }

      if (!replaySendControl(sendControl)) {
        showStatus(t(
          "copy_rules_send_button_could_not_be_clicked",
          "Copy Rules blocked send: send button could not be clicked."
        ));
        return false;
      }
      return true;
    });
  }

  function showUnknownAccountSendBlockedStatus() {
    showStatus(t(
      "copy_rules_account_detection_blocked_send",
      "Copy Rules blocked send because the current Gmail account could not be identified."
    ));
  }

  function replaySendControl(sendControl) {
    if (!sendControl || typeof sendControl.click !== "function") {
      return false;
    }

    approvedSendControls.add(sendControl);
    try {
      sendControl.click();
      return true;
    } catch (error) {
      console.warn("Copy Rules could not replay Gmail send.", error);
      return false;
    } finally {
      // click() dispatches synchronously. A disabled or detached control may
      // never reach the document listener. Its next click needs a fresh check.
      approvedSendControls.delete(sendControl);
    }
  }

  function isSendControlApproved(sendControl) {
    return approvedSendControls.has(sendControl);
  }

  function blockSendEvent(event) {
    callEventMethod(event, "preventDefault");
    callEventMethod(event, "stopPropagation");
    callEventMethod(event, "stopImmediatePropagation");
  }

  function callEventMethod(event, methodName) {
    if (event && typeof event[methodName] === "function") {
      event[methodName]();
    }
  }

  function isKeyboardSendEvent(event, { includeRepeat = false } = {}) {
    return Boolean(isEventLike(event) &&
      event.key === "Enter" &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      !event.isComposing &&
      (includeRepeat || !event.repeat) &&
      !event.defaultPrevented);
  }

  function isSendClickEvent(event) {
    // Modifiers do not make a send control safe to bypass recipient checks.
    return Boolean(isEventLike(event) &&
      !event.defaultPrevented &&
      (!("button" in event) || event.button === 0));
  }

  function isEventLike(value) {
    return Boolean(value && (typeof value === "object" || typeof value === "function"));
  }

  function primaryRecipientSnapshot(root) {
    const field = findRecipientField(root, "to");
    if (!field) return undefined;
    const row = closestRecipientRow(root, field, "to");
    const keys = recipientReader.committedRecipientKeys(row);
    if (!keys) return null;
    const pending = findPrimaryRecipientInput(root) || findRecipientInput(root, "to");
    return JSON.stringify([[...keys].sort(), safeGetValue(pending).trim()]);
  }

  async function guardAndReplaySend(root, replaySend) {
    refreshAccountContext();
    const rules = activeRules();
    const revision = currentRuntimeRevision();
    const stateKey = composeStateKey(root);
    // Keep this snapshot only for the pending check. Gmail can reuse the
    // dialog and toolbar for another message while expanding recipients.
    const subject = safeQuerySelector(root, 'input[name="subjectbox"]');
    const subjectValue = safeGetValue(subject);
    const bodyValue = () => safeReadProperty(stateKey, "innerHTML") ?? safeGetTextContent(stateKey);
    const originalBody = bodyValue();
    const initialFocus = document.activeElement;
    const focusMovedToAnotherDraft = () => {
      const active = document.activeElement;
      if (!active || active === initialFocus || active === document.body) return false;
      const focusedRoot = nearestComposeRoot(active);
      return isComposeLike(focusedRoot) && composeStateKey(focusedRoot) !== stateKey;
    };
    let originalTo;
    const sameRecipients = () => {
      // Expanding a collapsed reply can reveal the To row for the first time.
      // Compare addresses, not chip elements that Gmail may redraw.
      const recipients = primaryRecipientSnapshot(root);
      if (recipients === null) return false;
      if (originalTo === undefined) originalTo = recipients;
      return recipients === originalTo;
    };
    let cancelled = false;
    const current = () => !cancelled && isRuntimeRevisionCurrent(revision) && root.isConnected !== false &&
      stateKey.isConnected !== false && isVisible(stateKey) && safeMatches(stateKey, COMPOSE_BODY_SELECTOR) &&
      composeStateKey(root) === stateKey && !isSubjectTransitionPending() &&
      safeQuerySelector(root, 'input[name="subjectbox"]') === subject && safeGetValue(subject) === subjectValue &&
      bodyValue() === originalBody && !focusMovedToAnotherDraft() && sameRecipients();
    const verifiedContext = () => {
      refreshAccountContext();
      if (current() && !shouldBlockSendForUnknownAccount()) return true;
      showStatus(isRuntimeRevisionCurrent(revision)
        ? t("copy_rules_could_not_verify", "Copy Rules blocked send: could not verify CC/BCC.")
        : t("copy_rules_settings_changed_before_verification",
          "Copy Rules blocked send: settings changed before CC/BCC could be verified."));
      return false;
    };
    const missingBefore = missingRules(root, rules);

    guardedComposeRoots.add(stateKey);
    showStatus(t("copy_rules_checking_before_send", "Copy Rules is checking CC/BCC before sending..."));

    let missingAfter = missingBefore;

    try {
      for (const rule of missingBefore) {
        if (!verifiedContext()) return;
        cancelled = await ensureRecipient(root, rule.mode, rule.recipient, current) === "cancelled";
      }

      if (!verifiedContext()) return;
      missingAfter = missingRules(root, rules);
    } catch (error) {
      console.error("Copy Rules send guard failed.", error);
      showStatus(t("copy_rules_could_not_verify", "Copy Rules blocked send: could not verify CC/BCC."));
      return;
    } finally {
      guardedComposeRoots.delete(stateKey);
    }

    if (!missingAfter.length) {
      composeState.set(stateKey, { signature: rulesSignature(revision, rules), at: Date.now() });
      if (replaySend() === false) {
        return;
      }
      showStatus(t("copy_rules_verified_sending", "Copy Rules verified CC/BCC. Sending..."));
      return;
    }

    const missingLabels = missingAfter
      .map((rule) => `${rule.mode.toUpperCase()} ${rule.recipient}`)
      .join(", ");
    showStatus(t(
      "copy_rules_could_not_add_recipients",
      `Copy Rules blocked send: could not add ${missingLabels}.`,
      [missingLabels]
    ));
    scheduleScan(1200);
  }

  function missingRules(root, rules) {
    return rules.filter((rule) => !recipientExistsForMode(root, rule.mode, rule.recipient));
  }

  function rulesSignature(revision, rules) {
    const signature = rules
      .map((rule) => `${rule.mode}:${rule.recipient}`)
      .join("|");
    return `${revision}:${signature}`;
  }

  function isRuntimeRevisionCurrent(revision) {
    return revision === currentRuntimeRevision();
  }

  function alwaysContinue() {
    return true;
  }

  function findComposeRoots(doc = document) {
    const roots = new Set();
    const anchors = safeQuerySelectorAll(doc, COMPOSE_ANCHOR_SELECTOR);

    for (const anchor of anchors) {
      const root = nearestComposeRoot(anchor);
      if (root && isComposeLike(root)) {
        roots.add(root);
      }
    }

    for (const dialog of safeQuerySelectorAll(doc, 'div[role="dialog"]')) {
      if (isCompleteComposeRoot(dialog)) {
        roots.add(dialog);
      }
    }

    return Array.from(roots);
  }

  function findComposeRootsFromMutations(mutations) {
    const roots = new Set();
    const records = boundedCollectionItems(mutations, MAX_COMPOSE_MUTATION_RECORDS);

    for (const mutation of records) {
      addNearbyComposeRoots(roots, safeReadProperty(mutation, "target"), false);

      for (const node of boundedCollectionItems(
        safeReadProperty(mutation, "addedNodes"),
        MAX_COMPOSE_MUTATION_NODES
      )) {
        addNearbyComposeRoots(roots, node, true);
      }
    }

    return Array.from(roots);
  }

  function addNearbyComposeRoots(roots, node, includeDescendants) {
    const element = elementFromEventTarget(node);
    if (!element) {
      return;
    }

    const nearbyAnchor = findClosestComposeAnchor(element);
    const nearestRoot = nearbyAnchor ? nearestComposeRoot(nearbyAnchor) : null;
    if (nearestRoot && isCompleteComposeRoot(nearestRoot)) {
      roots.add(nearestRoot);
    }

    if (!includeDescendants) {
      return;
    }

    const anchors = safeMatches(element, COMPOSE_DISCOVERY_SELECTOR)
      ? [element, ...safeQuerySelectorAll(element, COMPOSE_DISCOVERY_SELECTOR)]
      : safeQuerySelectorAll(element, COMPOSE_DISCOVERY_SELECTOR);

    for (const anchor of anchors) {
      const root = nearestComposeRoot(anchor);
      if (root && isCompleteComposeRoot(root)) {
        roots.add(root);
      }
    }
  }

  function findClosestComposeAnchor(element) {
    let node = element;

    for (let depth = 0; node && depth < MAX_COMPOSE_ANCESTOR_DEPTH; depth += 1) {
      if (safeMatches(node, COMPOSE_ANCHOR_SELECTOR)) {
        return node;
      }
      node = node.parentElement;
    }

    return null;
  }

  function safeReadProperty(value, propertyName) {
    try {
      return value && value[propertyName];
    } catch (error) {
      return null;
    }
  }

  function boundedCollectionItems(collection, limit) {
    if (!collection) {
      return [];
    }

    const items = [];
    try {
      for (const item of collection) {
        if (items.length >= limit) {
          break;
        }
        if (item) {
          items.push(item);
        }
      }
    } catch (error) {
      // A malformed mutation record must not stop compose detection.
    }
    return items;
  }

  function nearestComposeRoot(anchor) {
    const anchorElement = elementFromEventTarget(anchor);
    if (!anchorElement) {
      return null;
    }

    let node = anchorElement;
    let fallback = null;

    for (let depth = 0; node && depth < MAX_COMPOSE_ANCESTOR_DEPTH; depth += 1) {
      const isExplicitComposeRoot =
        safeMatches(node, 'div[role="dialog"]') ||
        safeMatches(node, 'div[gh="cm"]') ||
        safeMatches(node, "form");
      const isCompleteRoot = isCompleteComposeRoot(node);

      if (isExplicitComposeRoot && isCompleteRoot) {
        return node;
      }

      if (!fallback && isCompleteRoot) {
        fallback = node;
      }

      node = node.parentElement;
    }

    return fallback || safeClosest(anchorElement, 'div[role="dialog"], div[gh="cm"], form');
  }

  function composeStateKey(root) {
    let node = root;

    for (let depth = 0; node && depth < 16; depth += 1) {
      if (safeMatches(node, COMPOSE_BODY_SELECTOR)) {
        return node;
      }

      const body = safeQuerySelector(node, COMPOSE_BODY_SELECTOR);
      if (body) {
        return body;
      }

      node = node.parentElement;
    }

    return root;
  }

  function isComposeLike(element) {
    if (!element) {
      return false;
    }

    return Boolean(
      safeQuerySelector(element, RECIPIENT_AREA_SELECTOR) ||
      safeQuerySelector(element, 'input[name="subjectbox"]') ||
      safeQuerySelector(element, COMPOSE_BODY_SELECTOR)
    );
  }

  function hasRecipientArea(element) {
    return Boolean(
      safeQuerySelector(element, RECIPIENT_AREA_SELECTOR) ||
      findTextToggle(element, "cc") ||
      findTextToggle(element, "bcc")
    );
  }

  function hasComposeBody(element) {
    if (safeMatches(element, COMPOSE_BODY_SELECTOR)) return true;
    if (safeMatches(element, "body, html")) return false;
    const body = safeQuerySelector(element, COMPOSE_BODY_SELECTOR);
    if (!body) return false;
    // A shared page wrapper does not own the editor of a nested draft.
    const containers = 'div[role="dialog"], div[gh="cm"]';
    const owner = safeClosest(body, containers);
    return !owner || owner === safeClosest(element, containers);
  }

  function isCompleteComposeRoot(element) {
    return hasComposeBody(element) && hasRecipientArea(element);
  }

  function isDraftControl(element) {
    return isVisible(element) && !isDisabled(element) && !safeClosest(element, MESSAGE_CONTENT_SELECTOR);
  }

  function findClickedSendControl(target) {
    let node = elementFromEventTarget(target);
    if (!node) {
      return null;
    }

    for (let depth = 0; node && depth < 8; depth += 1) {
      if (isSendControlCandidate(node) && isDraftControl(node) && isClickable(node) && isSendControl(node)) {
        return node;
      }

      node = node.parentElement;
    }

    return null;
  }

  function elementFromEventTarget(target) {
    if (!target) {
      return null;
    }

    if (typeof Element !== "undefined" && target instanceof Element) {
      return target;
    }

    return target.parentElement || null;
  }

  function findSendControl(root) {
    const candidates = [];
    const seen = new Set();
    for (const selector of SEND_CONTROL_SELECTORS) {
      for (const candidate of safeQuerySelectorAll(root, selector)) {
        if (!seen.has(candidate)) {
          seen.add(candidate);
          candidates.push(candidate);
        }
      }
    }
    for (const candidate of candidates) {
      if (
        isDraftControl(candidate) &&
        isClickable(candidate) &&
        sendControlKind(candidate) === "send"
      ) {
        return candidate;
      }
    }

    return null;
  }

  function isSendControlCandidate(element) {
    return safeMatches(element, SEND_CONTROL_SELECTOR);
  }

  function isSendControl(element) {
    return Boolean(sendControlKind(element));
  }

  function sendControlKind(element) {
    const labels = [
      safeGetAttribute(element, "aria-label"),
      safeGetAttribute(element, "data-tooltip"),
      safeGetAttribute(element, "title"),
      safeGetTextContent(element)
    ];
    for (const label of labels) {
      const kind = sendControlLabelKind(label);
      if (kind) return kind;
    }
    return null;
  }

  function isSendControlLabel(label) {
    return Boolean(sendControlLabelKind(label));
  }

  function sendControlLabelKind(label) {
    const normalized = normalizeLabel(label);

    if (!normalized) {
      return null;
    }

    const command = normalized.replace(SEND_SHORTCUT_SUFFIX_RE, "").trim();
    if (SEND_COMMAND_LABEL_RE.test(command)) return "send";
    if (SEND_AND_ARCHIVE_LABEL_RE.test(command)) return "send-archive";
    if (SCHEDULE_SEND_LABEL_RE.test(command)) return "schedule";
    return null;
  }

  function findRecipientInput(root, mode) {
    // A stale label or tooltip must never override the actual recipient row.
    const acceptsMode = input => {
      if (!isDraftControl(input) || safeGetAttribute(input, "name") === "subjectbox") return false;
      const area = safeClosest(input, RECIPIENT_AREA_SELECTOR);
      return !area || safeGetAttribute(area, "name") === mode;
    };
    const named = safeQuerySelectorAll(root, `textarea[name="${mode}"], input[name="${mode}"]:not([type="hidden"]), [name="${mode}"] input[role="combobox"]`);
    const byName = named.find(acceptsMode);
    if (byName) {
      return byName;
    }

    const candidates = safeQuerySelectorAll(root, "textarea, input");
    for (const candidate of candidates) {
      if (!acceptsMode(candidate)) {
        continue;
      }

      const descriptor = [
        safeGetAttribute(candidate, "name"),
        safeGetAttribute(candidate, "aria-label"),
        safeGetAttribute(candidate, "placeholder"),
        safeGetAttribute(candidate, "data-tooltip")
      ].join(" ").toLowerCase();

      if (isRecipientInputDescriptor(descriptor, mode)) {
        return candidate;
      }
    }

    return null;
  }

  function findPrimaryRecipientInput(root) {
    const directInput = safeQuerySelectorAll(root, 'textarea[name="to"], input[name="to"]').find(isDraftControl);
    if (directInput) {
      return directInput;
    }

    const containers = safeQuerySelectorAll(root, '[name="to"]');
    for (const container of containers) {
      const input = safeQuerySelectorAll(container, "textarea, input").find(isDraftControl);
      if (input) {
        return input;
      }
    }

    return null;
  }

  function hasPrimaryRecipient(root) {
    const field = findRecipientField(root, "to");
    if (!field) {
      return false;
    }

    const tagName = safeString(field.tagName).toLowerCase();
    const scope = tagName === "input" || tagName === "textarea"
      ? closestRecipientRow(root, field, "to")
      : field;
    if (extractEmails(safeGetTextContent(scope)).length) {
      return true;
    }

    const recipientNodes = safeQuerySelectorAll(
      scope,
      '[email], [data-email], [data-hovercard-id], [role="option"]'
    );

    return recipientNodes.some((node) => {
      if (normalizeLabel(safeGetAttribute(node, "role")) === "option") {
        return true;
      }

      return extractEmails([
        safeGetAttribute(node, "email"),
        safeGetAttribute(node, "data-email"),
        safeGetAttribute(node, "data-hovercard-id"),
        safeGetAttribute(node, "aria-label"),
        safeGetTextContent(node)
      ].join(" ")).length > 0;
    });
  }

  function isRecipientInputDescriptor(descriptor, mode) {
    if (mode === "to") return /(?:^|\s)(?:to(?: recipients)?|宛先|受信者)[:：]?(?:\s|$)/.test(normalizeLabel(descriptor));
    return isRecipientModeLabel(descriptor, mode);
  }

  function clickRecipientToggle(root, mode) {
    const toggle = findRecipientToggle(root, mode);
    return toggle ? clickElementSafely(toggle) : false;
  }

  function findRecipientToggle(root, mode) {
    return findSelectorToggle(root, mode) || findTextToggle(root, mode);
  }

  function clickRecipientDisclosure(root) {
    const disclosure = findRecipientDisclosure(root);
    return disclosure ? clickElementSafely(disclosure) : false;
  }

  function findRecipientDisclosure(root) {
    const candidates = safeQuerySelectorAll(
      root,
      '[aria-label], [data-tooltip], [title], [role="button"], button, a, [tabindex]'
    ).slice(0, MAX_RECIPIENT_DISCLOSURE_CANDIDATES);

    for (const candidate of candidates) {
      if (!isDraftControl(candidate) || !isClickable(candidate)) {
        continue;
      }

      const labels = [
        safeGetAttribute(candidate, "aria-label"),
        safeGetAttribute(candidate, "data-tooltip"),
        safeGetAttribute(candidate, "title"),
        safeGetTextContent(candidate)
      ];

      if (
        isBeforeComposeBody(candidate, root) &&
        (labels.some(isRecipientDisclosureLabel) || isCollapsedRecipientSummary(candidate))
      ) {
        return candidate;
      }
    }

    return null;
  }

  function isBeforeComposeBody(candidate, root) {
    const body = safeQuerySelector(
      root,
      COMPOSE_BODY_SELECTOR
    );

    if (!body) {
      return true;
    }

    if (candidate === body) {
      return false;
    }

    if (typeof candidate.compareDocumentPosition === "function") {
      try {
        return Boolean(candidate.compareDocumentPosition(body) & 4);
      } catch (error) {
        // Fall through to Gmail's rendered order.
      }
    }

    const candidateTop = Number(safeGetBoundingClientRect(candidate).top);
    const bodyTop = Number(safeGetBoundingClientRect(body).top);
    return Number.isFinite(candidateTop) &&
      Number.isFinite(bodyTop) &&
      candidateTop < bodyTop;
  }

  function isRecipientDisclosureLabel(label) {
    const normalized = normalizeLabel(label).replace(/[：:]$/, "");

    if (!normalized) {
      return false;
    }

    if ([
      "show details",
      "show recipient details",
      "recipient details",
      "show recipients",
      "expand recipients",
      "recipients",
      "to recipients",
      "to",
      "詳細を表示",
      "宛先の詳細",
      "宛先を表示",
      "宛先",
      "受信者の詳細",
      "受信者",
      "mostrar detalles",
      "afficher les détails",
      "details anzeigen",
      "세부정보 표시",
      "받는사람",
      "显示详细信息",
      "顯示詳細資料"
    ].includes(normalized)) {
      return true;
    }

    return /^to\s+\S/.test(normalized) ||
      /^(?:宛先|受信者)[：:]\s*\S/.test(normalized) ||
      /^(?:宛先|受信者)(?:の詳細)?(?:を表示|を展開)$/.test(normalized);
  }

  function isCollapsedRecipientSummary(candidate) {
    const rawTabIndex = safeGetAttribute(candidate, "tabindex");
    const tabIndex = Number(rawTabIndex);
    if (rawTabIndex === null || !Number.isFinite(tabIndex) || tabIndex < 0) {
      return false;
    }

    const role = normalizeLabel(safeGetAttribute(candidate, "role"));
    if (role && role !== "button") {
      return false;
    }

    const text = normalizeLabel(safeGetTextContent(candidate));
    if (!text || text.length > 500) {
      return false;
    }

    const classNames = String(safeGetAttribute(candidate, "class") || "")
      .split(/\s+/)
      .filter(Boolean);
    if (classNames.includes("aoD")) {
      return true;
    }

    const hasAddress = extractEmails(text).length > 0 ||
      /(?:^|[\s(])(?:[a-z0-9-]+\.)+[a-z]{2,}(?=[\s)）、,]|$)/i.test(text);
    const hasRecipientCount = /(?:他|ほか)\s*\d+\s*人/.test(text) ||
      /\b(?:and|plus)\s+\d+\s+(?:more|others?)\b/i.test(text) ||
      /\b(?:cc|bcc)\s*\d+\b/i.test(text);

    return hasAddress || hasRecipientCount;
  }

  function clickElementSafely(element) {
    try {
      safeFocus(element);
      dispatchMousePrelude(element);

      if (typeof element.click !== "function") {
        throw new Error("Click is unavailable.");
      }

      element.click();
      return true;
    } catch (error) {
      console.warn("Copy Rules could not click a Gmail control.", error);
      return false;
    }
  }

  function dispatchMousePrelude(element) {
    if (!element || typeof element.dispatchEvent !== "function") {
      return;
    }

    const rect = safeGetBoundingClientRect(element);
    const clientX = Number.isFinite(Number(rect.left)) && Number.isFinite(Number(rect.width))
      ? Number(rect.left) + Number(rect.width) / 2
      : 0;
    const clientY = Number.isFinite(Number(rect.top)) && Number.isFinite(Number(rect.height))
      ? Number(rect.top) + Number(rect.height) / 2
      : 0;
    const common = {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX,
      clientY,
      composed: true,
      view: window
    };

    if (typeof PointerEvent === "function") {
      element.dispatchEvent(new PointerEvent("pointerdown", {
        ...common,
        buttons: 1,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse"
      }));
    }

    if (typeof MouseEvent === "function") {
      element.dispatchEvent(new MouseEvent("mousedown", { ...common, buttons: 1 }));
    }

    if (typeof PointerEvent === "function") {
      element.dispatchEvent(new PointerEvent("pointerup", {
        ...common,
        buttons: 0,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse"
      }));
    }

    if (typeof MouseEvent === "function") {
      element.dispatchEvent(new MouseEvent("mouseup", { ...common, buttons: 0 }));
    }
  }

  function findSelectorToggle(root, mode) {
    const candidates = safeQuerySelectorAll(root, "[aria-label], [data-tooltip], [title]");

    for (const element of candidates) {
      if (!isDraftControl(element) || !isClickable(element)) {
        continue;
      }

      const label = [
        safeGetAttribute(element, "aria-label"),
        safeGetAttribute(element, "data-tooltip"),
        safeGetAttribute(element, "title")
      ].join(" ");

      if (isRecipientToggleLabel(label, mode)) {
        return element;
      }
    }

    return null;
  }

  function isRecipientToggleLabel(label, mode) {
    return isRecipientModeLabel(label, mode);
  }

  function isRecipientModeLabel(label, mode) {
    const normalized = normalizeLabel(label);

    if (!normalized) {
      return false;
    }

    if (mode === "cc") {
      const looksLikeCc = /\bcc\b/.test(normalized) || normalized.includes("carbon copy");
      const looksLikeBcc = /\bbcc\b/.test(normalized) || normalized.includes("blind carbon copy");
      return looksLikeCc && !looksLikeBcc;
    }

    if (mode === "bcc") {
      return /\bbcc\b/.test(normalized) || normalized.includes("blind carbon copy");
    }

    return false;
  }

  function findTextToggle(root, mode) {
    const candidates = safeQuerySelectorAll(root, "span, div, button, a");
    for (const candidate of candidates) {
      if (!isDraftControl(candidate) || !isClickable(candidate)) {
        continue;
      }

      if (isRecipientTextToggleLabel(safeGetTextContent(candidate), mode)) {
        return candidate;
      }
    }

    return null;
  }

  function isRecipientTextToggleLabel(text, mode) {
    const normalized = normalizeLabel(text);

    if (mode === "cc") {
      return normalized === "cc" || normalized === "carbon copy";
    }

    if (mode === "bcc") {
      return normalized === "bcc" || normalized === "blind carbon copy";
    }

    return false;
  }

  function normalizeLabel(value) {
    return String(value || "")
      .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function recipientExistsForMode(root, mode, email) {
    const field = findRecipientField(root, mode);
    return Boolean(field && recipientReader.hasCommittedRecipient(closestRecipientRow(root, field, mode), email));
  }

  function findRecipientField(root, mode) {
    const modeContainers = safeQuerySelectorAll(root, `[name="${mode}"]`);
    let collapsed = null;
    for (const container of modeContainers) {
      if (isDisabled(container) || safeClosest(container, MESSAGE_CONTENT_SELECTOR)) continue;
      if (isVisible(container)) return container;
      collapsed ??= container;
    }

    // Gmail can collapse the row after committing a chip. Never let a stale
    // hidden copy authorize a send while a replacement row is being edited.
    return findRecipientInput(root, mode) || collapsed;
  }

  function closestRecipientRow(root, field, mode) {
    // PeopleKit can put To and Bcc containers in the same rendered row.
    // A named container is already the boundary; its parent is too broad.
    if (safeGetAttribute(field, "name") === mode && !/^(?:input|textarea)$/i.test(field.tagName)) return field;
    let node = field.parentElement;
    // A bare input may share its parent with To, Cc, Bcc or the editor.
    // Only widen the scope after checking that parent.
    let best = field;
    const otherModes = ["to", "cc", "bcc"].filter((candidate) => candidate !== mode);

    for (let depth = 0; node && depth < 8; depth += 1) {
      if (safeQuerySelector(node, COMPOSE_BODY_SELECTOR) ||
          otherModes.includes(safeGetAttribute(node, "name")) ||
          otherModes.some(candidate => safeQuerySelector(node, `[name="${candidate}"]`))) break;
      if (depth === 0 || safeQuerySelector(node, `[name="${mode}"]`)) best = node;
      if (node === root || safeGetAttribute(node, "name") === mode) break;
      node = node.parentElement;
    }

    return best;
  }

  function inputValueMatchesRecipient(input, recipient) {
    return emailComparisonKey(safeGetValue(input)) === emailComparisonKey(recipient);
  }

  function extractEmails(text) {
    return uniqueEmailCandidates(text);
  }

  function dispatchRecipientInput(input, value, data) {
    try {
      setInputValue(input, value);
      input.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        data,
        inputType: "insertText"
      }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    } catch (error) {
      console.warn("Copy Rules could not dispatch recipient input.", error);
      return false;
    }
  }

  function clearRecipientInput(input) {
    try {
      setInputValue(input, "");
      input.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        data: null,
        inputType: "deleteContentBackward"
      }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return safeGetValue(input) === "";
    } catch (error) {
      console.warn("Copy Rules could not clear a committed recipient input.", error);
      return false;
    }
  }

  function setInputValue(input, value) {
    const proto = input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");

    if (descriptor && descriptor.set) {
      descriptor.set.call(input, value);
    } else {
      input.value = value;
    }
  }

  function pressEnter(element, shouldContinue = alwaysContinue) {
    try {
      for (const type of ["keydown", "keypress", "keyup"]) {
        if (!shouldContinue()) break;
        element.dispatchEvent(new KeyboardEvent(type, {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13
        }));
      }
      return true;
    } catch (error) {
      console.warn("Copy Rules could not dispatch recipient Enter key.", error);
      return false;
    }
  }

  function safeFocus(element) {
    if (!element || typeof element.focus !== "function") {
      return;
    }

    try {
      element.focus();
    } catch (error) {
      console.warn("Copy Rules could not focus a Gmail field.", error);
    }
  }

  function focusComposeBody(root) {
    const body = safeQuerySelector(root, COMPOSE_BODY_SELECTOR);
    if (!body || !isVisible(body)) {
      return false;
    }

    safeFocus(body);
    return true;
  }

  function shouldFocusPrimaryRecipient(root) {
    return Boolean(findRecipientField(root, "to") && !hasPrimaryRecipient(root));
  }

  function focusComposeStartsImmediately(roots = findComposeRoots()) {
    if (!activeRules().length) {
      return 0;
    }

    return focusComposeRootsImmediately(roots);
  }

  function focusComposeRootsImmediately(
    roots,
    focusedRoots = immediatelyFocusedComposeRoots
  ) {
    if (isSubjectTransitionPending() || isSubjectEditing()) {
      return 0;
    }
    let focusedCount = 0;

    for (const root of Array.isArray(roots) ? roots : []) {
      const stateKey = composeStateKey(root);
      if (
        !stateKey ||
        focusedRoots.has(stateKey) ||
        !isVisible(root)
      ) {
        continue;
      }

      if (focusComposeStartField(root, shouldFocusPrimaryRecipient(root))) {
        focusedRoots.add(stateKey);
        focusedCount += 1;
      }
    }

    return focusedCount;
  }

  function startPrimaryRecipientFocusGuard(
    root,
    enabled,
    shouldContinue = alwaysContinue
  ) {
    if (!enabled) {
      return createInactiveFocusGuardStop();
    }

    const ownerDocument = (root && root.ownerDocument) || readGlobalProperty("document");
    if (
      !ownerDocument ||
      typeof ownerDocument.addEventListener !== "function" ||
      typeof ownerDocument.removeEventListener !== "function"
    ) {
      return createInactiveFocusGuardStop();
    }

    let active = true;
    let redirecting = false;
    let userInteracted = false;

    const stop = () => {
      if (!active) {
        return;
      }

      active = false;
      try {
        ownerDocument.removeEventListener("focusin", handleFocusIn, true);
        ownerDocument.removeEventListener("pointerdown", handlePointerDown, true);
      } catch (error) {
        // Focus protection is best-effort and must not interrupt compose handling.
      }
    };

    const handlePointerDown = (event) => {
      if (event && event.isTrusted) {
        userInteracted = true;
        stop();
      }
    };

    const handleFocusIn = (event) => {
      if (!active || redirecting || !shouldContinue()) {
        return;
      }

      const target = elementFromEventTarget(event && event.target);
      const body = safeQuerySelector(root, COMPOSE_BODY_SELECTOR);
      const recipientInput = isComposeRecipientInput(root, target);
      if (target !== body && !recipientInput) {
        return;
      }

      let primaryRecipient = findPrimaryRecipientInput(root);
      if (target === primaryRecipient) {
        return;
      }

      redirecting = true;
      try {
        if (!primaryRecipient) {
          const disclosure = findRecipientDisclosure(root);
          if (disclosure) {
            clickElementSafely(disclosure);
            primaryRecipient = findPrimaryRecipientInput(root);
          }
        }

        if (primaryRecipient) {
          safeFocus(primaryRecipient);
        }
      } finally {
        redirecting = false;
      }
    };

    try {
      ownerDocument.addEventListener("focusin", handleFocusIn, true);
      ownerDocument.addEventListener("pointerdown", handlePointerDown, true);
    } catch (error) {
      stop();
    }

    stop.userInteracted = () => userInteracted;
    return stop;
  }

  function createInactiveFocusGuardStop() {
    const stop = () => {};
    stop.userInteracted = () => false;
    return stop;
  }

  function isComposeRecipientInput(root, target) {
    if (!target) {
      return false;
    }

    for (const mode of ["to", "cc", "bcc"]) {
      const containers = safeQuerySelectorAll(root, `[name="${mode}"]`);
      for (const container of containers) {
        if (safeQuerySelectorAll(container, "input, textarea").includes(target)) {
          return true;
        }
      }
    }

    return false;
  }

  function focusComposeStartField(
    root,
    focusPrimaryRecipient = shouldFocusPrimaryRecipient(root)
  ) {
    if (isSubjectTransitionPending() || isSubjectEditing()) {
      return false;
    }
    const primaryRecipient = focusPrimaryRecipient ? findPrimaryRecipientInput(root) : null;
    if (primaryRecipient) {
      safeFocus(primaryRecipient);
      return true;
    }

    return focusComposeBody(root);
  }

  async function restoreComposeStartFocus(
    root,
    focusPrimaryRecipient,
    shouldContinue = alwaysContinue
  ) {
    if (!shouldContinue() || isSubjectTransitionPending() || isSubjectEditing()) {
      return false;
    }
    if (!focusPrimaryRecipient) {
      return focusComposeBody(root);
    }

    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (!shouldContinue()) {
        return false;
      }

      let primaryRecipient = findPrimaryRecipientInput(root);
      if (!primaryRecipient) {
        const disclosure = findRecipientDisclosure(root) || await waitFor(
          () => findRecipientDisclosure(root),
          300,
          shouldContinue
        );

        if (disclosure && shouldContinue() && clickElementSafely(disclosure)) {
          primaryRecipient = await waitFor(
            () => findPrimaryRecipientInput(root),
            500,
            shouldContinue
          );
        }
      }

      if (primaryRecipient) {
        safeFocus(primaryRecipient);
        await sleep(100);

        if (isElementFocused(primaryRecipient) && findPrimaryRecipientInput(root) === primaryRecipient) {
          await sleep(150);
          if (isElementFocused(primaryRecipient) && findPrimaryRecipientInput(root) === primaryRecipient) {
            return true;
          }
        }
      } else {
        await sleep(100);
      }
    }

    const primaryRecipient = findPrimaryRecipientInput(root);
    if (primaryRecipient) {
      safeFocus(primaryRecipient);
      return true;
    }

    return false;
  }

  function isSubjectEditing() {
    return safeMatches(safeReadProperty(readGlobalProperty("document"), "activeElement"), 'input[name="subjectbox"]');
  }

  function isSubjectTransitionPending() {
    const root = safeReadProperty(readGlobalProperty("document"), "documentElement");
    return safeGetAttribute(root, REPLY_SUBJECT_PENDING_ATTRIBUTE) === "true";
  }

  function setCopyRulesPending(pending) {
    try {
      const root = safeReadProperty(readGlobalProperty("document"), "documentElement");
      if (!root) {
        return;
      }
      if (pending) {
        root.setAttribute("data-kosaji-copy-rules-pending", "true");
      } else {
        root.removeAttribute("data-kosaji-copy-rules-pending");
      }
    } catch (_error) {
      // A coordination marker must never affect recipient verification.
    }
  }

  function isElementFocused(element) {
    try {
      const ownerDocument = element && element.ownerDocument;
      if (ownerDocument && "activeElement" in ownerDocument) {
        return ownerDocument.activeElement === element;
      }

      const currentDocument = readGlobalProperty("document");
      return !currentDocument || !("activeElement" in currentDocument) || currentDocument.activeElement === element;
    } catch (error) {
      return false;
    }
  }

  function safeBlur(element) {
    if (!element || typeof element.blur !== "function") {
      return;
    }

    try {
      element.blur();
    } catch (error) {
      console.warn("Copy Rules could not blur a Gmail recipient field.", error);
    }
  }

  function waitFor(callback, timeoutMs, shouldContinue = alwaysContinue) {
    const startedAt = Date.now();

    return new Promise((resolve) => {
      const tick = () => {
        if (!shouldContinue()) {
          resolve(null);
          return;
        }

        const value = callback();
        if (value) {
          resolve(value);
          return;
        }

        if (Date.now() - startedAt >= timeoutMs) {
          resolve(null);
          return;
        }

        const timerId = safeSetTimeout(tick, 50, "Copy Rules could not schedule recipient wait.");
        if (!timerId) {
          resolve(null);
        }
      };

      tick();
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => {
      const timerId = safeSetTimeout(resolve, ms, "Copy Rules could not schedule recipient delay.");
      if (!timerId) {
        resolve();
      }
    });
  }

  function safeSetTimeout(callback, delay, warningMessage) {
    try {
      return window.setTimeout(callback, delay);
    } catch (error) {
      console.warn(warningMessage, error);
      return 0;
    }
  }

  function safeClearTimeout(timerId, warningMessage) {
    if (!timerId || typeof window.clearTimeout !== "function") {
      return;
    }

    try {
      window.clearTimeout(timerId);
    } catch (error) {
      console.warn(warningMessage, error);
    }
  }

  function isVisible(element) {
    if (!element || !(element instanceof Element) || element.isConnected === false ||
        safeClosest(element, '[hidden], [inert], [aria-hidden="true"]')) {
      return false;
    }

    const style = safeGetComputedStyle(element);
    const rect = safeGetBoundingClientRect(element);
    if (!style) {
      return false;
    }

    return style.visibility !== "hidden" &&
      style.display !== "none" &&
      rect.width > 0 &&
      rect.height > 0;
  }

  function safeGetComputedStyle(element) {
    try {
      return window.getComputedStyle(element);
    } catch (error) {
      return null;
    }
  }

  function safeGetBoundingClientRect(element) {
    try {
      return element.getBoundingClientRect();
    } catch (error) {
      return { width: 0, height: 0 };
    }
  }

  function isDisabled(element) {
    if (!element) {
      return false;
    }

    return Boolean(
      element.disabled ||
      (typeof element.hasAttribute === "function" && element.hasAttribute("disabled")) ||
      isAriaDisabled(element)
    );
  }

  function isAriaDisabled(element) {
    const rawValue = safeGetAttribute(element, "aria-disabled") || "";
    const value = String(rawValue).trim().toLowerCase();
    return value === "true" || value === "1";
  }

  function isClickable(element) {
    if (!element || typeof element.getAttribute !== "function") {
      return false;
    }

    const role = safeGetAttribute(element, "role");
    const tagName = String(element.tagName || "").toLowerCase();
    return role === "button" ||
      role === "link" ||
      role === "menuitem" ||
      role === "menuitemradio" ||
      tagName === "button" ||
      tagName === "a" ||
      element.tabIndex >= 0 ||
      (safeGetComputedStyle(element) || {}).cursor === "pointer";
  }

  function safeGetAttribute(element, name) {
    if (!element || typeof element.getAttribute !== "function") {
      return null;
    }

    try {
      return element.getAttribute(name);
    } catch (error) {
      return null;
    }
  }

  function safeQuerySelector(root, selector) {
    if (!root || typeof root.querySelector !== "function") {
      return null;
    }

    try {
      return root.querySelector(selector);
    } catch (error) {
      return null;
    }
  }

  function safeQuerySelectorAll(root, selector) {
    if (!root || typeof root.querySelectorAll !== "function") {
      return [];
    }

    try {
      return Array.from(root.querySelectorAll(selector));
    } catch (error) {
      return [];
    }
  }

  function safeMatches(element, selector) {
    if (!element || typeof element.matches !== "function") {
      return false;
    }

    try {
      return element.matches(selector);
    } catch (error) {
      return false;
    }
  }

  function safeClosest(element, selector) {
    if (!element || typeof element.closest !== "function") {
      return null;
    }

    try {
      return element.closest(selector);
    } catch (error) {
      return null;
    }
  }

  function safeGetTextContent(element) {
    try {
      const value = element && element.textContent;
      return value ? value : "";
    } catch (error) {
      return "";
    }
  }

  function safeGetValue(element) {
    try {
      const value = element && element.value;
      return value ? value : "";
    } catch (error) {
      return "";
    }
  }

  function showStatus(message) {
    const messageId = ++statusMessageId;
    let status = document.getElementById("kosaji-copy-rules-status");
    if (!status) {
      status = document.createElement("div");
      status.id = "kosaji-copy-rules-status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.setAttribute("aria-atomic", "true");
      const notificationHost = getNotificationStack() || document.documentElement;
      notificationHost.appendChild(status);
    }

    status.textContent = message;
    status.classList.add("is-visible");
    safeClearTimeout(statusTimer, "Copy Rules could not clear status timer.");
    statusTimer = safeSetTimeout(() => {
      if (statusMessageId === messageId) {
        status.classList.remove("is-visible");
        status.textContent = "";
      }
    }, 3600, "Copy Rules could not schedule status cleanup.");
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
    } catch (error) {
      return null;
    }
  }

})();
