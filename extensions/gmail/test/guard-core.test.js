const assert = require("node:assert/strict");
const test = require("node:test");

const guard = require("../src/guard-core.js");

class FakeElement {
  constructor(tagName, attrs = {}, text = "") {
    this.tagName = tagName.toUpperCase();
    this.attrs = Object.assign({}, attrs);
    this.textContent = text;
    this.innerText = text;
    this.children = [];
    this.parent = null;
    this.id = this.attrs.id || "";
    this.rect = this.attrs.rect || {
      left: 0,
      top: 0,
      right: 100,
      bottom: 30
    };
  }

  append(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  prepend(child) {
    child.parent = this;
    this.children.unshift(child);
    return child;
  }

  getAttribute(name) {
    return this.attrs[name] || null;
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }

  getBoundingClientRect() {
    return this.rect;
  }

  getRootNode() {
    let node = this;

    while (node.parent) {
      node = node.parent;
    }

    return node;
  }

  getElementById(id) {
    const stack = [this];

    while (stack.length) {
      const node = stack.shift();

      if (node.id === id || node.attrs.id === id) {
        return node;
      }

      stack.push(...node.children);
    }

    return null;
  }

  closest(selector) {
    let node = this;

    while (node) {
      if (node.matches(selector)) {
        return node;
      }

      node = node.parent;
    }

    return null;
  }

  matches(selector) {
    return selector
      .split(",")
      .map((part) => part.trim())
      .some((part) => this.matchesOne(part));
  }

  matchesOne(selector) {
    if (selector === "button") {
      return this.tagName === "BUTTON";
    }

    if (selector === "a[href]") {
      return this.tagName === "A" && Boolean(this.attrs.href);
    }

    if (selector === "input[type=\"button\"]") {
      return this.tagName === "INPUT" && this.attrs.type === "button";
    }

    if (selector === "input[type=\"submit\"]") {
      return this.tagName === "INPUT" && this.attrs.type === "submit";
    }

    if (selector === "[role=\"button\"]") {
      return this.attrs.role === "button";
    }

    if (selector === "[role=\"menuitem\"]") {
      return this.attrs.role === "menuitem";
    }

    if (selector === "li[data-tooltip]") {
      return this.tagName === "LI" && Boolean(this.attrs["data-tooltip"]);
    }

    if (selector === "li[aria-label]") {
      return this.tagName === "LI" && Boolean(this.attrs["aria-label"]);
    }

    if (selector === "li[title]") {
      return this.tagName === "LI" && Boolean(this.attrs.title);
    }

    if (selector === "[aria-label]") {
      return Boolean(this.attrs["aria-label"]);
    }

    if (selector === "[aria-labelledby]") {
      return Boolean(this.attrs["aria-labelledby"]);
    }

    if (selector === "[data-tooltip]") {
      return Boolean(this.attrs["data-tooltip"]);
    }

    if (selector === "[title]") {
      return Boolean(this.attrs.title);
    }

    if (/^\[[a-z0-9-]+\]$/i.test(selector)) {
      return Boolean(this.attrs[selector.slice(1, -1)]);
    }

    if (/^\.[a-z0-9_-]+$/i.test(selector)) {
      return String(this.attrs.class || "").split(/\s+/).includes(selector.slice(1));
    }

    if (selector === "tr.zA") {
      return this.tagName === "TR" && String(this.attrs.class || "").split(/\s+/).includes("zA");
    }

    if (selector === "[data-legacy-thread-id]") {
      return Boolean(this.attrs["data-legacy-thread-id"]);
    }

    if (selector === "[data-legacy-message-id]") {
      return Boolean(this.attrs["data-legacy-message-id"]);
    }

    if (selector === "tr[role=\"row\"][data-legacy-thread-id]") {
      return this.tagName === "TR" && this.attrs.role === "row" && Boolean(this.attrs["data-legacy-thread-id"]);
    }

    if (selector === "tr[role=\"row\"][data-legacy-message-id]") {
      return this.tagName === "TR" && this.attrs.role === "row" && Boolean(this.attrs["data-legacy-message-id"]);
    }

    if (selector === "tr[role=\"row\"]") {
      return this.tagName === "TR" && this.attrs.role === "row";
    }

    if (selector === "div[role=\"row\"][data-legacy-thread-id]") {
      return this.tagName === "DIV" && this.attrs.role === "row" && Boolean(this.attrs["data-legacy-thread-id"]);
    }

    if (selector === "div[role=\"row\"][data-legacy-message-id]") {
      return this.tagName === "DIV" && this.attrs.role === "row" && Boolean(this.attrs["data-legacy-message-id"]);
    }

    if (selector === "div[role=\"row\"]") {
      return this.tagName === "DIV" && this.attrs.role === "row";
    }

    return false;
  }

  querySelector(selector) {
    const stack = [...this.children];

    while (stack.length) {
      const node = stack.shift();

      if (node.matches(selector)) {
        return node;
      }

      stack.push(...node.children);
    }

    return null;
  }

  querySelectorAll(selector) {
    const matches = [];
    const stack = [...this.children];

    while (stack.length) {
      const node = stack.shift();

      if (node.matches(selector)) {
        matches.push(node);
      }

      stack.push(...node.children);
    }

    return matches;
  }

  contains(candidate) {
    if (candidate === this) {
      return true;
    }

    const stack = [...this.children];

    while (stack.length) {
      const node = stack.shift();

      if (node === candidate) {
        return true;
      }

      stack.push(...node.children);
    }

    return false;
  }
}

function makeRow(id, top = 0, options = {}) {
  if (typeof top === "object") {
    options = top;
    top = options.top || 0;
  }

  const classes = ["zA"];

  if (options.unread) {
    classes.push("zE");
  }

  const row = new FakeElement(
    "tr",
    {
      role: "row",
      class: classes.join(" "),
      "data-legacy-thread-id": id,
      rect: {
        left: 0,
        top,
        right: 600,
        bottom: top + 36
      }
    },
    `${options.sender || `sender-${id}@example.com`} subject ${id}`
  );
  const senderCell = row.append(new FakeElement("td"));
  senderCell.append(
    new FakeElement(
      "span",
      {
        email: options.sender || `sender-${id}@example.com`
      },
      options.sender || `sender-${id}@example.com`
    )
  );
  const subjectCell = row.append(new FakeElement("td"));
  subjectCell.append(new FakeElement("span", { class: "bog" }, options.subject || `subject ${id}`));

  if (options.starred) {
    row.append(new FakeElement("span", { "aria-label": "Starred" }));
  }

  if (options.important) {
    row.append(new FakeElement("span", { "aria-label": "Important" }));
  }

  if (options.attachment) {
    row.append(new FakeElement("span", { title: "Attachment" }));
  }

  const cell = row.append(new FakeElement("td"));
  const deleteButton = cell.append(
    new FakeElement("div", {
      role: "button",
      "aria-label": "Delete",
      "data-tooltip": "Delete",
      rect: {
        left: 540,
        top,
        right: 576,
        bottom: top + 36
      }
    })
  );

  return { row, deleteButton };
}

function makeSignaturelessRow(top = 0) {
  const row = new FakeElement(
    "tr",
    {
      role: "row",
      class: "zA",
      rect: {
        left: 0,
        top,
        right: 600,
        bottom: top + 36
      }
    },
    ""
  );
  const cell = row.append(new FakeElement("td"));
  const deleteButton = cell.append(
    new FakeElement("div", {
      role: "button",
      "aria-label": "Delete",
      "data-tooltip": "Delete",
      rect: {
        left: 540,
        top,
        right: 576,
        bottom: top + 36
      }
    })
  );

  return { row, deleteButton };
}

function makeRoleOnlyRow(text = "role only sender subject", top = 0) {
  const row = new FakeElement(
    "tr",
    {
      role: "row",
      rect: {
        left: 0,
        top,
        right: 600,
        bottom: top + 36
      }
    },
    text
  );
  const senderCell = row.append(new FakeElement("td"));
  senderCell.append(new FakeElement("span", { email: "role-only@example.com" }, "role-only@example.com"));
  const cell = row.append(new FakeElement("td"));
  const deleteButton = cell.append(
    new FakeElement("div", {
      role: "button",
      "aria-label": "Delete",
      "data-tooltip": "Delete",
      rect: {
        left: 540,
        top,
        right: 576,
        bottom: top + 36
      }
    })
  );

  return { row, deleteButton };
}

function makeTextOnlyRow(text, top = 0) {
  const row = new FakeElement(
    "tr",
    {
      role: "row",
      class: "zA",
      rect: {
        left: 0,
        top,
        right: 600,
        bottom: top + 36
      }
    },
    text
  );
  const cell = row.append(new FakeElement("td"));
  const deleteButton = cell.append(
    new FakeElement("div", {
      role: "button",
      "aria-label": "Delete",
      "data-tooltip": "Delete",
      rect: {
        left: 540,
        top,
        right: 576,
        bottom: top + 36
      }
    })
  );

  return { row, deleteButton };
}

function makeEvent(type, target, overrides = {}) {
  return Object.assign(
    {
      type,
      target,
      detail: 1,
      clientX: 552,
      clientY: 18,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        this.propagationStopped = true;
      }
    },
    overrides
  );
}

function addArchiveControl(row, label = "Archive", tagName = "div") {
  const top = row.rect && Number.isFinite(row.rect.top) ? row.rect.top : 0;
  const cell = row.append(new FakeElement("td"));

  return cell.append(
    new FakeElement(tagName, {
      role: tagName.toLowerCase() === "li" ? undefined : "button",
      "aria-label": label,
      "data-tooltip": label,
      rect: {
        left: 504,
        top,
        right: 540,
        bottom: top + 36
      }
    })
  );
}

function makeController(options = {}, hooks = {}) {
  let time = 1000;
  const blocks = [];
  const allows = [];
  const confirms = [];
  const controller = guard.createGuardController({
    options,
    now: () => time,
    onBlocked: (detail) => blocks.push(detail),
    onAllowed: (detail) => allows.push(detail),
    confirmDelete: (detail) => {
      confirms.push(detail);
      return hooks.confirmDelete ? hooks.confirmDelete(detail) : true;
    }
  });

  return {
    controller,
    blocks,
    allows,
    confirms,
    setTime(nextTime) {
      time = nextTime;
    },
    advance(ms) {
      time += ms;
    }
  };
}

test("recognizes Gmail row delete controls", () => {
  const { row, deleteButton } = makeRow("thread-a");
  const context = guard.getDeleteContext(deleteButton);

  assert.equal(context.row, row);
  assert.equal(context.rowSignature, "data-legacy-thread-id:thread-a");
  assert.equal(context.actionType, "delete");
  assert.equal(context.actionControl, context.deleteControl);
  assert.equal(context.deleteControl.matchedLabel, "Delete");
});

test("recognizes Gmail row archive controls without treating them as deletes", () => {
  const { row } = makeRow("thread-archive");
  const archiveButton = addArchiveControl(row);
  const context = guard.getActionContext(archiveButton);

  assert.equal(context.row, row);
  assert.equal(context.rowSignature, "data-legacy-thread-id:thread-archive");
  assert.equal(context.actionType, "archive");
  assert.equal(context.actionControl.control, archiveButton);
  assert.equal(context.actionControl.matchedLabel, "Archive");
  assert.equal(context.deleteControl, null);
  assert.equal(guard.getDeleteContext(archiveButton), null);
  assert.equal(guard.isArchiveControl(archiveButton).actionType, "archive");
  assert.equal(guard.isDeleteControl(archiveButton), null);
});

test("recognizes current Gmail tooltip-only list item archive controls", () => {
  const { row } = makeRoleOnlyRow("current Gmail archive row");
  row.attrs.class = "zA";
  row.append(new FakeElement("span", { "data-legacy-thread-id": "thread-current-archive" }));
  row.append(new FakeElement("span", { "data-legacy-thread-id": "thread-current-archive" }));
  const toolbar = row.append(new FakeElement("ul", { class: "bqY", role: "toolbar" }));
  const archiveItem = toolbar.append(new FakeElement("li", {
    class: "bqX brq",
    "data-tooltip": "アーカイブ"
  }));
  const context = guard.getActionContext(archiveItem);

  assert.equal(context.row, row);
  assert.equal(context.rowSignature, "data-legacy-thread-id:thread-current-archive");
  assert.equal(context.actionType, "archive");
  assert.equal(context.actionControl.control, archiveItem);
  assert.equal(context.actionControl.matchedLabel, "アーカイブ");
});

test("recognizes localized archive command labels", () => {
  const labels = [
    "Archive (e)",
    "Archivar",
    "Archiver",
    "Archivieren",
    "Arquivar",
    "Archivia",
    "Archiveren",
    "Архивировать",
    "アーカイブ",
    "归档",
    "歸檔",
    "封存",
    "보관처리"
  ];

  for (const label of labels) {
    const { row } = makeRow(`thread-archive-${label}`);
    const archiveButton = addArchiveControl(row, label);
    const context = guard.getActionContext(archiveButton);

    assert.equal(context.actionType, "archive", `${label} should be treated as archive`);
    assert.equal(context.actionControl.matchedLabel, label);
  }
});

test("does not treat unarchive or archive-state labels as archive commands", () => {
  const labels = [
    "Unarchive",
    "Remove from archive",
    "Archive undo",
    "アーカイブを解除",
    "アーカイブ済み",
    "取消归档",
    "移出封存",
    "보관 취소",
    "보관됨"
  ];

  for (const label of labels) {
    const { row } = makeRow(`thread-not-archive-${label}`);
    const archiveButton = addArchiveControl(row, label);

    assert.equal(guard.getActionContext(archiveButton), null, `${label} should not be treated as archive`);
  }
});

