const assert = require("node:assert/strict");
const test = require("node:test");
const subjectApi = require("../src/reply-subject.js");
const { createDocument, addCompose } = require("./helpers/reply-dom.js");

function runtime(options = {}) {
  const doc = createDocument();
  const compose = addCompose(doc, options);
  const scheduled = [];
  const statuses = [];
  let time = 0;
  const controller = subjectApi.createController({
    document: doc,
    now: () => time,
    scheduleScan: delay => scheduled.push(delay),
    onStatus: status => statuses.push(status)
  });
  if (options.enabled !== false) {
    controller.setEnabled(true);
  }
  return {
    doc, compose, controller, scheduled, statuses,
    tick(ms = 50) { time += ms; controller.scan(); },
    input(type = "beforeinput", target = compose.editor) {
      doc.dispatchEvent({ type, target, isTrusted: true });
    }
  };
}

test("reply subject opens the native editor once without changing draft fields", () => {
  const { doc, compose, controller } = runtime();
  doc.activeElement = compose.editor;
  controller.scan();
  controller.scan();
  assert.equal(compose.control.clickCount, 1);
  assert.equal(compose.item.clickCount, 1);
  assert.equal(compose.subject.hasAttribute("hidden"), false);
  assert.equal(compose.subject.value, "Original subject");
  assert.equal(compose.editor.textContent, "Draft body and quoted content");
  assert.equal(doc.activeElement, compose.editor);
  assert.equal(doc.documentElement.hasAttribute(subjectApi.PENDING_ATTRIBUTE), false);
});

test("reply subject supports replies and reply-all, including recreated editors", () => {
  for (const type of ["reply", "reply-all"]) {
    const r = runtime({ type, replaceEditor: true });
    r.controller.scan();
    r.controller.scan();
    assert.equal(r.compose.item.clickCount, 1);
    assert.equal(r.doc.activeElement, r.compose.currentEditor);
    assert.equal(r.compose.currentEditor.textContent, r.compose.editor.textContent);
  }
});

test("reply subject recognizes native menu labels in all twelve UI languages", () => {
  for (const editLabel of [
    "Edit subject", "Betreff bearbeiten", "Editar asunto", "Modifier l’objet",
    "Modifica oggetto", "제목 수정", "Onderwerp bewerken", "Editar assunto",
    "Изменить тему", "修改主题", "編輯主旨", "件名を編集"
  ]) {
    const r = runtime({ editLabel });
    r.controller.scan();
    assert.equal(r.compose.item.clickCount, 1, editLabel);
  }
});

test("reply subject leaves forwards, new messages and existing subject fields alone", () => {
  for (const options of [{ type: "forward" }, { type: "new" }, { subjectVisible: true }]) {
    const r = runtime(options);
    r.controller.scan();
    assert.equal(r.compose.control.clickCount, 0);
    assert.equal(r.compose.item.clickCount, 0);
  }
});

test("reply subject rejects forward labels even without Gmail's forward icon", () => {
  for (const forward of ["Forward", "転送", "Weiterleiten", "전달", "转发"]) {
    const r = runtime({ label: forward });
    r.controller.scan();
    assert.equal(r.compose.control.clickCount, 0);
  }
});

test("reply subject requires a response-type control with a known reply signal", () => {
  const r = runtime();
  r.compose.control.removeAttribute("class");
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 0);
  r.compose.control.setAttribute("aria-label", "Reply all");
  r.controller.scan();
  assert.equal(r.compose.item.clickCount, 1);
});

test("reply subject ignores received-message controls and cross-compose ancestors", () => {
  const r = runtime();
  r.compose.control.remove();
  r.doc.body.append(r.compose.control);
  const other = addCompose(r.doc, { type: "new", subjectVisible: true });
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 0);
  assert.equal(other.control.clickCount, 0);
});

test("reply subject never treats a control inside quoted body content as Gmail UI", () => {
  const r = runtime();
  r.compose.editor.append(r.compose.control);
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 0);
});

test("a single draft cannot borrow a reply control from outside its dialog or a received message", () => {
  for (const place of ["outside", "page", "received", "quote"]) {
    const r = runtime();
    r.compose.editor.focus();
    if (place === "page") {
      r.compose.root.removeAttribute("role");
      r.compose.root.removeAttribute("class");
    }
    if (place === "outside" || place === "page") {
      r.doc.body.append(r.compose.control);
    } else {
      const message = r.doc.createElement("div", { class: place === "received" ? "a3s" : "gmail_quote" });
      r.compose.root.append(message);
      message.append(r.compose.control);
    }
    r.controller.scan();
    assert.equal(r.compose.control.clickCount, 0, place);
  }
});

