const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

function loadApi() {
  const context = { URL };
  vm.createContext(context);
  runSource("src/quick-replies-core.js", context);
  return context.KosajiGithubQuickRepliesCore;
}

function textarea(options = {}) {
  const form = options.form || null;
  const existingComment = options.existingComment || null;
  const reactComposer = options.reactComposer || null;
  const dataTestComposer = options.dataTestComposer || reactComposer;
  const fieldset = options.fieldset || null;
  return {
    tagName: "TEXTAREA",
    id: options.id || "",
    name: options.name || "comment[body]",
    disabled: Boolean(options.disabled),
    readOnly: Boolean(options.readOnly),
    hidden: Boolean(options.hidden),
    getClientRects() {
      return options.rendered === false ? [] : [{}];
    },
    getAttribute(name) {
      if (name === "id") return this.id || null;
      if (name === "name") return this.name || null;
      if (name === "aria-hidden") return options.ariaHidden || null;
      return null;
    },
    closest(selector) {
      if (selector.includes("markdown-body") && options.markdown) return {};
      if (selector === "form") return form;
      if (selector === "fieldset") return fieldset;
      if (selector.includes("data-testid") && selector.includes("comment-composer")) {
        return dataTestComposer;
      }
      if (selector.includes("react-issue-comment-composer")) {
        return reactComposer;
      }
      if (selector.includes("issuecomment") || selector.includes("comment-viewer")) {
        return existingComment;
      }
      return null;
    }
  };
}

test("quick replies activate only on issue and pull request conversation paths", () => {
  const api = loadApi();

  assert.equal(api.isConversationPath("/owner/repo/issues/12"), true);
  assert.equal(api.isConversationPath("/owner/repo/issues/12/"), true);
  assert.equal(api.isConversationPath("/owner/repo/pull/34"), true);
  assert.equal(api.isConversationPath("/owner/repo/pull/34/changes"), false);
  assert.equal(api.isConversationPath("/owner/repo/pull/34/files"), false);
  assert.equal(api.isConversationPath("/owner/repo/pull/34/commits"), false);
  assert.equal(api.isConversationPath("/owner/repo/pull/34/checks"), false);
  assert.equal(api.isConversationPath("/owner/repo/issues/new"), false);
  assert.equal(api.isConversationPath("/owner/repo/discussions/12"), false);
});

test("the main new-comment composer wins over existing and inline comment editors", () => {
  const api = loadApi();
  const inlineEditor = textarea({
    form: { action: "https://github.com/owner/repo/pulls/1/comments" },
    existingComment: {}
  });
  const generic = textarea({
    form: { action: "https://github.com/owner/repo/issues/1/comments" }
  });
  const main = textarea({
    id: "new_comment_field",
    existingComment: {},
    form: {
      id: "new_comment_form",
      className: "js-new-comment-form",
      action: "/owner/repo/pull/1/comment?sticky=true"
    }
  });
  const documentObject = {
    querySelectorAll() {
      return [inlineEditor, generic, main];
    }
  };

  assert.equal(api.findCommentComposer(documentObject), main);
  assert.equal(api.findCommentComposer({ querySelectorAll: () => [inlineEditor] }), null);
});

test("a comment form targeting an outgoing conversation cannot outrank the current draft", () => {
  const api = loadApi();
  const outgoing = textarea({ id: "new_comment_field", form: { id: "new_comment", action: "/org/project/issues/9/comments" } });
  const incoming = textarea({ form: { action: "https://github.com/ORG/project/issues/10/comments?via=web" } });
  const page = { location: { pathname: "/org/project/pull/10/" }, querySelectorAll: () => [outgoing, incoming] };
  assert.equal(api.findCommentComposer(page), incoming);
  page.querySelectorAll = () => [outgoing];
  for (const action of ["/org/other/issues/10/comments", "/org/project/pull/9/comment", "/org/project/issues/9",
    "/other/project/issues/10/comments", "https://example.test/org/project/issues/10/comments", "https://["]) {
    outgoing.form = { action };
    assert.equal(api.findCommentComposer(page), null, action);
  }
  outgoing.form.action = "/org/project/pull/10/comment#write";
  assert.equal(api.findCommentComposer(page), outgoing);
  outgoing.form.action = "/org/project/pull/10/";
  assert.equal(api.findCommentComposer(page), outgoing);
  outgoing.form.action = "/_graphql";
  assert.equal(api.findCommentComposer(page), outgoing);
  outgoing.form.action = "";
  assert.equal(api.findCommentComposer(page), outgoing);
});

