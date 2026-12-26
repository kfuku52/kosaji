#!/usr/bin/env node
const { runSource } = require("../../../../packages/shared/vm-source.cjs");
"use strict";

const assert = require("assert/strict");
const vm = require("vm");

class FakeElement {
  constructor({ tagName = "div", attributes = {}, properties = {}, visible = true, children = [] } = {}) {
    this.tagName = tagName.toUpperCase();
    this.attributes = attributes;
    this.visible = visible;
    this.children = [];
    Object.assign(this, properties);
    for (const child of children) {
      this.appendChild(child);
    }
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name);
  }

  click() {
    this.clickCount = (this.clickCount || 0) + 1;
  }

  dispatchEvent(event) {
    this.dispatchedEvents ||= [];
    this.dispatchedEvents.push(event);
    return true;
  }

  matches(selector) {
    return matchesSelectorList(this, selector);
  }

  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (node.matches(selector)) return node;
    }
    return null;
  }

  getBoundingClientRect() {
    return this.visible
      ? { width: 24, height: 12, left: 0, top: 0 }
      : { width: 0, height: 0, left: 0, top: 0 };
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const matches = [];
    const visit = (element) => {
      for (const child of element.children || []) {
        if (matchesSelectorList(child, selector)) {
          matches.push(child);
        }
        visit(child);
      }
    };

    visit(this);
    return matches;
  }
}

function fakeRecipientRoot(elements) {
  return new FakeElement({ children: elements });
}

function matchesSelectorList(element, selector) {
  return selector.split(",").some((part) => matchesSelector(element, part.trim()));
}

function matchesSelector(element, selector) {
  const tagName = element.tagName.toLowerCase();
  const tagOnlyMatch = selector.match(/^[a-z]+$/);
  if (tagOnlyMatch) {
    return tagName === selector;
  }

  const namedFieldMatch = selector.match(/^([a-z]+)\[name="([^"]+)"\]$/);
  if (namedFieldMatch) {
    return tagName === namedFieldMatch[1] && element.getAttribute("name") === namedFieldMatch[2];
  }

  const exactAttributeMatch = selector.match(/^([a-z]+)\[([A-Za-z0-9_-]+)="([^"]+)"\]$/);
  if (exactAttributeMatch) {
    return tagName === exactAttributeMatch[1] &&
      element.getAttribute(exactAttributeMatch[2]) === exactAttributeMatch[3];
  }

  const doubleAttributeMatch = selector.match(
    /^([a-z]+)\[([A-Za-z0-9_-]+)="([^"]+)"\]\[([A-Za-z0-9_-]+)="([^"]+)"\]$/
  );
  if (doubleAttributeMatch) {
    return tagName === doubleAttributeMatch[1] &&
      element.getAttribute(doubleAttributeMatch[2]) === doubleAttributeMatch[3] &&
      element.getAttribute(doubleAttributeMatch[4]) === doubleAttributeMatch[5];
  }

  const exactAnyAttributeMatch = selector.match(/^\[([A-Za-z0-9_-]+)="([^"]+)"\]$/);
  if (exactAnyAttributeMatch) {
    return element.getAttribute(exactAnyAttributeMatch[1]) === exactAnyAttributeMatch[2];
  }

  const attributeMatch = selector.match(/^\[([A-Za-z0-9_-]+)\]$/);
  if (attributeMatch) {
    return element.hasAttribute(attributeMatch[1]);
  }

  return false;
}

const warnings = [];
const testConsole = Object.create(console);
testConsole.warn = (...args) => {
  warnings.push(args);
};
const scheduledTimeouts = [];

const sandbox = {
  console: testConsole,
  crypto: {
    randomUUID: () => "test-id"
  },
  Element: FakeElement,
  Event: function Event(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  },
  HTMLInputElement: FakeElement,
  HTMLTextAreaElement: FakeElement,
  InputEvent: function InputEvent(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  },
  KeyboardEvent: function KeyboardEvent(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  },
  MouseEvent: function MouseEvent(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  },
  PointerEvent: function PointerEvent(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  },
  window: {
    getComputedStyle(element) {
      return {
        display: element.visible ? "block" : "none",
        visibility: element.visible ? "visible" : "hidden",
        cursor: element.cursor || "auto"
      };
    },
    setTimeout(callback, delay) {
      scheduledTimeouts.push({ callback, delay });
      return scheduledTimeouts.length;
    }
  }
};

vm.createContext(sandbox);
runSource("src/gmail-compose-body.js", sandbox);
runSource("src/copy-rules/settings.js", sandbox);
runSource("src/copy-rules/recipient-state.js", sandbox);
let currentAccount;
sandbox.KosajiGmailAccountContext = {
  detectCurrentGmailAccount: () => currentAccount
    ? { status: "found", email: currentAccount, routeKey: "0" }
    : { status: "unknown", email: "", routeKey: "" }
};
sandbox.CopyRulesForGmailContentTestMode = true;
runSource("src/copy-rules/content.js", sandbox);

const content = sandbox.CopyRulesForGmailContentTest;

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function fakeElement(attributes = {}, properties = {}) {
  return {
    ...properties,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null;
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name);
    }
  };
}

assert.ok(content, "content test API should be exposed in test mode");

const parentElement = { id: "parent" };
assert.equal(content.elementFromEventTarget({ parentElement }), parentElement);
assert.equal(content.elementFromEventTarget({ parentElement: null }), null);
assert.equal(content.elementFromEventTarget(null), null);
const dispatchedInput = new FakeElement({ tagName: "input" });
assert.equal(content.dispatchRecipientInput(dispatchedInput, "copy@example.com,", ","), true);
assert.equal(dispatchedInput.value, "copy@example.com,");
assert.deepEqual(plain(dispatchedInput.dispatchedEvents.map((event) => ({
  type: event.type,
  bubbles: event.bubbles,
  cancelable: event.cancelable,
  data: event.data,
  inputType: event.inputType
}))), [
  {
    type: "input",
    bubbles: true,
    cancelable: true,
    data: ",",
    inputType: "insertText"
  },
  {
    type: "change",
    bubbles: true
  }
]);
const staleCommittedInput = new FakeElement({
  tagName: "input",
  properties: { value: "copy@example.com" }
});
assert.equal(content.clearRecipientInput(staleCommittedInput), true);
assert.equal(staleCommittedInput.value, "");
assert.deepEqual(plain(staleCommittedInput.dispatchedEvents.map((event) => ({
  type: event.type,
  bubbles: event.bubbles,
  cancelable: event.cancelable,
  data: event.data,
  inputType: event.inputType
}))), [
  {
    type: "input",
    bubbles: true,
    cancelable: true,
    data: null,
    inputType: "deleteContentBackward"
  },
  {
    type: "change",
    bubbles: true
  }
]);
const enterTarget = new FakeElement({ tagName: "input" });
assert.equal(content.pressEnter(enterTarget), true);
assert.deepEqual(plain(enterTarget.dispatchedEvents.map((event) => ({
  type: event.type,
  bubbles: event.bubbles,
  cancelable: event.cancelable,
  key: event.key,
  code: event.code,
  keyCode: event.keyCode,
  which: event.which
}))), [
  {
    type: "keydown",
    bubbles: true,
    cancelable: true,
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    which: 13
  },
  {
    type: "keypress",
    bubbles: true,
    cancelable: true,
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    which: 13
  },
  {
    type: "keyup",
    bubbles: true,
    cancelable: true,
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    which: 13
  }
]);
assert.equal(content.isDisabled(fakeElement({}, { disabled: true })), true);
assert.equal(content.isDisabled(fakeElement({ disabled: "" })), true);
assert.equal(content.isDisabled(fakeElement({ "aria-disabled": "True" })), true);
assert.equal(content.isDisabled(fakeElement({ "aria-disabled": " 1 " })), true);
assert.equal(content.isDisabled(fakeElement({ "aria-disabled": "false" })), false);
assert.equal(content.isDisabled(fakeElement({ "aria-disabled": "0" })), false);
assert.equal(content.isDisabled(fakeElement()), false);
assert.equal(content.isDisabled(null), false);
assert.equal(content.isDisabled({}), false);
assert.equal(content.isDisabled({
  hasAttribute() {
    return false;
  }
}), false);
assert.equal(content.isVisible(new FakeElement()), true);
assert.equal(content.isVisible(new FakeElement({ visible: false })), false);
assert.equal(content.isVisible(null), false);
assert.equal(content.isClickable(new FakeElement({ attributes: { role: "button" } })), true);
assert.equal(content.isClickable(new FakeElement({ attributes: { role: "link" } })), true);
assert.equal(content.isClickable(new FakeElement({ tagName: "button" })), true);
assert.equal(content.isClickable(new FakeElement({ tagName: "a" })), true);
assert.equal(content.isClickable(new FakeElement({ properties: { tabIndex: 0 } })), true);
assert.equal(content.isClickable(new FakeElement({ properties: { cursor: "pointer" } })), true);
assert.equal(content.isClickable(new FakeElement()), false);
assert.equal(content.isClickable({}), false);
const disabledNamedCc = new FakeElement({
  tagName: "textarea",
  attributes: { name: "cc" },
  properties: { disabled: true }
});
const enabledLabelledCc = new FakeElement({
  tagName: "input",
  attributes: { "aria-label": "Cc" }
});
const disabledLabelledBcc = new FakeElement({
  tagName: "input",
  attributes: { "aria-label": "Bcc", disabled: "" }
});
assert.equal(content.findRecipientInput(fakeRecipientRoot([disabledNamedCc, enabledLabelledCc]), "cc"), enabledLabelledCc);
assert.equal(content.findRecipientInput(fakeRecipientRoot([disabledLabelledBcc]), "bcc"), null);
for (const other of ["to", "cc"]) {
  const wrong = new FakeElement({ tagName: "input", attributes: { name: other, "data-tooltip": "Bcc" } });
  const nested = new FakeElement({ tagName: "input", attributes: { role: "combobox", "aria-label": "Bcc" } });
  const different = new FakeElement({ attributes: { name: other }, children: [nested] });
  const subject = new FakeElement({ tagName: "input", attributes: { name: "subjectbox", placeholder: "Bcc" } });
  const fields = fakeRecipientRoot([wrong, different, subject]);
  assert.equal(content.findRecipientInput(fields, "bcc"), null,
    "descriptions must not redirect a Bcc address into a different field");
  const real = fields.appendChild(new FakeElement({ tagName: "input", attributes: { "aria-label": "Bcc" } }));
  assert.equal(content.findRecipientInput(fields, "bcc"), real);
}

const oldBcc = new FakeElement({ attributes: { name: "bcc", hidden: "" }, children: [
  new FakeElement({ tagName: "span", attributes: { email: "old@example.com" } })
] });
const liveBcc = new FakeElement({ attributes: { name: "bcc" }, children: [
  new FakeElement({ tagName: "span", attributes: { email: "current@example.com" } }),
  new FakeElement({ tagName: "input", attributes: { name: "bcc" } })
] });
const changingBcc = fakeRecipientRoot([oldBcc, liveBcc]);
assert.equal(content.recipientExistsForMode(changingBcc, "bcc", "old@example.com"), false);
assert.equal(content.recipientExistsForMode(changingBcc, "bcc", "current@example.com"), true);
changingBcc.children = [oldBcc];
assert.equal(content.recipientExistsForMode(changingBcc, "bcc", "old@example.com"), true,
  "Gmail may collapse the only row after a successful commit");