test("reply subject skips inactive surfaces and nested editable content", () => {
  for (const attrs of [{ inert: "" }, { "aria-hidden": "true" }, { contenteditable: "true" }, { class: "a3s" }]) {
    const r = runtime();
    const container = r.doc.createElement("div", attrs);
    r.doc.body.append(container);
    container.append(r.compose.root);
    r.controller.scan();
    assert.equal(r.compose.control.clickCount, 0);
  }
});

test("reply subject ignores hidden, disconnected and disabled reply controls", () => {
  for (const change of [
    r => r.compose.root.setAttribute("hidden", ""),
    r => r.compose.root.remove(),
    r => r.compose.control.setAttribute("aria-disabled", "true")
  ]) {
    const r = runtime();
    change(r);
    r.controller.scan();
    assert.equal(r.compose.control.clickCount, 0);
  }
});

test("reply subject preserves another compose's focus and only processes the active draft", () => {
  const r = runtime();
  const other = addCompose(r.doc);
  r.doc.activeElement = other.editor;
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 0);
  assert.equal(other.item.clickCount, 1);
  assert.equal(r.doc.activeElement, other.editor);
});

test("reply subject does not steal focus from search, recipients or an edited subject", () => {
  for (const inCompose of [false, true]) {
    const r = runtime();
    const input = r.doc.createElement("input", { name: inCompose ? "to" : "q" });
    (inCompose ? r.compose.root : r.doc.body).append(input);
    r.doc.activeElement = input;
    r.controller.scan();
    assert.equal(r.compose.control.clickCount, 0);
    assert.equal(r.doc.activeElement, input);
  }
});

test("reply subject does not operate before enablement or in a hidden tab", () => {
  const r = runtime({ enabled: false });
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 0);
  r.controller.setEnabled(true);
  r.doc.visibilityState = "hidden";
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 0);
  r.doc.visibilityState = "visible";
  r.controller.scan();
  assert.equal(r.compose.item.clickCount, 1);
});

test("reply subject remembers input before storage is ready and respects IME composition", () => {
  for (const type of ["beforeinput", "keydown", "pointerdown", "compositionstart"]) {
    const r = runtime({ enabled: false });
    r.input(type);
    r.controller.setEnabled(true);
    r.controller.scan();
    assert.equal(r.compose.control.clickCount, 0, type);
  }
});

test("reply subject waits for an asynchronous native menu without clicking twice", () => {
  const r = runtime({ delayedMenu: true });
  r.controller.scan();
  assert.equal(r.controller.isBusy(), true);
  assert.equal(r.doc.documentElement.getAttribute(subjectApi.PENDING_ATTRIBUTE), "true");
  r.tick();
  r.compose.showMenu();
  r.tick();
  assert.equal(r.compose.control.clickCount, 1);
  assert.equal(r.compose.item.clickCount, 1);
  assert.equal(r.controller.isBusy(), false);
});

test("reply subject times out, releases coordination and does not retry the same draft", () => {
  const r = runtime({ editLabel: "Unknown command" });
  r.controller.scan();
  r.tick(1300);
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 1);
  assert.equal(r.compose.item.clickCount, 0);
  assert.equal(r.compose.menu.isConnected, false);
  assert.equal(r.controller.isBusy(), false);
  assert.equal(r.statuses.at(-1), "limited");
  assert.equal(r.doc.documentElement.hasAttribute(subjectApi.PENDING_ATTRIBUTE), false);
});

test("reply subject yields when focus leaves the reply while its menu loads", () => {
  for (const inside of [false, true]) {
    const r = runtime({ delayedMenu: true });
    r.controller.scan();
    const field = r.doc.createElement("input", { name: inside ? "to" : "q" });
    (inside ? r.compose.root : r.doc.body).append(field);
    field.focus();
    r.compose.showMenu();
    r.tick();
    assert.equal(r.compose.item.clickCount, 0);
    assert.equal(r.controller.isBusy(), false);
    assert.equal(r.doc.activeElement, field);
  }
});

test("reply subject preserves recipient focus after Gmail exposes the subject", () => {
  const r = runtime();
  const recipient = r.doc.createElement("input", { name: "cc" });
  r.compose.root.append(recipient);
  r.compose.item.addEventListener("click", () => recipient.focus());
  r.controller.scan();
  assert.equal(r.compose.item.clickCount, 1);
  assert.equal(r.doc.activeElement, recipient);
});

