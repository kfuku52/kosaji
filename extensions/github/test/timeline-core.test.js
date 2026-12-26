const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

function loadApi() {
  const context = {};
  vm.createContext(context);
  runSource("src/timeline-core.js", context);
  return context.KosajiGithubTimeline;
}

function button({
  disabled = false,
  ariaDisabled = null,
  testId = "issue-timeline-load-more-front"
} = {}) {
  return {
    disabled,
    clicked: false,
    click() {
      this.clicked = true;
    },
    getAttribute(name) {
      if (name === "aria-disabled") {
        return ariaDisabled;
      }
      if (name === "data-testid") {
        return testId;
      }
      return null;
    },
    matches(selector) {
      return typeof testId === "string" &&
        testId.startsWith("issue-timeline-load-more-") &&
        selector.includes('data-testid^="issue-timeline-load-more-"');
    }
  };
}

test("timeline paths include issues and pull requests only", () => {
  const api = loadApi();

  assert.equal(api.isConversationPath("/owner/repo/issues/123"), true);
  assert.equal(api.isConversationPath("/owner/repo/issues/123/"), true);
  assert.equal(api.isConversationPath("/owner/repo/pull/456"), true);
  assert.equal(api.isConversationPath("/owner/repo/pull/456/changes"), false);
  assert.equal(api.isConversationPath("/owner/repo/pull/456/commits"), false);
  assert.equal(api.isConversationPath("/owner/repo/pulls"), false);
  assert.equal(api.isConversationPath("/owner/repo/actions/runs/123"), false);
  assert.equal(api.isConversationPath("/settings/profile"), false);
});

test("load buttons must be enabled and match GitHub timeline selectors", () => {
  const api = loadApi();

  assert.equal(api.isLoadButtonAvailable(button()), true);
  assert.equal(api.isLoadButtonAvailable(button({ disabled: true })), false);
  assert.equal(api.isLoadButtonAvailable(button({ ariaDisabled: "true" })), false);
  assert.equal(api.isLoadButtonAvailable({ matches() { return false; }, click() {} }), false);
});

test("GitHub's load-top React control is detected for issue #409", () => {
  const api = loadApi();
  const loadTop = button({ testId: "issue-timeline-load-more-load-top" });
  const documentObject = {
    querySelectorAll(selector) {
      return loadTop.matches(selector) ? [loadTop] : [];
    }
  };

  assert.equal(api.hasLoadButton(documentObject), true);
  assert.equal(api.findNextLoadButton(documentObject, new WeakMap()), loadTop);
});

test("pagination ignores detached controls and controls inside Markdown or hidden timeline copies", () => {
  const api = loadApi();
  const genuine = button();
  genuine.textContent = "35 remaining items";
  for (const blocker of [".markdown-body", "[hidden]", "[inert]", "[aria-hidden", "detached"]) {
    const ignored = button();
    ignored.textContent = "900 remaining items";
    ignored.isConnected = blocker !== "detached";
    ignored.closest = selector => selector.includes(blocker) ? {} : null;
    const pagination = [ignored, genuine];
    assert.equal(api.isLoadButtonAvailable(ignored), false, blocker);
    assert.equal(api.hasLoadButtonIn([ignored]), false, blocker);
    assert.equal(api.findNextLoadButtonFrom(pagination, new WeakMap()), genuine, blocker);
    assert.equal(api.readRemainingItemCountFrom(pagination), 35, blocker);
    assert.equal(api.findLatestComment({ querySelectorAll: () => [genuine, ignored] }), genuine, blocker);
  }
});

test("CSS-hidden pagination copies and comments cannot override the visible timeline", () => {
  const api = loadApi();
  const hidden = button();
  const visible = button();
  hidden.checkVisibility = options => !(options.checkVisibilityCSS && options.checkOpacity);
  visible.checkVisibility = () => true;
  hidden.textContent = "310";
  visible.textContent = "35";
  const items = [hidden, visible];
  assert.equal(api.findNextLoadButtonFrom(items, new WeakMap()), visible);
  assert.equal(api.readRemainingItemCountFrom(items), 35);
  assert.equal(api.findLatestComment({ querySelectorAll: () => [visible, hidden] }), visible);
  hidden.checkVisibility = () => { throw new Error("detached"); };
  assert.equal(api.hasLoadButtonIn([hidden]), false);
});

test("load controls follow disabled fieldsets and ancestors without treating them as the end of a timeline", () => {
  const api = loadApi();
  const control = button();
  control.closest = selector => selector.includes("aria-disabled") ? {} : null;
  assert.equal(api.isLoadButtonAvailable(control), false);
  assert.equal(api.hasLoadButtonIn([control]), true);
  control.closest = () => null;
  const matches = control.matches;
  control.matches = selector => selector === ":disabled" || matches(selector);
  assert.equal(api.isLoadButtonAvailable(control), false);
  assert.equal(api.hasLoadButtonIn([control]), true);
});

