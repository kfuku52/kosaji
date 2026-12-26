"use strict";

function matchesCompound(element, selector) {
  const tag = selector.match(/^[a-z][a-z0-9-]*/i);
  if (tag && element.tagName !== tag[0].toUpperCase()) {
    return false;
  }
  const parts = Array.from(selector.matchAll(/([.#])([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g));
  return Boolean(tag || parts.length) && parts.every(([, type, name, attribute, value]) => {
    if (type === ".") {
      return (element.getAttribute("class") || "").split(/\s+/).includes(name);
    }
    if (type === "#") {
      return element.getAttribute("id") === name;
    }
    return value === undefined ? element.hasAttribute(attribute) : element.getAttribute(attribute) === value;
  });
}

function matchesSelector(element, selector) {
  return selector.split(",").some(part => {
    const compounds = part.trim().split(/\s+(?![^\[]*\])/);
    let node = element;
    if (!matchesCompound(node, compounds.pop())) {
      return false;
    }
    while (compounds.length) {
      const next = compounds.pop();
      node = node.parentElement;
      while (node && !matchesCompound(node, next)) {
        node = node.parentElement;
      }
      if (!node) {
        return false;
      }
    }
    return true;
  });
}

class Element {
  constructor(doc, tagName = "div", attributes = {}) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this.attributes = { ...attributes };
    this.children = [];
    this.parentElement = null;
    this.textContent = "";
    this.value = "";
    this.clickCount = 0;
    this.focusCount = 0;
    this.listeners = {};
  }

  append(...children) {
    for (const child of children) {
      child.remove();
      child.parentElement = this;
      this.children.push(child);
    }
    return children[0];
  }

  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter(child => child !== this);
      this.parentElement = null;
    }
  }

  get isConnected() {
    return this === this.ownerDocument.documentElement || Boolean(this.parentElement && this.parentElement.isConnected);
  }

  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  matches(selector) { return matchesSelector(this, selector); }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (node.matches(selector)) return node;
    }
    return null;
  }
  contains(element) {
    return this === element || this.children.some(child => child.contains(element));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)
    ]);
  }
  getBoundingClientRect() {
    let node = this;
    while (node) {
      if (node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true") {
        return { width: 0, height: 0 };
      }
      node = node.parentElement;
    }
    return { width: 120, height: 40 };
  }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  dispatchEvent(event) {
    event.target ||= this;
    for (const listener of this.listeners[event.type] || []) {
      listener(event);
    }
    if (event.bubbles) {
      if (this.parentElement) {
        this.parentElement.dispatchEvent(event);
      } else {
        this.ownerDocument.dispatchEvent(event);
      }
    }
    return true;
  }
  click() {
    this.clickCount += 1;
    this.dispatchEvent({ type: "click", bubbles: true, isTrusted: false });
  }
  focus() {
    this.focusCount += 1;
    this.ownerDocument.activeElement = this;
  }
}

function createDocument() {
  const listeners = {};
  const doc = {
    visibilityState: "visible",
    addEventListener(type, listener) { (listeners[type] ||= []).push(listener); },
    dispatchEvent(event) {
      for (const listener of listeners[event.type] || []) {
        listener(event);
      }
    },
    querySelectorAll(selector) { return this.documentElement.querySelectorAll(selector); },
    querySelector(selector) { return this.documentElement.querySelector(selector); },
    createElement(tag, attributes) { return new Element(this, tag, attributes); },
    defaultView: {
      getComputedStyle() { return { display: "block", visibility: "visible" }; },
      getSelection() { return { rangeCount: 0 }; },
      MouseEvent: class {
        constructor(type, options) { Object.assign(this, options, { type, isTrusted: false }); }
      },
      KeyboardEvent: class {
        constructor(type, options) { Object.assign(this, options, { type, isTrusted: false }); }
      }
    }
  };
  doc.documentElement = new Element(doc, "html");
  doc.body = new Element(doc, "body");
  doc.documentElement.append(doc.body);
  doc.activeElement = doc.body;
  return doc;
}

function addCompose(doc, { type = "reply", subjectVisible = false, label = "Type of response", editLabel = "Edit subject", delayedMenu = false, replaceEditor = false } = {}) {
  const root = doc.createElement("div", { class: "M9", role: "dialog" });
  const control = doc.createElement("div", {
    class: "Un J-JN-M-I", role: "button", "aria-label": label, "aria-haspopup": "true", "aria-expanded": "false"
  });
  const iconWrapper = doc.createElement("span", { class: "J-JN-M-I-Jm" });
  iconWrapper.append(doc.createElement("img", { class: type === "forward" ? "mI" : type === "reply-all" ? "mK" : "mL" }));
  control.append(iconWrapper);
  const subject = doc.createElement("input", { name: "subjectbox", ...(subjectVisible ? {} : { hidden: "" }) });
  subject.value = "Original subject";
  const editor = doc.createElement("div", { contenteditable: "true", role: "textbox", class: "editable" });
  editor.textContent = "Draft body and quoted content";
  root.append(subject, editor);
  if (type !== "new") {
    root.append(control);
  }
  doc.body.append(root);
  const menu = doc.createElement("div", { role: "menu" });
  const item = doc.createElement("div", { role: "menuitem" });
  item.textContent = editLabel;
  menu.append(item);
  const result = { root, control, subject, editor, menu, item, currentEditor: editor };
  function showMenu() {
    doc.body.append(menu);
    control.setAttribute("aria-expanded", "true");
  }
  control.addEventListener("click", () => {
    control.focus();
    if (!delayedMenu) {
      showMenu();
    }
  });
  item.addEventListener("click", () => {
    menu.remove();
    control.setAttribute("aria-expanded", "false");
    subject.removeAttribute("hidden");
    if (replaceEditor) {
      editor.remove();
      result.currentEditor = doc.createElement("div", { contenteditable: "true", role: "textbox", class: "editable" });
      result.currentEditor.textContent = editor.textContent;
      root.append(result.currentEditor);
    }
    subject.focus();
  });
  menu.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      menu.remove();
      control.setAttribute("aria-expanded", "false");
    }
  });
  return Object.assign(result, { showMenu });
}

module.exports = { createDocument, addCompose };