test("reply subject verifies the draft again before activating a delayed menu item", () => {
  for (const variant of ["moved", "disabled", "subject", "editor", "new-control"]) {
    const r = runtime({ delayedMenu: true });
    r.controller.scan();
    const { editor, control, subject, item, root } = r.compose;
    if (variant === "moved") r.doc.body.append(control);
    if (variant === "disabled") control.setAttribute("aria-disabled", "true");
    if (variant === "subject") subject.removeAttribute("hidden");
    if (variant === "editor") editor.removeAttribute("contenteditable");
    if (variant === "new-control") root.append(addCompose(r.doc).control);
    r.compose.showMenu();
    r.tick();
    assert.equal(item.clickCount, 0, variant);
    assert.equal(r.controller.isBusy(), false, variant);
  }
});

test("reply subject accepts focus on a native menu item while the menu loads", () => {
  const r = runtime({ delayedMenu: true });
  r.controller.scan();
  r.compose.showMenu();
  r.compose.item.focus();
  r.tick();
  assert.equal(r.compose.item.clickCount, 1);
  assert.equal(r.doc.activeElement, r.compose.editor);
});

test("reply subject cancels pending menu actions when disabled or when user input arrives", () => {
  for (const type of ["disable", "beforeinput", "compositionstart", "keydown", "pointerdown"]) {
    const r = runtime({ delayedMenu: true });
    r.controller.scan();
    r.compose.showMenu();
    if (type === "disable") {
      r.controller.setEnabled(false);
    } else {
      r.input(type);
    }
    r.tick();
    assert.equal(r.compose.item.clickCount, 0, type);
    assert.equal(r.controller.isBusy(), false, type);
    assert.equal(r.doc.documentElement.hasAttribute(subjectApi.PENDING_ATTRIBUTE), false);
  }
});

test("reply subject does not touch a menu already opened by the user", () => {
  const r = runtime();
  r.compose.showMenu();
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 0);
  assert.equal(r.compose.item.clickCount, 0);
});

test("reply subject does not select ambiguous items or menus belonging to a different button", () => {
  const r = runtime({ delayedMenu: true });
  r.compose.control.setAttribute("aria-controls", "owned-menu");
  r.controller.scan();
  r.compose.menu.setAttribute("id", "other-menu");
  r.compose.showMenu();
  r.tick(1300);
  assert.equal(r.compose.item.clickCount, 0);
  assert.equal(r.compose.menu.isConnected, true);

  const duplicate = runtime({ delayedMenu: true });
  duplicate.controller.scan();
  const extraItem = duplicate.doc.createElement("div", { role: "menuitem" });
  extraItem.textContent = "Edit subject";
  duplicate.compose.menu.append(extraItem);
  duplicate.compose.showMenu();
  duplicate.tick();
  assert.equal(duplicate.compose.item.clickCount, 0);
  assert.equal(extraItem.clickCount, 0);
});

test("reply subject handles one menu transaction at a time", () => {
  const r = runtime({ delayedMenu: true });
  const other = addCompose(r.doc);
  r.controller.scan();
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 1);
  assert.equal(other.control.clickCount, 0);
});

test("reply subject never activates or dismisses unrelated menus while waiting for Gmail", () => {
  for (const variant of ["collapsed", "other-label", "quoted", "lost-id", "menu-in-editor"]) {
    const r = runtime({ delayedMenu: true });
    const { control, menu, editor, root, item } = r.compose;
    control.setAttribute("id", "response");
    if (variant === "lost-id") control.setAttribute("aria-controls", "response-menu");
    r.controller.scan();
    r.compose.showMenu();
    if (variant === "collapsed") control.setAttribute("aria-expanded", "false");
    if (variant === "other-label") menu.setAttribute("aria-labelledby", "other-button");
    if (variant === "lost-id") control.removeAttribute("aria-controls");
    if (variant === "menu-in-editor") editor.append(menu);
    if (variant === "quoted") {
      const quote = r.doc.createElement("div", { class: "gmail_quote" });
      root.append(quote);
      quote.append(menu);
    }
    r.tick();
    r.tick(1300);
    assert.equal(item.clickCount, 0, variant);
    assert.equal(menu.isConnected, true, variant);
    assert.equal(r.controller.isBusy(), false);
  }
});

test("reply subject accepts labelled native menus without expanded state", () => {
  const r = runtime({ delayedMenu: true });
  r.compose.control.setAttribute("id", "response");
  r.controller.scan();
  r.compose.showMenu();
  r.compose.control.removeAttribute("aria-expanded");
  r.compose.menu.setAttribute("aria-labelledby", "heading response");
  r.tick();
  assert.equal(r.compose.item.clickCount, 1);
});

test("reply subject yields to CC/BCC insertion until the insertion transaction finishes", () => {
  const r = runtime();
  r.doc.documentElement.setAttribute("data-kosaji-copy-rules-pending", "true");
  r.controller.scan();
  assert.equal(r.compose.control.clickCount, 0);
  r.doc.documentElement.removeAttribute("data-kosaji-copy-rules-pending");
  r.controller.scan();
  assert.equal(r.compose.item.clickCount, 1);
});

