(function initKosajiGithubContent() {
  "use strict";

  const INSTALL_KEY = "__KosajiGithubContentInstalled";
  const STATUS_ATTRIBUTE = "data-kosaji-timeline-loader";
  const LOAD_COUNT_ATTRIBUTE = "data-kosaji-timeline-load-count";
  const ITEM_COUNT_ATTRIBUTE = "data-kosaji-timeline-item-count";
  const SCROLL_STATUS_ATTRIBUTE = "data-kosaji-scroll-to-latest";
  const CONTROL_ID = "kosaji-timeline-controls";
  const FALLBACK_ITEMS_PER_LOAD = 50;
  const HARD_LOAD_LIMIT = 200;
  const MAX_SCROLL_ATTEMPTS = 8;
  const LOAD_PROGRESS_TIMEOUT_MS = 5000;
  const MUTATION_CHECK_LIMIT = 200;
  const settingsApi = readGlobalProperty("KosajiGithubSettings");
  const timelineApi = readGlobalProperty("KosajiGithubTimeline");

  if (
    readGlobalProperty(INSTALL_KEY) ||
    !settingsApi ||
    !timelineApi ||
    typeof settingsApi.normalizeSettings !== "function" ||
    typeof settingsApi.syncStorageGetKeys !== "function" ||
    typeof settingsApi.settingsFromStorage !== "function" ||
    typeof settingsApi.hasSyncSettingChange !== "function" ||
    typeof timelineApi.containsRelevantTimelineNode !== "function" ||
    typeof timelineApi.filterLoadButtons !== "function" ||
    typeof timelineApi.findLoadButtons !== "function" ||
    typeof timelineApi.findNextLoadButton !== "function" ||
    typeof timelineApi.findNextLoadButtonFrom !== "function" ||
    typeof timelineApi.findPaginationElements !== "function" ||
    typeof timelineApi.hasLoadButtonIn !== "function" ||
    typeof timelineApi.isTimelineElement !== "function" ||
    typeof timelineApi.findLatestComment !== "function" ||
    typeof timelineApi.readRemainingItemCountFrom !== "function"
  ) {
    return;
  }

  try {
    globalThis[INSTALL_KEY] = true;
  } catch (_error) {
    return;
  }

  let settingsRead = 0;
  let settingsState = "loading";
  let activeSettings = settingsApi.normalizeSettings(null);
  let anchorAttemptCount = 0;
  let anchorFollowActive = false;
  let expandedItems = 0;
  let clickHistory = new WeakMap();
  let currentUrl = "";
  let didAlignIssueCommentAnchor = false;
  let didScrollToLatest = false;
  let countedRemainingItems = null;
  let lastPanelStatus = "limit";
  let lastRemainingItems = null;
  let loadCount = 0;
  let loadButtonSnapshot = null;
  let manualBatchOverride = null;
  let manualOperation = null;
  let panelElements = null;
  let paginationElementSnapshot = null;
  let pendingLoadButton = null;
  let pendingLoadStartedAt = null;
  let pendingRemainingItems = null;
  let unavailableSince = null;
  let pauseReason = null;
  let scrollAttemptCount = 0;
  let scrollFollowActive = false;
  let userScrollUrl = null;
  let timer = null;
  let timerRunAt = null;

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function t(messageName, fallback) {
    try {
      return chrome.i18n.getMessage(messageName) || fallback;
    } catch (_error) {
      return fallback;
    }
  }

  function setRootAttribute(name, value) {
    try {
      document.documentElement.setAttribute(name, String(value));
    } catch (_error) {
      // Runtime status is optional and must not interrupt expansion.
    }
  }

  function setStatus(status) {
    setRootAttribute(STATUS_ATTRIBUTE, status);
    setRootAttribute(LOAD_COUNT_ATTRIBUTE, loadCount);
    setRootAttribute(ITEM_COUNT_ATTRIBUTE, expandedItems);
  }

  function setScrollStatus(status) {
    setRootAttribute(SCROLL_STATUS_ATTRIBUTE, status);
  }

  function clearScheduledScan() {
    if (timer === null) {
      return;
    }

    try {
      clearTimeout(timer);
    } catch (_error) {
      // The next mutation or navigation event can schedule another scan.
    }
    timer = null;
    timerRunAt = null;
  }

  function removeControlPanel() {
    if (!panelElements) {
      return;
    }

    try {
      panelElements.root.remove();
    } catch (_error) {
      // GitHub may already have replaced the surrounding timeline node.
    }
    panelElements = null;
    paginationElementSnapshot = null;
  }

  function resetForNavigation() {
    let nextUrl = "";

    try {
      nextUrl = location.href;
    } catch (_error) {
      return;
    }

    if (nextUrl === currentUrl) {
      return;
    }

    const fragmentOnly = currentUrl.split("#", 1)[0] === nextUrl.split("#", 1)[0];
    currentUrl = nextUrl;
    if (userScrollUrl !== nextUrl) userScrollUrl = null;
    anchorAttemptCount = 0;
    anchorFollowActive = false;
    didAlignIssueCommentAnchor = false;
    scrollFollowActive = false;
    // A comment permalink changes the scroll target within the same timeline.
    // Keep both the load budget and any user-requested batch in progress.
    if (fragmentOnly) return;

    expandedItems = 0;
    clickHistory = new WeakMap();
    didScrollToLatest = false;
    countedRemainingItems = null;
    lastPanelStatus = "limit";
    lastRemainingItems = null;
    loadCount = 0;
    loadButtonSnapshot = null;
    manualBatchOverride = null;
    manualOperation = null;
    resetLoadWait();
    pauseReason = null;
    scrollAttemptCount = 0;
    clearScheduledScan();
    removeControlPanel();
  }

  function isEligiblePage() {
    try {
      return timelineApi.isConversationPath(location.pathname);
    } catch (_error) {
      return false;
    }
  }

  function scheduleScan(delay = 0) {
    const safeDelay = Math.max(0, Number(delay) || 0);
    const runAt = Date.now() + safeDelay;
    if (timer !== null && timerRunAt !== null && timerRunAt <= runAt) {
      return;
    }

    clearScheduledScan();
    try {
      const nextTimer = setTimeout(() => {
        if (timer !== nextTimer) {
          return;
        }
        timer = null;
        timerRunAt = null;
        scan();
      }, safeDelay);
      timer = nextTimer;
      timerRunAt = runAt;
    } catch (_error) {
      timer = null;
      timerRunAt = null;
    }
  }

  function hasExplicitAnchor() {
    try {
      return Boolean(location.hash);
    } catch (_error) {
      return false;
    }
  }

  function readIssueCommentAnchorId() {
    try {
      const decodedHash = decodeURIComponent(location.hash);
      const match = /^#(issuecomment-\d+)$/.exec(decodedHash);
      return match ? match[1] : null;
    } catch (_error) {
      return null;
    }
  }

  function maybeAlignIssueCommentAnchor(anchorId, forceAlignment = false) {
    if (userScrollUrl === currentUrl) {
      setScrollStatus("interrupted");
      return false;
    }
    setScrollStatus("skipped-anchor");
    if (didAlignIssueCommentAnchor && !forceAlignment) {
      return true;
    }

    let target = null;
    try {
      target = document.getElementById(anchorId);
    } catch (_error) {
      return false;
    }

    if (!timelineApi.isTimelineElement(target) || typeof target.scrollIntoView !== "function") {
      anchorAttemptCount += 1;
      if (anchorAttemptCount < MAX_SCROLL_ATTEMPTS) {
        scheduleScan(250);
      }
      return false;
    }

    try {
      target.scrollIntoView({
        behavior: "instant",
        block: "center",
        inline: "nearest"
      });
      didAlignIssueCommentAnchor = true;
      return true;
    } catch (_error) {
      return false;
    }
  }

  function maybeScrollToLatest(forceAlignment = false) {
    if (settingsState !== "ready" || !activeSettings.autoScrollToLatestEnabled) {
      setScrollStatus("disabled");
      return false;
    }
    if (userScrollUrl === currentUrl) {
      setScrollStatus("interrupted");
      return false;
    }
    if (hasExplicitAnchor()) {
      didScrollToLatest = true;
      setScrollStatus("skipped-anchor");
      return false;
    }
    if (didScrollToLatest && !forceAlignment) {
      return true;
    }
    const latestComment = timelineApi.findLatestComment(document);
    if (!latestComment || typeof latestComment.scrollIntoView !== "function") {
      scrollAttemptCount += 1;
      if (scrollAttemptCount < MAX_SCROLL_ATTEMPTS) {
        setScrollStatus("waiting");
        scheduleScan(250);
      } else {
        setScrollStatus("unavailable");
      }
      return false;
    }

    try {
      latestComment.scrollIntoView({
        behavior: "instant",
        block: "center",
        inline: "nearest"
      });
      didScrollToLatest = true;
      setScrollStatus("complete");
      return true;
    } catch (_error) {
      setScrollStatus("limited");
      return false;
    }
  }

  function finishScrollFollowing() {
    const forceAnchorAlignment = anchorFollowActive;
    const forceLatestAlignment = scrollFollowActive;
    anchorFollowActive = false;
    scrollFollowActive = false;
    const anchorId = readIssueCommentAnchorId();
    if (anchorId) {
      maybeAlignIssueCommentAnchor(anchorId, forceAnchorAlignment);
      return;
    }
    maybeScrollToLatest(forceLatestAlignment);
  }

  function readRemainingItems() {
    const count = timelineApi.readRemainingItemCountFrom(readPaginationElements());
    // Only a new low count confirms more items. A renderer can temporarily
    // clear or restore an older label, and the first label can arrive late.
    if (count > 0 && (countedRemainingItems === null || count < countedRemainingItems)) {
      if (countedRemainingItems !== null) expandedItems += countedRemainingItems - count;
      countedRemainingItems = count;
    }
    lastRemainingItems = count;
    return count;
  }

  function readPaginationElements() {
    if (!paginationElementSnapshot) {
      paginationElementSnapshot = timelineApi.findPaginationElements(document);
    }
    return paginationElementSnapshot;
  }

  function readLoadButtons() {
    if (!loadButtonSnapshot) {
      loadButtonSnapshot = timelineApi.filterLoadButtons(readPaginationElements());
    }
    return loadButtonSnapshot;
  }

  function hasLoadButton(direction = "any") {
    return timelineApi.hasLoadButtonIn(readLoadButtons(), direction);
  }

  function invalidateLoadButtons() {
    loadButtonSnapshot = null;
    paginationElementSnapshot = null;
  }

  function appendChildren(parent, children) {
    children.forEach((child) => parent.appendChild(child));
    return parent;
  }

  function setTextContent(element, value) {
    if (element.textContent !== value) {
      element.textContent = value;
    }
  }

  function setDisabled(element, disabled) {
    if (element.disabled !== disabled) {
      element.disabled = disabled;
    }
  }

  function createTextElement(tagName, className, text) {
    const element = document.createElement(tagName);
    if (className) {
      element.className = className;
    }
    element.textContent = text;
    return element;
  }

  function insertControlPanel(root) {
    const buttons = readLoadButtons();
    const anchor = buttons.length ? buttons[0] : null;

    if (anchor && anchor.parentElement && typeof anchor.parentElement.insertAdjacentElement === "function") {
      anchor.parentElement.insertAdjacentElement("afterend", root);
      return true;
    }

    try {
      const main = document.querySelector("main");
      if (main && typeof main.appendChild === "function") {
        main.appendChild(root);
        return true;
      }
    } catch (_error) {
      return false;
    }

    return false;
  }

  function panelIsIntact() {
    const root = panelElements?.root;
    return Boolean(root && root.isConnected &&
      Object.values(panelElements).every(element => root.contains(element)));
  }

  function ensureControlPanel() {
    try {
      if (panelIsIntact()) {
        const { root } = panelElements;
        const container = readLoadButtons()[0]?.parentElement?.parentElement;
        if (container && root.parentElement !== container && !timelineApi.isTimelineElement(root)) {
          // Move the original inputs out of the layout GitHub just hid.
          insertControlPanel(root);
        }
        return panelElements;
      }
      removeControlPanel();

      const root = document.createElement("section");
      root.className = CONTROL_ID;
      if (!document.getElementById(CONTROL_ID)) root.id = CONTROL_ID;
      root.setAttribute("role", "region");
      root.setAttribute("aria-label", t("timeline_control_aria_label", "Kosaji timeline controls"));

      const heading = createTextElement(
        "h3",
        "kosaji-timeline-controls__heading",
        t("timeline_control_heading", "Kosaji paused automatic expansion")
      );
      const summary = createTextElement("p", "kosaji-timeline-controls__summary", "");
      const status = createTextElement("p", "kosaji-timeline-controls__status", "");
      status.tabIndex = -1;
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");

      const batchLabel = document.createElement("label");
      batchLabel.className = "kosaji-timeline-controls__batch";
      const batchLabelText = createTextElement(
        "span",
        "",
        t("timeline_control_batch_size", "Items to expand")
      );
      const batchInput = document.createElement("input");
      batchInput.type = "number";
      batchInput.required = true;
      batchInput.min = "1";
      batchInput.max = "5000";
      batchInput.step = "1";
      batchInput.value = manualBatchOverride ?? String(activeSettings.manualBatchSize);
      batchInput.setAttribute("inputmode", "numeric");
      batchInput.addEventListener("input", event => {
        if (!event.isTrusted || panelElements?.batchInput !== batchInput || currentUrl !== location.href) return;
        manualBatchOverride = batchInput.value === String(activeSettings.manualBatchSize) ? null : batchInput.value;
      });
      appendChildren(batchLabel, [batchLabelText, batchInput]);

      const topButton = createTextElement(
        "button",
        "kosaji-timeline-controls__button",
        t("timeline_control_from_top", "Expand from top")
      );
      const bottomButton = createTextElement(
        "button",
        "kosaji-timeline-controls__button",
        t("timeline_control_from_bottom", "Expand from bottom")
      );
      const allButton = createTextElement(
        "button",
        "kosaji-timeline-controls__button kosaji-timeline-controls__button--accent",
        t("timeline_control_all", "Expand all remaining")
      );
      const stopButton = createTextElement(
        "button",
        "kosaji-timeline-controls__button kosaji-timeline-controls__button--stop",
        t("timeline_control_stop", "Stop expanding")
      );
      [topButton, bottomButton, allButton, stopButton].forEach((button) => {
        button.type = "button";
      });

      const actions = document.createElement("div");
      actions.className = "kosaji-timeline-controls__actions";
      appendChildren(actions, [batchLabel, topButton, bottomButton, allButton, stopButton]);

      const note = createTextElement(
        "p",
        "kosaji-timeline-controls__note",
        t(
          "timeline_control_batch_note",
          "GitHub loads items in batches, so a requested count may be exceeded slightly."
        )
      );
      appendChildren(root, [heading, summary, status, actions, note]);

      if (!insertControlPanel(root)) {
        return null;
      }

      panelElements = {
        allButton,
        batchInput,
        bottomButton,
        heading,
        note,
        root,
        status,
        stopButton,
        summary,
        topButton
      };

      for (const [button, mode] of [[topButton, "top"], [bottomButton, "bottom"], [allButton, "all"], [stopButton, "stop"]]) {
        button.addEventListener("click", (event) => {
          if (!event.isTrusted || button.disabled || panelElements?.root !== root ||
            currentUrl !== location.href || !timelineApi.isTimelineElement(root) ||
            !timelineApi.isTimelineElement(button) || !panelIsIntact()) return;
          invalidateLoadButtons();
          if (mode === "stop") stopExpansion();
          else startManualOperation(mode);
        });
      }
      return panelElements;
    } catch (_error) {
      panelElements = null;
      return null;
    }
  }

  function panelStatusText(statusName) {
    const messages = {
      "all-complete": ["timeline_control_status_all_complete", "All remaining items are visible."],
      "batch-complete": ["timeline_control_status_batch_complete", "The requested batch is visible."],
      "direction-unavailable": ["timeline_control_status_direction_unavailable", "GitHub does not offer that direction here."],
      "hard-limit": ["timeline_control_status_hard_limit", "Stopped at Kosaji's emergency safety limit."],
      "loading-all": ["timeline_control_status_loading_all", "Expanding all remaining items..."],
      "loading-bottom": ["timeline_control_status_loading_bottom", "Expanding a batch from the bottom..."],
      "loading-top": ["timeline_control_status_loading_top", "Expanding a batch from the top..."],
      "load-paused": ["timeline_control_status_paused", "Expansion paused. Check GitHub's Load more control and try again."],
      stopped: ["timeline_control_status_stopped", "Expansion stopped. A batch already requested may still appear."],
      "settings-unavailable": ["timeline_control_settings_unavailable", "Settings unavailable. Expand manually or reload the page to try again."],
      disabled: ["timeline_control_status_disabled", "Automatic expansion is off. Manual controls remain available."],
      limit: ["timeline_control_status_limit", "Automatic expansion limit reached."]
    };
    const entry = messages[statusName] || messages.limit;
    return t(entry[0], entry[1]);
  }

  function showControlPanel(statusName = "limit", remainingItems = lastRemainingItems) {
    lastPanelStatus = statusName;
    const panel = ensureControlPanel();
    if (!panel) {
      return;
    }

    const limitLabel = t("timeline_control_auto_limit", "Automatic limit");
    const remainingLabel = t("timeline_control_remaining", "Remaining");
    const remainingText = remainingItems === null
      ? t("timeline_control_remaining_unknown", "Remaining count unavailable")
      : `${remainingLabel}: ${remainingItems.toLocaleString()}`;
    const summaryText = settingsState === "ready" && activeSettings.timelineLoaderEnabled
      ? `${limitLabel}: ${activeSettings.autoExpandItemLimit.toLocaleString()} · ${remainingText}`
      : remainingText;
    setTextContent(panel.summary, summaryText);
    setTextContent(panel.status, panelStatusText(statusName));

    const busy = Boolean(manualOperation) || loadCount >= HARD_LOAD_LIMIT;
    const available = readLoadButtons().filter(timelineApi.isLoadButtonAvailable);
    const focused = document.activeElement;
    setDisabled(panel.batchInput, busy);
    setDisabled(panel.allButton, busy || !available.length);
    setDisabled(panel.topButton, busy || !timelineApi.hasLoadButtonIn(available, "top"));
    setDisabled(panel.bottomButton, busy || !timelineApi.hasLoadButtonIn(available, "bottom"));
    setDisabled(panel.stopButton, !manualOperation);
    if (panel.stopButton.hidden !== !manualOperation) panel.stopButton.hidden = !manualOperation;
    if (manualOperation && [panel.topButton, panel.bottomButton, panel.allButton].includes(focused)) {
      panel.stopButton.focus({ preventScroll: true });
    } else if (!manualOperation && focused === panel.stopButton) {
      panel.status.focus({ preventScroll: true });
    }
  }

  function startManualOperation(mode) {
    if (manualOperation || loadCount >= HARD_LOAD_LIMIT || !hasLoadButton("any")) {
      return;
    }
    if (mode !== "all" && !hasLoadButton(mode)) {
      showControlPanel("direction-unavailable");
      return;
    }

    let targetItems = null;
    if (mode !== "all") {
      const input = panelElements.batchInput;
      if (!input.reportValidity()) return;
      targetItems = Number(input.value);
      // The page can change the input's HTML constraints.
      if (settingsApi.normalizeSettings({ manualBatchSize: targetItems }).manualBatchSize !== targetItems) return;
    }
    readRemainingItems();
    pauseReason = null;
    resetLoadWait();
    manualOperation = {
      loadCount: 0,
      mode,
      startRemaining: null,
      targetItems
    };
    clearScheduledScan();
    showControlPanel(mode === "all" ? "loading-all" : `loading-${mode}`);
    scheduleScan(0);
  }

  function manualExpandedItemCount() {
    if (!manualOperation) {
      return 0;
    }
    if (manualOperation.startRemaining !== null && lastRemainingItems !== null) {
      return Math.max(0, manualOperation.startRemaining - lastRemainingItems);
    }
    return manualOperation.loadCount * FALLBACK_ITEMS_PER_LOAD;
  }

  function hasEndedBatch() {
    return lastPanelStatus === "batch-complete" || lastPanelStatus === "direction-unavailable";
  }

  function finishManualOperation(statusName) {
    resetLoadWait();
    manualOperation = null;
    setStatus(
      statusName === "hard-limit"
        ? "hard-limit"
        : activeSettings.timelineLoaderEnabled ? "limit-reached" : "disabled"
    );
    showControlPanel(statusName);
    finishScrollFollowing();
  }

  function resetLoadWait() {
    pendingLoadButton = null;
    pendingLoadStartedAt = null;
    pendingRemainingItems = null;
    unavailableSince = null;
  }

  function stopExpansion() {
    if (!manualOperation) return;
    clearScheduledScan();
    // A response from GitHub can still change the page. Keep the reader's
    // position and require another explicit action to request more items.
    userScrollUrl = currentUrl;
    pauseExpansion(readRemainingItems(), "stopped");
  }

  function pauseExpansion(remainingItems, reason = "load-paused") {
    resetLoadWait();
    manualOperation = null;
    pauseReason = reason;
    setStatus("limited");
    showControlPanel(reason, remainingItems);
    finishScrollFollowing();
  }

  function completeWithoutLoadButton() {
    if (countedRemainingItems !== null) {
      if (pendingLoadButton) expandedItems += countedRemainingItems;
      countedRemainingItems = null;
      lastRemainingItems = 0;
    }
    resetLoadWait();

    if (manualOperation) {
      finishManualOperation("all-complete");
      return;
    }

    setStatus(loadCount > 0 ? "complete" : "ready");
    if (panelElements) {
      showControlPanel("all-complete", 0);
    } else {
      removeControlPanel();
    }
    finishScrollFollowing();
  }

  function scan() {
    invalidateLoadButtons();
    resetForNavigation();

    if (!isEligiblePage()) {
      anchorFollowActive = false;
      manualOperation = null;
      scrollFollowActive = false;
      removeControlPanel();
      setStatus("inactive");
      setScrollStatus("inactive");
      return;
    }

    const issueCommentAnchorId = readIssueCommentAnchorId();
    const anchorAligned = issueCommentAnchorId
      ? maybeAlignIssueCommentAnchor(issueCommentAnchorId, anchorFollowActive)
      : false;

    const remainingItems = readRemainingItems();
    const hasAnyLoadButton = hasLoadButton("any");
    if (pauseReason) {
      if (hasAnyLoadButton || remainingItems > 0 || pauseReason === "stopped") {
        pauseExpansion(remainingItems, pauseReason);
      } else {
        // A responsive layout swap can briefly remove both the button and
        // the count. Keep the pause until the reader explicitly retries.
        removeControlPanel();
      }
      return;
    }
    // A sync change may have disabled expansion or lowered the item limit.
    // Don't let the previous preference trigger another automatic click.
    if (!manualOperation && settingsState !== "ready") {
      if (settingsState === "unavailable") {
        setStatus("limited");
        if (hasAnyLoadButton) showControlPanel("settings-unavailable", remainingItems);
        else removeControlPanel();
      }
      return;
    }
    if (!activeSettings.timelineLoaderEnabled && !manualOperation) {
      anchorFollowActive = false;
      scrollFollowActive = false;
      setStatus("disabled");
      if (hasAnyLoadButton) {
        const preservedStatus = hasEndedBatch() || lastPanelStatus === "hard-limit"
          ? lastPanelStatus
          : "disabled";
        showControlPanel(preservedStatus, remainingItems);
      } else if (panelElements && lastPanelStatus === "all-complete") {
        showControlPanel("all-complete", 0);
      } else {
        removeControlPanel();
      }
      if (!issueCommentAnchorId) {
        maybeScrollToLatest();
      }
      return;
    }

    // An enabled button may still be processing the preceding click. When
    // GitHub reports a count, a missing or zero label alongside a live button
    // can be an intermediate render, not confirmation of the previous batch.
    const awaitingProgress = pendingRemainingItems !== null && hasAnyLoadButton &&
      (remainingItems === null || remainingItems === 0 || remainingItems >= pendingRemainingItems);
    if (pendingLoadButton && (!hasAnyLoadButton || awaitingProgress)) {
      const elapsedMs = Math.max(0, Date.now() - pendingLoadStartedAt);
      const stalled = awaitingProgress || remainingItems > 0;
      const timeout = stalled ? LOAD_PROGRESS_TIMEOUT_MS : activeSettings.loadDelayMs;
      if (elapsedMs < timeout) {
        setStatus("waiting");
        if (manualOperation) showControlPanel(lastPanelStatus, remainingItems);
        scheduleScan(Math.min(activeSettings.loadDelayMs, timeout - elapsedMs));
        return;
      }
      if (stalled) {
        pauseExpansion(remainingItems);
        return;
      }
    }
    if (!hasAnyLoadButton && !remainingItems) {
      completeWithoutLoadButton();
      return;
    }

    if (pendingLoadButton) {
      const pendingButtonIsConnected = pendingLoadButton.isConnected !== false;
      if (!pendingButtonIsConnected || !timelineApi.isLoadButtonAvailable(pendingLoadButton)) {
        try {
          clickHistory.delete(pendingLoadButton);
        } catch (_error) {
          // A replacement button can still be selected without clearing this entry.
        }
        resetLoadWait();
      }
    }

    if (loadCount >= HARD_LOAD_LIMIT) {
      finishManualOperation("hard-limit");
      return;
    }

    if (
      manualOperation &&
      manualOperation.mode !== "all" &&
      manualExpandedItemCount() >= manualOperation.targetItems
    ) {
      finishManualOperation("batch-complete");
      return;
    }

    // The automatic limit can change while a manual batch is running. A
    // subsequent DOM update must not turn that batch into a longer one.
    const endedBatch = hasEndedBatch();
    if (!manualOperation && (endedBatch || expandedItems >= activeSettings.autoExpandItemLimit)) {
      resetLoadWait();
      setStatus("limit-reached");
      showControlPanel(endedBatch ? lastPanelStatus : "limit", remainingItems);
      finishScrollFollowing();
      return;
    }

    const direction = manualOperation && manualOperation.mode !== "all"
      ? manualOperation.mode
      : "any";
    if (direction !== "any" && hasAnyLoadButton && !hasLoadButton(direction)) {
      finishManualOperation("direction-unavailable");
      return;
    }

    const nowMs = Date.now();
    const button = remainingItems === 0 ? null : timelineApi.findNextLoadButtonFrom(
      readLoadButtons(),
      clickHistory,
      nowMs,
      activeSettings.loadDelayMs,
      direction
    );
    if (!button) {
      unavailableSince ??= nowMs;
      const remainingWait = LOAD_PROGRESS_TIMEOUT_MS - Math.max(0, nowMs - unavailableSince);
      if (remainingWait <= 0) {
        pauseExpansion(remainingItems);
        return;
      }
      setStatus("waiting");
      if (manualOperation) {
        showControlPanel(lastPanelStatus, remainingItems);
      }
      scheduleScan(Math.min(activeSettings.loadDelayMs, remainingWait));
      return;
    }

    try {
      clickHistory.set(button, nowMs);
      button.click();
      pendingLoadButton = button;
      pendingLoadStartedAt = nowMs;
      pendingRemainingItems = remainingItems;
      unavailableSince = null;
      loadCount += 1;
      if (manualOperation) {
        if (manualOperation.loadCount === 0) manualOperation.startRemaining = remainingItems;
        manualOperation.loadCount += 1;
      } else if (remainingItems === null) {
        expandedItems += FALLBACK_ITEMS_PER_LOAD;
        countedRemainingItems = null;
      }
      setStatus("loading");
      anchorFollowActive = anchorFollowActive || anchorAligned;
      scrollFollowActive = scrollFollowActive || didScrollToLatest;
    } catch (_error) {
      clickHistory.delete(button);
      pauseExpansion(remainingItems);
      return;
    }

    if (manualOperation) {
      showControlPanel(lastPanelStatus, remainingItems);
    }
    scheduleScan(activeSettings.loadDelayMs);
  }

  function loadSettings() {
    const read = ++settingsRead;
    settingsState = "loading";
    const timeoutMs = 5000;
    const deadline = Date.now() + timeoutMs;
    let timer;
    const failed = () => {
      if (read !== settingsRead || settingsState !== "loading") return;
      settingsState = "unavailable";
      scrollFollowActive = false;
      setStatus("limited");
      scheduleScan(0);
    };
    try {
      chrome.storage.sync.get(settingsApi.syncStorageGetKeys(), (result) => {
        try {
          const error = chrome.runtime && chrome.runtime.lastError;
          if (timer !== undefined) clearTimeout(timer);
          if (read !== settingsRead || settingsState !== "loading") return;
          if (error || Date.now() >= deadline || !settingsApi.isStorageResult(result)) return failed();

          const wasAutoScrollEnabled = activeSettings.autoScrollToLatestEnabled;
          const wasLoadingEnabled = activeSettings.timelineLoaderEnabled;
          const previousLimit = activeSettings.autoExpandItemLimit;
          activeSettings = settingsApi.settingsFromStorage(result);
          if (hasEndedBatch() && (previousLimit !== activeSettings.autoExpandItemLimit ||
            wasLoadingEnabled !== activeSettings.timelineLoaderEnabled)) {
            lastPanelStatus = "limit";
          }
          if (wasLoadingEnabled !== activeSettings.timelineLoaderEnabled && !manualOperation) {
            resetLoadWait();
            if (pauseReason !== "stopped") pauseReason = null;
          }
          if (!wasAutoScrollEnabled && activeSettings.autoScrollToLatestEnabled) {
            didScrollToLatest = false;
            scrollAttemptCount = 0;
          }
          if (!activeSettings.autoScrollToLatestEnabled) {
            scrollFollowActive = false;
            setScrollStatus("disabled");
          }
          if (panelElements && manualBatchOverride === null) {
            panelElements.batchInput.value = String(activeSettings.manualBatchSize);
          }
          settingsState = "ready";
          clearScheduledScan();
          scheduleScan(0);
        } catch (_error) {
          failed();
        }
      });
      if (settingsState === "loading") timer = setTimeout(failed, timeoutMs);
    } catch (_error) {
      failed();
    }
  }

  function installStorageListener() {
    try {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "sync" || !settingsApi.hasSyncSettingChange(changes)) {
          return;
        }

        loadSettings();
      });
    } catch (_error) {
      // Initial settings remain usable if live updates are unavailable.
    }
  }

  function installNavigationListeners() {
    // Responsive layouts can switch pagination copies without replacing nodes.
    addEventListener("resize", () => {
      if (isEligiblePage()) scheduleScan(0);
    });
    ["hashchange", "popstate", "turbo:load", "pjax:end"].forEach((eventName) => {
      try {
        addEventListener(eventName, () => {
          resetForNavigation();
          scheduleScan(0);
        });
      } catch (_error) {
        // Mutation observation still handles most GitHub navigation updates.
      }
    });
  }

  function installScrollListeners() {
    // Layout shifts and Kosaji's own positioning also emit scroll events.
    // Only direct input should cancel a pending jump or permalink alignment.
    function onUserScroll(event) {
      if (!event.isTrusted || event.defaultPrevented || !isEligiblePage()) return;
      if (event.type === "wheel" && (event.ctrlKey || !event.deltaY)) return;
      if (event.type === "touchmove" && event.touches?.length > 1) return;
      if (event.type === "keydown") {
        if (!["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) return;
        if (event.target?.closest?.("input, textarea, select, button, [contenteditable], [role=textbox]")) return;
      }
      userScrollUrl = location.href;
      scrollFollowActive = false;
      anchorFollowActive = false;
    }
    for (const eventName of ["wheel", "touchmove", "keydown"]) {
      addEventListener(eventName, onUserScroll, { passive: true });
    }
  }

  function installMutationObserver() {
    try {
      const observer = new MutationObserver((mutations) => {
        if (shouldScanAfterMutations(mutations)) {
          invalidateLoadButtons();
          const issueCommentAnchorId = readIssueCommentAnchorId();
          if (anchorFollowActive && issueCommentAnchorId) {
            maybeAlignIssueCommentAnchor(issueCommentAnchorId, true);
          }
          scheduleScan(0);
        }
      });
      observer.observe(document, {
        attributeFilter: [
          "aria-disabled", "aria-busy", "disabled", "hidden", "inert", "aria-hidden", "class", "style",
          "data-testid", "data-direction", "data-remaining-count", "data-count", "aria-label", "title"
        ],
        attributes: true,
        childList: true,
        subtree: true
      });
      return true;
    } catch (_error) {
      return false;
    }
  }

  function shouldScanAfterMutations(mutations) {
    const records = boundedMutationItems(mutations, MUTATION_CHECK_LIMIT + 1);
    if (!records.length) return false;

    try {
      if (location.href !== currentUrl) return true;
    } catch (_error) {
      return true;
    }
    if (!isEligiblePage()) return false;
    if (panelElements && !panelIsIntact()) return true;
    // A truncated batch cannot prove that the timeline was untouched. Fall
    // back to a single scheduled scan instead of ignoring the unexamined tail.
    if (records.length > MUTATION_CHECK_LIMIT) return true;

    const relevantRecords = records.filter((mutation) => {
      if (!panelElements) return true;
      try {
        return !panelElements.root.contains(mutation.target);
      } catch (_error) {
        return true;
      }
    });
    if (!relevantRecords.length) return false;
    if (pendingLoadButton || manualOperation || anchorFollowActive || scrollFollowActive) {
      return true;
    }

    // The target query covers attached children. Check moved and detached
    // nodes separately, and never reuse a result across observer callbacks.
    const checkedTargets = new Set();
    return relevantRecords.some((mutation) => {
      const target = mutation.target;
      if (!checkedTargets.has(target)) {
        if (timelineApi.containsRelevantTimelineNode(target)) return true;
        checkedTargets.add(target);
      }
      const added = boundedMutationItems(mutation.addedNodes, MUTATION_CHECK_LIMIT + 1);
      const removed = boundedMutationItems(mutation.removedNodes, MUTATION_CHECK_LIMIT + 1);
      return added.length > MUTATION_CHECK_LIMIT || removed.length > MUTATION_CHECK_LIMIT ||
        added.some(node => (target?.nodeType !== 1 || node.parentNode !== target)
        && timelineApi.containsRelevantTimelineNode(node))
        || removed.some(timelineApi.containsRelevantTimelineNode);
    });
  }

  function boundedMutationItems(value, maximum) {
    if (!value) return [];
    const result = [];
    try {
      const length = Number(value.length);
      if (Number.isFinite(length)) {
        for (let index = 0; index < Math.min(Math.max(0, length), maximum); index += 1) {
          if (value[index]) result.push(value[index]);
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

  installStorageListener();
  installNavigationListeners();
  installScrollListeners();
  installMutationObserver();
  loadSettings();
})();
