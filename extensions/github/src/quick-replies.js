(function initKosajiGithubQuickReplies() {
  "use strict";

  const INSTALL_KEY = "__KosajiGithubQuickRepliesInstalled";
  const TOOLBAR_ID = "kosaji-quick-replies";
  const settingsApi = readGlobalProperty("KosajiGithubSettings");
  const quickRepliesApi = readGlobalProperty("KosajiGithubQuickRepliesCore");
  const commentAi = readGlobalProperty("KosajiGithubCommentAi");

  if (
    readGlobalProperty(INSTALL_KEY) ||
    !settingsApi ||
    !quickRepliesApi ||
    typeof settingsApi.readQuickReplySnapshot !== "function" ||
    typeof quickRepliesApi.findCommentComposer !== "function" ||
    typeof quickRepliesApi.insertQuickReply !== "function"
  ) return;

  try {
    globalThis[INSTALL_KEY] = true;
  } catch (_error) {
    return;
  }

  let settingsTimer = null;
  let settingsRead = 0;
  let activeReplies = [];
  let currentUrl = "";
  let toolbar = null;
  let lengthWarning = null;
  let scanTimer = null;
  const composing = new WeakSet();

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

  function uiLanguage() {
    try {
      return chrome.i18n.getUILanguage() || "en";
    } catch (_error) {
      return "en";
    }
  }

  function isEligiblePage() {
    try {
      return quickRepliesApi.isConversationPath(location.pathname);
    } catch (_error) {
      return false;
    }
  }

  function clearScheduledScan() {
    if (scanTimer === null) return;
    try {
      clearTimeout(scanTimer);
    } catch (_error) {
      // The next page mutation can schedule another scan.
    }
    scanTimer = null;
  }

  function scheduleScan() {
    if (scanTimer !== null) return;
    try {
      const timer = setTimeout(() => {
        if (scanTimer !== timer) return;
        scanTimer = null;
        scan();
      }, 0);
      scanTimer = timer;
    } catch (_error) {
      scanTimer = null;
      scan();
    }
  }

  function clearLengthWarning() {
    if (!lengthWarning) return;
    lengthWarning.textContent = "";
    lengthWarning = null;
    toolbar.composer.removeEventListener("input", clearLengthWarning);
  }

  function removeToolbar() {
    clearLengthWarning();
    if (toolbar) {
      try {
        toolbar.observer?.disconnect?.();
        toolbar.root.remove();
        for (const child of toolbar.children) {
          if (child.parentElement !== toolbar.root) child.remove();
        }
      } catch (_error) {
        // GitHub may already have replaced the comment editor.
      }
    }
    toolbar = null;
  }

  function resetForNavigation() {
    let nextUrl = "";
    try {
      nextUrl = location.href;
    } catch (_error) {
      return;
    }
    if (nextUrl === currentUrl) return;
    if (nextUrl.split(/[?#]/)[0] !== currentUrl.split(/[?#]/)[0]) commentAi?.mount(null);
    currentUrl = nextUrl;
    removeToolbar();
  }

  function createToolbar(composer) {
    const root = document.createElement("div");
    root.id = TOOLBAR_ID;
    root.setAttribute("translate", "no");
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", t("quick_replies_toolbar_aria_label", "Kosaji quick replies"));

    const brand = document.createElement("span");
    brand.className = "kosaji-quick-replies__brand";
    brand.textContent = "Kosaji";
    root.appendChild(brand);

    const path = location.pathname;
    const feedback = document.createElement("span");
    feedback.setAttribute("role", "status");
    const isCurrent = () => toolbar?.root === root && toolbar.intact() && location.pathname === path &&
      quickRepliesApi.findCommentComposer(document) === composer;

    const canInsert = () => !composing.has(composer) && isCurrent();
    const insertLabel = t("quick_reply_insert_aria_label", "Insert quick reply");
    const replies = activeReplies;
    const buttons = replies.map((reply) => {
      const button = document.createElement("button");
      button.type = "button";
      button.disabled = composing.has(composer);
      button.className = "kosaji-quick-replies__button";
      button.textContent = reply.label;
      button.title = reply.label;
      button.setAttribute("aria-label", `${insertLabel}: ${reply.label}`);
      button.addEventListener("click", (event) => {
        event.preventDefault?.();
        if (!event.isTrusted || !canInsert()) return;
        // Focusing an editor can synchronously replace or disable it.
        clearLengthWarning();
        settingsAction.clear();
        quickRepliesApi.insertQuickReply(composer, reply.body, canInsert, () => {
          lengthWarning = feedback;
          composer.addEventListener("input", clearLengthWarning);
          feedback.textContent = t("quick_reply_too_long", "This reply would exceed the field limit. Shorten your draft and try again.");
        });
      });
      root.appendChild(button);
      return button;
    });

    root.appendChild(feedback);
    const settingsButton = document.createElement("button");
    settingsButton.type = "button";
    settingsButton.className = "kosaji-quick-replies__button";
    const settingsLabel = t("quick_replies_settings_button", "Reply settings");
    settingsButton.textContent = settingsLabel;
    const settingsAction = quickRepliesApi.createSettingsAction(
      "kosaji-open-quick-reply-settings", settingsButton, feedback, isCurrent
    );
    settingsButton.addEventListener("click", (event) => {
      event.preventDefault?.();
      if (event.isTrusted) settingsAction.open(clearLengthWarning);
    });
    root.appendChild(settingsButton);

    const anchor = typeof quickRepliesApi.findToolbarAnchor === "function"
      ? quickRepliesApi.findToolbarAnchor(composer)
      : composer;
    try {
      if (anchor && typeof anchor.insertAdjacentElement === "function") {
        anchor.insertAdjacentElement("beforebegin", root);
      } else if (anchor && anchor.parentElement && typeof anchor.parentElement.insertBefore === "function") {
        anchor.parentElement.insertBefore(root, anchor);
      } else {
        return null;
      }
    } catch (_error) {
      return null;
    }
    const children = Array.from(root.children);
    function attached() {
      return root.isConnected && composer.isConnected && anchor.parentElement === root.parentElement && anchor.contains(composer) &&
        root.children.length === children.length && children.every((child, index) => root.children[index] === child);
    }
    function matchesButton(button, label, ariaLabel, title, disabled) {
      return button.type === "button" && Boolean(button.disabled) === disabled && !button.hidden &&
        !button.children.length && button.textContent === label && (button.title || "") === title &&
        !button.getAttribute("aria-labelledby") && button.getAttribute("aria-label") === ariaLabel;
    }
    function intact() {
      return attached() && matchesButton(settingsButton, settingsLabel, null, "", settingsAction.pending) &&
        buttons.every((button, index) => {
          const { label } = replies[index];
          return matchesButton(button, label, `${insertLabel}: ${label}`, label, composing.has(composer));
        });
    }
    // Text node edits and accessible name changes only need watching within the toolbar.
    let observer;
    try {
      observer = new MutationObserver(() => {
        if (!intact()) scheduleScan();
      });
      observer.observe(root, { attributes: true, characterData: true, childList: true, subtree: true });
    } catch (_error) {
      // Clicks still validate all labels before acting.
    }
    return { root, children, buttons, composer, attached, intact, observer };
  }

  function scan() {
    resetForNavigation();
    const composer = isEligiblePage() ? quickRepliesApi.findCommentComposer(document) : null;
    if (!composer || !activeReplies.length) {
      removeToolbar();
    } else if (toolbar?.composer !== composer || !toolbar.intact()) {
      removeToolbar();
      if (!document.getElementById(TOOLBAR_ID)) toolbar = createToolbar(composer);
    }
    commentAi?.scan(composer, composing);
  }

  function loadQuickReplies(canRetry = true) {
    clearTimeout(settingsTimer);
    const read = ++settingsRead;
    const deadline = Date.now() + 5000;
    function finish(result) {
      if (read !== settingsRead) return;
      settingsRead++;
      clearTimeout(settingsTimer);
      if (Date.now() >= deadline || !settingsApi.isStorageResult(result)) {
        if (canRetry) settingsTimer = setTimeout(() => loadQuickReplies(false), 1000);
        return;
      }
      // Incomplete Sync snapshots wait for the next index or body notification.
      const snapshot = settingsApi.readQuickReplySnapshot(result, uiLanguage());
      if (!snapshot) return;
      const nextReplies = snapshot.replies;
      if (
        toolbar?.intact() &&
        nextReplies.length === activeReplies.length &&
        nextReplies.every(({ label, body }, index) => (
          label === activeReplies[index].label && body === activeReplies[index].body
        ))
      ) return;

      activeReplies = nextReplies;
      removeToolbar();
      scheduleScan();
    }
    try {
      settingsTimer = setTimeout(() => finish(), 5000);
      chrome.storage.sync.get(null, (result) => {
        try {
          finish(chrome.runtime?.lastError ? undefined : result);
        } catch (_error) {
          // Keep the last valid reply set if synchronized data is malformed.
        }
      });
    } catch (_error) {
      finish();
    }
  }

  function installStorageListener() {
    try {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "sync" || !changes) return;
        const index = settingsApi.QUICK_REPLIES_INDEX_KEY;
        const next = changes[index]?.newValue;
        // An explicitly empty list is complete without any separate body
        // records. Retire the old buttons before another click can insert one.
        if (next && settingsApi.readQuickReplySnapshot({ [index]: next })?.replies.length === 0) {
          clearTimeout(settingsTimer);
          settingsRead++;
          activeReplies = [];
          removeToolbar();
          return;
        }
        if (Object.keys(changes).some(settingsApi.isQuickReplyStorageKey)) {
          loadQuickReplies();
        }
      });
    } catch (_error) {
      // Initial settings remain usable if live updates are unavailable.
    }
  }

  function installNavigationListeners() {
    ["popstate", "turbo:load", "pjax:end"].forEach((eventName) => {
      try {
        addEventListener(eventName, () => {
          resetForNavigation();
          scheduleScan();
        });
      } catch (_error) {
        // Mutation observation still handles most GitHub navigation updates.
      }
    });
  }

  function compositionChanged(event) {
    const field = event.target;
    if (field?.tagName !== "TEXTAREA" && field?.tagName !== "INPUT") return;
    const active = event.type === "compositionstart";
    if (active) composing.add(field);
    else composing.delete(field);
    if (toolbar?.composer === field) {
      for (const button of toolbar.buttons) button.disabled = active;
    }
  }

  function installIssueFormFocusListener() {
    if (!commentAi) return;
    addEventListener("focusin", event => {
      const selector = commentAi.issueFormSelector();
      if (selector && event.target?.matches?.(selector)) scheduleScan();
    });
  }

  function someMutationNodes(values, predicate, maximum = Infinity) {
    const collection = !values ? [] : (
      (Array.isArray(values) && values[Symbol.iterator] === Array.prototype[Symbol.iterator]) ||
      (typeof NodeList !== "undefined" && values instanceof NodeList &&
        values[Symbol.iterator] === NodeList.prototype[Symbol.iterator])
        ? values
        : Array.from(values)
    );
    const length = Math.min(collection.length, maximum);
    for (let index = 0; index < length; index += 1) {
      if (predicate(collection[index])) return true;
    }
    return false;
  }

  function mutationTouchesToolbar(mutation) {
    try {
      if (toolbar && toolbar.root.contains(mutation.target)) return true;
      return someMutationNodes(mutation.addedNodes, (node) => node === toolbar?.root);
    } catch (_error) {
      return false;
    }
  }

  function shouldScanAfterMutations(mutations, issueFormSelector = "") {
    if ((toolbar && !toolbar.attached()) || commentAi?.needsRepair()) return true;
    try {
      if (location.href !== currentUrl) return true;
    } catch (_error) {
      return true;
    }
    const conversation = isEligiblePage();
    if (!conversation && !issueFormSelector) return false;
    const selector = conversation && issueFormSelector
      ? `${quickRepliesApi.COMPOSER_SELECTOR},${issueFormSelector}` : issueFormSelector;
    const contains = selector ? node => quickRepliesApi.containsComposerCandidate(node, selector)
      : quickRepliesApi.containsComposerCandidate;
    // An attribute change may have just removed the final composer marker.
    // Check the field itself even when it no longer matches the full selector.
    const checkedAttributes = new Set();
    const checkedTargets = new Set();
    return someMutationNodes(mutations, (mutation) => {
      if (mutationTouchesToolbar(mutation)) return false;
      const target = mutation.target;
      if (mutation.attributeName) {
        if (checkedAttributes.has(target)) return false;
        checkedAttributes.add(target);
        return quickRepliesApi.containsComposerCandidate(target, issueFormSelector ? "textarea,input" : "textarea");
      }
      if (!checkedTargets.has(target)) {
        if (contains(target)) return true;
        checkedTargets.add(target);
      }
      return someMutationNodes(mutation.addedNodes, node =>
        (target?.nodeType !== 1 || node?.parentNode !== target) && contains(node), 200)
        || someMutationNodes(mutation.removedNodes, contains, 200);
    }, 200);
  }

  function installMutationObserver() {
    try {
      const observer = new MutationObserver((mutations) => {
        if (shouldScanAfterMutations(mutations, commentAi?.issueFormSelector(true))) scheduleScan();
      });
      observer.observe(document, {
        attributeFilter: ["action", "aria-disabled", "aria-hidden", "aria-label", "aria-readonly", "aria-selected", "class",
          "data-testid", "disabled", "form", "hidden", "id", "inert", "maxlength", "name", "placeholder", "readonly", "style", "type"],
        attributes: true,
        childList: true,
        subtree: true
      });
    } catch (_error) {
      // Initial scanning and navigation events remain available.
    }
  }

  installStorageListener();
  installNavigationListeners();
  addEventListener("compositionstart", compositionChanged, true);
  addEventListener("compositionend", compositionChanged, true);
  installIssueFormFocusListener();
  installMutationObserver();
  scheduleScan();
  loadQuickReplies();
})();
