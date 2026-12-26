(function initKosajiGithubQuickRepliesCore() {
  "use strict";

  if (readGlobalProperty("KosajiGithubQuickRepliesCore")) return;

  const COMPOSER_SELECTOR = [
    '[data-testid="comment-composer"] textarea',
    "#react-issue-comment-composer textarea",
    "textarea#new_comment_field",
    'textarea[name="comment[body]"]',
    'form[action*="/issues/"][action*="/comments"] textarea',
    'form[action*="/pull/"][action*="/comment"] textarea'
  ].join(",");
  const EXISTING_COMMENT_SELECTOR = [
    '[id^="issuecomment-"]',
    '[data-testid^="comment-viewer-outer-box-"]',
    ".js-comment-container",
    ".review-comment",
    "[data-review-comment-id]"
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

  function closest(element, selector) {
    try {
      return element && typeof element.closest === "function" ? element.closest(selector) : null;
    } catch (_error) {
      return null;
    }
  }

  function isEditableTextarea(element) {
    const tagName = String(element && element.tagName || "").toLowerCase();
    return tagName === "textarea" && isEditable(element);
  }

  function isEditableTitle(element) {
    return element?.tagName === "INPUT" && element.type === "text" && isEditable(element);
  }

  function isEditable(element) {
    // During a form redraw the HTML form owner can temporarily disagree
    // with the visible editor or disappear before its replacement mounts.
    if (readAttribute(element, "form") !== null) {
      const container = closest(element, "form");
      if (!element.form || (container && element.form !== container)) return false;
    }
    return element.isConnected !== false && !isEffectivelyDisabled(element) &&
      !element.readOnly &&
      !element.hidden &&
      !/^true$/i.test(readAttribute(element, "aria-readonly")) &&
      !/^true$/i.test(readAttribute(element, "aria-hidden")) &&
      !/^true$/i.test(readAttribute(element, "aria-disabled")) &&
      !closest(element, '[hidden], [aria-hidden="true" i], [aria-disabled="true" i], [inert], .markdown-body, [data-testid="markdown-body"]') &&
      isRendered(element);
  }

  function isEffectivelyDisabled(element) {
    if (!element || element.disabled) return true;
    try {
      if (typeof element.matches === "function" && element.matches(":disabled")) {
        return true;
      }
    } catch (_error) {
      // The fieldset fallback covers older or test DOM implementations.
    }
    const fieldset = closest(element, "fieldset");
    return Boolean(fieldset && fieldset.disabled);
  }

  function isRendered(element) {
    try {
      if (typeof element.checkVisibility === "function") {
        return element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
      }
      return typeof element.getClientRects !== "function" || element.getClientRects().length > 0;
    } catch (_error) {
      return false;
    }
  }

  function hasCommentAction(form) {
    const action = form?.action || readAttribute(form, "action");
    if (!action) return false;
    try {
      const url = new URL(action, "https://github.com");
      return url.origin === "https://github.com" &&
        /^\/[^/]+\/[^/]+\/(?:issues\/\d+\/comments|pull\/\d+\/comment)\/?$/.test(url.pathname);
    } catch (_error) {
      return false;
    }
  }

  function composerMarkers(textarea) {
    const id = String(textarea && (textarea.id || readAttribute(textarea, "id")) || "");
    const form = closest(textarea, "form");
    const formId = String(form && (form.id || readAttribute(form, "id")) || "");
    const formClass = String(form && (form.className || readAttribute(form, "class")) || "");
    const commentAction = hasCommentAction(form);
    const react = Boolean(closest(textarea, "#react-issue-comment-composer"));
    const newComment = formClass.split(/[\t\n\f\r ]+/).includes("js-new-comment-form");
    if (id !== "new_comment_field" && formId !== "new_comment" && formId !== "new_comment_form" &&
        !newComment && !commentAction && !react) return null;
    return { id, formId, newComment, commentAction, react };
  }

  function isMainCommentComposer(textarea) {
    return Boolean(composerMarkers(textarea));
  }

  function targetsConversation(textarea, pathname) {
    // During Turbo navigation the outgoing form can remain visible after the
    // address bar changes. A PR can post through the corresponding issue URL.
    const form = textarea.form || closest(textarea, "form");
    const action = form?.action || readAttribute(form, "action");
    if (!isConversationPath(pathname) || !action) return true;
    try {
      const target = new URL(action, "https://github.com" + pathname);
      if (target.origin !== "https://github.com") return false;
      const match = /^\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)(?:\/comments?)?\/?$/i.exec(target.pathname);
      // GitHub also uses generic handlers such as /_graphql. An explicit
      // edit or review endpoint, however, is not the main conversation form.
      if (!match) return !/^\/[^/]+\/[^/]+\/(?:issues|pulls?)\/(?:\d+|comments?)(?:\/|$)/i.test(target.pathname);
      const page = /^\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)\/?$/i.exec(pathname);
      return Boolean(page && page[1].toLowerCase() === match[1].toLowerCase() && page[2] === match[2]);
    } catch (_error) {
      return false;
    }
  }

  function composerScore(textarea, pathname) {
    if (!isEditableTextarea(textarea)) return -1;
    const markers = composerMarkers(textarea);
    if (!markers || !targetsConversation(textarea, pathname)) return -1;
    let score = 0;
    const { id, formId, newComment, commentAction, react } = markers;
    const name = String(textarea.name || readAttribute(textarea, "name") || "");

    if (closest(textarea, '[data-testid="comment-composer"]')) score += 120;
    if (react) score += 110;
    if (id === "new_comment_field") score += 100;
    if (formId === "new_comment") score += 80;
    if (newComment) score += 70;
    if (commentAction) score += 60;
    if (name === "comment[body]") score += 30;
    return score;
  }

  function findCommentComposer(documentObject) {
    let candidates = [];
    try {
      candidates = Array.from(documentObject.querySelectorAll(COMPOSER_SELECTOR));
    } catch (_error) {
      return null;
    }
    let best = null;
    let bestScore = -1;
    const pathname = documentObject.location?.pathname || globalThis.location?.pathname;
    candidates.forEach((candidate) => {
      const score = composerScore(candidate, pathname);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      } else if (score === bestScore) {
        // GitHub may briefly render both the outgoing and incoming editor.
        best = null;
      }
    });
    return best;
  }

  function containsComposerCandidate(node, selector = COMPOSER_SELECTOR) {
    if (!node || Number(node.nodeType || 1) !== 1) return false;
    try {
      if (typeof node.matches === "function" && node.matches(selector)) return true;
      return typeof node.querySelector === "function" && Boolean(node.querySelector(selector));
    } catch (_error) {
      return false;
    }
  }

  function findToolbarAnchor(textarea) {
    return closest(textarea, "fieldset") || textarea;
  }

  function createSettingsAction(type, button, feedback, isCurrent) {
    let failed = "Could not open settings.";
    try {
      failed = chrome.i18n.getMessage("popup_could_not_open_options") || failed;
    } catch { /* A tab can outlive its extension context. */ }
    let pending = null;
    function clear() {
      if (pending) pending.silent = true;
      feedback.textContent = "";
    }
    function open(onStart) {
      if (pending || !isCurrent()) return;
      onStart?.();
      clear();
      const attempt = {};
      pending = attempt;
      button.disabled = true;
      function finish(ok) {
        if (pending !== attempt) return;
        pending = null;
        clearTimeout(attempt.timer);
        button.disabled = false;
        if (!ok && !attempt.silent && isCurrent()) feedback.textContent = failed;
      }
      try {
        attempt.timer = setTimeout(() => finish(false), 15000);
        chrome.runtime.sendMessage({ type }, result => finish(!chrome.runtime.lastError && result?.ok === true));
      } catch {
        finish(false);
      }
    }
    return { open, clear, get pending() { return Boolean(pending); } };
  }

  function boundedSelection(value, maximum, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(maximum, Math.max(0, Math.round(number)));
  }

  function setNativeValue(field, value) {
    try {
      const view = field.ownerDocument?.defaultView;
      const prototype = (field.tagName === "INPUT" ? view?.HTMLInputElement : view?.HTMLTextAreaElement)?.prototype;
      const descriptor = prototype && Object.getOwnPropertyDescriptor(prototype, "value");
      if (descriptor && typeof descriptor.set === "function") {
        descriptor.set.call(field, value);
        return;
      }
    } catch (_error) {
      // Direct assignment remains compatible with non-React and test fields.
    }
    field.value = value;
  }

  function createInputEvent(field, insertedText) {
    const view = field.ownerDocument && field.ownerDocument.defaultView;
    try {
      if (view && typeof view.InputEvent === "function") {
        return new view.InputEvent("input", {
          bubbles: true,
          cancelable: false,
          composed: true,
          data: insertedText,
          inputType: "insertText"
        });
      }
    } catch (_error) {
      // A plain bubbling event is sufficient for older GitHub/browser combinations.
    }
    try {
      const EventConstructor = view && view.Event || Event;
      return new EventConstructor("input", { bubbles: true, composed: true });
    } catch (_error) {
      return { type: "input", bubbles: true };
    }
  }

  function insertQuickReply(textarea, replyText, canInsert, onTooLong) {
    return isEditableTextarea(textarea) && writeDraft(textarea, replyText, false, canInsert, onTooLong);
  }

  function replaceCommentDraft(textarea, body, canReplace) {
    return isEditableTextarea(textarea) && writeDraft(textarea, body, true, canReplace);
  }

  function replaceIssueTitle(input, title, canReplace) {
    return isEditableTitle(input) && writeDraft(input, title, true, canReplace);
  }

  function normalizeFieldText(field, text) {
    return field.tagName === "INPUT" ? text.replace(/[\r\n]/g, "") : text.replace(/\r\n?/g, "\n");
  }

  function exceedsFieldLimit(field, text) {
    return field.maxLength >= 0 && text.length > field.maxLength && normalizeFieldText(field, text).length > field.maxLength;
  }

  function writeDraft(field, replyText, replace, canReplace = () => true, onTooLong = undefined) {
    // Match the native field's newline handling before computing the caret and input data.
    const insertedText = normalizeFieldText(field, String(replyText ?? ""));
    if (!insertedText) return false;
    try {
      const previous = field.value;
      const selectionStart = field.selectionStart, selectionEnd = field.selectionEnd;
      if (typeof field.focus === "function") field.focus();
      // GitHub may restore a saved draft, select a range or redirect focus
      // while the toolbar is handing editing back to the page.
      if (!canReplace() || field.value !== previous || !(field.tagName === "INPUT" ? isEditableTitle(field) : isEditableTextarea(field)) ||
          (field.ownerDocument && "activeElement" in field.ownerDocument && field.ownerDocument.activeElement !== field) ||
          (!replace && (field.selectionStart !== selectionStart || field.selectionEnd !== selectionEnd))) return false;
      let nextValue = insertedText;
      let nextCaret = insertedText.length;
      if (!replace) {
        const currentValue = String(previous || "");
        const start = boundedSelection(selectionStart, currentValue.length, currentValue.length);
        const end = boundedSelection(selectionEnd, currentValue.length, start);
        nextValue = currentValue.slice(0, Math.min(start, end)) + insertedText + currentValue.slice(Math.max(start, end));
        nextCaret += Math.min(start, end);
      }
      // Programmatic value setters bypass the browser's maxlength enforcement.
      if (exceedsFieldLimit(field, nextValue)) {
        onTooLong?.();
        return false;
      }
      setNativeValue(field, nextValue);
      if (typeof field.setSelectionRange === "function") {
        field.setSelectionRange(nextCaret, nextCaret);
      } else {
        field.selectionStart = nextCaret;
        field.selectionEnd = nextCaret;
      }
      if (typeof field.dispatchEvent === "function") {
        field.dispatchEvent(createInputEvent(field, insertedText));
      }
      return true;
    } catch (_error) {
      return false;
    }
  }

  try {
    globalThis.KosajiGithubQuickRepliesCore = Object.freeze({
      COMPOSER_SELECTOR,
      EXISTING_COMMENT_SELECTOR,
      containsComposerCandidate,
      createSettingsAction,
      findCommentComposer,
      findToolbarAnchor,
      exceedsFieldLimit,
      replaceCommentDraft,
      replaceIssueTitle,
      isEditableTitle,
      insertQuickReply,
      isConversationPath,
      isEditableTextarea,
      isRendered,
      isMainCommentComposer
    });
  } catch (_error) {
    return;
  }
})();