test("recognizes current Gmail tooltip-only list item delete controls", () => {
  const { row } = makeRoleOnlyRow("current Gmail sender subject");
  row.attrs.class = "zA";
  row.append(new FakeElement("div", {
    "data-legacy-thread-id": "thread-current-gmail"
  }));
  row.append(new FakeElement("span", {
    "data-legacy-thread-id": "thread-current-gmail"
  }));
  const cell = row.append(new FakeElement("td", { class: "bq4 xY" }));
  const toolbar = cell.append(new FakeElement("ul", { class: "bqY", role: "toolbar" }));
  const deleteItem = toolbar.append(new FakeElement("li", {
    class: "bqX bru",
    "data-tooltip": "削除"
  }));

  const context = guard.getDeleteContext(deleteItem);

  assert.equal(context.row, row);
  assert.equal(context.rowSignature, "data-legacy-thread-id:thread-current-gmail");
  assert.equal(context.deleteControl.control, deleteItem);
  assert.equal(context.deleteControl.matchedLabel, "削除");
});

test("recognizes labelled Gmail list item delete controls across supported attributes", () => {
  for (const [attribute, label] of [["aria-label", "Delete"], ["title", "Move to trash"]]) {
    const { row } = makeRow(`thread-list-item-${attribute}`);
    const deleteItem = row.append(new FakeElement("li", { [attribute]: label }));
    const context = guard.getDeleteContext(deleteItem);

    assert.equal(context.row, row);
    assert.equal(context.deleteControl.control, deleteItem);
    assert.equal(context.deleteControl.matchedLabel, label);
  }
});

test("does not treat non-delete Gmail list item actions as delete controls", () => {
  const { row } = makeRow("thread-list-item-archive");
  const archiveItem = row.append(new FakeElement("li", {
    class: "bqX brq",
    "data-tooltip": "アーカイブ"
  }));

  assert.equal(guard.getDeleteContext(archiveItem), null);
});

test("current Gmail list item deletes reach optional confirmation guards", () => {
  const { row } = makeRow("thread-current-gmail-confirm");
  const deleteItem = row.append(new FakeElement("li", {
    class: "bqX bru",
    "data-tooltip": "削除"
  }));
  const { controller, confirms } = makeController({ confirmListDeletes: true });

  const down = makeEvent("pointerdown", deleteItem);
  const click = makeEvent("click", deleteItem);

  assert.equal(controller.handleEvent(down).reason, "armed");
  assert.equal(controller.handleEvent(click).reason, "verified");
  assert.equal(confirms.length, 1);
  assert.deepEqual(confirms[0].reasons, ["list-delete"]);
});

test("current Gmail list item archives reach optional confirmation guards", () => {
  const { row } = makeRow("thread-current-gmail-archive-confirm");
  const archiveItem = addArchiveControl(row, "アーカイブ", "li");
  const { controller, confirms, allows } = makeController({ confirmListDeletes: true });

  assert.equal(controller.handleEvent(makeEvent("pointerdown", archiveItem)).reason, "armed");
  assert.equal(controller.handleEvent(makeEvent("click", archiveItem)).reason, "verified");
  assert.equal(confirms.length, 1);
  assert.equal(confirms[0].actionType, "archive");
  assert.deepEqual(confirms[0].reasons, ["list-delete"]);
  assert.equal(allows[0].actionType, "archive");
});

test("allows a verified archive click on the same row", () => {
  const { row } = makeRow("thread-archive-allowed");
  const archiveButton = addArchiveControl(row);
  const { controller, allows } = makeController();

  assert.equal(controller.handleEvent(makeEvent("pointerdown", archiveButton)).reason, "armed");
  assert.equal(controller.handleEvent(makeEvent("click", archiveButton)).reason, "verified");
  assert.equal(allows.length, 1);
  assert.equal(allows[0].actionType, "archive");
  assert.equal(allows[0].recentActionCount, 1);
  assert.equal(allows[0].recentDeleteCount, 0);
});

test("blocks archive during the post-row-change cooldown", () => {
  const { row } = makeRow("thread-archive-cooldown");
  const archiveButton = addArchiveControl(row);
  const { controller, blocks } = makeController({
    guardUntilPointerMovesAfterInsertion: false,
    recentInsertionBlockMs: 900
  });

  controller.noteRowsInserted([row]);
  const result = controller.handleEvent(makeEvent("pointerdown", archiveButton));

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "recent-row-list-change");
  assert.equal(blocks[0].actionType, "archive");
});

test("default cooldown guards new rows while leaving consecutive row removals uninterrupted", () => {
  assert.equal(guard.DEFAULT_OPTIONS.recentInsertionBlockMs, 600);
  assert.equal(guard.DEFAULT_OPTIONS.recentRemovalBlockMs, 0);
  assert.equal(guard.DEFAULT_OPTIONS.guardUntilPointerMovesAfterInsertion, true);

  for (const actionType of ["delete", "archive"]) {
    const first = makeRow(`thread-${actionType}-first`);
    const second = makeRow(`thread-${actionType}-second`);
    const firstControl = actionType === "archive" ? addArchiveControl(first.row) : first.deleteButton;
    const secondControl = actionType === "archive" ? addArchiveControl(second.row) : second.deleteButton;
    const inserted = makeRow(`thread-${actionType}-incoming`);
    const { controller } = makeController();

    controller.noteRowsInserted([inserted.row]);
    assert.equal(controller.handleEvent(makeEvent("pointerdown", firstControl)).reason, "pointer-not-moved-after-insertion");

    const afterCooldown = makeController();

    assert.equal(afterCooldown.controller.handleEvent(makeEvent("pointerdown", firstControl)).reason, "armed");
    assert.equal(afterCooldown.controller.handleEvent(makeEvent("click", firstControl)).reason, "verified");
    afterCooldown.controller.noteRowsRemoved([first.row]);
    assert.equal(afterCooldown.controller.handleEvent(makeEvent("pointerdown", secondControl)).reason, "armed");
  }
});

test("default cooldown ignores one Gmail replenishment insertion caused by a verified row action", () => {
  for (const actionType of ["delete", "archive"]) {
    for (const mutationOrder of ["insertion-first", "removal-first"]) {
      const first = makeRow(`thread-${actionType}-${mutationOrder}-first`);
      const second = makeRow(`thread-${actionType}-${mutationOrder}-second`, 40);
      const replenishment = makeRow(`thread-${actionType}-${mutationOrder}-replenishment`, 80);
      const firstControl = actionType === "archive" ? addArchiveControl(first.row) : first.deleteButton;
      const secondControl = actionType === "archive" ? addArchiveControl(second.row) : second.deleteButton;
      const { controller, advance } = makeController();

      assert.equal(controller.handleEvent(makeEvent("pointerdown", firstControl)).reason, "armed");
      assert.equal(controller.handleEvent(makeEvent("click", firstControl)).reason, "verified");
      advance(1);

      if (mutationOrder === "insertion-first") {
        controller.noteRowsInserted([replenishment.row]);
        advance(1);
        controller.noteRowsRemoved([first.row]);
      } else {
        controller.noteRowsRemoved([first.row]);
        advance(1);
        controller.noteRowsInserted([replenishment.row]);
      }

      advance(1);
      assert.equal(controller.handleEvent(makeEvent("pointerdown", secondControl, { clientY: 58 })).reason, "armed");
      assert.equal(controller.handleEvent(makeEvent("click", secondControl, { clientY: 58 })).reason, "verified");
    }
  }
});