const peopleKitCompose = new FakeElement({
  children: [
    new FakeElement({ attributes: { name: "to", "aria-label": "To" } }),
    new FakeElement({ attributes: { name: "bcc", "aria-label": "Bcc" }, visible: false })
  ]
});
assert.equal(content.isComposeLike(peopleKitCompose), true);
assert.equal(content.hasRecipientArea(peopleKitCompose), true);
const peopleKitComposeForm = new FakeElement({
  tagName: "form",
  children: [peopleKitCompose]
});
let deepRecipientBranch = peopleKitComposeForm;
for (let depth = 0; depth < 12; depth += 1) {
  deepRecipientBranch = new FakeElement({ children: [deepRecipientBranch] });
}
const inlineComposeBody = new FakeElement({
  attributes: { g_editable: "true", role: "textbox" }
});
let deepBodyBranch = inlineComposeBody;
for (let depth = 0; depth < 14; depth += 1) {
  deepBodyBranch = new FakeElement({ children: [deepBodyBranch] });
}
const inlineComposeRoot = new FakeElement({ children: [deepRecipientBranch, deepBodyBranch] });
assert.equal(content.hasComposeBody(peopleKitComposeForm), false);
assert.equal(content.hasComposeBody(inlineComposeRoot), true);
assert.equal(content.nearestComposeRoot(peopleKitCompose.children[0]), inlineComposeRoot);
assert.equal(content.nearestComposeRoot(inlineComposeBody), inlineComposeRoot);
assert.notEqual(content.nearestComposeRoot(peopleKitCompose.children[0]), peopleKitComposeForm);

const staleRow = new FakeElement({ children: [disabledNamedCc] });
const toRow = new FakeElement({
  children: [new FakeElement({ tagName: "textarea", attributes: { name: "to" } })]
});
const ccRow = new FakeElement({
  children: [
    enabledLabelledCc,
    new FakeElement({ tagName: "span", attributes: { email: "Existing@Example.COM" } })
  ]
});
assert.equal(content.recipientExistsForMode(fakeRecipientRoot([staleRow, toRow, ccRow]), "cc", "Existing@example.com"), true);
assert.equal(content.recipientExistsForMode(fakeRecipientRoot([staleRow, toRow, ccRow]), "cc", "existing@example.com"), true);
const textOnlyBccField = new FakeElement({
  tagName: "textarea",
  attributes: { name: "bcc" }
});
const textOnlyBccRow = new FakeElement({
  properties: { textContent: "Alex Taylor alex.taylor@example.com" },
  children: [
    new FakeElement({
      tagName: "span",
      properties: { textContent: "alex.taylor@example.com" }
    }),
    textOnlyBccField
  ]
});
assert.equal(content.recipientExistsForMode(
  fakeRecipientRoot([toRow, textOnlyBccRow]),
  "bcc",
  "alex.taylor@example.com"
), true);
const compactBccField = new FakeElement({
  tagName: "textarea",
  attributes: { name: "bcc" }
});
const compactBccRow = new FakeElement({
  properties: { textContent: "Alex Taylor (example.com)" },
  children: [
    new FakeElement({
      tagName: "span",
      attributes: { "aria-label": "Alex Taylor <alex.taylor@example.com>" },
      properties: { textContent: "Alex Taylor (example.com)" }
    }),
    compactBccField
  ]
});
assert.equal(content.recipientExistsForMode(
  fakeRecipientRoot([toRow, compactBccRow]),
  "bcc",
  "alex.taylor@example.com"
), true);
const peopleKitBccInput = new FakeElement({
  tagName: "input",
  attributes: { "aria-label": "Bcc の宛先", role: "combobox" }
});
const peopleKitBccContainer = new FakeElement({
  attributes: { name: "bcc", "aria-label": "Bcc" },
  children: [
    new FakeElement({
      attributes: {
        role: "option",
        "data-hovercard-id": "alex.taylor@example.com",
        "data-name": "Alex Taylor"
      },
      properties: { textContent: "Alex Taylor (example.com)" }
    }),
    new FakeElement({ children: [peopleKitBccInput] })
  ]
});
const peopleKitBccRow = new FakeElement({ children: [peopleKitBccContainer] });
const peopleKitToRow = new FakeElement({
  children: [new FakeElement({
    attributes: { name: "to", "aria-label": "To" },
    children: [new FakeElement({
      attributes: { "data-hovercard-id": "other@example.com" }
    })]
  })]
});
const peopleKitRecipientTable = new FakeElement({
  tagName: "table",
  children: [peopleKitToRow, peopleKitBccRow]
});
assert.equal(content.recipientExistsForMode(
  fakeRecipientRoot([peopleKitRecipientTable]),
  "bcc",
  "alex.taylor@example.com"
), true);
const peopleKitChipList = new FakeElement({
  attributes: { role: "listbox", "aria-multiselectable": "true", "aria-orientation": "horizontal" },
  children: peopleKitBccContainer.children.slice()
});
peopleKitBccContainer.children = [];
peopleKitBccContainer.appendChild(peopleKitChipList);
assert.equal(content.recipientExistsForMode(
  fakeRecipientRoot([peopleKitRecipientTable]), "bcc", "alex.taylor@example.com"
), true, "PeopleKit's horizontal selected-recipient list contains committed chips");
const peopleKitSuggestion = new FakeElement({
  attributes: { role: "option", "data-hovercard-id": "suggestion@example.com" }
});
const peopleKitSuggestionList = new FakeElement({
  attributes: { role: "listbox", "aria-multiselectable": "false", "aria-orientation": "horizontal" },
  children: [peopleKitSuggestion]
});
peopleKitBccContainer.appendChild(peopleKitSuggestionList);
assert.equal(content.recipientExistsForMode(
  fakeRecipientRoot([peopleKitRecipientTable]), "bcc", "suggestion@example.com"
), false, "PeopleKit's additional suggestions are not committed recipients");
peopleKitSuggestionList.attributes["aria-orientation"] = "vertical";
assert.equal(content.recipientExistsForMode(
  fakeRecipientRoot([peopleKitRecipientTable]), "bcc", "suggestion@example.com"
), false, "replacement suggestions are not committed recipients");
peopleKitBccInput.attributes["aria-label"] = "pending@example.com";
peopleKitBccInput.value = "pending@example.com";
assert.equal(content.recipientExistsForMode(
  fakeRecipientRoot([peopleKitRecipientTable]), "bcc", "pending@example.com"
), false, "the selected-recipient list does not commit its combobox input");
const ariaOnlyBccRow = new FakeElement({
  properties: { textContent: "Bcc" },
  children: [
    new FakeElement({
      tagName: "span",
      attributes: { "aria-label": "Alex Taylor <alex.taylor@example.com>" },
      properties: { textContent: "A. Taylor" }
    }),
    new FakeElement({ tagName: "textarea", attributes: { name: "bcc" } })
  ]
});
assert.equal(content.recipientExistsForMode(
  fakeRecipientRoot([toRow, ariaOnlyBccRow]),
  "bcc",
  "alex.taylor@example.com"
), true);
for (const summary of ["Alex Taylor (example.com)", "Alex Taylor <other@example.com>"]) {
  const chip = new FakeElement({
    tagName: "span", attributes: { email: "other@example.com" }, properties: { textContent: summary }
  });
  const row = new FakeElement({ children: [new FakeElement({ tagName: "input", attributes: { name: "bcc" } }), chip] });
  assert.equal(content.recipientExistsForMode(fakeRecipientRoot([toRow, row]), "bcc", "alex.taylor@example.com"), false);
}
for (const attributes of [
  { "aria-label": "alex.taylor@example.com <other@example.com>" },
  { email: "other@example.com", "data-email": "alex.taylor@example.com" }
]) {
  const chip = new FakeElement({ tagName: "span", attributes });
  const row = new FakeElement({ children: [new FakeElement({ tagName: "input", attributes: { name: "bcc" } }), chip] });
  assert.equal(content.recipientExistsForMode(fakeRecipientRoot([toRow, row]), "bcc", "alex.taylor@example.com"), false);
}
for (const parentAttributes of [
  { email: "other@example.com" },
  { email: "other@example.com", "data-email": "alex.taylor@example.com" },
  { email: "not-an-address" }
]) {
  for (const childAttributes of [{}, { "data-email": "alex.taylor@example.com" }]) {
    const chip = new FakeElement({
      tagName: "span", attributes: parentAttributes,
      children: [new FakeElement({ tagName: "span", attributes: childAttributes,
        properties: { textContent: "alex.taylor@example.com" } })]
    });
    const row = new FakeElement({ children: [new FakeElement({ tagName: "input", attributes: { name: "bcc" } }), chip] });
    assert.equal(content.recipientExistsForMode(fakeRecipientRoot([toRow, row]), "bcc", "alex.taylor@example.com"), false);
  }
}
const pendingBccInput = new FakeElement({
  tagName: "input", attributes: { name: "bcc", "aria-label": "alex.taylor@example.com" },
  properties: { value: "alex.taylor@example.com" }
});
assert.equal(content.recipientExistsForMode(fakeRecipientRoot([toRow, new FakeElement({ children: [pendingBccInput] })]),
  "bcc", "alex.taylor@example.com"), false);

const recipientBoundary = sandbox.KosajiRecipientState.createRecipientReader(sandbox.KosajiCopyRules);
const selectedChips = fakeRecipientRoot([
  new FakeElement({ tagName: "span", attributes: { "data-address": "First@example.com" }, children: [
    new FakeElement({ tagName: "span", properties: { textContent: "misleading@example.com" } })
  ] }),
  new FakeElement({ tagName: "span", attributes: { "aria-label": "Second <second@example.com>" } }),
  new FakeElement({ tagName: "span", attributes: { email: "first@example.com" } }),
  new FakeElement({ attributes: { role: "listbox" }, children: [
    new FakeElement({ attributes: { email: "suggestion@example.com" } })
  ] })
]);
assert.deepEqual([...recipientBoundary.committedRecipientKeys(selectedChips)], ["first@example.com", "second@example.com"]);
assert.equal(recipientBoundary.committedRecipientKeys({ querySelectorAll() { throw new Error("unavailable"); } }), null);
for (const depth of [16, 17]) {
  let nested = new FakeElement({ tagName: "span", attributes: { email: "deep@example.com" } });
  for (let level = 1; level < depth; level += 1) {
    nested = new FakeElement({ tagName: "span", children: [nested] });
  }
  assert.equal(recipientBoundary.hasCommittedRecipient(nested, "deep@example.com"), depth === 16,
    "cached ancestors still count toward the 16-element limit");
}
const editableGroup = new FakeElement({
  attributes: { contenteditable: "true" },
  children: [new FakeElement({ tagName: "span", attributes: { email: "editing@example.com" } })]
});
const editableScope = new FakeElement({ children: [editableGroup] });
assert.equal(recipientBoundary.hasCommittedRecipient(editableScope, "editing@example.com"), false);
delete editableGroup.attributes.contenteditable;
assert.equal(recipientBoundary.hasCommittedRecipient(editableScope, "editing@example.com"), true);
const changingRecipientChip = new FakeElement({
  attributes: { email: "before@example.com" },
  children: [new FakeElement({ tagName: "span", properties: { textContent: "Same Name" } })]
});
const changingRecipientScope = new FakeElement({ children: [changingRecipientChip] });
assert.equal(recipientBoundary.hasCommittedRecipient(changingRecipientScope, "before@example.com"), true);
changingRecipientChip.attributes.email = "after@example.com";
assert.equal(recipientBoundary.hasCommittedRecipient(changingRecipientScope, "before@example.com"), false,
  "an earlier recipient check must not retain the old chip address");
