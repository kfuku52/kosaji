(function attachReplySubject(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.KosajiReplySubject = api;
})(typeof globalThis === "object" ? globalThis : this, function createReplySubjectApi() {
  "use strict";

  const EDITOR_SELECTOR = 'div[g_editable="true"][role="textbox"],.editable[contenteditable="true"],[contenteditable="true"][role="textbox"]';
  const SUBJECT_SELECTOR = 'input[name="subjectbox"]';
  const COMPOSE_BOUNDARY = '[role="dialog"],[gh="cm"]';
  const MESSAGE_CONTENT = '.a3s,.gmail_quote,[contenteditable="true"]';
  const CONTROL_SELECTOR = '.Un.J-JN-M-I,[role="button"][aria-haspopup],[role="button"][aria-label],[role="button"][data-tooltip]';
  const MENU_SELECTOR = '[role="menu"]';
  const ITEM_SELECTOR = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"]';
  const PENDING_ATTRIBUTE = "data-kosaji-reply-subject-pending";
  const MAX_COMPOSERS = 30;
  const MAX_ANCESTORS = 16;
  const POLL_MS = 50;
  const STEP_TIMEOUT_MS = 1200;
  const RESPONSE_LABEL = /^(?:type of response|response type|antworttyp|tipo de respuesta|type de réponse|tipo di risposta|reactietype|tipo de resposta|тип ответа|응답 유형|回复类型|回覆類型|返信の種類|応答の種類)$/iu;
  const REPLY_LABEL = /^(?:reply(?: (?:to )?all)?|antworten|allen antworten|responder(?: a todos)?|répondre(?: à tous)?|rispondi(?: a tutti)?|beantwoorden|allen beantwoorden|ответить(?: всем)?|답장|전체\s?답장|回复|回复全部|全部回复|回覆|全部回覆|回覆所有人|返信|全員に返信)$/iu;
  const FORWARD_LABEL = /^(?:forward|weiterleiten|reenviar|transférer|inoltra|doorsturen|encaminhar|переслать|전달|转发|轉寄|轉發|転送)$/iu;
  const EDIT_SUBJECT_LABEL = /^(?:edit subject|betreff bearbeiten|editar asunto|modifier l['’]objet|modifica oggetto|onderwerp bewerken|editar assunto|изменить тему|제목 수정|修改主题|编辑主题|編輯主旨|修改主旨|件名を編集)$/iu;

  function read(value, key) {
    try { return value && value[key]; } catch (_error) { return undefined; }
  }

  function attr(element, name) {
    try { return element && element.getAttribute(name) || ""; } catch (_error) { return ""; }
  }

  function queryAll(root, selector, limit = 100) {
    try { return Array.from(root.querySelectorAll(selector)).slice(0, limit); } catch (_error) { return []; }
  }

  function query(root, selector) {
    try { return root.querySelector(selector); } catch (_error) { return null; }
  }

  function matches(element, selector) {
    try { return Boolean(element && element.matches(selector)); } catch (_error) { return false; }
  }

  function contains(root, element) {
    try { return root === element || Boolean(root && element && root.contains(element)); } catch (_error) { return false; }
  }

  function closest(element, selector) {
    try { return element && element.closest(selector); } catch (_error) { return null; }
  }

  function visible(element) {
    if (!element || read(element, "isConnected") === false || attr(element, "aria-hidden") === "true") {
      return false;
    }
    try {
      if (closest(element, '[hidden],[inert],[aria-hidden="true"]')) {
        return false;
      }
      const rect = element.getBoundingClientRect();
      const win = read(read(element, "ownerDocument"), "defaultView");
      const style = win && win.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && (!style || (style.display !== "none" && style.visibility !== "hidden"));
    } catch (_error) {
      return false;
    }
  }

  function label(value) {
    return typeof value === "string"
      ? value.slice(0, 160).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim()
      : "";
  }

  function labels(element) {
    return ["aria-label", "data-tooltip", "title", "alt"].map(name => label(attr(element, name)));
  }

  function isResponseControl(element) {
    return visible(element) && attr(element, "aria-disabled") !== "true" && (
      matches(element, ".Un.J-JN-M-I") ||
      labels(element).some(value => RESPONSE_LABEL.test(value)) ||
      (attr(element, "aria-haspopup") && labels(element).some(value => REPLY_LABEL.test(value) || FORWARD_LABEL.test(value)))
    );
  }

  function isReplyControl(element) {
    const controlLabels = labels(element).concat(
      queryAll(element, "[aria-label],[alt],[data-tooltip]", 10).flatMap(labels)
    );
    // Gmail's response-type control uses .mI for Forward, including inline forwards.
    if (query(element, ".mI") || controlLabels.some(value => FORWARD_LABEL.test(value))) {
      return false;
    }
    return controlLabels.some(value => REPLY_LABEL.test(value)) ||
      (matches(element, ".Un.J-JN-M-I") && Boolean(query(element, ".J-JN-M-I-Jm img")));
  }

  function findCompose(editor) {
    if (closest(read(editor, "parentElement"), MESSAGE_CONTENT)) return null;
    const boundary = closest(editor, COMPOSE_BOUNDARY);
    const belongsToDraft = element => !contains(editor, element) && !closest(element, MESSAGE_CONTENT) &&
      closest(element, COMPOSE_BOUNDARY) === boundary;
    let root = read(editor, "parentElement");
    for (let depth = 0; root && depth < MAX_ANCESTORS; depth += 1, root = read(root, "parentElement")) {
      // Never cross into a thread or page that contains more than one draft.
      if (matches(root, "body,html") || queryAll(root, EDITOR_SELECTOR, 2).length !== 1) {
        return null;
      }
      const subject = queryAll(root, SUBJECT_SELECTOR, 2).find(element => belongsToDraft(element) && visible(element));
      const controls = queryAll(root, CONTROL_SELECTOR).filter(element => belongsToDraft(element) && isResponseControl(element));
      if (subject || controls.length === 1) {
        return { root, editor, subject, control: controls.length === 1 ? controls[0] : null };
      }
      if (root === boundary) break;
    }
    return null;
  }

  function findComposes(doc) {
    return queryAll(doc, EDITOR_SELECTOR, MAX_COMPOSERS).filter(visible).map(findCompose).filter(Boolean);
  }

  function click(element) {
    try {
      if (!visible(element) || attr(element, "aria-disabled") === "true" || typeof element.click !== "function") {
        return false;
      }
      const win = read(read(element, "ownerDocument"), "defaultView");
      if (win && typeof win.MouseEvent === "function") {
        for (const type of ["mousedown", "mouseup"]) {
          element.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, view: win }));
        }
      }
      element.click();
      return true;
    } catch (_error) {
      return false;
    }
  }

  function createController({ document: doc, scheduleScan = () => {}, now = Date.now, onStatus = () => {} }) {
    const handled = new WeakSet();
    const interacted = new WeakSet();
    let enabled = false;
    let pending = null;
    let cancelledMenu = null;
    let limited = false;
    let listening = false;
    let listenerSetupAttempted = false;

    function report() {
      onStatus(!enabled ? "disabled" : limited || !listening ? "limited" : "active");
    }

    function setPending(value) {
      try {
        const root = doc.documentElement;
        if (value) {
          root.setAttribute(PENDING_ATTRIBUTE, "true");
        } else {
          root.removeAttribute(PENDING_ATTRIBUTE);
        }
      } catch (_error) {
        // Coordination must not prevent the native reply UI from working.
      }
    }

    function menus() {
      return queryAll(doc, MENU_SELECTOR, 20).filter(visible);
    }

    function menuIds(control) {
      return `${attr(control, "aria-controls")} ${attr(control, "aria-owns")}`.trim().split(/\s+/).filter(Boolean);
    }

    function ownedMenu(operation) {
      const candidates = menus();
      const { control } = operation;
      if (candidates.length !== 1 || !visible(control) || attr(control, "aria-expanded") === "false") return null;
      const [menu] = candidates;
      if (closest(menu, MESSAGE_CONTENT)) return null;
      const ids = menuIds(control);
      const id = attr(menu, "id");
      if (operation.menuIds.length && !operation.menuIds.includes(id)) return null;
      if (ids.length && !ids.includes(id)) return null;
      const labelledBy = attr(menu, "aria-labelledby").trim();
      if (!ids.length && labelledBy && attr(control, "id") &&
          !labelledBy.split(/\s+/).includes(attr(control, "id"))) return null;
      return menu;
    }

    function closeMenu(operation) {
      if (operation.phase !== "menu") {
        return;
      }
      const menu = ownedMenu(operation);
      try {
        const win = doc.defaultView;
        if (menu && win && typeof win.KeyboardEvent === "function") {
          operation.dismissedMenu = menu;
          menu.dispatchEvent(new win.KeyboardEvent("keydown", {
            key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true
          }));
          return true;
        }
      } catch (_error) {
        // Do not click another command to dismiss an unrecognized menu.
      }
      return false;
    }

    function finish({ failed = false, dismiss = false } = {}) {
      const operation = pending;
      pending = null;
      if (operation && dismiss) {
        if (operation.phase === "menu" && !closeMenu(operation)) {
          cancelledMenu = { ...operation, deadline: now() + STEP_TIMEOUT_MS };
        }
        if (operation.phase === "menu" && visible(operation.editor)) {
          restoreBodyFocus(operation, operation);
        }
      }
      setPending(false);
      limited = limited || failed;
      report();
      scheduleScan(POLL_MS);
    }

    function handleInteraction(event) {
      if (!event || !event.isTrusted) {
        return;
      }
      // A subsequent interaction may open a user-owned menu. Relinquish it.
      cancelledMenu = null;
      if (pending) {
        // Trusted typing (including IME), pointer input or Escape always wins.
        finish({ dismiss: event.type !== "pointerdown" });
      }
      const target = read(event, "target");
      let editor = matches(target, EDITOR_SELECTOR) ? target : null;
      if (!editor) {
        for (const compose of findComposes(doc)) {
          if (contains(compose.root, target)) {
            editor = compose.editor;
            break;
          }
        }
      }
      if (editor) {
        interacted.add(editor);
      }
    }

    function listen() {
      if (listenerSetupAttempted) {
        return;
      }
      listenerSetupAttempted = true;
      try {
        for (const type of ["pointerdown", "keydown", "beforeinput", "compositionstart"]) {
          doc.addEventListener(type, handleInteraction, true);
        }
        doc.addEventListener("focusin", () => {
          if (enabled && !pending) {
            scheduleScan(POLL_MS);
          }
        }, true);
        doc.addEventListener("visibilitychange", () => {
          if (pending && doc.visibilityState === "hidden") {
            finish({ dismiss: true });
          }
          if (enabled) {
            scheduleScan(POLL_MS);
          }
        });
        listening = true;
      } catch (_error) {
        limited = true;
      }
    }

    function setEnabled(value) {
      enabled = value === true;
      if (enabled) {
        listen();
      } else if (pending) {
        finish({ dismiss: true });
      }
      report();
    }

    function ownsFocus(operation, compose, menu) {
      const active = read(doc, "activeElement");
      return !active || active === doc.body || active === doc.documentElement ||
        contains(operation.control, active) || contains(menu, active) ||
        contains(compose.editor, active) || active === compose.subject;
    }

    function restoreBodyFocus(operation, compose) {
      if (!ownsFocus(operation, compose, operation.dismissedMenu)) {
        return;
      }
      try {
        compose.editor.focus({ preventScroll: true });
        if (operation.selection && contains(compose.editor, operation.selection.commonAncestorContainer)) {
          const selection = doc.defaultView.getSelection();
          selection.removeAllRanges();
          selection.addRange(operation.selection);
        }
      } catch (_error) {
        // Gmail owns the draft and remains editable if focus cannot be restored.
      }
    }

    function advance() {
      const operation = pending;
      if (!operation) {
        return;
      }
      if (!enabled || doc.visibilityState === "hidden" || now() >= operation.deadline) {
        finish({ failed: enabled, dismiss: true });
        return;
      }
      if (operation.phase === "menu") {
        const compose = visible(operation.editor) && findCompose(operation.editor);
        if (!compose || compose.root !== operation.root || compose.control !== operation.control ||
            compose.subject || !isReplyControl(operation.control)) {
          finish({ dismiss: contains(operation.root, operation.control) });
          return;
        }
        const menu = ownedMenu(operation);
        if (!ownsFocus(operation, compose, menu)) {
          finish({ dismiss: true });
          return;
        }
        const items = queryAll(menu, ITEM_SELECTOR).filter(item => visible(item) &&
          attr(item, "aria-disabled") !== "true" && EDIT_SUBJECT_LABEL.test(label(attr(item, "aria-label") || read(item, "textContent"))));
        if (menu && items.length === 1) {
          operation.phase = "subject";
          operation.deadline = now() + STEP_TIMEOUT_MS;
          if (!click(items[0])) {
            operation.phase = "menu";
            finish({ failed: true, dismiss: true });
            return;
          }
        }
      }
      if (operation.phase === "subject") {
        const candidates = findComposes(doc).filter(compose => compose.subject && (
          compose.editor === operation.editor ||
          (!visible(operation.editor) && !operation.beforeEditors.has(compose.editor))
        ));
        if (candidates.length === 1) {
          handled.add(candidates[0].editor);
          restoreBodyFocus(operation, candidates[0]);
          finish();
          return;
        }
        if (candidates.length > 1) {
          finish({ failed: true });
          return;
        }
      }
      scheduleScan(POLL_MS);
    }

    function scan() {
      if (cancelledMenu) {
        const operation = cancelledMenu;
        if (now() >= operation.deadline || !visible(operation.control)) {
          cancelledMenu = null;
        } else if (closeMenu(operation)) {
          cancelledMenu = null;
          if (visible(operation.editor)) {
            restoreBodyFocus(operation, operation);
          }
        } else {
          scheduleScan(POLL_MS);
        }
        return;
      }
      if (!enabled || !listening || doc.visibilityState === "hidden") {
        return;
      }
      try {
        if (pending) {
          advance();
          return;
        }
        if (menus().length || attr(doc.documentElement, "data-kosaji-copy-rules-pending") === "true") {
          return;
        }
        const composers = findComposes(doc);
        const active = read(doc, "activeElement");
        for (const compose of composers) {
          if (compose.subject || !compose.control || !isReplyControl(compose.control) ||
              handled.has(compose.editor) || interacted.has(compose.editor) ||
              attr(compose.control, "aria-expanded") === "true") {
            continue;
          }
          // Do not steal focus from another draft, a search field or other controls.
          if (active && active !== doc.body && active !== doc.documentElement && !contains(compose.root, active)) {
            continue;
          }
          if (active && contains(compose.root, active) && !contains(compose.editor, active)) {
            continue;
          }
          handled.add(compose.editor);
          pending = {
            ...compose,
            phase: "menu",
            menuIds: menuIds(compose.control),
            deadline: now() + STEP_TIMEOUT_MS,
            beforeEditors: new Set(queryAll(doc, EDITOR_SELECTOR, MAX_COMPOSERS)),
            selection: null
          };
          try {
            const selection = doc.defaultView.getSelection();
            if (selection.rangeCount && contains(compose.editor, selection.getRangeAt(0).commonAncestorContainer)) {
              pending.selection = selection.getRangeAt(0).cloneRange();
            }
          } catch (_error) {
            // Focus restoration does not require a readable selection.
          }
          setPending(true);
          if (!click(compose.control)) {
            finish({ failed: true, dismiss: true });
            return;
          }
          advance();
          return;
        }
      } catch (_error) {
        finish({ failed: true, dismiss: true });
      }
    }

    // Observe user input even while storage is loading, before auto-edit is enabled.
    listen();
    return Object.freeze({ setEnabled, scan, isBusy: () => Boolean(pending), hasPendingCleanup: () => Boolean(cancelledMenu) });
  }

  return Object.freeze({ createController, findCompose, isReplyControl, EDITOR_SELECTOR, PENDING_ATTRIBUTE });
});