test("self-action removal stays exempt when Gmail strips row identity before detaching it", () => {
  const first = makeRow("thread-stripped-self-action-first");
  const second = makeRow("thread-stripped-self-action-second", 40);
  const replenishment = makeRow("thread-stripped-self-action-replenishment", 80);
  const removedWrapper = new FakeElement("tbody");
  const { controller, advance } = makeController();

  controller.handleEvent(makeEvent("pointerdown", first.deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", first.deleteButton)).reason, "verified");
  advance(1);

  first.row.attrs = {};
  removedWrapper.append(first.row);
  assert.equal(controller.noteRowsRemoved([removedWrapper]), true);
  advance(1);
  controller.noteRowsInserted([replenishment.row]);
  advance(1);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", second.deleteButton, { clientY: 58 })).reason, "armed");
});

test("toolbar delete mutations do not arm the new-mail guard", () => {
  const toolbarDelete = new FakeElement("button", { "aria-label": "Delete" }, "Delete");
  const removed = makeRow("thread-toolbar-self-action-removed");
  const replenishment = makeRow("thread-toolbar-self-action-replenishment");
  const target = makeRow("thread-toolbar-self-action-target");
  const { controller, advance } = makeController();

  assert.equal(controller.handleEvent(makeEvent("pointerdown", toolbarDelete)).reason, "not-row-delete");
  assert.equal(controller.handleEvent(makeEvent("click", toolbarDelete, { isTrusted: true })).reason, "not-row-delete");
  advance(1);
  controller.noteRowsRemoved([removed.row]);
  advance(1);
  controller.noteRowsInserted([replenishment.row]);
  advance(1);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", target.deleteButton)).reason, "armed");
});

test("self-action replenishment exemption does not consume later new-row protection", () => {
  const first = makeRow("thread-replenishment-first");
  const second = makeRow("thread-replenishment-second", 40);
  const replenishment = makeRow("thread-replenishment-bottom", 80);
  const incoming = makeRow("thread-genuinely-incoming");
  const { controller, advance } = makeController();

  controller.handleEvent(makeEvent("pointerdown", first.deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", first.deleteButton)).reason, "verified");
  advance(1);
  controller.noteRowsRemoved([first.row]);
  advance(1);
  controller.noteRowsInserted([replenishment.row]);
  advance(1);
  controller.noteRowsInserted([incoming.row]);
  advance(1);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", second.deleteButton)).reason, "pointer-not-moved-after-insertion");
});

test("removing a different row does not exempt a new-row insertion", () => {
  const first = makeRow("thread-mismatched-first");
  const unrelated = makeRow("thread-mismatched-removal");
  const second = makeRow("thread-mismatched-second", 40);
  const incoming = makeRow("thread-mismatched-incoming");
  const { controller, advance } = makeController();

  controller.handleEvent(makeEvent("pointerdown", first.deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", first.deleteButton)).reason, "verified");
  advance(1);
  controller.noteRowsRemoved([unrelated.row]);
  advance(1);
  controller.noteRowsInserted([incoming.row]);
  advance(1);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", second.deleteButton)).reason, "pointer-not-moved-after-insertion");
});

test("unused self-action replenishment exemption expires", () => {
  const first = makeRow("thread-expiring-first");
  const second = makeRow("thread-expiring-second", 40);
  const incoming = makeRow("thread-expiring-incoming");
  const { controller, advance } = makeController();

  controller.handleEvent(makeEvent("pointerdown", first.deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", first.deleteButton)).reason, "verified");
  advance(1);
  controller.noteRowsRemoved([first.row]);
  advance(1001);
  controller.noteRowsInserted([incoming.row]);
  advance(1);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", second.deleteButton)).reason, "pointer-not-moved-after-insertion");
});

test("self-action replenishment during the next click still triggers the during-click guard", () => {
  const first = makeRow("thread-during-click-first");
  const second = makeRow("thread-during-click-second", 40);
  const replenishment = makeRow("thread-during-click-replenishment", 80);
  const { controller, advance } = makeController();

  controller.handleEvent(makeEvent("pointerdown", first.deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", first.deleteButton)).reason, "verified");
  advance(1);
  controller.noteRowsRemoved([first.row]);
  advance(1);
  assert.equal(
    controller.handleEvent(makeEvent("pointerdown", second.deleteButton, { clientY: 58 })).reason,
    "armed"
  );
  advance(1);
  controller.noteRowsInserted([replenishment.row]);
  advance(1);

  assert.equal(
    controller.handleEvent(makeEvent("click", second.deleteButton, { clientY: 58 })).reason,
    "row-list-changed-during-click"
  );
});

test("configured removal cooldown blocks consecutive delete and archive row actions for 600ms", () => {
  for (const actionType of ["delete", "archive"]) {
    const first = makeRow(`thread-configured-${actionType}-first`);
    const second = makeRow(`thread-configured-${actionType}-second`);
    const firstControl = actionType === "archive" ? addArchiveControl(first.row) : first.deleteButton;
    const secondControl = actionType === "archive" ? addArchiveControl(second.row) : second.deleteButton;
    const { controller, advance } = makeController({ recentRemovalBlockMs: 600 });

    assert.equal(controller.handleEvent(makeEvent("pointerdown", firstControl)).reason, "armed");
    assert.equal(controller.handleEvent(makeEvent("click", firstControl)).reason, "verified");
    controller.noteRowsRemoved([first.row]);

    advance(599);
    assert.equal(controller.handleEvent(makeEvent("pointerdown", secondControl)).reason, "recent-row-list-change");

    advance(1);
    assert.equal(controller.handleEvent(makeEvent("pointerdown", secondControl)).reason, "armed");
  }
});

test("stored cooldown settings migrate to separate insertion and removal values", () => {
  const legacy = guard.mergeOptions(guard.migrateStoredOptions({
    enabled: true,
    recentInsertionBlockMs: 900
  }));
  assert.equal(legacy.recentInsertionBlockMs, 600);
  assert.equal(legacy.recentRemovalBlockMs, 0);

  const versionTwoDefault = guard.mergeOptions(guard.migrateStoredOptions({
    settingsVersion: 2,
    recentInsertionBlockMs: 0
  }));
  assert.equal(versionTwoDefault.recentInsertionBlockMs, 600);
  assert.equal(versionTwoDefault.recentRemovalBlockMs, 0);

  const versionTwoManual = guard.mergeOptions(guard.migrateStoredOptions({
    settingsVersion: 2,
    recentInsertionBlockMs: 700
  }));
  assert.equal(versionTwoManual.recentInsertionBlockMs, 700);
  assert.equal(versionTwoManual.recentRemovalBlockMs, 700);

  const versionThreeMirroredDefault = guard.mergeOptions(guard.migrateStoredOptions({
    settingsVersion: 3,
    recentInsertionBlockMs: 600,
    recentRemovalBlockMs: 600
  }));
  assert.equal(versionThreeMirroredDefault.recentInsertionBlockMs, 600);
  assert.equal(versionThreeMirroredDefault.recentRemovalBlockMs, 0);

  const versionThreeManualRemoval = guard.mergeOptions(guard.migrateStoredOptions({
    settingsVersion: 3,
    recentInsertionBlockMs: 600,
    recentRemovalBlockMs: 700
  }));
  assert.equal(versionThreeManualRemoval.recentInsertionBlockMs, 600);
  assert.equal(versionThreeManualRemoval.recentRemovalBlockMs, 700);

  const current = guard.mergeOptions(guard.migrateStoredOptions({
    settingsVersion: guard.DEFAULT_OPTIONS.settingsVersion,
    recentInsertionBlockMs: 800,
    recentRemovalBlockMs: 300
  }));
  assert.equal(current.recentInsertionBlockMs, 800);
  assert.equal(current.recentRemovalBlockMs, 300);

  const versionFour = guard.mergeOptions(guard.migrateStoredOptions({
    settingsVersion: 4,
    enabled: true
  }));
  assert.equal(versionFour.settingsVersion, 5);
  assert.equal(versionFour.guardUntilPointerMovesAfterInsertion, true);

  const versionFourOptOut = guard.mergeOptions(guard.migrateStoredOptions({
    settingsVersion: 4,
    guardUntilPointerMovesAfterInsertion: false
  }));
  assert.equal(versionFourOptOut.settingsVersion, 5);
  assert.equal(versionFourOptOut.guardUntilPointerMovesAfterInsertion, false);
});

test("blocks when the protected action changes between press and click", () => {
  const { row, deleteButton } = makeRow("thread-action-switch");
  const archiveButton = addArchiveControl(row);
  const { controller, blocks } = makeController();

  assert.equal(controller.handleEvent(makeEvent("pointerdown", archiveButton)).reason, "armed");
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-identity-changed");
  assert.equal(blocks[0].actionType, "delete");
});

test("requires the second click to use the same protected action", () => {
  const { row, deleteButton } = makeRow("thread-action-second-click");
  const archiveButton = addArchiveControl(row);
  const { controller } = makeController({
    guardListShifts: false,
    requireSecondClickDeletes: true
  });

  assert.equal(controller.handleEvent(makeEvent("pointerdown", archiveButton)).reason, "armed");
  assert.equal(controller.handleEvent(makeEvent("click", archiveButton)).reason, "second-click-required");

  assert.equal(controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason, "armed");
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).reason, "second-click-required");
});

test("rapid-action confirmation includes preceding archive actions", () => {
  const first = makeRow("thread-rapid-archive-1");
  const second = makeRow("thread-rapid-archive-2");
  const firstArchive = addArchiveControl(first.row);
  const secondArchive = addArchiveControl(second.row);
  const { controller, confirms, advance } = makeController({
    rapidDeleteGuard: true,
    rapidDeleteThreshold: 1,
    rapidDeleteWindowMs: 10000
  });

  controller.handleEvent(makeEvent("pointerdown", firstArchive));
  assert.equal(controller.handleEvent(makeEvent("click", firstArchive)).reason, "verified");

  advance(100);
  controller.handleEvent(makeEvent("pointerdown", secondArchive));
  assert.equal(controller.handleEvent(makeEvent("click", secondArchive)).reason, "verified");

  assert.equal(confirms.length, 1);
  assert.equal(confirms[0].actionType, "archive");
  assert.deepEqual(confirms[0].reasons, ["rapid-delete"]);
});

test("prefers the structural message row over attributed inner controls", () => {
  const { row, deleteButton } = makeRow("thread-a", {
    sender: "owner@example.com"
  });
  deleteButton.attrs["data-legacy-thread-id"] = "inner-control-thread-id";

  const context = guard.getDeleteContext(deleteButton);

  assert.equal(context.row, row);
  assert.equal(context.rowSignature, "data-legacy-thread-id:thread-a");
  assert.equal(context.metadata.sender, "owner@example.com");
});

test("recognizes role-only message rows before attributed inner controls", () => {
  const { row, deleteButton } = makeRoleOnlyRow("role-only row subject");
  deleteButton.attrs["data-legacy-thread-id"] = "inner-control-thread-id";

  const context = guard.getDeleteContext(deleteButton);

  assert.equal(context.row, row);
  assert.notEqual(context.row, deleteButton);
  assert.equal(context.rowSignature, "text:role-only row subject");
  assert.equal(context.metadata.sender, "role-only@example.com");
});

test("uses a unique non-control descendant Gmail thread id for row identity", () => {
  const { row, deleteButton } = makeRoleOnlyRow("current Gmail row subject");
  const firstIdentityNode = row.append(new FakeElement("div", {
    "data-legacy-thread-id": "descendant-thread-id"
  }));
  const secondIdentityNode = row.append(new FakeElement("span", {
    "data-legacy-thread-id": "descendant-thread-id"
  }));

  assert.ok(firstIdentityNode);
  assert.ok(secondIdentityNode);

  const context = guard.getDeleteContext(deleteButton);

  assert.equal(context.row, row);
  assert.equal(context.rowSignature, "data-legacy-thread-id:descendant-thread-id");
});

test("does not trust ambiguous descendant Gmail row ids", () => {
  const { row, deleteButton } = makeRoleOnlyRow("ambiguous descendant row subject");
  row.append(new FakeElement("div", { "data-legacy-thread-id": "thread-a" }));
  row.append(new FakeElement("div", { "data-legacy-thread-id": "thread-b" }));

  const context = guard.getDeleteContext(deleteButton);

  assert.equal(context.rowSignature, "text:ambiguous descendant row subject");
});

test("ignores non-interactive labels that mention delete", () => {
  const { row } = makeRow("thread-a");
  const label = row.append(new FakeElement("span", { "aria-label": "Delete this word from the subject" }));

  assert.equal(guard.getDeleteContext(label), null);
});

test("recognizes delete labels on an icon inside an interactive control", () => {
  const { row } = makeRow("thread-a");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", { role: "button" }));
  const icon = button.append(new FakeElement("span", { "aria-label": "Delete" }));

  const context = guard.getDeleteContext(icon);

  assert.equal(context.row, row);
  assert.equal(context.deleteControl.control, button);
});

test("recognizes delete labels on sibling descendants inside an interactive control", () => {
  const { row } = makeRow("thread-a");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", { role: "button" }));
  button.append(new FakeElement("span", { "aria-label": "Delete" }));
  const surface = button.append(new FakeElement("span"));

  const context = guard.getDeleteContext(surface);

  assert.equal(context.row, row);
  assert.equal(context.deleteControl.control, button);
  assert.equal(context.deleteControl.matchedLabel, "Delete");
});

test("ignores descendant delete labels whose parent chain cannot reach the control", () => {
  const { row } = makeRow("thread-detached-descendant-delete-label");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", { role: "button" }));
  const surface = button.append(new FakeElement("span"));
  const detachedLabel = new FakeElement("span", { "aria-label": "Delete" });

  detachedLabel.parent = new FakeElement("div");
  detachedLabel.closest = () => button;
  button.querySelectorAll = () => [detachedLabel];

  assert.equal(guard.getDeleteContext(surface), null);
});

test("ignores labels that belong to a nested interactive control", () => {
  const { row } = makeRow("thread-a");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", { role: "button" }));
  button.append(new FakeElement("span", { role: "button", "aria-label": "Delete" }));
  const surface = button.append(new FakeElement("span"));

  assert.equal(guard.getDeleteContext(surface), null);
});

test("recognizes delete labels on an ancestor between target and control", () => {
  const { row } = makeRow("thread-a");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", { role: "button" }));
  const icon = button.append(new FakeElement("span", { "aria-label": "Delete" }));
  const path = icon.append(new FakeElement("span"));

  const context = guard.getDeleteContext(path);

  assert.equal(context.row, row);
  assert.equal(context.deleteControl.control, button);
});

test("recognizes delete controls labelled by referenced ARIA text", () => {
  const { row } = makeRow("thread-aria-delete");
  const label = row.append(new FakeElement("span", { id: "delete-label" }, "Delete"));
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", {
    role: "button",
    "aria-labelledby": label.id
  }));

  const context = guard.getDeleteContext(button);

  assert.equal(context.row, row);
  assert.equal(context.deleteControl.control, button);
  assert.equal(context.deleteControl.matchedLabel, "Delete");
});

test("ignores delete labels when the target parent chain cannot reach the control", () => {
  const { row } = makeRow("thread-long-target-parent");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", {
    role: "button",
    "aria-label": "Archive"
  }));
  const surface = button.append(new FakeElement("span", { "aria-label": "Delete" }));
  let current = surface;

  surface.closest = (selector) => {
    return selector.includes("[role=\"button\"]") ? button : null;
  };

  for (let index = 0; index < 105; index += 1) {
    const next = new FakeElement("span");
    current.parent = next;
    current = next;
  }

  assert.equal(guard.getDeleteContext(surface), null);
});

test("falls back to text row signatures when row ids are oversized", () => {
  const { row, deleteButton } = makeRoleOnlyRow("sender@example.com oversized id subject");

  row.attrs["data-legacy-thread-id"] = "x".repeat(513);
  row.id = "y".repeat(513);

  const context = guard.getDeleteContext(deleteButton);

  assert.equal(context.row, row);
  assert.equal(context.rowSignature, "text:sender@example.com oversized id subject");
});

test("falls back to text row signatures when padded row ids exceed the raw bound", () => {
  const { row, deleteButton } = makeRoleOnlyRow("sender@example.com padded id subject");

  row.attrs["data-legacy-thread-id"] = `${" ".repeat(513)}thread-a`;

  const context = guard.getDeleteContext(deleteButton);

  assert.equal(context.row, row);
  assert.equal(context.rowSignature, "text:sender@example.com padded id subject");
});

test("uses the combined ARIA labelledby text for delete controls", () => {
  const splitDelete = makeRow("thread-aria-split-delete");
  const moveLabel = splitDelete.row.append(new FakeElement("span", { id: "move-label" }, "Move"));
  const trashLabel = splitDelete.row.append(new FakeElement("span", { id: "trash-label" }, "to trash"));
  const deleteCell = splitDelete.row.append(new FakeElement("td"));
  const splitButton = deleteCell.append(new FakeElement("div", {
    role: "button",
    "aria-labelledby": `${moveLabel.id} ${trashLabel.id}`
  }));

  const context = guard.getDeleteContext(splitButton);

  assert.equal(context.row, splitDelete.row);
  assert.equal(context.deleteControl.matchedLabel, "Move to trash");

  const notDelete = makeRow("thread-aria-split-not-delete");
  const doNotLabel = notDelete.row.append(new FakeElement("span", { id: "do-not-label" }, "Do not"));
  const deleteLabel = notDelete.row.append(new FakeElement("span", { id: "delete-label-2" }, "Delete"));
  const notDeleteCell = notDelete.row.append(new FakeElement("td"));
  const notDeleteButton = notDeleteCell.append(new FakeElement("div", {
    role: "button",
    "aria-labelledby": `${doNotLabel.id} ${deleteLabel.id}`
  }));

  assert.equal(guard.getDeleteContext(notDeleteButton), null);
});

test("bounds ARIA labelledby references for delete controls", () => {
  const { row, deleteButton } = makeRow("thread-aria-reference-bound");
  const labels = Array.from({ length: 21 }, (_value, index) => {
    return row.append(new FakeElement("span", { id: `label-${index}` }, index === 20 ? "Delete" : ""));
  });

  deleteButton.attrs["aria-label"] = "";
  deleteButton.attrs["data-tooltip"] = "";
  deleteButton.attrs["aria-labelledby"] = labels.map((label) => label.id).join(" ");

  assert.equal(guard.getDeleteContext(deleteButton), null);

  labels[19].textContent = "Delete";
  labels[19].innerText = "Delete";

  assert.equal(guard.getDeleteContext(deleteButton).row, row);
});

test("ignores oversized ARIA labelledby ids while keeping later references", () => {
  const { row, deleteButton } = makeRow("thread-aria-id-bound");
  const label = row.append(new FakeElement("span", { id: "safe-delete-label" }, "Delete"));

  deleteButton.attrs["aria-label"] = "";
  deleteButton.attrs["data-tooltip"] = "";
  deleteButton.attrs["aria-labelledby"] = `${"x".repeat(513)} ${label.id}`;

  const context = guard.getDeleteContext(deleteButton);

  assert.equal(context.row, row);
  assert.equal(context.deleteControl.matchedLabel, "Delete");
});

test("recognizes delete command phrases and localized delete labels", () => {
  const moveToBin = makeRow("thread-bin");
  moveToBin.deleteButton.attrs["aria-label"] = "Move to bin";
  moveToBin.deleteButton.attrs["data-tooltip"] = "";
  assert.equal(guard.getDeleteContext(moveToBin.deleteButton).deleteControl.matchedLabel, "Move to bin");

  const shortcut = makeRow("thread-shortcut");
  shortcut.deleteButton.attrs["aria-label"] = "Delete (Shift+#)";
  shortcut.deleteButton.attrs["data-tooltip"] = "";
  assert.equal(guard.getDeleteContext(shortcut.deleteButton).deleteControl.matchedLabel, "Delete (Shift+#)");

  for (const label of [
    "Mover a la papelera",
    "Déplacer vers la corbeille",
    "In den Papierkorb verschieben",
    "Sposta nel cestino",
    "Elimina",
    "Verwijderen",
    "Excluir",
    "Удалить",
    "ゴミ箱に移動",
    "删除",
    "刪除",
    "移至垃圾箱"
  ]) {
    const localized = makeRow(`thread-localized-delete-${label}`);
    localized.deleteButton.attrs["aria-label"] = label;
    localized.deleteButton.attrs["data-tooltip"] = "";
    assert.equal(guard.getDeleteContext(localized.deleteButton).deleteControl.matchedLabel, label);
  }
});

test("ignores interactive labels that only mention delete in longer text", () => {
  const { row } = makeRow("thread-a");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", {
    role: "button",
    "aria-label": "Delete this word from the subject"
  }));

  assert.equal(guard.getDeleteContext(button), null);
});