test("an aria-busy Load more region keeps its place without accepting repeated clicks", () => {
  const api = loadApi();
  const busy = button();
  const ready = button();
  busy.closest = selector => selector.includes("aria-busy") ? {} : null;
  assert.equal(api.hasLoadButtonIn([busy]), true);
  assert.equal(api.isLoadButtonAvailable(busy), false);
  assert.equal(api.findNextLoadButtonFrom([busy, ready], new WeakMap()), ready);
  busy.closest = () => null;
  assert.equal(api.findNextLoadButtonFrom([busy, ready], new WeakMap()), busy);
});

test("remaining item counts are parsed from React and legacy timeline labels", () => {
  const api = loadApi();

  assert.equal(api.parseRemainingItemCount("44 remaining items"), 44);
  assert.equal(api.parseRemainingItemCount("1,234 hidden items"), 1234);
  assert.equal(api.parseRemainingItemCount("残り 80 件"), 80);
  assert.equal(api.parseRemainingItemCount("Quedan 44 elementos"), 44);
  assert.equal(api.parseRemainingItemCount("항목 ４４개 남음"), 44);
  assert.equal(api.parseRemainingItemCount("تبقى ٤٤ عنصرًا"), 44);
  assert.equal(api.parseRemainingItemCount("44 éléments masqués"), 44);
  assert.equal(api.parseRemainingItemCount("Load more"), null);
  assert.equal(api.parseRemainingItemCount("Page 2 of 5"), null);

  const documentObject = {
    querySelectorAll() {
      return [
        { textContent: "44 remaining items" },
        { textContent: "12 hidden items" }
      ];
    }
  };
  assert.equal(api.readRemainingItemCount(documentObject), 44);
});

test("remaining item counts preserve Unicode and safe-integer boundaries", () => {
  const api = loadApi();
  for (const [label, expected] of [
    ["𐒡𐒢 remaining items", 12],
    ["１٬٢3 remaining items", 123],
    ["\u00a0９\u202f０００\u00a0items", 9000],
    ["0 remaining items", 0],
    ["9007199254740991 remaining items", Number.MAX_SAFE_INTEGER],
    ["9007199254740992 remaining items", null],
    ["Page ２ of ٣", null],
    ["Ⅻ remaining items", null],
    ["", null]
  ]) {
    assert.equal(api.parseRemainingItemCount(label), expected, label);
  }
});

test("remaining item counts prefer language-neutral structural attributes", () => {
  const api = loadApi();
  const element = {
    get textContent() { throw new Error("Unexpected text traversal"); },
    getAttribute(name) {
      assert.equal(name, "data-remaining-count");
      return "1234";
    }
  };

  assert.equal(api.remainingItemCountForElement(element), 1234);
});