test("explicit comment edit and review targets cannot borrow the new comment field ID", () => {
  const api = loadApi();
  const form = { action: "" };
  const field = textarea({ form, id: "new_comment_field" });
  const page = { location: { pathname: "/org/repo/issues/10" }, querySelectorAll: () => [field] };
  for (const action of [
    "/org/repo/issues/10/comments/123", "/org/repo/issues/11/comments/123/edit",
    "/org/repo/pull/10/reviews", "/org/repo/issues/comments/123", "/org/repo/pulls/10/comments"
  ]) {
    form.action = action;
    assert.equal(api.findCommentComposer(page), null, action);
  }
  for (const action of ["/org/repo/issues/10/comments", "/org/repo/pull/10/comment/", "/_graphql"]) {
    form.action = action;
    assert.equal(api.findCommentComposer(page), field, action);
  }
});

test("comment action detection uses the path and ignores query and fragment lookalikes", () => {
  const api = loadApi();
  const form = { action: "" };
  const field = textarea({ form });
  const page = { location: { pathname: "/org/repo/issues/10" }, querySelectorAll: () => [field] };
  for (const action of ["/search?next=/org/repo/issues/10/comments", "/other#/org/repo/pull/10/comment",
    "/org/repo/extra/issues/10/comments", "https://invalid.test/org/repo/issues/10/comments", "https://["]) {
    form.action = action;
    assert.equal(api.isMainCommentComposer(field), false, action);
    assert.equal(api.findCommentComposer(page), null, action);
  }
  for (const action of ["/org/repo/issues/10/comments?via=web", "/org/repo/issues/10/comments/#write",
    "https://github.com/org/repo/pull/10/comment?preview=0", "/org/repo/pull/10/comment/"]) {
    form.action = action;
    assert.equal(api.isMainCommentComposer(field), true, action);
    assert.equal(api.findCommentComposer(page), field, action);
  }
});

test("only the complete new-comment class identifies a composer, including in a mixed form list", () => {
  const api = loadApi();
  const editor = textarea({ form: { className: "comment-form js-new-comment-form\nactive" } });
  for (const className of ["old-js-new-comment-form", "js-new-comment-form-preview", "wrapper js-new-comment-form--disabled"]) {
    const other = textarea({ form: { className } });
    assert.equal(api.isMainCommentComposer(other), false);
    assert.equal(api.findCommentComposer({ querySelectorAll: () => [other, editor] }), editor);
  }
});

test("the current React comment composer is detected and mounts outside its fieldset", () => {
  const api = loadApi();
  const reactComposer = {};
  const fieldset = {};
  const currentGitHubTextarea = textarea({
    id: "_r_1d_",
    name: "",
    reactComposer,
    fieldset
  });

  assert.equal(api.findCommentComposer({
    querySelectorAll() {
      return [currentGitHubTextarea];
    }
  }), currentGitHubTextarea);
  assert.equal(api.findToolbarAnchor(currentGitHubTextarea), fieldset);
});

test("disabled, readonly, hidden, and existing-comment textareas are rejected", () => {
  const api = loadApi();
  const candidates = [
    textarea({ disabled: true }),
    textarea({ fieldset: { disabled: true } }),
    textarea({ readOnly: true }),
    textarea({ hidden: true }),
    textarea({ ariaHidden: "true" }),
    textarea({ rendered: false }),
    textarea({ existingComment: {} }),
    textarea({ dataTestComposer: {}, existingComment: {} })
  ];

  assert.equal(api.findCommentComposer({ querySelectorAll: () => candidates }), null);
});