test("ignores delete labels inside a control with a negative delete label", () => {
  const { row } = makeRow("thread-negative-control");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", {
    role: "button",
    "aria-label": "Do not delete"
  }));
  const icon = button.append(new FakeElement("span", { "aria-label": "Delete" }));

  assert.equal(guard.getDeleteContext(icon), null);
});

test("ignores hidden delete labels inside a non-delete control", () => {
  const { row } = makeRow("thread-hidden-delete-label");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", {
    role: "button",
    "aria-label": "Archive"
  }));
  const hiddenLabel = button.append(new FakeElement("span", { "aria-hidden": "true" }));
  const icon = hiddenLabel.append(new FakeElement("span", { "aria-label": "Delete" }));

  assert.equal(guard.getDeleteContext(button), null);
  assert.equal(guard.getDeleteContext(icon), null);
});

test("ignores aria-hidden text when reading delete label text", () => {
  const { row } = makeRow("thread-aria-hidden-text-label");
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", { role: "button" }));
  button.innerText = "Delete";
  button.textContent = "Delete";
  button.append(new FakeElement("span", { "aria-hidden": "true" }, "Delete"));

  assert.equal(guard.getDeleteContext(button), null);
});

test("ignores hidden referenced delete labels inside a non-delete control", () => {
  const { row } = makeRow("thread-hidden-referenced-delete-label");
  const hiddenLabel = row.append(new FakeElement("span", { id: "hidden-delete-label", hidden: "" }, "Delete"));
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", {
    role: "button",
    "aria-label": "Archive",
    "aria-labelledby": hiddenLabel.id
  }));

  assert.equal(guard.getDeleteContext(button), null);
});

test("ignores aria-hidden text when reading referenced label text", () => {
  const { row } = makeRow("thread-aria-hidden-referenced-text-label");
  const hiddenTextLabel = row.append(new FakeElement("span", { id: "aria-hidden-text-label" }));
  const cell = row.append(new FakeElement("td"));
  const button = cell.append(new FakeElement("div", {
    role: "button",
    "aria-label": "Archive",
    "aria-labelledby": hiddenTextLabel.id
  }));
  hiddenTextLabel.innerText = "Delete";
  hiddenTextLabel.textContent = "Delete";
  hiddenTextLabel.append(new FakeElement("span", { "aria-hidden": "true" }, "Delete"));

  assert.equal(guard.getDeleteContext(button), null);
});

test("ignores localized undo, cancel, state, or from-trash labels that mention delete or trash", () => {
  const labels = [
    "削除を元に戻す",
    "ゴミ箱への移動を取り消す",
    "削除しない",
    "削除済み",
    "ゴミ箱から移動",
    "取消删除",
    "恢復刪除",
    "撤消移至垃圾箱",
    "已删除",
    "已刪除",
    "移出垃圾箱",
    "从垃圾箱移出",
    "從垃圾箱移出",
    "ラベルを削除",
    "删除标签",
    "刪除標籤",
    "라벨 삭제",
    "举报垃圾邮件",
    "標示為垃圾郵件",
    "标记为垃圾邮件",
    "삭제 취소",
    "삭제됨",
    "삭제된 메일",
    "휴지통에서 이동"
  ];

  for (const label of labels) {
    const { deleteButton } = makeRow(`thread-not-delete-${label}`);
    deleteButton.attrs["aria-label"] = label;
    deleteButton.attrs["data-tooltip"] = "";

    assert.equal(guard.getDeleteContext(deleteButton), null, `${label} should not be treated as a delete command`);
  }
});

test("does nothing when the extension is disabled", () => {
  const { controller, blocks } = makeController({
    enabled: false,
    confirmListDeletes: true
  });
  const inserted = makeRow("thread-new");
  const { deleteButton } = makeRow("thread-a");

  assert.equal(controller.noteRowsInserted([inserted.row]), false);

  const down = makeEvent("pointerdown", deleteButton);
  const click = makeEvent("click", deleteButton);

  assert.equal(controller.handleEvent(down).reason, "disabled");
  assert.equal(controller.handleEvent(click).reason, "disabled");
  assert.equal(down.defaultPrevented, false);
  assert.equal(click.defaultPrevented, false);
  assert.equal(blocks.length, 0);
});

test("records row changes while disabled for protection after re-enable", () => {
  const { controller, blocks } = makeController({
    enabled: false,
    recentInsertionBlockMs: 900
  });
  const inserted = makeRow("thread-new");
  const { deleteButton } = makeRow("thread-a");

  assert.equal(controller.noteRowsInserted([inserted.row]), false);
  assert.equal(controller.getLastRowChangeAt(), 1000);
  assert.equal(controller.getLastRowInsertionAt(), 1000);

  controller.setOptions({
    enabled: true,
    recentInsertionBlockMs: 900
  });

  const down = makeEvent("pointerdown", deleteButton);
  const result = controller.handleEvent(down);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "recent-row-list-change");
  assert.equal(down.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "recent-row-list-change");
});

test("bounds indexed row change collections", () => {
  const { controller } = makeController();
  const inserted = makeRow("thread-bounded-change");
  const changedNodes = Array.from({ length: 5000 }, () => new FakeElement("span"));
  changedNodes[1000] = inserted.row;
  assert.equal(controller.noteRowsChanged(changedNodes), false);
  changedNodes[999] = inserted.row;
  assert.equal(controller.noteRowsChanged(changedNodes), true);
  assert.equal(controller.getLastRowChangeAt(), 1000);
});

test("allows a verified delete click on the same row", () => {
  const { controller, blocks } = makeController();
  const { deleteButton } = makeRow("thread-a");
  const down = makeEvent("pointerdown", deleteButton);
  const click = makeEvent("click", deleteButton);

  assert.equal(controller.handleEvent(down).blocked, false);
  assert.equal(controller.handleEvent(click).blocked, false);
  assert.equal(down.defaultPrevented, false);
  assert.equal(click.defaultPrevented, false);
  assert.equal(blocks.length, 0);
});

test("does not reuse stale pointer intent for a later synthetic click", () => {
  const { controller, blocks } = makeController();
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).blocked, false);

  const syntheticClick = makeEvent("click", deleteButton);
  const result = controller.handleEvent(syntheticClick);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "missing-pointer-intent");
  assert.equal(syntheticClick.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "missing-pointer-intent");
});

test("clears stale row delete intent when a click is not on a row delete", () => {
  const { controller, blocks } = makeController();
  const { deleteButton } = makeRow("thread-a");
  const outsideButton = new FakeElement("button", { "aria-label": "Archive" }, "Archive");

  assert.equal(controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason, "armed");
  assert.equal(controller.handleEvent(makeEvent("click", outsideButton)).reason, "not-row-delete");

  const laterClick = makeEvent("click", deleteButton);
  const result = controller.handleEvent(laterClick);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "missing-pointer-intent");
  assert.equal(laterClick.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "missing-pointer-intent");
});

test("ignores duplicate mousedown after pointerdown without replacing intent", () => {
  const { controller, blocks, advance } = makeController();
  const first = makeRow("thread-a", 0);
  const second = makeRow("thread-b", 0);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", first.deleteButton)).reason, "armed");
  advance(10);
  assert.equal(controller.handleEvent(makeEvent("mousedown", second.deleteButton)).reason, "duplicate-press-ignored");

  const click = makeEvent("click", second.deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-signature-changed");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-signature-changed");
});

test("allows a later mousedown to replace old press intent", () => {
  const { controller, blocks, advance } = makeController({
    duplicatePressWindowMs: 100
  });
  const first = makeRow("thread-a", 0);
  const second = makeRow("thread-b", 0);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", first.deleteButton)).reason, "armed");
  advance(150);
  assert.equal(controller.handleEvent(makeEvent("mousedown", second.deleteButton)).reason, "armed");

  const click = makeEvent("click", second.deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, false);
  assert.equal(click.defaultPrevented, false);
  assert.equal(blocks.length, 0);
});

test("does not arm row delete intent from a non-primary press", () => {
  const { controller, blocks } = makeController();
  const { deleteButton } = makeRow("thread-a");

  const rightPress = makeEvent("pointerdown", deleteButton, { button: 2 });
  const pressResult = controller.handleEvent(rightPress);
  const click = makeEvent("click", deleteButton);
  const clickResult = controller.handleEvent(click);

  assert.equal(pressResult.blocked, false);
  assert.equal(pressResult.reason, "non-primary-press");
  assert.equal(rightPress.defaultPrevented, false);
  assert.equal(clickResult.blocked, true);
  assert.equal(clickResult.reason, "missing-pointer-intent");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "missing-pointer-intent");
});

test("clears stale row delete intent when a non-primary press happens", () => {
  const { controller, blocks } = makeController();
  const first = makeRow("thread-a", 0);
  const second = makeRow("thread-b", 0);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", first.deleteButton)).reason, "armed");
  assert.equal(controller.handleEvent(makeEvent("mousedown", second.deleteButton, { button: 1 })).reason, "non-primary-press");

  const click = makeEvent("click", first.deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "missing-pointer-intent");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "missing-pointer-intent");
});

test("clears stale row delete intent when a primary non-delete press happens", () => {
  const { controller, blocks } = makeController();
  const { row, deleteButton } = makeRow("thread-a");
  const rowSurface = row.append(new FakeElement("span", {}, "Not a delete control"));

  assert.equal(controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason, "armed");
  assert.equal(controller.handleEvent(makeEvent("pointerdown", rowSurface)).reason, "not-row-delete");

  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "missing-pointer-intent");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "missing-pointer-intent");
});

test("allows keyboard-style row delete activation without pointer intent", () => {
  const { controller, blocks } = makeController();
  const { deleteButton } = makeRow("thread-a");
  const keyboardClick = makeEvent("click", deleteButton, { detail: 0 });

  const result = controller.handleEvent(keyboardClick);

  assert.equal(result.blocked, false);
  assert.equal(result.reason, "verified");
  assert.equal(keyboardClick.defaultPrevented, false);
  assert.equal(blocks.length, 0);
});

test("keyboard-style row delete ignores stale pointer intent", () => {
  const { controller, blocks } = makeController();
  const first = makeRow("thread-a", 0);
  const second = makeRow("thread-b", 40);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", first.deleteButton)).reason, "armed");

  const keyboardClick = makeEvent("click", second.deleteButton, {
    detail: 0,
    clientY: 58
  });
  const result = controller.handleEvent(keyboardClick);

  assert.equal(result.blocked, false);
  assert.equal(result.reason, "verified");
  assert.equal(keyboardClick.defaultPrevented, false);
  assert.equal(blocks.length, 0);
});

test("blocks keyboard-style row delete during the post-row-change cooldown", () => {
  const { controller, blocks } = makeController({ recentInsertionBlockMs: 600 });
  const inserted = makeRow("thread-new");
  const { deleteButton } = makeRow("thread-a");

  controller.noteRowsInserted([inserted.row]);

  const keyboardClick = makeEvent("click", deleteButton, { detail: 0 });
  const result = controller.handleEvent(keyboardClick);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "recent-row-list-change");
  assert.equal(keyboardClick.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "recent-row-list-change");
});

test("blocks row delete during the post-row-change cooldown", () => {
  const { controller, blocks, setTime } = makeController({
    guardUntilPointerMovesAfterInsertion: false,
    recentInsertionBlockMs: 600
  });
  const inserted = makeRow("thread-new");
  const { deleteButton } = makeRow("thread-a");

  controller.noteRowsInserted([inserted.row]);
  setTime(1300);

  const down = makeEvent("pointerdown", deleteButton);
  const result = controller.handleEvent(down);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "recent-row-list-change");
  assert.equal(down.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "recent-row-list-change");
});

test("clears pointer intent after a press blocked by recent row change", () => {
  const { controller, blocks, advance } = makeController({
    guardUntilPointerMovesAfterInsertion: false,
    recentInsertionBlockMs: 600
  });
  const inserted = makeRow("thread-new");
  const { deleteButton } = makeRow("thread-a");

  controller.noteRowsInserted([inserted.row]);

  const down = makeEvent("pointerdown", deleteButton);
  const downResult = controller.handleEvent(down);

  assert.equal(downResult.blocked, true);
  assert.equal(downResult.reason, "recent-row-list-change");

  advance(1000);

  const syntheticClick = makeEvent("click", deleteButton);
  const clickResult = controller.handleEvent(syntheticClick);

  assert.equal(clickResult.blocked, true);
  assert.equal(clickResult.reason, "missing-pointer-intent");
  assert.equal(syntheticClick.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "missing-pointer-intent");
});