assert.equal(recipientBoundary.hasCommittedRecipient(changingRecipientScope, "after@example.com"), true);
changingRecipientChip.attributes["data-email"] = "after@example.com other@example.com";
assert.equal(recipientBoundary.hasCommittedRecipient(changingRecipientScope, "after@example.com"), false,
  "an ambiguous explicit attribute invalidates the chip and its nested label");
delete changingRecipientChip.attributes["data-email"];
assert.equal(recipientBoundary.hasCommittedRecipient(changingRecipientScope, "after@example.com"), true,
  "resolving an ambiguous attribute is observed on the next check");

const boundedRecipientScope = new FakeElement({
  children: Array.from({ length: 249 }, (_, index) => new FakeElement({
    tagName: "span", attributes: { email: index === 248 ? "last@example.com" : "other@example.com" }
  }))
});
assert.equal(recipientBoundary.hasCommittedRecipient(boundedRecipientScope, "last@example.com"), true,
  "the scope plus 249 candidates stays within the 250-node boundary");
boundedRecipientScope.appendChild(new FakeElement({ tagName: "span", attributes: { email: "extra@example.com" } }));
assert.equal(recipientBoundary.hasCommittedRecipient(boundedRecipientScope, "last@example.com"), false,
  "the node cap fails closed even when an earlier chip contains the target");
const sameAddressToRow = new FakeElement({
  properties: { textContent: "same@example.com" },
  children: [new FakeElement({ tagName: "textarea", attributes: { name: "to" } })]
});
const emptyBccRow = new FakeElement({
  properties: { textContent: "" },
  children: [new FakeElement({ tagName: "textarea", attributes: { name: "bcc" } })]
});
assert.equal(content.recipientExistsForMode(
  fakeRecipientRoot([sameAddressToRow, emptyBccRow]),
  "bcc",
  "same@example.com"
), false);
for (const mode of ["to", "cc", "bcc"]) {
  for (const other of ["to", "cc", "bcc"].filter(value => value !== mode)) {
    const field = new FakeElement({ tagName: "textarea", attributes: { name: mode } });
    const chip = new FakeElement({ tagName: "span", attributes: { email: "outside@example.com" } });
    const sibling = new FakeElement({ attributes: { name: other }, children: [chip] });
    const shared = fakeRecipientRoot([sibling, field]);
    assert.equal(content.recipientExistsForMode(shared, mode, "outside@example.com"), false,
      `a bare ${mode} input cannot inherit a ${other} chip from its shared parent`);
    assert.equal(content.recipientExistsForMode(shared, other, "outside@example.com"), true);
    const editor = new FakeElement({ attributes: { g_editable: "true", role: "textbox" } });
    assert.equal(content.recipientExistsForMode(fakeRecipientRoot([editor, chip, field]), mode, "outside@example.com"),
      false, "compose-wide labels are not evidence of a recipient");
    const local = fakeRecipientRoot([field]);
    fakeRecipientRoot([local, chip]);
    assert.equal(content.recipientExistsForMode(local, mode, "outside@example.com"), false,
      "a recipient lookup must stay inside the supplied draft");
  }
}
const stableComposeBody = { id: "stable-compose-body" };
const stableComposeContainer = new FakeElement({
  properties: {
    querySelector(selector) {
      return selector.includes("g_editable") ? stableComposeBody : null;
    }
  }
});
const collapsedComposeRoot = new FakeElement();
const expandedComposeRoot = new FakeElement();
stableComposeContainer.appendChild(collapsedComposeRoot);
stableComposeContainer.appendChild(expandedComposeRoot);
assert.equal(content.composeStateKey(collapsedComposeRoot), stableComposeBody);
assert.equal(content.composeStateKey(expandedComposeRoot), stableComposeBody);

assert.deepEqual(plain(content.extractEmails("Existing: first.last+tag@example.co.jp")), [
  "first.last+tag@example.co.jp"
]);
assert.deepEqual(plain(content.extractEmails("Allowed special local part: o'hara=tag@example.12")), [
  "o'hara=tag@example.12"
]);
assert.deepEqual(plain(content.extractEmails("two@example.com, other@example.net;")), [
  "two@example.com",
  "other@example.net"
]);
assert.deepEqual(plain(content.extractEmails("User@Example.com user@example.com OTHER@example.net")), [
  "User@example.com",
  "OTHER@example.net"
]);
assert.deepEqual(plain(content.extractEmails("国際化: 利用者@例え.テスト")), [
  "利用者@例え.テスト"
]);
assert.deepEqual(plain(content.extractEmails("Ignore invalid: local..part@example.com and user@-example.com")), []);
assert.deepEqual(plain(content.extractEmails("Keep the valid one: local..part@example.com user@example.com.")), [
  "user@example.com"
]);

assert.equal(content.isSendControlLabel("Send"), true);
assert.equal(content.isSendControlLabel("\u200eSend\u200f"), true);
assert.equal(content.isSendControlLabel("Send (Ctrl+Enter)"), true);
assert.equal(content.isSendControlLabel("Senden (Strg+Enter)"), true);
assert.equal(content.isSendControlLabel("Enviar"), true);
assert.equal(content.isSendControlLabel("Envoyer"), true);
assert.equal(content.isSendControlLabel("Invia"), true);
assert.equal(content.isSendControlLabel("Verzenden"), true);
assert.equal(content.isSendControlLabel("Отправить"), true);
assert.equal(content.isSendControlLabel("보내기"), true);
assert.equal(content.isSendControlLabel("发送"), true);
assert.equal(content.isSendControlLabel("傳送"), true);
assert.equal(content.isSendControlLabel("  送信  "), true);
assert.equal(content.isSendControlLabel("送信 (Ctrl+Enter)"), true);
assert.equal(content.isSendControlLabel("送信（Ctrl+Enter）"), true);
assert.equal(content.isSendControlLabel("送信する"), true);
for (const label of [
  "Send & Archive",
  "Send and archive",
  "Senden und archivieren",
  "Enviar y archivar",
  "Enviar e arquivar",
  "Envoyer et archiver",
  "Invia e archivia",
  "Verzenden en archiveren",
  "Отправить и архивировать",
  "보내기 및 보관처리",
  "发送并归档",
  "傳送並封存",
  "送信してアーカイブ"
]) assert.equal(content.sendControlLabelKind(label), "send-archive", label);
for (const label of [
  "Schedule send",
  "Send later",
  "Senden planen",
  "Programar envío",
  "Programmer l'envoi",
  "Programma invio",
  "Verzenden plannen",
  "Запланировать отправку",
  "보내기 예약",
  "定时发送",
  "排定傳送時間",
  "送信日時を設定",
  "予約送信",
  "送信予約"
]) assert.equal(content.sendControlLabelKind(label), "schedule", label);
assert.equal(content.isSendControlLabel("Send options"), false);
assert.equal(content.isSendControlLabel("More send options"), false);
assert.equal(content.isSendControlLabel("送信オプション"), false);
assert.equal(content.isSendControlLabel("Send feedback"), false);
assert.equal(content.isSendControlLabel("フィードバックを送信"), false);
assert.equal(content.isSendControlLabel(""), false);
assert.equal(content.isKeyboardSendEvent({ key: "Enter", ctrlKey: true }), true);
assert.equal(content.isKeyboardSendEvent({ key: "Enter", metaKey: true }), true);
assert.equal(content.isKeyboardSendEvent({ key: "Enter", ctrlKey: true, shiftKey: true }), false);
assert.equal(content.isKeyboardSendEvent({ key: "Enter", ctrlKey: true, altKey: true }), false);
assert.equal(content.isKeyboardSendEvent({ key: "Enter", ctrlKey: true, isComposing: true }), false);
assert.equal(content.isKeyboardSendEvent({ key: "Enter", ctrlKey: true, repeat: true }), false);
assert.equal(content.isKeyboardSendEvent({ key: "Enter", ctrlKey: true, defaultPrevented: true }), false);
assert.equal(content.isKeyboardSendEvent({ key: "Enter" }), false);
assert.equal(content.isKeyboardSendEvent({ key: "NumpadEnter", ctrlKey: true }), false);
assert.equal(content.isKeyboardSendEvent(null), false);
assert.equal(content.isKeyboardSendEvent("Ctrl+Enter"), false);
assert.equal(content.isSendClickEvent({ button: 0 }), true);
assert.equal(content.isSendClickEvent({}), true);
assert.equal(content.isSendClickEvent({ button: 1 }), false);
assert.equal(content.isSendClickEvent({ button: 0, defaultPrevented: true }), false);
assert.equal(content.isSendClickEvent({ button: 0, ctrlKey: true }), true);
assert.equal(content.isSendClickEvent({ button: 0, metaKey: true }), true);
assert.equal(content.isSendClickEvent({ button: 0, shiftKey: true }), true);
assert.equal(content.isSendClickEvent({ button: 0, altKey: true }), true);
assert.equal(content.isSendClickEvent(null), false);
assert.equal(content.isSendClickEvent("click"), false);
const blockedEventCalls = [];
content.blockSendEvent({
  preventDefault() {
    blockedEventCalls.push("preventDefault");
  },
  stopPropagation() {
    blockedEventCalls.push("stopPropagation");
  },
  stopImmediatePropagation() {
    blockedEventCalls.push("stopImmediatePropagation");
  }
});
assert.deepEqual(blockedEventCalls, [
  "preventDefault",
  "stopPropagation",
  "stopImmediatePropagation"
]);
assert.doesNotThrow(() => content.blockSendEvent({}));
assert.doesNotThrow(() => content.blockSendEvent(null));

