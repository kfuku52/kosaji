(function initKosajiGithubTimeline() {
  "use strict";

  if (readGlobalProperty("KosajiGithubTimeline")) {
    return;
  }

  const LOAD_BUTTON_SELECTOR = [
    'button[data-testid^="issue-timeline-load-more-"]',
    "button.ajax-pagination-btn:not(.color-fg-muted)",
    ".ajax-pagination-form button[data-disable-with]"
  ].join(",");
  const REMAINING_COUNT_SELECTOR = [
    '[data-testid^="issue-timeline-load-more-"]',
    "button.ajax-pagination-btn.color-fg-muted",
    ".ajax-pagination-form .color-fg-muted"
  ].join(",");
  const PAGINATION_SELECTOR = [
    LOAD_BUTTON_SELECTOR,
    REMAINING_COUNT_SELECTOR
  ].join(",");
  const RENDERED_MARKDOWN_SELECTOR = ".markdown-body";
  const LATEST_COMMENT_SELECTORS = Object.freeze([
    '[id^="issuecomment-"]',
    '[data-testid^="comment-viewer-outer-box-"]',
    ".timeline-comment",
    ".js-comment-container"
  ]);
  const RELEVANT_MUTATION_SELECTOR = [
    LOAD_BUTTON_SELECTOR,
    REMAINING_COUNT_SELECTOR,
    ...LATEST_COMMENT_SELECTORS
  ].join(",");

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function isConversationPath(pathname) {
    return /^\/[^/]+\/[^/]+\/(?:issues|pull)\/\d+\/?$/.test(String(pathname || ""));
  }

  function readAttribute(element, name) {
    try {
      return element && typeof element.getAttribute === "function"
        ? element.getAttribute(name)
        : null;
    } catch (_error) {
      return null;
    }
  }

  function parseRemainingItemCount(value) {
    const text = String(value || "").replace(/\u00a0/g, " ").trim();
    if (!text) return null;
    const normalized = normalizeDecimalDigits(text);
    const numberTexts = normalized.match(/\d(?:[\d\s,.'’\u066c\u202f]*\d)?|\d/g) || [];
    if (numberTexts.length !== 1) return null;
    const count = Number(numberTexts[0].replace(/[^\d]/g, ""));
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
  }

  // Keep the supported decimal blocks sorted. Only non-ASCII digits need
  // a lookup, even when the rest of the label is localized.
  const decimalZeroCodePoints = [
    0x0030, 0x0660, 0x06f0, 0x07c0, 0x0966, 0x09e6, 0x0a66,
    0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66, 0x0de6,
    0x0e50, 0x0ed0, 0x0f20, 0x1040, 0x1090, 0x17e0, 0x1810,
    0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40,
    0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50,
    0xabf0, 0xff10, 0x104a0, 0x10d30, 0x11066, 0x110f0, 0x11136,
    0x111d0, 0x112f0, 0x11450, 0x114d0, 0x11650, 0x116c0,
    0x11730, 0x118e0, 0x11950, 0x11c50, 0x11d50, 0x11da0,
    0x16a60, 0x16ac0, 0x16b50, 0x1d7ce, 0x1e140, 0x1e2f0,
    0x1e950
  ];

  function decimalDigit(character) {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 0x39) return character;
    let low = 0;
    let high = decimalZeroCodePoints.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const offset = codePoint - decimalZeroCodePoints[middle];
      if (offset < 0) high = middle;
      else if (offset > 9) low = middle + 1;
      else return String(offset);
    }
    return character;
  }

  function normalizeDecimalDigits(text) {
    if (!/[^\u0000-\u007f]/.test(text)) return text;
    return text.replace(/\p{Decimal_Number}/gu, decimalDigit);
  }

  const COUNT_ATTRIBUTES = ["data-remaining-count", "data-count", "aria-label", "title"];

  function remainingItemCountForElement(element) {
    for (const name of COUNT_ATTRIBUTES) {
      const count = parseRemainingItemCount(readAttribute(element, name));
      if (count !== null) return count;
    }
    return parseRemainingItemCount(element && element.textContent);
  }

  function isTimelineElement(element) {
    try {
      return Boolean(element && element.isConnected !== false &&
        !element.closest?.(RENDERED_MARKDOWN_SELECTOR) &&
        !element.closest?.('[hidden], [inert], [aria-hidden="true" i]') &&
        element.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) !== false);
    } catch (_error) {
      return false;
    }
  }

  function findPaginationElements(documentObject) {
    let elements = [];

    try {
      elements = Array.from(documentObject.querySelectorAll(PAGINATION_SELECTOR));
    } catch (_error) {
      return [];
    }

    return elements;
  }

  function readRemainingItemCountFrom(elements) {
    let counts = [];

    try {
      counts = Array.from(elements || []).map((element) => {
        try {
          if (!isTimelineElement(element)) return null;
          return remainingItemCountForElement(element);
        } catch (_error) {
          return null;
        }
      }).filter((count) => count !== null);
    } catch (_error) {
      return null;
    }

    return counts.length ? Math.max(...counts) : null;
  }

  function readRemainingItemCount(documentObject) {
    let elements = [];

    try {
      elements = Array.from(documentObject.querySelectorAll(REMAINING_COUNT_SELECTOR));
    } catch (_error) {
      return null;
    }

    return readRemainingItemCountFrom(elements);
  }

  function isLoadButton(button) {
    if (!button || typeof button.matches !== "function") {
      return false;
    }

    try {
      return button.matches(LOAD_BUTTON_SELECTOR) && isTimelineElement(button);
    } catch (_error) {
      return false;
    }
  }

  function filterLoadButtons(buttons, direction = "any") {
    try {
      return Array.from(buttons || []).filter((button) =>
        isLoadButton(button) && matchesDirection(button, direction)
      );
    } catch (_error) {
      return [];
    }
  }

  function findLoadButtons(documentObject, direction = "any") {
    let buttons = [];

    try {
      buttons = Array.from(documentObject.querySelectorAll(LOAD_BUTTON_SELECTOR));
    } catch (_error) {
      return [];
    }

    return filterLoadButtons(buttons, direction);
  }

  function findLatestComment(documentObject) {
    for (const selector of LATEST_COMMENT_SELECTORS) {
      try {
        const comments = Array.from(documentObject.querySelectorAll(selector));
        for (let index = comments.length - 1; index >= 0; index -= 1) {
          if (isTimelineElement(comments[index])) return comments[index];
        }
      } catch (_error) {
        // Try the next GitHub UI generation.
      }
    }
    return null;
  }

  function buttonDirection(button) {
    const structural = [readAttribute(button, "data-testid"), readAttribute(button, "data-direction")].join(" ");
    for (const hint of [structural, readAttribute(button, "aria-label")]) {
      const top = /\b(?:front|top)\b/i.test(hint);
      const bottom = /\b(?:back|bottom)\b/i.test(hint);
      if (top && bottom) return "any";
      if (top) return "top";
      if (bottom) return "bottom";
    }
    return "any";
  }

  function matchesDirection(button, direction) {
    return direction === "any" || buttonDirection(button) === direction;
  }

  function isLoadButtonAvailable(button) {
    if (!button || typeof button.matches !== "function" || typeof button.click !== "function") {
      return false;
    }

    try {
      if (!isLoadButton(button) || button.disabled || button.matches(":disabled") ||
        button.closest?.('[aria-disabled="true" i], [aria-busy="true" i]')) {
        return false;
      }
    } catch (_error) {
      return false;
    }

    return String(readAttribute(button, "aria-disabled")).toLowerCase() !== "true";
  }

  function wasClickedRecently(clickHistory, button, nowMs, retryDelayMs) {
    try {
      if (!clickHistory.has(button)) {
        return false;
      }

      return nowMs - clickHistory.get(button) < retryDelayMs;
    } catch (_error) {
      return false;
    }
  }

  function hasLoadButtonIn(buttons, direction = "any") {
    return filterLoadButtons(buttons, direction).length > 0;
  }

  function hasLoadButton(documentObject, direction = "any") {
    return hasLoadButtonIn(findLoadButtons(documentObject), direction);
  }

  function findNextLoadButtonFrom(
    buttons,
    clickHistory,
    nowMs = Date.now(),
    retryDelayMs = 500,
    direction = "any"
  ) {
    return filterLoadButtons(buttons, direction).find((button) => {
      try {
        return isLoadButtonAvailable(button) &&
          !wasClickedRecently(clickHistory, button, nowMs, retryDelayMs);
      } catch (_error) {
        return false;
      }
    }) || null;
  }

  function findNextLoadButton(
    documentObject,
    clickHistory,
    nowMs = Date.now(),
    retryDelayMs = 500,
    direction = "any"
  ) {
    return findNextLoadButtonFrom(
      findLoadButtons(documentObject),
      clickHistory,
      nowMs,
      retryDelayMs,
      direction
    );
  }

  function containsRelevantTimelineNode(node) {
    const element = node && typeof node.matches === "function"
      ? node
      : node && node.parentElement;
    if (!element) return false;
    try {
      if (element.matches(RELEVANT_MUTATION_SELECTOR)) return true;
    } catch (_error) {
      // A descendant query can still identify a relevant replacement subtree.
    }
    try {
      return typeof element.querySelector === "function" &&
        Boolean(element.querySelector(RELEVANT_MUTATION_SELECTOR));
    } catch (_error) {
      return false;
    }
  }

  const api = Object.freeze({
    LOAD_BUTTON_SELECTOR,
    LATEST_COMMENT_SELECTORS,
    PAGINATION_SELECTOR,
    RENDERED_MARKDOWN_SELECTOR,
    RELEVANT_MUTATION_SELECTOR,
    REMAINING_COUNT_SELECTOR,
    buttonDirection,
    containsRelevantTimelineNode,
    filterLoadButtons,
    findLoadButtons,
    findLatestComment,
    findNextLoadButton,
    findNextLoadButtonFrom,
    findPaginationElements,
    hasLoadButton,
    hasLoadButtonIn,
    isConversationPath,
    isTimelineElement,
    isLoadButtonAvailable,
    parseRemainingItemCount,
    remainingItemCountForElement,
    readRemainingItemCount,
    readRemainingItemCountFrom
  });

  try {
    globalThis.KosajiGithubTimeline = api;
  } catch (_error) {
    return;
  }
})();