test("keeps row actions blocked indefinitely until the pointer moves after new mail", () => {
  const { controller, blocks, advance } = makeController();
  const inserted = makeRow("thread-pointer-gate-new");
  const { deleteButton } = makeRow("thread-pointer-gate-target");

  controller.noteRowsInserted([inserted.row]);
  advance(5 * 60 * 1000);

  const down = makeEvent("pointerdown", deleteButton);
  const result = controller.handleEvent(down);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "pointer-not-moved-after-insertion");
  assert.equal(down.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "pointer-not-moved-after-insertion");
});

test("releases the new-mail pointer gate only after coordinates change", () => {
  const { controller, blocks, advance } = makeController();
  const inserted = makeRow("thread-pointer-coordinates-new");
  const { deleteButton } = makeRow("thread-pointer-coordinates-target");

  assert.equal(
    controller.handleEvent(makeEvent("pointermove", null, {
      pointerType: "mouse",
      clientX: 100,
      clientY: 100
    })).reason,
    "pointer-moved"
  );
  controller.noteRowsInserted([inserted.row]);
  advance(1000);

  assert.equal(
    controller.handleEvent(makeEvent("pointermove", null, {
      pointerType: "mouse",
      clientX: 100,
      clientY: 100
    })).reason,
    "pointer-unchanged"
  );
  assert.equal(
    controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason,
    "pointer-not-moved-after-insertion"
  );

  assert.equal(
    controller.handleEvent(makeEvent("pointermove", null, {
      pointerType: "mouse",
      clientX: 101,
      clientY: 100
    })).reason,
    "pointer-moved"
  );
  advance(651);

  assert.equal(controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason, "armed");
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).reason, "verified");
  assert.equal(blocks.length, 1);
});

test("does not release the new-mail pointer gate for synthetic touch or malformed moves", () => {
  const { controller, advance } = makeController();
  const inserted = makeRow("thread-pointer-ignored-new");
  const { deleteButton } = makeRow("thread-pointer-ignored-target");

  controller.handleEvent(makeEvent("pointermove", null, {
    pointerType: "mouse",
    clientX: 10,
    clientY: 10
  }));
  controller.noteRowsInserted([inserted.row]);
  advance(1000);

  const ignoredMoves = [
    { isTrusted: false, pointerType: "mouse", clientX: 11, clientY: 10 },
    { isTrusted: true, pointerType: "touch", clientX: 12, clientY: 10 },
    { isTrusted: true, pointerType: "mouse", clientX: Number.NaN, clientY: 10 },
    { isTrusted: true, pointerType: "mouse", clientX: 13, clientY: undefined }
  ];

  for (const move of ignoredMoves) {
    assert.equal(
      controller.handleEvent(makeEvent("pointermove", null, move)).reason,
      "ignored-pointer-move"
    );
  }

  assert.equal(
    controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason,
    "pointer-not-moved-after-insertion"
  );
});

test("pointer movement before insertion does not satisfy the new-mail pointer gate", () => {
  const { controller, advance } = makeController();
  const inserted = makeRow("thread-pointer-before-new");
  const { deleteButton } = makeRow("thread-pointer-before-target");

  controller.handleEvent(makeEvent("pointermove", null, { clientX: 10, clientY: 10 }));
  controller.handleEvent(makeEvent("pointermove", null, { clientX: 20, clientY: 10 }));
  controller.noteRowsInserted([inserted.row]);
  advance(1000);

  assert.equal(
    controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason,
    "pointer-not-moved-after-insertion"
  );
});

test("a later genuine insertion rearms the pointer gate", () => {
  const { controller, advance } = makeController();
  const firstInsertion = makeRow("thread-pointer-rearm-first");
  const secondInsertion = makeRow("thread-pointer-rearm-second");
  const { deleteButton } = makeRow("thread-pointer-rearm-target");

  controller.handleEvent(makeEvent("pointermove", null, { clientX: 10, clientY: 10 }));
  controller.noteRowsInserted([firstInsertion.row]);
  advance(1000);
  controller.handleEvent(makeEvent("pointermove", null, { clientX: 11, clientY: 10 }));
  assert.equal(controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason, "armed");

  controller.noteRowsInserted([secondInsertion.row]);
  advance(1000);
  assert.equal(
    controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason,
    "pointer-not-moved-after-insertion"
  );
});

test("the new-mail pointer gate is inert when its setting or row-shift guard is off", () => {
  for (const options of [
    { guardUntilPointerMovesAfterInsertion: false },
    { guardListShifts: false }
  ]) {
    const { controller, advance } = makeController(options);
    const inserted = makeRow(`thread-pointer-inert-new-${String(options.guardListShifts)}`);
    const { deleteButton } = makeRow(`thread-pointer-inert-target-${String(options.guardListShifts)}`);

    controller.noteRowsInserted([inserted.row]);
    advance(1000);

    assert.equal(controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason, "armed");
  }
});

test("turning the new-mail pointer gate off clears it until a future insertion", () => {
  const { controller, advance } = makeController();
  const firstInsertion = makeRow("thread-pointer-toggle-first");
  const secondInsertion = makeRow("thread-pointer-toggle-second");
  const { deleteButton } = makeRow("thread-pointer-toggle-target");

  controller.noteRowsInserted([firstInsertion.row]);
  advance(1000);
  controller.setOptions({
    ...controller.getOptions(),
    guardUntilPointerMovesAfterInsertion: false
  });
  controller.setOptions({
    ...controller.getOptions(),
    guardUntilPointerMovesAfterInsertion: true
  });

  assert.equal(controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason, "armed");

  controller.noteRowsInserted([secondInsertion.row]);
  advance(1000);
  assert.equal(
    controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason,
    "pointer-not-moved-after-insertion"
  );
});

test("keyboard activation is not held indefinitely by the pointer-movement setting", () => {
  const { controller, blocks, advance } = makeController();
  const inserted = makeRow("thread-pointer-keyboard-new");
  const { deleteButton } = makeRow("thread-pointer-keyboard-target");

  controller.noteRowsInserted([inserted.row]);
  advance(1000);

  const click = makeEvent("click", deleteButton, { detail: 0 });
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, false);
  assert.equal(result.reason, "verified");
  assert.equal(click.defaultPrevented, false);
  assert.equal(blocks.length, 0);
});

test("blocks row delete when a row is inserted during the click", () => {
  const { controller, blocks, advance } = makeController();
  const { deleteButton } = makeRow("thread-a");
  const inserted = makeRow("thread-new");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  advance(20);
  controller.noteRowsInserted([inserted.row]);

  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-list-changed-during-click");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-list-changed-during-click");
});

test("blocks row delete when a row changes at the same clock tick as the press", () => {
  const { controller, blocks } = makeController();
  const { deleteButton } = makeRow("thread-a");
  const inserted = makeRow("thread-new");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  controller.noteRowsChanged([inserted.row]);

  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-list-changed-during-click");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-list-changed-during-click");
});

test("blocks row delete when a row is removed during the click", () => {
  const { controller, blocks, advance } = makeController();
  const { deleteButton } = makeRow("thread-a");
  const removed = makeRow("thread-removed");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  advance(20);
  controller.noteRowsRemoved([removed.row]);

  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-list-changed-during-click");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-list-changed-during-click");
});

test("blocks row delete when the click lands on a different row", () => {
  const { controller, blocks } = makeController();
  const first = makeRow("thread-a", 0);
  const second = makeRow("thread-b", 0);

  controller.handleEvent(makeEvent("pointerdown", first.deleteButton));

  const click = makeEvent("click", second.deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-signature-changed");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-signature-changed");
});

test("blocks row delete when signatureless rows swap under the pointer", () => {
  const { controller, blocks } = makeController();
  const first = makeSignaturelessRow(0);
  const second = makeSignaturelessRow(0);

  controller.handleEvent(makeEvent("pointerdown", first.deleteButton));

  const click = makeEvent("click", second.deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-identity-changed");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-identity-changed");
});

test("blocks row delete when text-identical rows without stable ids swap", () => {
  const { controller, blocks } = makeController();
  const first = makeTextOnlyRow("same sender same subject", 0);
  const second = makeTextOnlyRow("same sender same subject", 0);

  controller.handleEvent(makeEvent("pointerdown", first.deleteButton));

  const click = makeEvent("click", second.deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(first.row.textContent, second.row.textContent);
  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-identity-changed");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-identity-changed");
});

test("blocks row delete when a signatureless row gains text during the click", () => {
  const { controller, blocks } = makeController();
  const { row, deleteButton } = makeSignaturelessRow(0);

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  row.textContent = "loaded sender loaded subject";
  row.innerText = row.textContent;

  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-signature-changed");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-signature-changed");
});

test("blocks row delete when a signatureless row loses text during the click", () => {
  const { controller, blocks } = makeController();
  const { row, deleteButton } = makeTextOnlyRow("sender subject", 0);

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  row.textContent = "";
  row.innerText = "";

  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-signature-changed");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-signature-changed");
});

test("blocks row delete when long signatureless row text changes after the prefix", () => {
  const { controller, blocks } = makeController();
  const sharedPrefix = "a".repeat(260);
  const { row, deleteButton } = makeTextOnlyRow(`${sharedPrefix} original tail`, 0);

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  row.textContent = `${sharedPrefix} changed tail`;
  row.innerText = row.textContent;

  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-signature-changed");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-signature-changed");
});

test("bounds text normalization before row signatures while preserving the tail", () => {
  const longPrefix = "a".repeat(120000);
  const { row } = makeTextOnlyRow(`${longPrefix} original tail`, 0);
  const signature = guard.getRowSignature(row);

  assert.match(signature, /\|len:100000\|/);
  assert.equal(signature.includes("original tail"), true);
  assert.equal(signature.length < 320, true);
});

test("bounded long row signatures still change when the preserved tail changes", () => {
  const sharedPrefix = "a".repeat(120000);
  const { row } = makeTextOnlyRow(`${sharedPrefix} original tail`, 0);
  const originalSignature = guard.getRowSignature(row);

  row.textContent = `${sharedPrefix} changed tail`;
  row.innerText = row.textContent;
  const changedSignature = guard.getRowSignature(row);

  assert.notEqual(changedSignature, originalSignature);
  assert.equal(originalSignature.includes("original tail"), true);
  assert.equal(changedSignature.includes("changed tail"), true);
});

test("blocks row delete when the original row moved away from the pointer", () => {
  const { controller, blocks } = makeController();
  const { row, deleteButton } = makeRow("thread-a", 0);

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  row.rect = {
    left: 0,
    top: 50,
    right: 600,
    bottom: 86
  };

  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "row-moved-under-pointer");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "row-moved-under-pointer");
});

test("confirms list-row deletes when enabled", () => {
  const { controller, blocks, confirms } = makeController(
    { confirmListDeletes: true },
    { confirmDelete: () => false }
  );
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "confirmation-declined");
  assert.equal(click.defaultPrevented, true);
  assert.deepEqual(confirms.at(-1).reasons, ["list-delete"]);
  assert.deepEqual(blocks.at(-1).reasons, ["list-delete"]);
});

test("confirms unread row deletes when enabled", () => {
  const { controller, confirms } = makeController(
    { confirmUnreadDeletes: true },
    { confirmDelete: () => false }
  );
  const { deleteButton } = makeRow("thread-a", { unread: true });

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(confirms.at(-1).metadata.isUnread, true);
  assert.deepEqual(confirms.at(-1).reasons, ["unread"]);
});

test("recognizes localized row metadata labels", () => {
  const unread = makeRow("thread-ja-unread");
  const descendantUnread = makeRow("thread-descendant-unread");
  const traditionalChineseUnread = makeRow("thread-zh-unread");
  const KoreanUnread = makeRow("thread-ko-unread");
  const decorated = makeRow("thread-ja-decorated");

  unread.row.attrs["aria-label"] = "未読 差出人 山田 件名 確認事項";
  descendantUnread.row.append(new FakeElement("span", { "aria-label": "Unread" }));
  traditionalChineseUnread.row.attrs["aria-label"] = "未讀 寄件者 Wang 主旨 Report";
  KoreanUnread.row.attrs["aria-label"] = "읽지 않음 보낸사람 Kim 제목 Report";
  decorated.row.append(new FakeElement("span", { "aria-label": "スター付き" }));
  decorated.row.append(new FakeElement("span", { "aria-label": "重要メール" }));
  decorated.row.append(new FakeElement("span", { title: "添付ファイルあり" }));

  assert.equal(guard.extractRowMetadata(unread.row).isUnread, true);
  assert.equal(guard.extractRowMetadata(descendantUnread.row).isUnread, true);
  assert.equal(guard.extractRowMetadata(traditionalChineseUnread.row).isUnread, true);
  assert.equal(guard.extractRowMetadata(KoreanUnread.row).isUnread, true);

  const metadata = guard.extractRowMetadata(decorated.row);
  assert.equal(metadata.isStarred, true);
  assert.equal(metadata.isImportant, true);
  assert.equal(metadata.hasAttachment, true);
});

test("recognizes row metadata labelled by referenced ARIA text", () => {
  const { row } = makeRow("thread-aria-metadata");
  const unreadLabel = row.append(new FakeElement("span", { id: "unread-label" }, "Unread"));
  row.append(new FakeElement("span", { "aria-labelledby": unreadLabel.id }));

  const metadata = guard.extractRowMetadata(row);

  assert.equal(metadata.isUnread, true);
});

test("does not treat hidden status labels as message metadata", () => {
  const { row } = makeRow("thread-hidden-status-labels");
  row.append(new FakeElement("span", { "aria-label": "Unread", "aria-hidden": "true" }));
  row.append(new FakeElement("span", { title: "Attachment", hidden: "" }));
  const hiddenWrapper = row.append(new FakeElement("span", { hidden: "" }));
  hiddenWrapper.append(new FakeElement("span", { "aria-label": "Starred" }));

  const metadata = guard.extractRowMetadata(row);

  assert.equal(metadata.isUnread, false);
  assert.equal(metadata.isStarred, false);
  assert.equal(metadata.hasAttachment, false);
});