const nestedSendLabel = new FakeElement({ tagName: "span", properties: { textContent: "ignored" } });
const sendButton = new FakeElement({
  attributes: { role: "button", "aria-label": "Send (Ctrl+Enter)" },
  children: [nestedSendLabel]
});
const hiddenSendButton = new FakeElement({
  attributes: { role: "button", "aria-label": "Send" },
  visible: false
});
const scheduleSendButton = new FakeElement({
  attributes: { role: "button", "aria-label": "Schedule send" }
});
const sendRoot = fakeRecipientRoot([hiddenSendButton, scheduleSendButton, sendButton]);
assert.equal(content.findClickedSendControl(nestedSendLabel), sendButton);
assert.equal(content.findSendControl(sendRoot), sendButton);
for (const attributes of [{ contenteditable: "true" }, { g_editable: "true" }, { inert: "" }, { "aria-hidden": "true" }]) {
  const decoy = new FakeElement({ tagName: "button", attributes: { "aria-label": "Send" } });
  const toggle = new FakeElement({ tagName: "button", attributes: { "aria-label": "Show Bcc" } });
  const quoted = new FakeElement({ attributes, children: [
    decoy, toggle, new FakeElement({ tagName: "textarea", attributes: { name: "bcc" } }),
    new FakeElement({ tagName: "textarea", attributes: { name: "to" } })
  ] });
  const real = new FakeElement({ tagName: "button", attributes: { "aria-label": "Send" } });
  const root = new FakeElement({ children: [quoted, real] });
  assert.equal(content.findSendControl(root), real);
  assert.equal(content.findClickedSendControl(decoy), null);
  assert.equal(content.findRecipientToggle(root, "bcc"), null);
  assert.equal(content.findRecipientInput(root, "bcc"), null);
  assert.equal(content.findPrimaryRecipientInput(root), null);
  const actualTo = root.appendChild(new FakeElement({ tagName: "textarea", attributes: { name: "to" } }));
  assert.equal(content.findPrimaryRecipientInput(root), actualTo);
}
const quotedRecipient = new FakeElement({ attributes: { contenteditable: "true" }, children: [
  new FakeElement({ attributes: { name: "bcc" }, children: [
    new FakeElement({ tagName: "span", attributes: { email: "copy@example.com" } })
  ] })
] });
assert.equal(content.recipientExistsForMode(quotedRecipient, "bcc", "copy@example.com"), false);
const replaySendButton = new FakeElement({
  attributes: { role: "button", "aria-label": "Send" }
});
const beforeReplayTimers = scheduledTimeouts.length;
replaySendButton.click = function () {
  assert.equal(content.isSendControlApproved(this), true);
  this.clickCount = 1;
};
assert.equal(content.replaySendControl(replaySendButton), true);
assert.equal(replaySendButton.clickCount, 1);
assert.equal(content.isSendControlApproved(replaySendButton), false);
assert.equal(scheduledTimeouts.length, beforeReplayTimers);
replaySendButton.click = () => { throw new Error("control removed"); };
assert.equal(content.replaySendControl(replaySendButton), false);
assert.equal(content.isSendControlApproved(replaySendButton), false);
assert.equal(content.rulesSignature(3, [
  { mode: "cc", recipient: "one@example.com" },
  { mode: "bcc", recipient: "two@example.com" }
]), "3:cc:one@example.com|bcc:two@example.com");
assert.equal(content.shouldBlockSendForUnknownAccount({
  enabled: true,
  guardBeforeSend: true,
  rules: [{
    accountEmail: "work@example.com",
    recipient: "archive@example.com"
  }]
}, { status: "unknown", email: "" }), true);
assert.equal(content.shouldBlockSendForUnknownAccount({
  enabled: true,
  guardBeforeSend: true,
  rules: [{
    accountEmail: "work@example.com",
    recipient: "archive@example.com"
  }]
}, { status: "found", email: "work@example.com" }), false);
assert.equal(content.shouldBlockSendForUnknownAccount({
  enabled: true,
  guardBeforeSend: false,
  rules: [{
    accountEmail: "work@example.com",
    recipient: "archive@example.com"
  }]
}, { status: "unknown", email: "" }), false);
assert.equal(content.shouldBlockSendForUnknownAccount({
  enabled: true,
  guardBeforeSend: true,
  rules: [{ recipient: "all@example.com" }]
}, { status: "unknown", email: "" }), false);
assert.equal(content.shouldBlockSendForUnknownAccount({
  enabled: true,
  guardBeforeSend: true,
  rules: [{ recipientType: "self" }]
}, { status: "unknown", email: "" }), true);
assert.equal(content.shouldBlockSendForUnknownAccount({
  enabled: true,
  guardBeforeSend: true,
  rules: [{ recipientType: "self" }]
}, { status: "found", email: "work@example.com" }), false);

assert.equal(content.isRecipientInputDescriptor("cc", "cc"), true);
assert.equal(content.isRecipientInputDescriptor("Add carbon copy recipients", "cc"), true);
assert.equal(content.isRecipientInputDescriptor("bcc", "cc"), false);
assert.equal(content.isRecipientInputDescriptor("Add blind carbon copy recipients", "cc"), false);
assert.equal(content.isRecipientInputDescriptor("bcc", "bcc"), true);
assert.equal(content.isRecipientInputDescriptor("Add blind carbon copy recipients", "bcc"), true);
assert.equal(content.isRecipientInputDescriptor("Add carbon copy recipients", "bcc"), false);
assert.equal(content.isRecipientInputDescriptor("", "cc"), false);
assert.equal(content.isRecipientInputDescriptor("cc", "to"), false);
assert.equal(content.isRecipientToggleLabel("Show CC", "cc"), true);
assert.equal(content.isRecipientToggleLabel("Show carbon copy", "cc"), true);
assert.equal(content.isRecipientToggleLabel("Show BCC", "cc"), false);
assert.equal(content.isRecipientToggleLabel("Show blind carbon copy", "bcc"), true);
assert.equal(content.isRecipientDisclosureLabel("Show details"), true);
assert.equal(content.isRecipientDisclosureLabel("Recipient details"), true);
assert.equal(content.isRecipientDisclosureLabel("宛先の詳細"), true);
assert.equal(content.isRecipientDisclosureLabel("詳細を表示"), true);
assert.equal(content.isRecipientDisclosureLabel("To Example Person"), true);
assert.equal(content.isRecipientDisclosureLabel("宛先: Example Person"), true);
assert.equal(content.isRecipientDisclosureLabel("Show trimmed content"), false);
assert.equal(content.isRecipientDisclosureLabel("BCC"), false);
const gmailCollapsedRecipients = new FakeElement({
  attributes: { class: "aoD hl", tabindex: "1" },
  properties: {
    tabIndex: 1,
    textContent: "Mitsuyasu Hasebe (nibb.ac.jp) 他 3 人（BCC 1 人）"
  }
});
assert.equal(content.isCollapsedRecipientSummary(gmailCollapsedRecipients), true);
assert.equal(
  content.findRecipientDisclosure(fakeRecipientRoot([gmailCollapsedRecipients])),
  gmailCollapsedRecipients
);
assert.equal(content.clickElementSafely(gmailCollapsedRecipients), true);
assert.equal(gmailCollapsedRecipients.clickCount, 1);
assert.deepEqual(
  gmailCollapsedRecipients.dispatchedEvents.map((event) => event.type),
  ["pointerdown", "mousedown", "pointerup", "mouseup"]
);
assert.deepEqual(
  plain(gmailCollapsedRecipients.dispatchedEvents.map((event) => ({
    type: event.type,
    button: event.button,
    buttons: event.buttons,
    clientX: event.clientX,
    clientY: event.clientY
  }))),
  [
    { type: "pointerdown", button: 0, buttons: 1, clientX: 12, clientY: 6 },
    { type: "mousedown", button: 0, buttons: 1, clientX: 12, clientY: 6 },
    { type: "pointerup", button: 0, buttons: 0, clientX: 12, clientY: 6 },
    { type: "mouseup", button: 0, buttons: 0, clientX: 12, clientY: 6 }
  ]
);
assert.equal(content.isCollapsedRecipientSummary(new FakeElement({
  attributes: { tabindex: "1" },
  properties: { tabIndex: 1, textContent: "Person <person@example.com>" }
})), true);
assert.equal(content.isCollapsedRecipientSummary(new FakeElement({
  attributes: { role: "region", tabindex: "1" },
  properties: { tabIndex: 1, textContent: "Draft content person@example.com" }
})), false);
assert.equal(content.isCollapsedRecipientSummary(new FakeElement({
  attributes: { tabindex: "-1" },
  properties: { tabIndex: -1, textContent: "Person <person@example.com>" }
})), false);
const composeBodyForOrder = new FakeElement({
  attributes: { g_editable: "true", role: "textbox" },
  properties: {
    getBoundingClientRect() {
      return { width: 100, height: 80, top: 100 };
    }
  }
});
const summaryBeforeBody = new FakeElement({
  properties: {
    getBoundingClientRect() {
      return { width: 100, height: 20, top: 20 };
    }
  }
});
const summaryAfterBody = new FakeElement({
  properties: {
    getBoundingClientRect() {
      return { width: 100, height: 20, top: 140 };
    }
  }
});
const composeRootForOrder = fakeRecipientRoot([
  summaryBeforeBody,
  composeBodyForOrder,
  summaryAfterBody
]);
assert.equal(content.isBeforeComposeBody(summaryBeforeBody, composeRootForOrder), true);
assert.equal(content.isBeforeComposeBody(summaryAfterBody, composeRootForOrder), false);
assert.equal(content.isBeforeComposeBody(composeBodyForOrder, composeRootForOrder), false);
const ccSelectorToggle = new FakeElement({
  attributes: { role: "button", "aria-label": "Show CC" }
});
const disabledCcToggle = new FakeElement({
  attributes: { role: "button", "aria-label": "Show CC", disabled: "" }
});
const bccTextToggle = new FakeElement({
  tagName: "button",
  properties: { textContent: "BCC" }
});
assert.equal(content.clickRecipientToggle(fakeRecipientRoot([disabledCcToggle, ccSelectorToggle]), "cc"), true);
assert.equal(ccSelectorToggle.clickCount, 1);
assert.equal(disabledCcToggle.clickCount || 0, 0);
assert.equal(content.clickRecipientToggle(fakeRecipientRoot([bccTextToggle]), "bcc"), true);
assert.equal(bccTextToggle.clickCount, 1);
assert.equal(content.clickRecipientToggle(fakeRecipientRoot([]), "cc"), false);
assert.equal(content.isRecipientTextToggleLabel("CC", "cc"), true);
assert.equal(content.isRecipientTextToggleLabel("\u200eCC\u200f", "cc"), true);
assert.equal(content.isRecipientTextToggleLabel("C\u200bC", "cc"), true);
assert.equal(content.isRecipientTextToggleLabel("Carbon\ncopy", "cc"), true);
assert.equal(content.isRecipientTextToggleLabel("Blind carbon copy", "cc"), false);
assert.equal(content.isRecipientTextToggleLabel("BCC", "bcc"), true);
assert.equal(content.isRecipientTextToggleLabel("Blind\tcarbon\ncopy", "bcc"), true);
assert.equal(content.isRecipientTextToggleLabel("Carbon copy", "bcc"), false);
assert.equal(content.isRecipientTextToggleLabel("CC", "to"), false);

const forwardToInput = new FakeElement({
  tagName: "input",
  attributes: { role: "combobox", "aria-label": "To の宛先" },
  properties: {
    tabIndex: 0,
    focus() {
      this.focusCount = (this.focusCount || 0) + 1;
    }
  }
});
const forwardToContainer = new FakeElement({
  attributes: { name: "to", "aria-label": "To" },
  children: [forwardToInput]
});
const forwardBccContainer = new FakeElement({
  attributes: { name: "bcc", "aria-label": "Bcc" },
  children: [new FakeElement({
    attributes: { role: "option", "data-hovercard-id": "copy@example.com" }
  })]
});
const forwardBody = new FakeElement({
  attributes: { g_editable: "true", role: "textbox" },
  properties: {
    textContent: "Forwarded message from sender@example.com",
    focus() {
      this.focusCount = (this.focusCount || 0) + 1;
    }
  }
});
const forwardRoot = new FakeElement({
  children: [
    new FakeElement({ children: [forwardToContainer, forwardBccContainer] }),
    forwardBody
  ]
});
assert.equal(content.findPrimaryRecipientInput(forwardRoot), forwardToInput);
assert.equal(content.hasPrimaryRecipient(forwardRoot), false);
assert.equal(content.shouldFocusPrimaryRecipient(forwardRoot), true);
assert.equal(content.focusComposeStartField(forwardRoot), true);
assert.equal(forwardToInput.focusCount, 1);
assert.equal(forwardBody.focusCount, undefined);