test("an explicit form association must resolve and agree with the surrounding form, including after focus", () => {
  const api = loadApi();
  const form = { id: "new_comment" };
  const field = Object.assign(textarea({ form }), { value: "Draft", form });
  const get = field.getAttribute;
  field.getAttribute = name => name === "form" ? "new_comment" : get.call(field, name);
  assert.equal(api.isEditableTextarea(field), true);
  field.focus = () => { field.form = { id: "other" }; };
  assert.equal(api.insertQuickReply(field, "Unread"), false);
  assert.equal(field.value, "Draft");
  assert.equal(api.isEditableTextarea(field), false);
  field.form = null;
  assert.equal(api.isEditableTextarea(field), false);
  Object.assign(field, { tagName: "INPUT", type: "text" });
  assert.equal(api.isEditableTitle(field), false);
  field.form = form;
  assert.equal(api.isEditableTitle(field), true);
});

test("ARIA state on a live comment or title is checked before focus and again before insertion", () => {
  const api = loadApi();
  for (const attribute of ["aria-readonly", "aria-disabled", "aria-hidden"]) {
    for (const title of [false, true]) {
      let state = "TRUE";
      let calls = 0;
      const field = {
        tagName: title ? "INPUT" : "TEXTAREA", type: "text", value: "existing",
        getAttribute(name) { return name === attribute ? state : null; },
        focus() { calls++; state = "True"; }
      };
      const replace = title ? api.replaceIssueTitle : api.replaceCommentDraft;
      assert.equal(replace(field, "new"), false, attribute);
      assert.equal(calls, 0);
      state = "false";
      assert.equal(replace(field, "new"), false, attribute);
      assert.equal(calls, 1);
      assert.equal(field.value, "existing");
    }
  }
});

test("ambiguous composers stay inactive until there is one best visible editor", () => {
  const api = loadApi();
  const fields = [textarea({ id: "new_comment_field" }), textarea({ id: "new_comment_field" })];
  const find = () => api.findCommentComposer({ querySelectorAll: () => fields });
  assert.equal(find(), null);
  const primary = textarea({ id: "new_comment_field", reactComposer: {} });
  fields.push(primary);
  assert.equal(find(), primary);
  fields.reverse();
  assert.equal(find(), primary);
  primary.checkVisibility = () => false;
  assert.equal(find(), null);
  fields.pop();
  assert.equal(find(), fields[1]);
  fields.push(textarea({ id: "new_comment_field", markdown: true, reactComposer: {} }));
  assert.equal(find(), fields[1]);
  fields[1].getClientRects = () => { throw new Error("no layout"); };
  assert.equal(find(), null);
});