test("ignores status metadata labels whose parent chain cannot reach the row", () => {
  const { row } = makeRow("thread-detached-status-label");
  const detachedStatus = new FakeElement("span", { "aria-label": "Unread" });
  const originalQuerySelectorAll = row.querySelectorAll.bind(row);

  detachedStatus.parent = new FakeElement("div");

  row.querySelectorAll = (selector) => {
    if (selector === "[aria-label],[aria-labelledby],[data-tooltip],[title]") {
      return [detachedStatus];
    }

    return originalQuerySelectorAll(selector);
  };

  assert.equal(guard.extractRowMetadata(row).isUnread, false);
});

test("does not treat hidden referenced status labels as message metadata", () => {
  const { row } = makeRow("thread-hidden-referenced-status-labels");
  const unreadLabel = row.append(new FakeElement("span", { id: "hidden-unread-label", hidden: "" }, "Unread"));
  row.append(new FakeElement("span", { "aria-labelledby": unreadLabel.id }));

  const metadata = guard.extractRowMetadata(row);

  assert.equal(metadata.isUnread, false);
});

test("confirms starred or important row deletes when enabled", () => {
  const { controller, confirms } = makeController(
    { confirmStarredImportantDeletes: true },
    { confirmDelete: () => false }
  );
  const { deleteButton } = makeRow("thread-a", { starred: true, important: true });

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(confirms.at(-1).metadata.isStarred, true);
  assert.equal(confirms.at(-1).metadata.isImportant, true);
  assert.deepEqual(confirms.at(-1).reasons, ["starred-important"]);
});

test("confirms attachment row deletes when enabled", () => {
  const { controller, confirms } = makeController(
    { confirmAttachmentDeletes: true },
    { confirmDelete: () => false }
  );
  const { deleteButton } = makeRow("thread-a", { attachment: true });

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(confirms.at(-1).metadata.hasAttachment, true);
  assert.deepEqual(confirms.at(-1).reasons, ["attachment"]);
});

test("recognizes localized attachment metadata labels", () => {
  for (const label of [
    "Has attachment", "Anhang", "Adjunto", "Pièce jointe", "Allegato", "Bijlage",
    "Anexo", "Вложение", "添付ファイルあり", "有附件", "첨부파일 있음"
  ]) {
    const { row } = makeRow(`thread-attachment-${label}`);
    row.append(new FakeElement("span", { title: label }));

    assert.equal(guard.extractRowMetadata(row).hasAttachment, true, label);
  }
});

test("recognizes starred and important metadata in every supported locale", () => {
  for (const label of [
    "Starred", "Markiert", "Destacado", "Suivi", "Speciale", "Met ster",
    "Com estrela", "Помечено звездой", "スター付き", "已加星标", "已加星號", "별표"
  ]) {
    const { row } = makeRow(`thread-starred-${label}`);
    row.append(new FakeElement("span", { title: label }));
    assert.equal(guard.extractRowMetadata(row).isStarred, true, label);
  }

  for (const label of [
    "Important", "Wichtig", "Importante", "Belangrijk", "Важное",
    "重要メール", "重要", "중요"
  ]) {
    const { row } = makeRow(`thread-important-${label}`);
    row.append(new FakeElement("span", { title: label }));
    assert.equal(guard.extractRowMetadata(row).isImportant, true, label);
  }
});

test("does not treat subject text as starred important or attachment metadata", () => {
  const { row } = makeRow("thread-important-attachment");
  row.textContent = "This important project has an attachment deadline";
  row.innerText = row.textContent;

  const metadata = guard.extractRowMetadata(row);

  assert.equal(metadata.isStarred, false);
  assert.equal(metadata.isImportant, false);
  assert.equal(metadata.hasAttachment, false);
});

test("does not treat row-level referenced subject text as status metadata", () => {
  const { row } = makeRow("thread-row-labelledby-subject");
  const subject = row.append(new FakeElement("span", { id: "subject-label" }, "Important attachment topic"));
  row.attrs["aria-labelledby"] = subject.id;

  const metadata = guard.extractRowMetadata(row);

  assert.equal(metadata.isImportant, false);
  assert.equal(metadata.hasAttachment, false);
});

test("does not treat split ARIA-labelled mark-as controls as message state", () => {
  const { row } = makeRow("thread-split-mark-unread");
  const markAsLabel = row.append(new FakeElement("span", { id: "mark-as-label" }, "Mark as"));
  const unreadLabel = row.append(new FakeElement("span", { id: "unread-action-label" }, "Unread"));
  row.append(new FakeElement("span", {
    "aria-labelledby": `${markAsLabel.id} ${unreadLabel.id}`
  }));

  assert.equal(guard.extractRowMetadata(row).isUnread, false);
});

test("does not treat mark-as-unread controls as unread metadata", () => {
  for (const label of ["Mark as unread", "未読にする", "标记为未读", "읽지 않음으로 표시"]) {
    const { row } = makeRow(`thread-mark-unread-${label}`);
    row.append(new FakeElement("span", { title: label }));

    assert.equal(guard.extractRowMetadata(row).isUnread, false, label);
  }
});

test("does not treat mark-as-important controls as important metadata", () => {
  for (const label of [
    "Mark as important", "Als wichtig markieren", "Marcar como importante",
    "Marquer comme important", "Contrassegna come importante", "Markeren als belangrijk",
    "Marcar como importante", "Пометить как важное", "重要マークを付ける",
    "标记为重要", "標記為重要", "중요로 표시"
  ]) {
    const { row } = makeRow(`thread-mark-important-${label}`);
    row.append(new FakeElement("span", { title: label }));

    assert.equal(guard.extractRowMetadata(row).isImportant, false, label);
  }
});

test("does not treat add-star controls as starred metadata", () => {
  for (const label of [
    "Add star", "Stern hinzufügen", "Destacar", "Ajouter une étoile",
    "Aggiungi stella", "Ster toevoegen", "Adicionar estrela", "Добавить звезду",
    "スターを付ける", "添加星标", "加上星號", "별표 추가", "별표 표시"
  ]) {
    const { row } = makeRow(`thread-add-star-${label}`);
    row.append(new FakeElement("span", { title: label }));

    assert.equal(guard.extractRowMetadata(row).isStarred, false, label);
  }
});

test("does not treat negative attachment labels as attachments", () => {
  const { row } = makeRow("thread-no-attachment");
  row.append(new FakeElement("span", { title: "No attachments" }));

  const metadata = guard.extractRowMetadata(row);

  assert.equal(metadata.hasAttachment, false);
});

test("does not treat localized negative attachment labels as attachments", () => {
  for (const label of [
    "No attachments", "Kein Anhang", "Sin archivos adjuntos", "Sans pièce jointe",
    "Nessun allegato", "Geen bijlage", "Sem anexo", "Нет вложений",
    "添付ファイルなし", "添付されていません", "没有附件", "첨부파일 없음"
  ]) {
    const { row } = makeRow(`thread-no-attachment-${label}`);
    row.append(new FakeElement("span", { title: label }));

    assert.equal(guard.extractRowMetadata(row).hasAttachment, false, label);
  }
});

test("does not treat add-attachment controls as attachment metadata", () => {
  for (const label of ["Add attachment", "ファイルを添付", "添加附件", "新增附件", "첨부파일 추가"]) {
    const { row } = makeRow(`thread-add-attachment-${label}`);
    row.append(new FakeElement("span", { title: label }));

    assert.equal(guard.extractRowMetadata(row).hasAttachment, false, label);
  }
});

test("requires a second click on the same row when enabled", () => {
  const { controller, blocks, allows, advance } = makeController({
    requireSecondClickDeletes: true,
    secondClickWindowMs: 3000
  });
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const firstClick = makeEvent("click", deleteButton);
  const firstResult = controller.handleEvent(firstClick);

  assert.equal(firstResult.blocked, true);
  assert.equal(firstResult.reason, "second-click-required");
  assert.equal(firstClick.defaultPrevented, true);

  advance(200);
  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const secondClick = makeEvent("click", deleteButton);
  const secondResult = controller.handleEvent(secondClick);

  assert.equal(secondResult.blocked, false);
  assert.equal(secondClick.defaultPrevented, false);
  assert.equal(blocks.at(-1).reason, "second-click-required");
  assert.equal(allows.length, 1);
});

test("does not reuse a second-click confirmation for another signatureless row", () => {
  const { controller, blocks, allows, advance } = makeController({
    requireSecondClickDeletes: true,
    secondClickWindowMs: 3000
  });
  const first = makeSignaturelessRow(0);
  const second = makeSignaturelessRow(0);

  controller.handleEvent(makeEvent("pointerdown", first.deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", first.deleteButton)).blocked, true);

  advance(200);
  controller.handleEvent(makeEvent("pointerdown", second.deleteButton));
  const secondResult = controller.handleEvent(makeEvent("click", second.deleteButton));

  assert.equal(secondResult.blocked, true);
  assert.equal(secondResult.reason, "second-click-required");
  assert.equal(allows.length, 0);
  assert.equal(blocks.length, 2);
});

test("expires a pending second-click confirmation", () => {
  const { controller, blocks, allows, advance } = makeController({
    requireSecondClickDeletes: true,
    secondClickWindowMs: 500
  });
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).blocked, true);

  advance(600);
  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "second-click-required");
  assert.equal(allows.length, 0);
  assert.equal(blocks.length, 2);
});

test("row list changes clear a pending second-click confirmation", () => {
  const { controller, blocks, allows, advance } = makeController({
    requireSecondClickDeletes: true,
    secondClickWindowMs: 3000
  });
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).blocked, true);

  assert.equal(controller.noteRowsChanged([makeRow("thread-new").row]), true);
  advance(1000);

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "second-click-required");
  assert.equal(click.defaultPrevented, true);
  assert.equal(allows.length, 0);
  assert.equal(blocks.length, 2);
});

test("blocked deletes clear a pending second-click confirmation", () => {
  const { controller, blocks, allows, advance } = makeController({
    requireSecondClickDeletes: true,
    secondClickWindowMs: 3000
  });
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).reason, "second-click-required");

  advance(100);
  const syntheticClick = makeEvent("click", deleteButton);
  assert.equal(controller.handleEvent(syntheticClick).reason, "missing-pointer-intent");

  advance(700);
  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const retryClick = makeEvent("click", deleteButton);
  const result = controller.handleEvent(retryClick);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "second-click-required");
  assert.equal(retryClick.defaultPrevented, true);
  assert.equal(allows.length, 0);
  assert.deepEqual(blocks.map((block) => block.reason), [
    "second-click-required",
    "missing-pointer-intent",
    "second-click-required"
  ]);
});

test("primary non-delete presses clear a pending second-click confirmation", () => {
  const { controller, blocks, allows, advance } = makeController({
    requireSecondClickDeletes: true,
    secondClickWindowMs: 3000
  });
  const { row, deleteButton } = makeRow("thread-a");
  const rowSurface = row.append(new FakeElement("span", {}, "Not a delete control"));

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).reason, "second-click-required");

  advance(100);
  assert.equal(controller.handleEvent(makeEvent("pointerdown", rowSurface)).reason, "not-row-delete");

  advance(100);
  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const retryClick = makeEvent("click", deleteButton);
  const result = controller.handleEvent(retryClick);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "second-click-required");
  assert.equal(retryClick.defaultPrevented, true);
  assert.equal(allows.length, 0);
  assert.deepEqual(blocks.map((block) => block.reason), [
    "second-click-required",
    "second-click-required"
  ]);
});

test("non-primary delete presses clear a pending second-click confirmation", () => {
  const { controller, blocks, allows, advance } = makeController({
    requireSecondClickDeletes: true,
    secondClickWindowMs: 3000
  });
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).reason, "second-click-required");

  advance(100);
  assert.equal(controller.handleEvent(makeEvent("pointerdown", deleteButton, { button: 2 })).reason, "non-primary-press");

  advance(100);
  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const retryClick = makeEvent("click", deleteButton);
  const result = controller.handleEvent(retryClick);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "second-click-required");
  assert.equal(retryClick.defaultPrevented, true);
  assert.equal(allows.length, 0);
  assert.deepEqual(blocks.map((block) => block.reason), [
    "second-click-required",
    "second-click-required"
  ]);
});

test("allowed deletes clear a pending second-click confirmation", () => {
  const { controller, blocks, allows, advance } = makeController({
    requireSecondClickDeletes: true,
    senderRulesEnabled: true,
    trustedSenders: ["trusted.example.com"],
    secondClickWindowMs: 3000
  });
  const pending = makeRow("thread-pending");
  const trusted = makeRow("thread-trusted", { sender: "person@trusted.example.com" });

  controller.handleEvent(makeEvent("pointerdown", pending.deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", pending.deleteButton)).reason, "second-click-required");

  advance(200);
  controller.handleEvent(makeEvent("pointerdown", trusted.deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", trusted.deleteButton)).blocked, false);

  advance(200);
  controller.handleEvent(makeEvent("pointerdown", pending.deleteButton));
  const result = controller.handleEvent(makeEvent("click", pending.deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "second-click-required");
  assert.equal(allows.length, 1);
  assert.equal(blocks.length, 2);
});

test("setOptions clears armed pointer intent", () => {
  const { controller, blocks } = makeController();
  const { deleteButton } = makeRow("thread-a");

  assert.equal(controller.handleEvent(makeEvent("pointerdown", deleteButton)).reason, "armed");

  controller.setOptions(controller.getOptions());

  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "missing-pointer-intent");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).reason, "missing-pointer-intent");
});

test("setOptions clears follow-up suppression after a blocked delete", () => {
  const { controller, blocks } = makeController(
    { confirmListDeletes: true },
    { confirmDelete: () => false }
  );
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).reason, "confirmation-declined");

  controller.setOptions({
    confirmListDeletes: false
  });

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, false);
  assert.equal(result.reason, "verified");
  assert.equal(click.defaultPrevented, false);
  assert.equal(blocks.at(-1).reason, "confirmation-declined");
});