const replyToInput = new FakeElement({
  tagName: "input",
  properties: {
    focus() {
      this.focusCount = (this.focusCount || 0) + 1;
    }
  }
});
const replyToContainer = new FakeElement({
  attributes: { name: "to" },
  children: [
    new FakeElement({
      attributes: { role: "option", "data-hovercard-id": "person@example.com" }
    }),
    replyToInput
  ]
});
const replyBody = new FakeElement({
  attributes: { g_editable: "true", role: "textbox" },
  properties: {
    focus() {
      this.focusCount = (this.focusCount || 0) + 1;
    }
  }
});
const expandedReplyRoot = new FakeElement({
  children: [
    new FakeElement({ children: [replyToContainer] }),
    new FakeElement({ attributes: { name: "bcc" } }),
    replyBody
  ]
});
assert.equal(content.findPrimaryRecipientInput(expandedReplyRoot), replyToInput);
assert.equal(content.hasPrimaryRecipient(expandedReplyRoot), true);
assert.equal(content.shouldFocusPrimaryRecipient(expandedReplyRoot), false);
assert.equal(content.focusComposeStartField(expandedReplyRoot), true);
assert.equal(replyToInput.focusCount, undefined);
assert.equal(replyBody.focusCount, 1);
const immediatelyFocusedRoots = new WeakSet();
assert.equal(
  content.focusComposeRootsImmediately(
    [forwardRoot, expandedReplyRoot],
    immediatelyFocusedRoots
  ),
  2
);
assert.equal(forwardToInput.focusCount, 2);
assert.equal(replyToInput.focusCount, undefined);
assert.equal(replyBody.focusCount, 2);
assert.equal(
  content.focusComposeRootsImmediately(
    [forwardRoot, expandedReplyRoot],
    immediatelyFocusedRoots
  ),
  0,
  "the synchronous mutation path should focus each new compose only once"
);
assert.equal(forwardToInput.focusCount, 2);
assert.equal(replyBody.focusCount, 2);

const collapsedEmptyToInput = new FakeElement({
  tagName: "input",
  attributes: { role: "combobox", "aria-label": "To の宛先" },
  visible: false
});
const collapsedEmptyToRoot = new FakeElement({
  children: [new FakeElement({
    attributes: { name: "to", "aria-label": "To" },
    visible: false,
    children: [collapsedEmptyToInput]
  })]
});
assert.equal(content.findPrimaryRecipientInput(collapsedEmptyToRoot), null);
assert.equal(content.hasPrimaryRecipient(collapsedEmptyToRoot), false);
assert.equal(content.shouldFocusPrimaryRecipient(collapsedEmptyToRoot), true);

const focusGuardListeners = {};
const focusGuardDocument = {
  addEventListener(type, handler) {
    focusGuardListeners[type] = handler;
  },
  removeEventListener(type, handler) {
    if (focusGuardListeners[type] === handler) {
      delete focusGuardListeners[type];
    }
  }
};
const guardedToInput = new FakeElement({
  tagName: "input",
  properties: {
    focus() {
      this.focusCount = (this.focusCount || 0) + 1;
    }
  }
});
const guardedBccInput = new FakeElement({ tagName: "input" });
const guardedBody = new FakeElement({
  attributes: { g_editable: "true", role: "textbox" }
});
const focusGuardRoot = new FakeElement({
  properties: { ownerDocument: focusGuardDocument },
  children: [
    new FakeElement({ attributes: { name: "to" }, children: [guardedToInput] }),
    new FakeElement({ attributes: { name: "bcc" }, children: [guardedBccInput] }),
    guardedBody
  ]
});
const stopFocusGuard = content.startPrimaryRecipientFocusGuard(focusGuardRoot, true);
assert.equal(stopFocusGuard.userInteracted(), false);
assert.equal(typeof focusGuardListeners.focusin, "function");
assert.equal(typeof focusGuardListeners.pointerdown, "function");
focusGuardListeners.focusin({ target: guardedBccInput });
assert.equal(guardedToInput.focusCount, 1);
focusGuardListeners.focusin({ target: guardedBody });
assert.equal(guardedToInput.focusCount, 2);
focusGuardListeners.pointerdown({ isTrusted: true });
assert.equal(stopFocusGuard.userInteracted(), true);
assert.equal(focusGuardListeners.focusin, undefined);
assert.equal(focusGuardListeners.pointerdown, undefined);
stopFocusGuard();