test("remaining item counts ignore user-authored Markdown headings", () => {
  const api = loadApi();
  let scannedGlobalHeadings = false;
  const documentObject = {
    querySelectorAll(selector) {
      if (/\bh[1-6]\b|\[role=["']heading["']\]/.test(selector)) {
        scannedGlobalHeadings = true;
        return [{ textContent: "5000 remaining items" }];
      }
      return [];
    }
  };

  assert.equal(api.readRemainingItemCount(documentObject), null);
  assert.equal(scannedGlobalHeadings, false);

  const renderedMarkdownText = {
    closest(selector) {
      assert.equal(selector, api.RENDERED_MARKDOWN_SELECTOR);
      return this;
    },
    textContent: "5000 remaining items"
  };
  assert.equal(api.readRemainingItemCountFrom([renderedMarkdownText]), null);
});

test("one pagination snapshot serves remaining counts and load controls", () => {
  const api = loadApi();
  const loadTop = button({ testId: "issue-timeline-load-more-load-top" });
  const remainingLabel = { textContent: "150 remaining items" };
  let queries = 0;
  const documentObject = {
    querySelectorAll(selector) {
      queries += 1;
      assert.equal(selector, api.PAGINATION_SELECTOR);
      return [remainingLabel, loadTop];
    }
  };

  const elements = api.findPaginationElements(documentObject);
  assert.equal(api.readRemainingItemCountFrom(elements), 150);
  const loadButtons = api.filterLoadButtons(elements);
  assert.equal(loadButtons.length, 1);
  assert.equal(loadButtons[0], loadTop);
  assert.equal(queries, 1);
});

test("the latest GitHub comment prefers stable issue comment anchors", () => {
  const api = loadApi();
  const first = { id: "issuecomment-100" };
  const latest = { id: "issuecomment-300" };
  const documentObject = {
    querySelectorAll(selector) {
      assert.equal(selector, api.LATEST_COMMENT_SELECTORS[0]);
      return [first, latest];
    }
  };

  assert.equal(api.LATEST_COMMENT_SELECTORS[0], '[id^="issuecomment-"]');
  assert.equal(api.findLatestComment(documentObject), latest);
});

test("the latest comment falls back to GitHub's React comment viewer", () => {
  const api = loadApi();
  const latest = { testId: "comment-viewer-outer-box-2" };
  const documentObject = {
    querySelectorAll(selector) {
      if (selector === api.LATEST_COMMENT_SELECTORS[0]) {
        return [];
      }
      if (selector === api.LATEST_COMMENT_SELECTORS[1]) {
        return [latest];
      }
      return [];
    }
  };

  assert.equal(api.findLatestComment(documentObject), latest);
});

test("directional controls choose GitHub's top or bottom load button", () => {
  const api = loadApi();
  const top = button({ testId: "issue-timeline-load-more-load-top" });
  const bottom = button({ testId: "issue-timeline-load-more-load-bottom" });
  const documentObject = { querySelectorAll() { return [top, bottom]; } };

  assert.equal(api.buttonDirection(top), "top");
  assert.equal(api.buttonDirection(bottom), "bottom");
  assert.equal(api.findNextLoadButton(documentObject, new WeakMap(), 1000, 500, "top"), top);
  assert.equal(api.findNextLoadButton(documentObject, new WeakMap(), 1000, 500, "bottom"), bottom);
  assert.equal(api.hasLoadButton(documentObject, "top"), true);
});

test("directional batches prefer structural direction and skip ambiguous controls", () => {
  const api = loadApi();
  const control = button();
  const attrs = { "data-testid": "issue-timeline-load-more-back", "aria-label": "Load at the top" };
  control.getAttribute = name => attrs[name] ?? null;
  assert.equal(api.hasLoadButtonIn([control], "top"), false);
  assert.equal(api.hasLoadButtonIn([control], "bottom"), true);
  attrs["data-direction"] = "front";
  assert.equal(api.hasLoadButtonIn([control], "top"), false);
  assert.equal(api.hasLoadButtonIn([control], "bottom"), false);
  assert.equal(api.hasLoadButtonIn([control]), true);
  attrs["data-testid"] = "issue-timeline-load-more";
  delete attrs["data-direction"];
  assert.equal(api.hasLoadButtonIn([control], "top"), true);
  for (const label of ["Load from top or bottom", "Load bottommost"]) {
    attrs["aria-label"] = label;
    assert.equal(api.buttonDirection(control), "any");
  }
});

test("the next load button skips controls already clicked", () => {
  const api = loadApi();
  const first = button();
  const second = button();
  const clickHistory = new WeakMap([[first, 900]]);
  const documentObject = {
    querySelectorAll(selector) {
      assert.equal(selector, api.LOAD_BUTTON_SELECTOR);
      return [first, second];
    }
  };

  assert.equal(api.findNextLoadButton(documentObject, clickHistory, 1000, 500), second);
  assert.equal(api.hasLoadButton(documentObject), true);
});

test("a reused load button becomes eligible again after the configured delay", () => {
  const api = loadApi();
  const reused = button();
  const clickHistory = new WeakMap([[reused, 1000]]);
  const documentObject = { querySelectorAll() { return [reused]; } };

  assert.equal(api.findNextLoadButton(documentObject, clickHistory, 1200, 500), null);
  assert.equal(api.findNextLoadButton(documentObject, clickHistory, 1500, 500), reused);
});

test("one load-button snapshot serves every directional lookup", () => {
  const api = loadApi();
  const top = button({ testId: "issue-timeline-load-more-load-top" });
  const bottom = button({ testId: "issue-timeline-load-more-load-bottom" });
  let queries = 0;
  const documentObject = {
    querySelectorAll(selector) {
      queries += 1;
      assert.equal(selector, api.LOAD_BUTTON_SELECTOR);
      return [top, bottom];
    }
  };

  const buttons = api.findLoadButtons(documentObject);
  assert.equal(api.hasLoadButtonIn(buttons, "any"), true);
  assert.equal(api.hasLoadButtonIn(buttons, "top"), true);
  assert.equal(api.hasLoadButtonIn(buttons, "bottom"), true);
  assert.equal(api.findNextLoadButtonFrom(buttons, new WeakMap(), 1000, 500, "bottom"), bottom);
  assert.equal(queries, 1);
});