test("follow-up suppression still applies when row-shift blocking is disabled", () => {
  let confirmCalls = 0;
  const { controller, blocks, advance } = makeController(
    {
      guardListShifts: false,
      confirmListDeletes: true,
      suppressFollowupMs: 650
    },
    {
      confirmDelete: () => {
        confirmCalls += 1;
        return false;
      }
    }
  );
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).reason, "confirmation-declined");

  advance(100);
  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const followUpClick = makeEvent("click", deleteButton);
  const result = controller.handleEvent(followUpClick);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "follow-up-after-block");
  assert.equal(followUpClick.defaultPrevented, true);
  assert.equal(confirmCalls, 1);
  assert.equal(blocks.at(-1).reason, "follow-up-after-block");
});

test("confirmation errors fail closed", () => {
  const { controller, blocks } = makeController(
    { confirmListDeletes: true },
    {
      confirmDelete: () => {
        throw new Error("dialog unavailable");
      }
    }
  );
  const { deleteButton } = makeRow("thread-a");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "confirmation-error");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).errorMessage, "dialog unavailable");
});

test("confirmation error message read failures fail closed", () => {
  const thrown = {
    get message() {
      throw new Error("message read failed");
    },
    toString() {
      throw new Error("error stringify failed");
    }
  };
  const { controller, blocks } = makeController(
    { confirmListDeletes: true },
    {
      confirmDelete: () => {
        throw thrown;
      }
    }
  );
  const { deleteButton } = makeRow("thread-error-message");

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const click = makeEvent("click", deleteButton);
  const result = controller.handleEvent(click);

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "confirmation-error");
  assert.equal(click.defaultPrevented, true);
  assert.equal(blocks.at(-1).errorMessage, "");
});

test("non-true confirmation results fail closed", () => {
  for (const confirmationResult of ["yes", 1, {}, Promise.resolve(true)]) {
    const { controller, blocks } = makeController(
      { confirmListDeletes: true },
      { confirmDelete: () => confirmationResult }
    );
    const { deleteButton } = makeRow(`thread-confirm-${typeof confirmationResult}`);

    controller.handleEvent(makeEvent("pointerdown", deleteButton));
    const click = makeEvent("click", deleteButton);
    const result = controller.handleEvent(click);

    assert.equal(result.blocked, true);
    assert.equal(result.reason, "confirmation-declined");
    assert.equal(click.defaultPrevented, true);
    assert.deepEqual(blocks.at(-1).reasons, ["list-delete"]);
  }
});

test("blocked and allowed notification errors do not break guard decisions", () => {
  let allowCalls = 0;
  const blockedController = guard.createGuardController({
    options: { confirmListDeletes: true },
    now: () => 1000,
    onBlocked: () => {
      throw new Error("toast failed");
    },
    confirmDelete: () => false
  });
  const allowedController = guard.createGuardController({
    now: () => 1000,
    onAllowed: () => {
      allowCalls += 1;
      throw new Error("analytics failed");
    }
  });
  const blockedRow = makeRow("thread-blocked");
  const allowedRow = makeRow("thread-allowed");

  blockedController.handleEvent(makeEvent("pointerdown", blockedRow.deleteButton));
  const blockedClick = makeEvent("click", blockedRow.deleteButton);
  assert.equal(blockedController.handleEvent(blockedClick).blocked, true);
  assert.equal(blockedClick.defaultPrevented, true);

  allowedController.handleEvent(makeEvent("pointerdown", allowedRow.deleteButton));
  const allowedClick = makeEvent("click", allowedRow.deleteButton);
  assert.equal(allowedController.handleEvent(allowedClick).blocked, false);
  assert.equal(allowedClick.defaultPrevented, false);
  assert.equal(allowCalls, 1);
});

test("confirms rapid consecutive deletes when enabled", () => {
  const { controller, confirms, advance } = makeController(
    {
      rapidDeleteGuard: true,
      rapidDeleteThreshold: 2,
      rapidDeleteWindowMs: 10000
    },
    { confirmDelete: () => false }
  );

  for (const id of ["thread-a", "thread-b"]) {
    const { deleteButton } = makeRow(id);
    controller.handleEvent(makeEvent("pointerdown", deleteButton));
    assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).blocked, false);
    advance(500);
  }

  const { deleteButton } = makeRow("thread-c");
  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.deepEqual(confirms.at(-1).reasons, ["rapid-delete"]);
});

test("bounds retained rapid delete history to the configured threshold", () => {
  const { controller, allows } = makeController({
    rapidDeleteThreshold: 2,
    rapidDeleteWindowMs: 10000
  });

  for (const id of ["thread-a", "thread-b", "thread-c", "thread-d"]) {
    const { deleteButton } = makeRow(id);
    controller.handleEvent(makeEvent("pointerdown", deleteButton));
    assert.equal(controller.handleEvent(makeEvent("click", deleteButton)).blocked, false);
  }

  assert.deepEqual(allows.map((allow) => allow.recentDeleteCount), [1, 2, 2, 2]);
});

test("protected sender rules force confirmation", () => {
  const { controller, confirms } = makeController(
    {
      senderRulesEnabled: true,
      protectedSenders: ["important.example.com"]
    },
    { confirmDelete: () => false }
  );
  const { deleteButton } = makeRow("thread-a", { sender: "person@important.example.com" });

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(confirms.at(-1).senderClass.isProtected, true);
  assert.deepEqual(confirms.at(-1).reasons, ["protected-sender"]);
});

test("protected sender rules use later sender candidate attributes", () => {
  const { controller, confirms } = makeController(
    {
      senderRulesEnabled: true,
      protectedSenders: ["boss@example.com"]
    },
    { confirmDelete: () => false }
  );
  const { row, deleteButton } = makeTextOnlyRow("Boss subject without visible address");
  row.append(new FakeElement("span", { "data-hovercard-id": "profile-id-without-email" }));
  row.append(new FakeElement("span", { "data-email": "Boss@Example.com" }));

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(confirms.at(-1).metadata.sender, "Boss@example.com");
  assert.equal(confirms.at(-1).senderClass.isProtected, true);
  assert.deepEqual(confirms.at(-1).reasons, ["protected-sender"]);
});

test("hidden trusted sender attributes do not skip optional confirmations", () => {
  const { controller, confirms } = makeController(
    {
      confirmListDeletes: true,
      senderRulesEnabled: true,
      trustedSenders: ["trusted@example.com"]
    },
    { confirmDelete: () => false }
  );
  const { row, deleteButton } = makeRow("thread-hidden-trusted-sender", { sender: "actual@example.com" });
  row.prepend(new FakeElement("span", { email: "trusted@example.com", hidden: "" }));

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "confirmation-declined");
  assert.equal(confirms.at(-1).metadata.sender, "actual@example.com");
  assert.deepEqual(confirms.at(-1).reasons, ["list-delete"]);
});

test("detached trusted sender attributes do not skip optional confirmations", () => {
  const { controller, confirms } = makeController(
    {
      confirmListDeletes: true,
      senderRulesEnabled: true,
      trustedSenders: ["trusted@example.com"]
    },
    { confirmDelete: () => false }
  );
  const { row, deleteButton } = makeRow("thread-detached-trusted-sender", { sender: "actual@example.com" });
  const detachedSender = new FakeElement("span", { email: "trusted@example.com" });
  const originalQuerySelectorAll = row.querySelectorAll.bind(row);

  detachedSender.parent = new FakeElement("div");

  row.querySelectorAll = (selector) => {
    if (selector === "[email],[data-email],[data-hovercard-id],[data-sender-email]") {
      return [detachedSender];
    }

    return originalQuerySelectorAll(selector);
  };

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(result.reason, "confirmation-declined");
  assert.equal(confirms.at(-1).metadata.sender, "actual@example.com");
  assert.deepEqual(confirms.at(-1).reasons, ["list-delete"]);
});

test("sender fallback ignores ambiguous row text with multiple email addresses", () => {
  const single = makeTextOnlyRow("person@example.com subject without sender attributes");
  const ambiguous = makeTextOnlyRow("person@example.com mentions boss@example.com in the snippet");
  const { controller, confirms } = makeController(
    {
      senderRulesEnabled: true,
      protectedSenders: ["boss@example.com"]
    },
    { confirmDelete: () => false }
  );

  assert.equal(guard.extractRowMetadata(single.row).sender, "person@example.com");
  assert.equal(guard.extractRowMetadata(ambiguous.row).sender, "");

  controller.handleEvent(makeEvent("pointerdown", ambiguous.deleteButton));
  const result = controller.handleEvent(makeEvent("click", ambiguous.deleteButton));

  assert.equal(result.blocked, false);
  assert.equal(confirms.length, 0);
});

test("sender fallback stays stable after dense ambiguous email text", () => {
  const dense = makeTextOnlyRow(Array.from({ length: 1000 }, (_value, index) => {
    return `person-${index}@example.com`;
  }).join(" "));
  const single = makeTextOnlyRow("single@example.com subject without sender attributes");

  assert.equal(guard.extractRowMetadata(dense.row).sender, "");
  assert.equal(guard.extractRowMetadata(single.row).sender, "single@example.com");
  assert.equal(guard.extractRowMetadata(dense.row).sender, "");
  assert.equal(guard.extractRowMetadata(single.row).sender, "single@example.com");
});

test("sender detection extracts email from display-style sender attributes", () => {
  const { row } = makeTextOnlyRow("Sender display subject");
  row.append(new FakeElement("span", { email: "Person <Person@Example.com>" }));

  assert.equal(guard.extractRowMetadata(row).sender, "Person@example.com");
});

test("sender detection bounds oversized attribute email scans before later candidates", () => {
  const { row } = makeTextOnlyRow("Sender display subject");
  row.append(new FakeElement("span", {
    email: `${"x".repeat(3200)}middle@example.com${"x".repeat(3200)}`
  }));
  row.append(new FakeElement("span", { "data-email": "Actual@Example.com" }));

  assert.equal(guard.extractRowMetadata(row).sender, "Actual@example.com");
});

test("sender detection preserves tail email matches in oversized attributes", () => {
  const { row } = makeTextOnlyRow("Sender display subject");
  row.append(new FakeElement("span", {
    email: `${"x".repeat(5000)}Person <Tail@Example.com>`
  }));

  assert.equal(guard.extractRowMetadata(row).sender, "Tail@example.com");
});

test("hidden subject candidates are not used as confirmation metadata", () => {
  const { controller, confirms } = makeController(
    { confirmListDeletes: true },
    { confirmDelete: () => false }
  );
  const { row, deleteButton } = makeRow("thread-hidden-subject", {
    subject: "Visible subject"
  });
  row.prepend(new FakeElement("span", { class: "bog", hidden: "" }, "Hidden text subject"));
  row.prepend(new FakeElement("span", { "data-subject": "Hidden attribute subject", hidden: "" }));

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(confirms.at(-1).metadata.subject, "Visible subject");
});

test("subject metadata ignores aria-hidden subject text descendants", () => {
  const { row } = makeTextOnlyRow("sender@example.com row text");
  const subject = row.append(new FakeElement("span", { class: "bog" }));

  subject.innerText = "Hidden subject";
  subject.textContent = "Hidden subject";
  subject.append(new FakeElement("span", { "aria-hidden": "true" }, "Hidden subject"));

  assert.equal(guard.extractRowMetadata(row).subject, "");
});

test("subject metadata ignores detached subject text candidates", () => {
  const { row } = makeTextOnlyRow("sender@example.com row text");
  const detachedSubject = new FakeElement("span", { class: "bog" }, "Detached subject");
  const originalQuerySelectorAll = row.querySelectorAll.bind(row);

  detachedSubject.parent = new FakeElement("div");

  row.querySelectorAll = (selector) => {
    if (selector === ".bog") {
      return [detachedSubject];
    }

    return originalQuerySelectorAll(selector);
  };

  assert.equal(guard.extractRowMetadata(row).subject, "");
});

test("extracts subject metadata from Gmail subject classes and explicit attributes", () => {
  const gmailSubject = makeRow("thread-subject", { subject: "Launch plan" });
  const attributeSubject = makeRow("thread-subject-attr", { subject: "Ignored class subject" });

  attributeSubject.row.append(new FakeElement("span", { "data-subject": "Subject: Quarterly review" }));

  assert.equal(guard.extractRowMetadata(gmailSubject.row).subject, "Launch plan");
  assert.equal(guard.extractRowMetadata(attributeSubject.row).subject, "Quarterly review");
});

test("trusted sender rules skip optional confirmations", () => {
  const { controller, confirms } = makeController(
    {
      confirmListDeletes: true,
      confirmUnreadDeletes: true,
      senderRulesEnabled: true,
      trustedSenders: ["newsletter.example.com"]
    },
    { confirmDelete: () => false }
  );
  const { deleteButton } = makeRow("thread-a", {
    sender: "digest@newsletter.example.com",
    unread: true
  });

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, false);
  assert.equal(confirms.length, 0);
});