test("reply subject handles click failures without leaking a pending transaction", () => {
  const r = runtime();
  r.compose.control.click = () => { throw new Error("unavailable"); };
  assert.doesNotThrow(() => r.controller.scan());
  assert.equal(r.controller.isBusy(), false);
  assert.equal(r.statuses.at(-1), "limited");
});

test("reply subject fails closed if interaction listeners cannot be installed", () => {
  const doc = createDocument();
  const compose = addCompose(doc);
  doc.addEventListener = () => { throw new Error("unavailable"); };
  const controller = subjectApi.createController({ document: doc });
  controller.setEnabled(true);
  controller.scan();
  assert.equal(compose.control.clickCount, 0);
});

test("reply subject retries when initial body focus arrives after the first scan", () => {
  const r = runtime();
  const opener = r.doc.createElement("button");
  r.doc.body.append(opener);
  opener.focus();
  r.controller.scan();
  assert.equal(r.compose.item.clickCount, 0);
  r.compose.editor.focus();
  r.doc.dispatchEvent({ type: "focusin", target: r.compose.editor, isTrusted: true });
  assert.equal(r.scheduled.at(-1), 50);
  r.tick();
  assert.equal(r.compose.item.clickCount, 1);
});

test("reply subject dismisses late menus after Escape or disabling", () => {
  for (const disable of [false, true]) {
    const r = runtime({ delayedMenu: true });
    r.controller.scan();
    if (disable) r.controller.setEnabled(false);
    else r.input("keydown", r.compose.control);
    assert.equal(r.controller.hasPendingCleanup(), true);
    assert.equal(r.controller.isBusy(), false);
    r.compose.showMenu();
    r.compose.menu.focus();
    r.tick();
    assert.equal(r.compose.menu.isConnected, false);
    assert.equal(r.compose.item.clickCount, 0);
    assert.equal(r.doc.activeElement, r.compose.editor);
    assert.equal(r.controller.hasPendingCleanup(), false);
  }
});

test("late-menu cleanup is bounded and yields to a subsequent user pointer action", () => {
  for (const pointer of [false, true]) {
    const r = runtime({ delayedMenu: true });
    r.controller.scan();
    r.controller.setEnabled(false);
    if (pointer) r.input("pointerdown", r.compose.control);
    else r.tick(1300);
    assert.equal(r.controller.hasPendingCleanup(), false);
    r.compose.showMenu();
    r.tick();
    assert.equal(r.compose.menu.isConnected, true);
    assert.equal(r.compose.item.clickCount, 0);
  }
});

test("late-menu cleanup checks its deadline and user keyboard actions before dismissing", () => {
  for (const variant of ["timeout", "keydown", "removed"]) {
    const r = runtime({ delayedMenu: true });
    r.controller.scan();
    r.controller.setEnabled(false);
    if (variant === "keydown") r.input("keydown", r.compose.control);
    if (variant === "removed") r.compose.control.remove();
    r.compose.showMenu();
    r.tick(variant === "timeout" ? 1300 : 50);
    assert.equal(r.compose.menu.isConnected, true, variant);
    assert.equal(r.controller.hasPendingCleanup(), false);
  }
});

test("reply view continues late-menu cleanup after both features are switched off", () => {
  const vm = require("node:vm");
  const fs = require("node:fs");
  const doc = createDocument();
  const compose = addCompose(doc, { delayedMenu: true });
  const timers = new Map();
  let nextId = 1;
  let storageListener;
  const context = {
    document: doc,
    KosajiReplySubject: subjectApi,
    chrome: { runtime: {}, storage: {
      sync: { get(_keys, callback) { callback({ kosajiInboxGuardOptions: { autoEditReplySubject: true, autoExpandQuotedText: false } }); } },
      onChanged: { addListener(listener) { storageListener = listener; } }
    } },
    MutationObserver: class { observe() {} },
    setTimeout(callback) { const id = nextId++; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  const tick = () => {
    const callbacks = [...timers.values()];
    timers.clear();
    callbacks.forEach(callback => callback());
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("../src/reply-view.js"), "utf8"), context);
  tick();
  assert.equal(compose.control.clickCount, 1);
  storageListener({ kosajiInboxGuardOptions: { newValue: { autoEditReplySubject: false, autoExpandQuotedText: false } } }, "sync");
  assert.ok(timers.size > 0);
  compose.showMenu();
  tick();
  assert.equal(compose.menu.isConnected, false);
  assert.equal(compose.item.clickCount, 0);
  assert.equal(doc.documentElement.hasAttribute(subjectApi.PENDING_ATTRIBUTE), false);
  assert.equal(timers.size, 0);
});