async function runAsyncTests() {
  const editor = new FakeElement({
    attributes: { contenteditable: "true", g_editable: "true", role: "textbox" }
  });
  const input = new FakeElement({
    tagName: "input", attributes: { "aria-label": "To", "aria-controls": "suggestions" },
    properties: { value: "", isConnected: true }
  });
  const row = new FakeElement({ attributes: { name: "to" }, children: [input] });
  const suggestion = new FakeElement({
    attributes: { role: "option", "data-name": "田中太郎", "data-hovercard-id": "tanaka@example.test" }
  });
  const list = new FakeElement({
    attributes: { role: "listbox" }, children: [suggestion],
    properties: { contains: () => false, closest: () => null }
  });
  input.ownerDocument = {
    documentElement: new FakeElement(),
    getElementById: id => id === "suggestions" ? list : null
  };
  const draft = new FakeElement({
    tagName: "form", children: [row, editor],
    properties: { isConnected: true, ownerDocument: input.ownerDocument, contains: el => el === editor }
  });
  const query = draft.querySelectorAll.bind(draft);
  draft.querySelectorAll = selector => selector.includes('[contenteditable="true"]') ? [editor] : query(selector);
  suggestion.click = () => row.appendChild(new FakeElement({ attributes: { email: "tanaka@example.test" } }));
  input.dispatchEvent = event => {
    if (event.type === "keydown" && event.key === "Enter" && input.value === "robin@example.test") {
      row.appendChild(new FakeElement({ attributes: { email: input.value } }));
      input.value = "";
    }
    return true;
  };
  let time = 0;
  const timer = sandbox.window.setTimeout;
  sandbox.Date = { now: () => time += 500 };
  sandbox.window.setTimeout = callback => { queueMicrotask(callback); return 1; };
  try {
    assert.equal(await content.addDraftRecipient(editor, { mode: "to", target: "田中" }, () => false), "failed");
    assert.equal(await content.addDraftRecipient(editor, { mode: "to", target: "田中" }, () => true), "added");
    assert.equal(input.value, "");
    assert.equal(content.recipientExistsForMode(draft, "to", "tanaka@example.test"), true);
    assert.equal(await content.addDraftRecipient(editor, { mode: "to", target: "田中" }, () => true), "exists");
    assert.equal(await content.addDraftRecipient(editor, { mode: "to", target: "佐藤" }, () => true), "failed");
    assert.equal(input.value, "");
    assert.equal(await content.addDraftRecipient(editor, { mode: "to", target: "robin@example.test" }, () => true), "added");
    assert.equal(content.recipientExistsForMode(draft, "to", "robin@example.test"), true);
  } finally {
    delete sandbox.Date;
    sandbox.window.setTimeout = timer;
  }

  const bootStatus = {};
  const bootListeners = [];
  let completeBootLoad;
  const bootContext = vm.createContext({
    console: testConsole,
    document: {
      documentElement: { setAttribute(name, value) { bootStatus[name] = value; } },
      addEventListener() {}, querySelectorAll() { return []; }
    },
    chrome: { runtime: {}, storage: {
      sync: { get(_defaults, callback) { completeBootLoad = callback; } },
      onChanged: { addListener(listener) { bootListeners.push(listener); } }
    } }
  });
  for (const sourcePath of ["settings", "recipient-state", "account-context", "content"]) {
    runSource(`src/copy-rules/${sourcePath}.js`, bootContext);
  }
  bootListeners.forEach((listener) => listener({
    copyRulesForGmailSettings: { newValue: { enabled: false, rules: [] } }
  }, "sync"));
  completeBootLoad({ copyRulesForGmailSettings: { enabled: true, rules: [] } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bootStatus["data-kosaji-copy-rules"], "disabled", "startup must retain newer settings");

  const retryBody = new FakeElement({
    attributes: { g_editable: "true", role: "textbox" },
    properties: { focus() { this.focusCount = (this.focusCount || 0) + 1; } }
  });
  const retryInput = new FakeElement({
    tagName: "input", attributes: { name: "bcc" },
    properties: { value: "unfinished@example.com" }
  });
  const retryRoot = new FakeElement({ children: [
    new FakeElement({ attributes: { name: "to" }, children: [
      new FakeElement({ attributes: { email: "reader@example.com" } })
    ] }),
    new FakeElement({ attributes: { name: "bcc" }, children: [retryInput] }),
    retryBody
  ] });
  const retryRules = [{ mode: "bcc", recipient: "copy@example.com" }];
  let retryNow = 10000;
  sandbox.Date = { now: () => retryNow };
  await content.applyRulesToCompose(retryRoot, retryRules, "bounded-retry", "0.0");
  assert.equal(retryBody.focusCount, 1);
  await content.applyRulesToCompose(retryRoot, retryRules, "bounded-retry", "0.0");
  assert.equal(retryBody.focusCount, 1, "mutations must not bypass the retry delay");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    retryNow += 1200;
    await content.applyRulesToCompose(retryRoot, retryRules, "bounded-retry", "0.0");
  }
  assert.equal(retryBody.focusCount, 3, "failed auto-addition must stop after three attempts");
  assert.equal(retryInput.value, "unfinished@example.com", "retries preserve the user's pending address");
  await content.applyRulesToCompose(retryRoot, retryRules, "changed-rule-set", "0.0");
  assert.equal(retryBody.focusCount, 4, "changed rules receive a fresh attempt budget");
  delete sandbox.Date;

  const subjectInput = new FakeElement({ tagName: "input", attributes: { name: "subjectbox" } });
  const replyFocusBefore = replyBody.focusCount;
  sandbox.document = { activeElement: subjectInput };
  assert.equal(content.focusComposeRootsImmediately([expandedReplyRoot], new WeakSet()), 0);
  assert.equal(content.focusComposeStartField(expandedReplyRoot), false);
  assert.equal(await content.restoreComposeStartFocus(expandedReplyRoot, false), false);
  await content.applyRulesToCompose(expandedReplyRoot, [{ mode: "bcc", recipient: "copy@example.com" }], "subject-editing", "0.0");
  assert.equal(replyBody.focusCount, replyFocusBefore, "subject editing must not lose focus to Copy Rules");
  sandbox.document = { documentElement: new FakeElement({ attributes: { "data-kosaji-reply-subject-pending": "true" } }) };
  assert.equal(content.focusComposeRootsImmediately([expandedReplyRoot], new WeakSet()), 0);
  assert.equal(await content.restoreComposeStartFocus(expandedReplyRoot, false), false);
  delete sandbox.document;
  assert.equal(await content.restoreComposeStartFocus(expandedReplyRoot, false, () => false), false);
  assert.equal(replyBody.focusCount, replyFocusBefore, "cancelled replies must not restore focus");

  const settingsKey = sandbox.CopyRulesForGmail.SETTINGS_KEY;
  assert.equal(content.runtimeLastError({ lastError: "sync unavailable" }), "sync unavailable");
  assert.equal(content.runtimeLastError(null), null);

  const originalAsyncSetTimeout = sandbox.window.setTimeout;
  sandbox.window.setTimeout = (callback) => {
    callback();
    return 1;
  };

  const firstReplyRoot = new FakeElement();
  const firstReplyBody = new FakeElement({
    attributes: { g_editable: "true", role: "textbox" },
    properties: {
      focus() {
        this.focusCount = (this.focusCount || 0) + 1;
      },
      getBoundingClientRect() {
        return { width: 300, height: 120, left: 0, top: 100 };
      }
    }
  });
  const firstReplyDisclosure = new FakeElement({
    attributes: { class: "aoD hl", tabindex: "1" },
    properties: {
      tabIndex: 1,
      textContent: "Person <person@example.com>",
      getBoundingClientRect() {
        return { width: 200, height: 24, left: 0, top: 20 };
      }
    }
  });
  const firstReplyBccToggle = new FakeElement({
    attributes: { role: "button", "aria-label": "Show BCC" }
  });
  const firstReplyToRow = new FakeElement({
    children: [new FakeElement({ tagName: "textarea", attributes: { name: "to" } })]
  });
  const firstReplyBccRow = new FakeElement({
    properties: { textContent: "" }
  });
  const firstReplyBccInput = new FakeElement({
    tagName: "textarea",
    attributes: { name: "bcc" }
  });
  const firstReplyDispatch = firstReplyBccInput.dispatchEvent.bind(firstReplyBccInput);
  firstReplyBccInput.dispatchEvent = (event) => {
    const result = firstReplyDispatch(event);
    if (event.type === "keydown" && !firstReplyBccRow.querySelector("span")) {
      firstReplyBccRow.appendChild(new FakeElement({
        tagName: "span",
        properties: { textContent: "copy@example.com" }
      }));
      firstReplyBccRow.textContent = "copy@example.com";
      firstReplyBccInput.value = "";
    }
    return result;
  };
  firstReplyDisclosure.click = () => {
    firstReplyDisclosure.clickCount = (firstReplyDisclosure.clickCount || 0) + 1;
    firstReplyRoot.appendChild(firstReplyToRow);
    firstReplyRoot.appendChild(firstReplyBccToggle);
  };
  firstReplyBccToggle.click = () => {
    firstReplyBccToggle.clickCount = (firstReplyBccToggle.clickCount || 0) + 1;
    firstReplyBccRow.appendChild(firstReplyBccInput);
    firstReplyRoot.appendChild(firstReplyBccRow);
  };
  firstReplyRoot.appendChild(firstReplyDisclosure);
  firstReplyRoot.appendChild(firstReplyBody);

  assert.equal(
    await content.ensureRecipient(firstReplyRoot, "bcc", "copy@example.com"),
    "added"
  );
  assert.equal(firstReplyDisclosure.clickCount, 1);
  assert.equal(firstReplyBccToggle.clickCount, 1);
  assert.equal(content.recipientExistsForMode(firstReplyRoot, "bcc", "copy@example.com"), true);
  assert.equal(firstReplyBccRow.querySelectorAll("span").length, 1);
  assert.equal(firstReplyBody.focusCount, 1);
  const firstReplyEventCount = firstReplyBccInput.dispatchedEvents.length;
  assert.equal(
    await content.ensureRecipient(firstReplyRoot, "bcc", "copy@example.com"),
    "exists"
  );
  assert.equal(firstReplyBccInput.dispatchedEvents.length, firstReplyEventCount);
  assert.equal(firstReplyBccRow.querySelectorAll("span").length, 1);
  assert.equal(firstReplyBody.focusCount, 1);

  const newMessageToInput = new FakeElement({
    tagName: "input",
    attributes: { role: "combobox", "aria-label": "To の宛先" },
    properties: {
      focus() {
        this.focusCount = (this.focusCount || 0) + 1;
      }
    }
  });
  const newMessageToContainer = new FakeElement({
    attributes: { name: "to", "aria-label": "To" },
    children: [newMessageToInput]
  });
  const newMessageBccInput = new FakeElement({
    tagName: "input",
    attributes: { role: "combobox", "aria-label": "Bcc の宛先" }
  });
  const newMessageBccContainer = new FakeElement({
    attributes: { name: "bcc", "aria-label": "Bcc" },
    children: [newMessageBccInput]
  });
  const newMessageRecipientRow = new FakeElement({
    properties: { textContent: "" },
    children: [newMessageToContainer, newMessageBccContainer]
  });
  const newMessageDisclosure = new FakeElement({
    attributes: { class: "aoD hl", tabindex: "1" },
    properties: {
      tabIndex: 1,
      textContent: "Bcc: copy@example.com",
      getBoundingClientRect() {
        return this.visible
          ? { width: 300, height: 32, left: 0, top: 20 }
          : { width: 0, height: 0, left: 0, top: 20 };
      }
    },
    visible: false
  });
  const newMessageBody = new FakeElement({
    attributes: { g_editable: "true", role: "textbox" },
    properties: {
      textContent: "Signature owner@example.com",
      focus() {
        this.focusCount = (this.focusCount || 0) + 1;
      },
      getBoundingClientRect() {
        return { width: 300, height: 120, left: 0, top: 100 };
      }
    }
  });
  const newMessageRoot = new FakeElement({
    children: [newMessageRecipientRow, newMessageDisclosure, newMessageBody]
  });
  const newMessageDispatch = newMessageBccInput.dispatchEvent.bind(newMessageBccInput);
  newMessageBccInput.dispatchEvent = (event) => {
    const result = newMessageDispatch(event);
    if (event.type === "keydown") {
      newMessageRecipientRow.textContent = "copy@example.com";
      newMessageBccContainer.appendChild(new FakeElement({
        tagName: "span", attributes: { "data-hovercard-id": "copy@example.com" }
      }));
      newMessageToContainer.visible = false;
      newMessageToInput.visible = false;
      newMessageBccContainer.visible = false;
      newMessageBccInput.visible = false;
      newMessageDisclosure.visible = true;
    }
    return result;
  };
  newMessageDisclosure.click = () => {
    newMessageDisclosure.clickCount = (newMessageDisclosure.clickCount || 0) + 1;
    newMessageDisclosure.visible = false;
    newMessageToContainer.visible = true;
    newMessageToInput.visible = true;
    newMessageBccContainer.visible = true;
    newMessageBccInput.visible = true;
  };

  assert.equal(
    await content.ensureRecipient(newMessageRoot, "bcc", "copy@example.com"),
    "added"
  );
  assert.equal(newMessageDisclosure.clickCount, 1);
  assert.equal(newMessageBccInput.value, "");
  assert.equal(
    newMessageBccInput.dispatchedEvents.filter(
      (event) => event.type === "input" && event.inputType === "deleteContentBackward"
    ).length,
    1
  );
  assert.equal(newMessageToInput.focusCount, 1);
  assert.equal(newMessageBody.focusCount, undefined);

  const existingRuleToInput = new FakeElement({
    tagName: "input",
    attributes: { role: "combobox", "aria-label": "To の宛先" },
    properties: {
      focus() {
        this.focusCount = (this.focusCount || 0) + 1;
      }
    }
  });
  const existingRuleBccInput = new FakeElement({
    tagName: "input",
    attributes: { role: "combobox", "aria-label": "Bcc の宛先" },
    properties: { value: "copy@example.com" }
  });
  const existingRuleRoot = new FakeElement({
    children: [
      new FakeElement({
        attributes: { name: "to", "aria-label": "To" },
        children: [existingRuleToInput]
      }),
      new FakeElement({
        attributes: { name: "bcc", "aria-label": "Bcc" },
        children: [
          new FakeElement({
            attributes: {
              role: "option",
              "data-hovercard-id": "copy@example.com"
            }
          }),
          existingRuleBccInput
        ]
      }),
      new FakeElement({ attributes: { g_editable: "true", role: "textbox" } })
    ]
  });
  await content.applyRulesToCompose(
    existingRuleRoot,
    [{ mode: "bcc", recipient: "copy@example.com" }],
    "existing-rule-focus",
    "0.0"
  );
  assert.equal(existingRuleBccInput.value, "");
  assert.equal(existingRuleToInput.focusCount, 1);

  const userInteractionToInput = new FakeElement({
    tagName: "input",
    attributes: { role: "combobox", "aria-label": "To" },
    properties: {
      focus() {
        this.focusCount = (this.focusCount || 0) + 1;
      }
    }
  });
  const userInteractionBccInput = new FakeElement({
    tagName: "input",
    attributes: { role: "combobox", "aria-label": "Bcc" }
  });
  const userInteractionRecipientRow = new FakeElement({
    properties: { textContent: "" },
    children: [
      new FakeElement({ attributes: { name: "to" }, children: [userInteractionToInput] }),
      new FakeElement({ attributes: { name: "bcc" }, children: [userInteractionBccInput] })
    ]
  });
  const userInteractionRoot = new FakeElement({
    properties: { ownerDocument: focusGuardDocument },
    children: [
      userInteractionRecipientRow,
      new FakeElement({ attributes: { g_editable: "true", role: "textbox" } })
    ]
  });
  const userInteractionDispatch = userInteractionBccInput.dispatchEvent.bind(userInteractionBccInput);
  userInteractionBccInput.dispatchEvent = (event) => {
    const result = userInteractionDispatch(event);
    if (event.type === "keydown") {
      focusGuardListeners.pointerdown({ isTrusted: true });
      userInteractionRecipientRow.textContent = "copy@example.com";
      userInteractionRecipientRow.appendChild(new FakeElement({
        tagName: "span",
        properties: { textContent: "copy@example.com" }
      }));
      userInteractionBccInput.value = "";
    }
    return result;
  };
  const statusNode = {
    classList: { add() {}, remove() {} },
    textContent: ""
  };
  sandbox.document = {
    getElementById() {
      return statusNode;
    }
  };

  await content.applyRulesToCompose(
    userInteractionRoot,
    [{ mode: "bcc", recipient: "copy@example.com" }],
    "user-interaction-focus",
    "0.0"
  );
  delete sandbox.document;
  assert.equal(
    userInteractionToInput.focusCount,
    undefined,
    "a trusted pointer action should cancel later automatic focus restoration"
  );

  const delayedToInput = new FakeElement({
    tagName: "input",
    attributes: { role: "combobox", "aria-label": "To の宛先" },
    properties: {
      focus() {
        this.focusCount = (this.focusCount || 0) + 1;
      }
    }
  });
  const delayedToContainer = new FakeElement({
    attributes: { name: "to", "aria-label": "To" },
    children: [delayedToInput]
  });
  const delayedDisclosure = new FakeElement({
    attributes: { class: "aoD hl", tabindex: "1" },
    properties: {
      tabIndex: 1,
      textContent: "Bcc: copy@example.com",
      getBoundingClientRect() {
        return this.visible
          ? { width: 300, height: 32, left: 0, top: 20 }
          : { width: 0, height: 0, left: 0, top: 20 };
      }
    },
    visible: false
  });
  const delayedBody = new FakeElement({
    attributes: { g_editable: "true", role: "textbox" },
    properties: {
      focus() {
        this.focusCount = (this.focusCount || 0) + 1;
      },
      getBoundingClientRect() {
        return { width: 300, height: 120, left: 0, top: 100 };
      }
    }
  });
  const delayedRoot = new FakeElement({
    children: [delayedToContainer, delayedDisclosure, delayedBody]
  });
  delayedDisclosure.click = () => {
    delayedDisclosure.clickCount = (delayedDisclosure.clickCount || 0) + 1;
    delayedDisclosure.visible = false;
    delayedToContainer.visible = true;
    delayedToInput.visible = true;
  };
  const immediateSetTimeout = sandbox.window.setTimeout;
  let collapsedAfterAddition = false;
  sandbox.window.setTimeout = (callback) => {
    if (!collapsedAfterAddition) {
      collapsedAfterAddition = true;
      delayedToContainer.visible = false;
      delayedToInput.visible = false;
      delayedDisclosure.visible = true;
    }
    callback();
    return 1;
  };

  assert.equal(await content.restoreComposeStartFocus(delayedRoot, true), true);
  assert.equal(delayedDisclosure.clickCount, 1);
  assert.equal(delayedToInput.focusCount, 2);
  assert.equal(delayedBody.focusCount, undefined);
  sandbox.window.setTimeout = immediateSetTimeout;

  const oneShotRoot = new FakeElement();
  const oneShotContainer = new FakeElement({ attributes: { name: "bcc" } });
  const oneShotRecipientTable = new FakeElement({
    tagName: "table",
    children: [
      new FakeElement({ children: [new FakeElement({ attributes: { name: "to" } })] }),
      new FakeElement({ children: [oneShotContainer] })
    ]
  });
  const oneShotInput = new FakeElement({
    tagName: "input",
    attributes: { "aria-label": "Bcc の宛先", role: "combobox" },
    properties: {
      blur() {
        this.blurCount = (this.blurCount || 0) + 1;
      },
      focus() {}
    }
  });
  oneShotRoot.appendChild(oneShotRecipientTable);
  oneShotRoot.appendChild(oneShotInput);

  assert.equal(
    await content.ensureRecipient(oneShotRoot, "bcc", "copy@example.com"),
    "failed"
  );
  assert.equal(oneShotInput.value, "copy@example.com");
  assert.equal(oneShotInput.dispatchedEvents.filter((event) => event.type === "input").length, 1);
  assert.equal(oneShotInput.blurCount, 1);

  oneShotInput.value = "someone-else@example.com";
  const pendingEvents = oneShotInput.dispatchedEvents.length;
  assert.equal(await content.ensureRecipient(oneShotRoot, "bcc", "copy@example.com"), "failed");
  assert.equal(oneShotInput.value, "someone-else@example.com");
  assert.equal(oneShotInput.dispatchedEvents.length, pendingEvents);

  for (const change of ["input", "keydown", "move", "commit", "cancel"]) {
    const field = new FakeElement({ tagName: "textarea", attributes: { name: "bcc" } });
    const row = new FakeElement({ attributes: { name: "bcc" }, children: [field] });
    const root = new FakeElement({ children: [row] });
    let current = true;
    const calls = [];
    field.blur = () => calls.push("blur");
    field.dispatchEvent = event => {
      calls.push(event.type);
      if (event.type === change) field.value = "copy@example.com, still typing";
      if (event.type === "input") {
        if (change === "cancel") current = false;
        if (change === "move") row.children = [];
        if (change === "commit") {
          row.appendChild(new FakeElement({ tagName: "span", attributes: { email: field.value } }));
          field.value = "";
        }
      }
      return true;
    };
    const result = await content.ensureRecipient(root, "bcc", "copy@example.com", () => current, false, () => false);
    assert.equal(result, change === "commit" ? "added" : change === "cancel" ? "cancelled" : "failed", change);
    assert.equal(calls.includes("keydown"), change === "keydown", change);
    assert.equal(calls.includes("keypress"), false, change);
    assert.equal(calls.includes("keyup"), false, change);
    assert.equal(calls.includes("blur"), false, change);
    if (change === "input" || change === "keydown") assert.equal(field.value, "copy@example.com, still typing");
  }

  const reopenedDraftRoot = new FakeElement();
  const reopenedDraftDisclosure = new FakeElement({
    attributes: { class: "aoD hl", tabindex: "1" },
    properties: {
      tabIndex: 1,
      textContent: "Person <person@example.com>"
    }
  });
  const reopenedDraftBccRow = new FakeElement({
    properties: { textContent: "" }
  });
  const reopenedDraftBccInput = new FakeElement({
    tagName: "textarea",
    attributes: { name: "bcc" },
    visible: false
  });
  reopenedDraftBccRow.appendChild(reopenedDraftBccInput);
  reopenedDraftRoot.appendChild(reopenedDraftDisclosure);
  reopenedDraftRoot.appendChild(reopenedDraftBccRow);
  const reopenedDraftToRow = new FakeElement({
    children: [new FakeElement({ tagName: "textarea", attributes: { name: "to" } })]
  });
  reopenedDraftDisclosure.click = () => {
    reopenedDraftDisclosure.clickCount = (reopenedDraftDisclosure.clickCount || 0) + 1;
    reopenedDraftBccInput.visible = true;
    reopenedDraftRoot.appendChild(reopenedDraftToRow);
    reopenedDraftBccRow.appendChild(new FakeElement({
      tagName: "span",
      properties: { textContent: "copy@example.com" }
    }));
    reopenedDraftBccRow.textContent = "copy@example.com";
  };

  assert.equal(
    await content.ensureRecipient(reopenedDraftRoot, "bcc", "copy@example.com"),
    "exists"
  );
  assert.equal(reopenedDraftDisclosure.clickCount, 1);
  assert.equal(reopenedDraftBccRow.querySelectorAll("span").length, 1);
  assert.equal(reopenedDraftBccInput.dispatchedEvents, undefined);

  sandbox.window.setTimeout = originalAsyncSetTimeout;

  const observerDocument = { documentElement: { id: "gmail-root" } };
  const observerListeners = {};
  observerDocument.addEventListener = (type, listener) => { observerListeners[type] = listener; };
  const observerCalls = [];
  let observerCallback = null;
  function FakeMutationObserver(callback) {
    observerCallback = callback;
    this.observe = (target, options) => {
      observerCalls.push({ target, options });
    };
  }
  const observerToInput = new FakeElement({ tagName: "input" });
  const observerBody = new FakeElement({ attributes: { g_editable: "true", role: "textbox" } });
  const observerComposeRoot = new FakeElement({
    attributes: { role: "dialog" },
    children: [
      new FakeElement({ attributes: { name: "to" }, children: [observerToInput] }),
      observerBody
    ]
  });
  let immediateFocusCalls = 0;
  let immediateFocusRoots = [];
  const observer = content.startComposeObserver(
    observerDocument,
    FakeMutationObserver,
    (roots) => {
      immediateFocusCalls += 1;
      immediateFocusRoots = roots;
    }
  );
  assert.ok(observer);
  assert.equal(observerCalls.length, 1);
  assert.equal(observerCalls[0].target, observerDocument.documentElement);
  assert.deepEqual(plain(observerCalls[0].options), {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ["data-kosaji-reply-subject-pending"]
  });
  const scheduledBeforeObserverCallback = scheduledTimeouts.length;
  observerCallback([{ target: observerBody, addedNodes: [new FakeElement()] }]);
  assert.equal(
    immediateFocusCalls,
    1,
    "new compose recipients should be focused synchronously in the mutation callback"
  );
  assert.equal(immediateFocusRoots.length, 1);
  assert.equal(immediateFocusRoots[0], observerComposeRoot);
  assert.equal(scheduledTimeouts.length, scheduledBeforeObserverCallback + 1);
  assert.equal(
    scheduledTimeouts.at(-1).delay,
    0,
    "compose mutations should be scanned on the next task so recipient focus is not visibly delayed"
  );
  const scheduledBeforeIrrelevantMutation = scheduledTimeouts.length;
  observerCallback([{ target: new FakeElement(), addedNodes: [] }]);
  assert.equal(immediateFocusCalls, 1);
  assert.equal(
    scheduledTimeouts.length,
    scheduledBeforeIrrelevantMutation,
    "unrelated Gmail mutations should not schedule a document-wide compose scan"
  );

  // A global subject-editing pause can leave several drafts awaiting recipients.
  content.takeQueuedComposeRoots();
  observerCallback([{ target: observerBody, addedNodes: [] }]);
  assert.equal(content.takeQueuedComposeRoots().length, 1);
  observerListeners.focusout({ target: subjectInput });
  assert.equal(content.takeQueuedComposeRoots(), null, "subject blur must queue all drafts, even if its old root was removed");

  const missingObserverWarningCount = warnings.length;
  assert.equal(content.startComposeObserver(observerDocument, null), null);
  assert.equal(warnings.length, missingObserverWarningCount + 1);
  assert.equal(warnings.at(-1)[0], "Copy Rules could not observe Gmail compose changes.");

  assert.equal(content.diagnosticStatus({ enabled: false }, observer), "disabled");
  assert.equal(content.diagnosticStatus({ enabled: true, rules: [] }, null), "active");
  assert.equal(content.diagnosticStatus({ enabled: true, rules: [{ recipient: "copy@example.com" }] }, observer), "active");
  assert.equal(content.diagnosticStatus({ enabled: true, rules: [{ recipient: "copy@example.com" }] }, null), "limited");
  assert.equal(content.hasConfiguredRules({ enabled: true, rules: [] }), false);
  assert.equal(content.hasConfiguredRules({
    enabled: true,
    rules: [{ enabled: false, mode: "cc", recipient: "copy@example.com" }]
  }), false);
  assert.equal(content.hasConfiguredRules({
    enabled: true,
    rules: [{ mode: "cc", recipient: "copy@example.com" }]
  }), true);

  let settingsChangeListener = null;
  assert.equal(content.startSettingsChangeListener({
    addListener(listener) {
      settingsChangeListener = listener;
    }
  }), true);
  assert.equal(typeof settingsChangeListener, "function");
  const scheduledBeforeSettingsChange = scheduledTimeouts.length;
  settingsChangeListener({ [settingsKey]: { newValue: { rules: [] } } }, "sync");
  assert.equal(scheduledTimeouts.length, scheduledBeforeSettingsChange);

  const settingsListenerWarningCount = warnings.length;
  assert.equal(content.startSettingsChangeListener({
    addListener() {
      throw new Error("listener unavailable");
    }
  }), false);
  assert.equal(warnings.length, settingsListenerWarningCount + 1);
  assert.equal(warnings.at(-1)[0], "Copy Rules could not listen for settings changes.");

  const sendGuardListeners = [];
  assert.equal(content.startSendGuardListeners({
    addEventListener(type, listener, useCapture) {
      sendGuardListeners.push({ type, listener, useCapture });
    }
  }), true);
  assert.deepEqual(plain(sendGuardListeners.map((item) => ({
    type: item.type,
    useCapture: item.useCapture
  }))), [
    { type: "click", useCapture: true },
    { type: "keydown", useCapture: true },
    { type: "focusin", useCapture: true }
  ]);
  assert.equal(typeof sendGuardListeners[0].listener, "function");
  assert.equal(typeof sendGuardListeners[1].listener, "function");
  assert.equal(typeof sendGuardListeners[2].listener, "function");
  sendGuardListeners[2].listener({ target: inlineComposeBody });
  const portalScheduleControl = new FakeElement({
    attributes: { role: "menuitem", "aria-label": "Schedule send" }
  });
  assert.equal(content.resolveComposeRootForSendControl(portalScheduleControl, {
    activeElement: null,
    querySelectorAll() {
      return [];
    }
  }), inlineComposeRoot);

  const createDraft = () => new FakeElement({ attributes: { role: "dialog" }, children: [
    new FakeElement({ attributes: { name: "to" } }),
    new FakeElement({ attributes: { g_editable: "true", role: "textbox" } })
  ] });
  const leftDraft = createDraft(), rightDraft = createDraft();
  const search = new FakeElement({ tagName: "input", attributes: { name: "search" } });
  const page = new FakeElement({ tagName: "body", children: [
    new FakeElement({ children: [leftDraft, rightDraft, search, portalScheduleControl] })
  ] });
  assert.equal(content.nearestComposeRoot(search), null, "a search field is not part of the drafts below it");
  sendGuardListeners[2].listener({ target: rightDraft.children[1] });
  sendGuardListeners[2].listener({ target: portalScheduleControl });
  assert.equal(content.resolveComposeRootForSendControl(portalScheduleControl, page), rightDraft);
  page.activeElement = leftDraft.children[1];
  assert.equal(content.resolveComposeRootForSendControl(portalScheduleControl, page), leftDraft);
  page.activeElement = portalScheduleControl;
  sendGuardListeners[2].listener({ target: search });
  sendGuardListeners[2].listener({ target: portalScheduleControl });
  assert.equal(content.resolveComposeRootForSendControl(portalScheduleControl, page), null,
    "leaving the draft for search discards the previous menu owner");
  rightDraft.visible = false;
  assert.equal(content.resolveComposeRootForSendControl(portalScheduleControl, page), leftDraft);
  leftDraft.visible = false;
  assert.equal(content.resolveComposeRootForSendControl(portalScheduleControl, page), null);

  sandbox.document = { documentElement: new FakeElement(), getElementById: () => statusNode };
  settingsChangeListener({ [settingsKey]: { newValue: {
    enabled: true, guardBeforeSend: true, rules: [{ mode: "bcc", recipient: "copy@example.com" }]
  } } }, "sync");
  const unownedMenu = new FakeElement({ attributes: { role: "menuitem", "aria-label": "Schedule send" } });
  const otherPage = new FakeElement({ tagName: "body", children: [createDraft(), createDraft(), unownedMenu] });
  sandbox.document.querySelectorAll = selector => otherPage.querySelectorAll(selector);
  let menuBlocked = false;
  sendGuardListeners[0].listener({ target: unownedMenu, preventDefault() { menuBlocked = true; } });
  assert.equal(menuBlocked, true, "a detached Schedule send menu must not guess which draft to verify");
  assert.match(statusNode.textContent, /blocked send/i);
  delete sandbox.document.querySelectorAll;
  for (const change of ["none", "shortcut", "body", "format", "subject", "replaced", "closed", "hidden", "account",
    "before-input", "moved-input", "disabled", "different-command", "moved-control",
    "to-replaced", "to-removed", "to-pending", "to-redrawn", "to-before-input", "to-oversize", "focus-switch"]) {
    currentAccount = "owner@example.com";
    sandbox.document.activeElement = null;
    const body = new FakeElement({ attributes: { g_editable: "true", role: "textbox" }, properties: { textContent: "Original" } });
    const subject = new FakeElement({ tagName: "input", attributes: { name: "subjectbox" }, properties: { value: "Original" } });
    const input = new FakeElement({ tagName: "textarea", attributes: { name: "bcc" } });
    const row = new FakeElement({ attributes: { name: "bcc" }, children: [input] });
    const send = new FakeElement({ tagName: "button", attributes: { "aria-label": "Send" } });
    const root = new FakeElement({ attributes: { role: "dialog" }, children: [row, subject, body, send] });
    const chip = new FakeElement({ tagName: "span", attributes: { email: "reader@example.com" } });
    const primary = new FakeElement({ tagName: "input", attributes: { name: "to" } });
    const to = new FakeElement({ attributes: { name: "to" }, children: [chip, primary] });
    if (change.startsWith("to-")) root.appendChild(to);
    if (change === "to-oversize") {
      for (let index = 0; index < 250; index++) to.appendChild(new FakeElement({ tagName: "span" }));
    }
    input.dispatchEvent = event => {
      if (event.type !== "keydown") return true;
      row.appendChild(new FakeElement({ tagName: "span", attributes: { email: input.value } }));
      input.value = "";
      if (change === "body") body.textContent = "New text";
      if (change === "format") body.innerHTML = "<b>Original</b>";
      if (change === "subject") subject.value = "Changed";
      if (change === "replaced") root.children[2] = new FakeElement({ attributes: body.attributes });
      if (change === "closed") root.isConnected = false;
      if (change === "hidden") body.visible = false;
      if (change === "account") currentAccount = "other@example.com";
      if (change === "disabled") send.disabled = true;
      if (change === "different-command") send.attributes["aria-label"] = "Schedule send";
      if (change === "moved-control") observerComposeRoot.appendChild(send);
      if (change === "focus-switch") sandbox.document.activeElement = createDraft().children[1];
      if (change === "shortcut") sandbox.document.activeElement = input;
      if (change === "to-replaced") chip.attributes.email = "replacement@example.com";
      if (change === "to-removed") root.children.pop();
      if (change === "to-pending") primary.value = "another";
      if (change === "to-redrawn") {
        to.children = [primary];
        to.appendChild(new FakeElement({ tagName: "span", attributes: { "data-email": "Reader@example.com" } }));
      }
      return true;
    };
    let prevented = false;
    const shortcut = change === "shortcut" || change === "subject" || change === "hidden";
    const event = { target: shortcut ? body : send, key: "Enter", ctrlKey: true, preventDefault() { prevented = true; } };
    const repeatShortcut = (target, modifiers) => {
      const calls = [];
      sendGuardListeners[1].listener({
        target, key: "Enter", repeat: true, ...modifiers,
        preventDefault() { calls.push("prevented"); },
        stopImmediatePropagation() { calls.push("stopped"); }
      });
      return calls;
    };
    if (change === "shortcut") {
      assert.deepEqual(repeatShortcut(body, { ctrlKey: true, isComposing: true }), []);
      assert.deepEqual(repeatShortcut(body, { metaKey: true, shiftKey: true }), []);
      assert.deepEqual(repeatShortcut(body, { metaKey: true }), ["prevented", "stopped"]);
      assert.equal(input.value, undefined, "a repeat alone must not start recipient insertion");
    }
    sendGuardListeners[shortcut ? 1 : 0].listener(event);
    assert.equal(prevented, true, change);
    if (change === "shortcut") {
      assert.deepEqual(repeatShortcut(input, { ctrlKey: true }), ["prevented", "stopped"]);
      prevented = false;
      sendGuardListeners[0].listener({ ...event, target: send });
      assert.equal(prevented, true, "a click cannot bypass a pending shortcut check");
    }
    if (change === "before-input") currentAccount = "replacement@example.com";
    if (change === "to-before-input") primary.value = "other@example.com";
    if (change === "moved-input") row.children = [];
    await new Promise(resolve => setImmediate(resolve));
    if (change === "before-input") assert.equal(row.children.length, 1, "do not add a chip after an account change");
    if (change === "to-before-input" || change === "to-oversize") assert.equal(input.value, undefined, change);
    if (change === "moved-input") assert.equal(input.value, undefined, "do not fill an input moved outside the draft");
    const expected = change === "none" || change === "shortcut" || change === "to-redrawn";
    assert.equal(send.clickCount || 0, expected ? 1 : 0, change);
    assert.match(statusNode.textContent, expected ? /verified CC\/BCC/ : /blocked send/i, change);
    if (change === "shortcut") {
      assert.deepEqual(repeatShortcut(body, { ctrlKey: true }), ["prevented", "stopped"]);
      assert.equal(send.clickCount, 1, "holding Enter must not cause a second send after verification");
      prevented = false;
      sendGuardListeners[1].listener(event);
      assert.equal(prevented, false, "a fresh key press is allowed after verification");
      const scoped = { mode: "bcc", recipient: "copy@example.com", accountEmail: "other@example.com" };
      const setRules = rules => settingsChangeListener({ [settingsKey]: { newValue: {
        enabled: true, guardBeforeSend: true, rules
      } } }, "sync");
      setRules([scoped]);
      assert.deepEqual(repeatShortcut(body, { metaKey: true }), [], "another account's rule is inactive");
      currentAccount = "";
      assert.deepEqual(repeatShortcut(body, { metaKey: true }), ["prevented", "stopped"]);
      sendGuardListeners[1].listener(event);
      assert.equal(prevented, true, "an unidentified account still requires review");
      setRules([{ mode: "bcc", recipient: "copy@example.com" }]);
    }
  }

  const loadedSettings = await content.loadContentSettingsFrom({
    get(defaults, callback) {
      assert.deepEqual(plain(defaults), {
        [settingsKey]: {
          enabled: true,
          guardBeforeSend: false,
          showStatus: true,
          rules: []
        }
      });
      callback({
        [settingsKey]: {
          enabled: false,
          guardBeforeSend: true,
          showStatus: false,
          rules: [{
            id: "loaded",
            accountEmail: "Work@Example.COM",
            mode: "cc",
            recipient: "Loaded@Example.COM"
          }]
        }
      });
    }
  }, { lastError: null });
  assert.deepEqual(plain(loadedSettings), {
    enabled: false,
    guardBeforeSend: true,
    showStatus: false,
    rules: [
      {
        id: "loaded",
        enabled: true,
        mode: "cc",
        recipient: "Loaded@example.com",
        accountEmail: "Work@example.com"
      }
    ]
  });

  const lastErrorWarningCount = warnings.length;
  const lastErrorSettings = await content.loadContentSettingsFrom({
    get(defaults, callback) {
      callback({ [settingsKey]: { enabled: false } });
    }
  }, { lastError: new Error("sync unavailable") });
  assert.deepEqual(plain(lastErrorSettings), plain(sandbox.CopyRulesForGmail.DEFAULT_SETTINGS));
  assert.equal(warnings.length, lastErrorWarningCount + 1);
  assert.equal(warnings.at(-1)[0], "Copy Rules could not load settings.");

  const missingItemsSettings = await content.loadContentSettingsFrom({
    get(defaults, callback) {
      callback();
    }
  }, { lastError: null });
  assert.deepEqual(plain(missingItemsSettings), plain(sandbox.CopyRulesForGmail.DEFAULT_SETTINGS));

  const throwWarningCount = warnings.length;
  const thrownSettings = await content.loadContentSettingsFrom({
    get() {
      throw new Error("storage context invalidated");
    }
  }, { lastError: null });
  assert.deepEqual(plain(thrownSettings), plain(sandbox.CopyRulesForGmail.DEFAULT_SETTINGS));
  assert.equal(warnings.length, throwWarningCount + 1);
  assert.equal(warnings.at(-1)[0], "Copy Rules could not load settings.");
}

runAsyncTests()
  .then(() => {
    process.stdout.write("content tests ok\n");
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