test("protected sender rules override trusted sender rules", () => {
  const { controller, confirms } = makeController(
    {
      confirmListDeletes: true,
      senderRulesEnabled: true,
      trustedSenders: ["example.com"],
      protectedSenders: ["boss@example.com"]
    },
    { confirmDelete: () => false }
  );
  const { deleteButton } = makeRow("thread-a", { sender: "boss@example.com" });

  controller.handleEvent(makeEvent("pointerdown", deleteButton));
  const result = controller.handleEvent(makeEvent("click", deleteButton));

  assert.equal(result.blocked, true);
  assert.equal(confirms.at(-1).senderClass.isProtected, true);
  assert.deepEqual(confirms.at(-1).reasons, ["protected-sender", "list-delete"]);
});

test("sender rule matching distinguishes exact addresses domains and wildcards", () => {
  assert.equal(guard.senderMatchesRule("person@example.com", "person@example.com"), true);
  assert.equal(guard.senderMatchesRule("boss@example.com", "Boss <Boss@Example.com>"), true);
  assert.equal(guard.senderMatchesRule("team@example.net", "mailto:Team@Example.net?subject=hello"), true);
  assert.equal(guard.senderMatchesRule("person@sub.example.com", "example.com"), true);
  assert.equal(guard.senderMatchesRule("person@badexample.com", "example.com"), false);
  assert.equal(guard.senderMatchesRule("person@sub.example.com", "*.example.com"), true);
  assert.equal(guard.senderMatchesRule("person@example.com", "*.example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "@example.com"), true);
  assert.equal(guard.senderMatchesRule("person@sub.example.com", "@example.com"), false);
  assert.equal(guard.senderMatchesRule("person@my-domain.example.com", "my-domain.example.com"), true);
  assert.equal(guard.senderMatchesRule("利用者@例え.テスト", "利用者@例え.テスト"), true);
  assert.equal(guard.senderMatchesRule("Пользователь@пример.рф", "пользователь@ПРИМЕР.РФ"), true);
  assert.equal(guard.senderMatchesRule("E\u0301x@example.com", "éX@EXAMPLE.COM"), true);
});

test("sender rule matching rejects overly broad or malformed wildcards", () => {
  assert.equal(guard.senderMatchesRule("person@example.com", "*"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "@"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "*."), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "@com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "*.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "person@com"), false);
  assert.equal(guard.senderMatchesRule("person@badexample.com", "*example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", ".example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "example.com."), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "example..com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "person@example.com other@example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "Person <person@example.com> other@example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "https://example.com/users/person@example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "javascript:person@example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "web+profile:person@example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "custom:person@example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "-example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "example-.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "example.-com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "person@-example.com"), false);
  assert.equal(guard.senderMatchesRule("person@example.com", "person@example-.com"), false);
});

test("sender rule matching rejects oversized display-name rules before extracting email", () => {
  const oversizedDisplayRule = `${"a".repeat(1000)} <person@example.com>`;

  assert.equal(guard.senderMatchesRule("person@example.com", oversizedDisplayRule), false);
});

test("mergeOptions drops unsafe sender rules", () => {
  const nonStringRule = {};
  const options = guard.mergeOptions({
    trustedSenders: [
      nonStringRule,
      "*, com; *.com, *example.com; *.example.com; *.example.com; Person <Person@Example.com>, person@example.com, person@example.com other@example.com, https://example.com/person@example.com, custom:person@example.com, -example.com"
    ],
    protectedSenders: ["@; @com", nonStringRule, "example.com.; boss@example.com", "mailto:Boss@Example.com?subject=hello", "Boss <boss@example.com> other@example.com", "javascript:boss@example.com", "web+profile:boss@example.com", "person@-example.com"]
  });

  assert.deepEqual(options.trustedSenders, ["*.example.com", "Person@example.com"]);
  assert.deepEqual(options.protectedSenders, ["boss@example.com"]);
  assert.equal(guard.senderMatchesRule("person@example.com", nonStringRule), false);
  assert.equal(guard.senderMatchesRule(nonStringRule, "example.com"), false);
});

test("mergeOptions bounds unusually long sender rule arrays", () => {
  const longRules = Array(1001).fill("");
  longRules[0] = "first@example.com";
  longRules[999] = "last@example.com";
  longRules[1000] = "ignored@example.com";
  const options = guard.mergeOptions({
    trustedSenders: longRules
  });

  assert.deepEqual(options.trustedSenders, ["first@example.com", "last@example.com"]);
});

test("mergeOptions bounds unusually long sender rule strings", () => {
  const rules = Array.from({ length: 1002 }, (_value, index) => {
    if (index === 0) {
      return "first@example.com";
    }

    if (index === 999) {
      return "last@example.com";
    }

    if (index === 1000) {
      return "ignored@example.com";
    }

    return `invalid-${index}`;
  }).join(",");
  const options = guard.mergeOptions({
    trustedSenders: rules
  });

  assert.deepEqual(options.trustedSenders, ["first@example.com", "last@example.com"]);
});

test("mergeOptions bounds oversized sender rule items before normalization", () => {
  const options = guard.mergeOptions({
    trustedSenders: `${"a".repeat(1000)}ignored@example.com`
  });

  assert.deepEqual(options.trustedSenders, []);
});

test("mergeOptions bounds sender rule input trimming while preserving tail rules", () => {
  const options = guard.mergeOptions({
    trustedSenders: [
      `${" ".repeat(5000)}tail@example.com`,
      `${"a".repeat(4096)} <ignored@example.com>`
    ]
  });

  assert.deepEqual(options.trustedSenders, ["tail@example.com"]);
  assert.equal(guard.senderMatchesRule("tail@example.com", `${" ".repeat(5000)}tail@example.com`), true);
  assert.equal(guard.senderMatchesRule("ignored@example.com", `${"a".repeat(4096)} <ignored@example.com>`), false);
});

test("mergeOptions applies the total sender rule bound across array entries", () => {
  const firstRuleBlock = Array.from({ length: 1000 }, (_value, index) => {
    return index === 999 ? "last@example.com" : `invalid-${index}`;
  }).join(";");
  const options = guard.mergeOptions({
    trustedSenders: [firstRuleBlock, "ignored@example.com"]
  });

  assert.deepEqual(options.trustedSenders, ["last@example.com"]);
});

test("reply subject defaults on for existing settings while preserving explicit opt-outs", () => {
  const stored = {
    settingsVersion: 5, enabled: false, autoExpandQuotedText: false,
    recentInsertionBlockMs: 1234, recentRemovalBlockMs: 456
  };
  const options = guard.mergeOptions(guard.migrateStoredOptions(stored));
  assert.equal(options.autoEditReplySubject, true);
  assert.equal(options.enabled, false);
  assert.equal(options.autoExpandQuotedText, false);
  assert.equal(options.recentInsertionBlockMs, 1234);
  assert.equal(options.recentRemovalBlockMs, 456);
  for (const off of [false, "false", 0]) {
    assert.equal(guard.mergeOptions({ ...stored, autoEditReplySubject: off }).autoEditReplySubject, false);
  }
});

test("mergeOptions normalizes stored booleans and clamps numbers", () => {
  const options = guard.mergeOptions({
    enabled: "false",
    confirmListDeletes: "true",
    rapidDeleteGuard: 1,
    senderRulesEnabled: 0,
    secondClickWindowMs: -100,
    rapidDeleteThreshold: "999",
    rapidDeleteWindowMs: "oops",
    duplicatePressWindowMs: "9999",
    trustedSenders: "A@Example.com, example.net\n",
    protectedSenders: ["mailto:Boss@Example.com"]
  });

  assert.equal(options.enabled, false);
  assert.equal(options.confirmListDeletes, true);
  assert.equal(options.rapidDeleteGuard, true);
  assert.equal(options.senderRulesEnabled, false);
  assert.equal(options.secondClickWindowMs, 500);
  assert.equal(options.rapidDeleteThreshold, 50);
  assert.equal(options.rapidDeleteWindowMs, guard.DEFAULT_OPTIONS.rapidDeleteWindowMs);
  assert.equal(options.duplicatePressWindowMs, 2000);
  assert.deepEqual(options.trustedSenders, ["A@example.com", "example.net"]);
  assert.deepEqual(options.protectedSenders, ["Boss@example.com"]);
});


test("sender classification preserves protected precedence and original matching rules", () => {
  const trusted = "Trusted <PERSON@Example.com>";
  const protectedRule = "*.example.com";
  const options = { senderRulesEnabled: true, protectedSenders: ["bad rule", protectedRule, "sub.example.com"], trustedSenders: [trusted, "example.com"] };
  assert.deepEqual(guard.classifySender("Person <Person@Sub.Example.com>", options), {
    isTrusted: false, isProtected: true, matchedRule: protectedRule
  });
  options.protectedSenders = [];
  assert.deepEqual(guard.classifySender("person@example.com", options), {
    isTrusted: true, isProtected: false, matchedRule: trusted
  });
});

test("sender classification observes changed rule arrays without retained matches", () => {
  const options = guard.mergeOptions({ senderRulesEnabled: true, trustedSenders: ["example.com"] });
  assert.equal(guard.classifySender("person@example.com", options).isTrusted, true);
  options.trustedSenders[0] = "other.example";
  assert.deepEqual(guard.classifySender("person@example.com", options), {
    isTrusted: false, isProtected: false, matchedRule: ""
  });
  options.protectedSenders.push("Person <PERSON@Example.com>");
  assert.equal(guard.classifySender("person@example.com", options).isProtected, true);
});

test("sender classification preserves Unicode and malformed-input behavior", () => {
  const options = { senderRulesEnabled: true, protectedSenders: ["*", "@", "example..com", "https://example.com/éx@example.com"], trustedSenders: ["éX@EXAMPLE.COM"] };
  assert.equal(guard.classifySender("E\u0301x@example.com", options).isTrusted, true);
  for (const sender of ["", "not an address", "Person <a@example.com> b@example.com", {}]) {
    assert.deepEqual(guard.classifySender(sender, options), {
      isTrusted: false, isProtected: false, matchedRule: ""
    });
  }
});

test("controller keeps normalized sender rules isolated from caller and getOptions mutations", () => {
  const options = {
    senderRulesEnabled: true,
    protectedSenders: ["Boss <BOSS@Example.com>"],
    trustedSenders: ["example.com"]
  };
  const { controller, confirms } = makeController(options);
  const { deleteButton } = makeRow("thread-owned-sender-rules", { sender: "boss@example.com" });

  options.protectedSenders.length = 0;
  options.trustedSenders.length = 0;
  const exposed = controller.getOptions();
  exposed.protectedSenders.length = 0;
  exposed.trustedSenders.length = 0;
  controller.handleEvent(makeEvent("click", deleteButton, { detail: 0 }));

  assert.deepEqual(confirms.at(-1).senderClass, {
    isTrusted: false,
    isProtected: true,
    matchedRule: "BOSS@example.com"
  });
  assert.deepEqual(controller.getOptions().trustedSenders, ["example.com"]);
  assert.deepEqual(controller.getOptions().protectedSenders, ["BOSS@example.com"]);
});

test("controller applies normalized sender rule replacements when the settings object is reused", () => {
  const options = {
    senderRulesEnabled: true,
    protectedSenders: ["first@example.com"],
    trustedSenders: ["example.com"],
    confirmListDeletes: true
  };
  const { controller, confirms } = makeController(options);
  const { deleteButton } = makeRow("thread-replaced-sender-rules", { sender: "éx@example.com" });
  controller.handleEvent(makeEvent("click", deleteButton, { detail: 0 }));
  assert.equal(confirms.length, 0);

  options.protectedSenders[0] = "E\u0301x@EXAMPLE.COM";
  controller.setOptions(options);
  controller.handleEvent(makeEvent("click", deleteButton, { detail: 0 }));
  assert.equal(confirms.at(-1).senderClass.isProtected, true);
  assert.deepEqual(confirms.at(-1).reasons, ["protected-sender", "list-delete"]);

  options.protectedSenders.length = 0;
  controller.setOptions(options);
  controller.handleEvent(makeEvent("click", deleteButton, { detail: 0 }));
  assert.equal(confirms.length, 1);
});


test("controller preserves repeated normalization of Unicode domain rules", () => {
  for (const [rule, sender] of [
    ["J\u030ca.com", "x@ǰa.com"],
    ["@J\u030ca.com", "x@ǰa.com"],
    ["*.J\u030ca.com", "x@sub.ǰa.com"]
  ]) {
    const { controller, confirms } = makeController({
      senderRulesEnabled: true,
      protectedSenders: [rule],
      trustedSenders: [rule]
    });
    const { deleteButton } = makeRow("thread-unicode-domain-rule", { sender });
    controller.handleEvent(makeEvent("click", deleteButton, { detail: 0 }));

    assert.equal(confirms.at(-1).senderClass.isProtected, true, rule);
    assert.equal(confirms.at(-1).senderClass.isTrusted, false, rule);
    assert.equal(confirms.at(-1).senderClass.matchedRule, controller.getOptions().protectedSenders[0]);
  }
});

test("controller preserves the first matching rule across indexed addresses and domain patterns", () => {
  for (const protectedSenders of [
    ["example.com", "A@sub.example.com"],
    ["a@sub.example.com", "example.com"],
    ["*.example.com", "a@sub.example.com"],
    ["@sub.example.com", "a@sub.example.com"],
    ["A@sub.example.com", "a@sub.example.com"],
    ["elsewhere.example", "sub.example.com"]
  ]) {
    const options = { senderRulesEnabled: true, protectedSenders, trustedSenders: ["a@sub.example.com"] };
    const { controller, confirms } = makeController(options);
    const sender = "a@sub.example.com";
    const { deleteButton } = makeRow("thread-pattern-order", { sender });
    controller.handleEvent(makeEvent("click", deleteButton, { detail: 0 }));
    assert.deepEqual(confirms.at(-1).senderClass, guard.classifySender(sender, controller.getOptions()));
  }
});