test("insertion replaces the selection, preserves surrounding draft text, and emits input", () => {
  const api = loadApi();
  const events = [];
  let focusCalls = 0;
  class TestEvent {
    constructor(type, init) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  const field = {
    tagName: "TEXTAREA",
    value: "before SELECTED after",
    selectionStart: 7,
    selectionEnd: 15,
    ownerDocument: {
      defaultView: {
        Event: TestEvent,
        InputEvent: TestEvent
      }
    },
    getAttribute() {
      return null;
    },
    focus() {
      focusCalls += 1;
    },
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
    dispatchEvent(event) {
      events.push(event);
      return true;
    }
  };

  assert.equal(api.insertQuickReply(field, "reply"), true);
  assert.equal(field.value, "before reply after");
  assert.equal(field.selectionStart, 12);
  assert.equal(field.selectionEnd, 12);
  assert.equal(focusCalls, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "input");
  assert.equal(events[0].bubbles, true);
  assert.equal(events[0].inputType, "insertText");

  field.selectionStart = 7;
  assert.equal(api.insertQuickReply(field, "a\r\nb\rc"), true);
  assert.equal(field.value, "before a\nb\nc after");
  assert.equal(field.selectionStart, 12);
  assert.equal(field.selectionEnd, 12);
  assert.equal(events[1].data, "a\nb\nc");
  assert.equal(api.replaceCommentDraft(field, "a\r\nb"), true);
  assert.equal(field.value, "a\nb");
  assert.equal(events[2].data, field.value);
});

test("focus cannot replace the draft, redirect selection or move editing to another field", () => {
  const api = loadApi();
  for (const change of ["value", "selection", "focus", "readonly", "detached"]) {
    const field = Object.assign(textarea(), {
      value: "before selected after", selectionStart: 7, selectionEnd: 15, isConnected: true,
      ownerDocument: { activeElement: null },
      focus() {
        this.ownerDocument.activeElement = change === "focus" ? {} : this;
        if (change === "value") this.value = "Restored";
        if (change === "selection") this.selectionStart = 0;
        if (change === "readonly") this.readOnly = true;
        if (change === "detached") this.isConnected = false;
      }
    });
    assert.equal(api.insertQuickReply(field, "reply"), false, change);
    assert.equal(field.value, change === "value" ? "Restored" : "before selected after");
    if (change !== "selection" && change !== "value") assert.equal(api.replaceCommentDraft(field, "revision"), false, change);
  }
  const title = { tagName: "INPUT", type: "text", value: "Before", ownerDocument: { activeElement: {} }, focus() {} };
  assert.equal(api.replaceIssueTitle(title, "Revision"), false);
  title.focus = () => { title.ownerDocument.activeElement = title; title.type = "hidden"; };
  assert.equal(api.replaceIssueTitle(title, "Revision"), false);
  assert.equal(title.value, "Before");
});

test("field limits apply after focus, selection replacement and native newline conversion", () => {
  const api = loadApi();
  const field = Object.assign(textarea(), {
    value: "abXY", selectionStart: 2, selectionEnd: 4,
    maxLength: 20, focus() { this.maxLength = 5; }
  });
  assert.equal(api.insertQuickReply(field, "abc🙂"), false);
  assert.equal(field.value, "abXY");
  assert.equal(field.selectionStart, 2);
  assert.equal(field.selectionEnd, 4);
  assert.equal(api.insertQuickReply(field, "🙂\r\n"), true);
  assert.equal(field.value, "ab🙂\n");
  assert.equal(api.replaceCommentDraft(field, "123456"), false);
  assert.equal(field.value, "ab🙂\n");
  assert.equal(api.replaceCommentDraft(field, "12345"), true);
  const title = { tagName: "INPUT", type: "text", value: "old", maxLength: 0 };
  assert.equal(api.replaceIssueTitle(title, "A"), false);
  assert.equal(title.value, "old");
});

test("title writes use the native text input setter and recheck the draft after focus", () => {
  const api = loadApi();
  class Input {
    set value(value) { this.written = value; }
  }
  const input = Object.assign(new Input(), {
    tagName: "INPUT", type: "text", ownerDocument: { defaultView: { HTMLInputElement: Input } },
    focus() { this.changed = true; }
  });
  Object.defineProperty(input, "value", { set() { throw new Error("React setter"); } });
  assert.equal(api.replaceIssueTitle(input, "Ignored", () => !input.changed), false);
  assert.equal(input.written, undefined);
  assert.equal(api.replaceIssueTitle(input, "A title", () => true), true);
  assert.equal(input.written, "A title");
  assert.equal(input.selectionStart, 7);
  assert.equal(api.replaceIssueTitle(input, "An\r\nissue"), true);
  assert.equal(input.written, "Anissue");
  assert.equal(input.selectionStart, 7);
  assert.equal(api.replaceIssueTitle(input, "\r\n"), false);
  assert.equal(api.insertQuickReply(input, "Comment"), false);
  for (const type of ["password", "hidden", "submit"]) {
    input.type = type;
    assert.equal(api.replaceIssueTitle(input, "Ignored", () => true), false);
  }
});

test("empty replies and non-editable targets never change the field", () => {
  const api = loadApi();
  const field = textarea({ disabled: true });
  field.value = "draft";

  assert.equal(api.insertQuickReply(field, "reply"), false);
  field.disabled = false;
  assert.equal(api.insertQuickReply(field, ""), false);
  assert.equal(field.value, "draft");
});
