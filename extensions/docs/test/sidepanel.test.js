import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { referenceDocument } from "../packages/extension/src/reference-index.js";
import { documentFixture, exampleLines, exampleUri, otherUri, supplement } from "./fixtures/reference-documents.js";
import { exampleAIReply } from "./fixtures/ai-answers.js";
import { maskedPassage, prepareRewrite } from "../packages/extension/src/ai-rewrite.js";

const read = file => readFileSync(new URL("../packages/extension/" + file, import.meta.url), "utf8");
const catalogs = ["en", "ja"].map(locale => JSON.parse(read("_locales/" + locale + "/messages.json")));
const translate = key => {
  for (const catalog of catalogs) assert.ok(catalog[key]?.message, "Missing " + key);
  return catalogs[0][key].message;
};
const t = name => translate("panel_" + name);

// Keep the event model small. The staged browser check exercises real DOM,
// layout, the content script, the service worker and the extension manifest.
class Element {
  children = [];
  events = {};
  dataset = {};
  attributes = {};
  constructor(tag) { this.tag = tag; }
  append(...items) {
    for (const item of items) {
      if (item instanceof Element) item.parent = this;
      this.children.push(item);
    }
  }
  get firstChild() { return this.children[0]; }
  get isConnected() { return this.tag === "main" || Boolean(this.parent?.isConnected); }
  insertBefore(el, next) {
    assert.ok(this.children.includes(next));
    el.parent = this;
    this.children.splice(this.children.indexOf(next), 0, el);
  }
  remove() { this.parent.children = this.parent.children.filter(e => e !== this); }
  replaceChildren(...items) {
    for (const el of this.children) if (el instanceof Element) el.parent = undefined;
    this.children = [];
    this.append(...items);
  }
  get childElementCount() { return this.children.filter(e => e instanceof Element).length; }
  get textContent() { return this.children.map(e => e?.textContent ?? e).join(""); }
  set textContent(value) { this.replaceChildren(value); }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(type, fn) { this.events[type] = fn; }
  emit(type, event = {}) { return this.events[type](event); }
  click() {
    assert.ok(!this.disabled);
    if (this.tag === "a") return assert.match(this.href, /^blob:/);
    return this.emit("click");
  }
  scrollIntoView() { this.scrolled = true; }
  descendants() {
    return this.children.filter(e => e instanceof Element).flatMap(child => [child, ...child.descendants()]);
  }
  querySelector(selector) {
    return this.descendants().find(el => selector.split(",").some(s => {
      if (s === '[aria-current="true"]') return el.attributes["aria-current"] === "true";
      const [tag, cls] = s.split(".");
      return (!tag || tag === el.tag) && (!cls || el.className?.split(" ").includes(cls));
    }));
  }
}

async function launch(ctx, respond) {
  const main = new Element("main"), header = new Element("header");
  const byId = {};
  const html = read("src/sidepanel.html");
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*\sid="([^"]+)"/g)) {
    assert.ok(!byId[id]);
    byId[id] = new Element(tag);
  }
  for (const [, key] of html.matchAll(/\sdata-i18n(?:-title)?="([^"]+)"/g)) translate(key);
  const sent = [], copied = [];
  let onMessage;
  const globals = {
    document: {
      documentElement: {}, createElement: tag => new Element(tag),
      querySelector: s => ({ main, header }[s] ?? byId[s.slice(1)]), querySelectorAll: () => [],
    },
    navigator: { clipboard: { async writeText(text) { copied.push(text); } } },
    localStorage: { getItem(key) { return this[key]; }, setItem(key, value) { this[key] = value; }, removeItem(key) { delete this[key]; } },
    chrome: {
      i18n: { getMessage: translate, getUILanguage: () => "en" },
      windows: { async getCurrent() { return { id: 4 }; } },
      runtime: {
        onMessage: { addListener(fn) { onMessage = fn; } },
        async sendMessage(msg) {
          sent.push(msg);
          const result = await respond(msg.action ?? msg.type, msg.params);
          return result?.code ? { ok: false, code: result.code } : { ok: true, result };
        },
      },
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    ctx.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key]; });
  }
  await import("../packages/extension/src/sidepanel.js");
  const buttons = () => main.descendants().filter(e => e.tag === "button");
  const button = label => {
    const match = buttons().find(e => e.textContent === label);
    assert.ok(match, "Expected control " + label + " in " + main.textContent.slice(0, 200));
    return match;
  };
  const input = label => main.descendants().find(e => e.attributes["aria-label"] === label);
  const set = (el, value) => { el.value = value; return el.emit(el.tag === "select" ? "change" : "input"); };
  return { main, byId, button, input, sent, copied, set,
    click: key => button(t(key)).click(),
    notify: async (message = { type: "kosaji.referenceSelected", windowId: 4 }) => { onMessage(message); await tick(); } };
}

const mainDoc = referenceDocument(documentFixture(exampleLines));
const extra = referenceDocument(supplement());
const docs = [mainDoc, extra];
const { documentId } = mainDoc;
function fixture(changes) {
  const responses = {
    current: () => ({ documentId, companion: true }), selection: () => ({}),
    document: ({ documentId }) => ({ index: docs.find(d => d.documentId === documentId), companion: true }),
    documents: ({ pageToken }) => pageToken ? { documents: [extra] } : { documents: [mainDoc], nextPageToken: "more" },
    jump: () => ({ found: true }),

  };
  return (action, params) => (changes[action] ?? responses[action])(params);
}

test("one sidebar session across projects, references, checks, Codex and edits", async ctx => {
  let active = false, denied = false;
  const overrides = {
    current: () => active ? { documentId, companion: true } : { code: "NO_ACTIVE_DOCUMENT" },
    pick: () => ({ documentIds: [documentId, extra.documentId] }),
    "kosaji.authorizeGoogle": () => { active = true; return {}; },
    document: ({ documentId: id }) => denied && id === extra.documentId
      ? { code: "PANEL_ERROR" } : { index: docs.find(d => id === d.documentId), companion: true },
  };
  const { main, byId, input, button, click, set, sent, copied, notify } = await launch(ctx, fixture(overrides));

  await ctx.test("recover from no Doc, save only ordered IDs and preserve the project on partial failure", async () => {
    assert.ok(main.textContent.includes(t("welcome")));
    assert.equal(byId.status.textContent, t("choose_active"));
    await click("authorize");
    assert.equal(byId["scope-name"].textContent, mainDoc.title);
    await byId.scope.click();
    set(input(t("project_name")), "Draft");
    await click("add");
    assert.equal(input(t("project_name")).value, "Draft");
    assert.equal(sent.findLast(msg => msg.action === "documents").params.pageToken, "more");
    assert.equal(sent.at(-1).action, "current");
    assert.equal(sent.at(-1).params.windowId, 4);
    set(input(t("filter_docs")), "Supporting");
    const check = main.descendants().find(e => e.type === "checkbox");
    assert.equal(check.checked, true);
    check.checked = false;
    check.emit("change");
    const reselect = main.descendants().find(e => e.type === "checkbox");
    assert.equal(reselect, check);
    reselect.checked = true;
    reselect.emit("change");
    await main.descendants().find(e => e.textContent === "↑" && !e.disabled).click();
    set(input(t("project_name")), "Example project");
    assert.equal(main.descendants().find(e => e.type === "checkbox"), check);
    denied = true;
    await click("save");
    assert.equal(byId.status.dataset.error, "true");
    assert.equal(byId["scope-name"].textContent, mainDoc.title);
    assert.equal(localStorage.getItem("kosaji.projects.v1"), undefined);
    denied = false;
    await click("save");
    assert.equal(byId["scope-name"].textContent, "Example project");
    assert.deepEqual(JSON.parse(localStorage.getItem("kosaji.projects.v1")), [{ name: "Example project", ids: [extra.documentId, documentId] }]);
    assert.ok(!main.textContent.includes(t("missingCaption")));
    await byId.reload.click();
    await byId.scope.click();
    await button("Example project (2)").click();
    await byId.scope.click();
    assert.ok(button(t("update_project")));
    await click("remove");
    assert.ok(button(t("save")));
    assert.equal(localStorage.getItem("kosaji.projects.v1"), undefined);
    await button("×").click();
    await click("scan");
    assert.equal(byId["scope-name"].textContent, mainDoc.title);
  });

  await ctx.test("project filters include unloaded rows and keep selection across pages and name edits", async () => {
    const choices = Array.from({ length: 85 }, (_, n) => ({ title: "Study " + n, documentId: "test-doc-sample-" + n }));
    overrides.documents = () => ({ documents: [mainDoc, ...choices] });
    active = false;
    await byId.scope.click();
    const boxes = () => main.descendants().filter(e => e.type === "checkbox");
    assert.equal(boxes().length, 40);
    const first = boxes()[0];
    await button(t("more") + " (46)").click();
    assert.equal(boxes().length, 80);
    set(input(t("project_name")), "Draft");
    assert.equal(boxes()[0], first);
    assert.equal(boxes().length, 80);
    const filter = input(t("filter_docs"));
    set(filter, "study 84");
    assert.equal(boxes().length, 1);
    const last = boxes()[0];
    last.checked = true;
    last.emit("change");
    set(filter, "missing");
    assert.ok(main.textContent.includes(t("no_docs")));
    set(filter, "");
    await button(t("more") + " (46)").click();
    await button(t("more") + " (6)").click();
    assert.equal(boxes().length, 86);
    assert.ok(boxes().at(-1).checked && boxes()[0].checked);
    boxes().at(-1).checked = false;
    boxes().at(-1).emit("change");
    active = true;
    delete overrides.documents;
    await click("scan");
    assert.equal(byId["scope-name"].textContent, mainDoc.title);
  });

  await ctx.test("number, literal and issue searches keep positions, follow jumps and copy only on demand", async () => {
    let found = false;
    overrides.jump = () => ({ found });
    set(byId.search, "Fig. 1");
    assert.equal(main.descendants().filter(el => el.className === "entry").length, 1);
    byId.search.emit("keydown", { key: "Enter", isComposing: true });
    assert.equal(byId.tools.hidden, false);
    byId.search.emit("keydown", { key: "Enter" });
    assert.equal(byId.tools.hidden, true);
    await main.querySelector(".occurrence").click();
    assert.match(sent.at(-1).params.needle, /Flow diagram/);
    assert.equal(copied.length, 0);
    await byId.status.querySelector("button").click();
    assert.match(copied[0], /Flow diagram/);
    found = true;
    const first = main.querySelector('[aria-current="true"]');
    await button(t("next") + " ↓").click();
    assert.equal(first.attributes["aria-current"], "false");
    assert.ok(main.querySelector('[aria-current="true"]').scrolled);
    assert.match(sent.at(-1).params.needle, /Figs. 1/);
    await button("↑ " + t("prev")).click();
    assert.equal(main.querySelector('[aria-current="true"]'), first);
    assert.match(sent.at(-1).params.needle, /Fig.\u00a01/);
    await button("‹ " + t("back")).click();
    await byId.literal.click();
    set(byId.search, "Supplementary\u00a0Fig. 1");
    assert.equal(main.descendants().filter(e => e.className === "occurrence").length, 2);
    set(byId.search, "e");
    const matches = () => main.descendants().filter(e => e.className === "occurrence");
    assert.equal(matches().length, 20);
    await button("↑ " + t("prev")).click();
    assert.equal(matches().at(-1).attributes["aria-current"], "true");
    await button(t("next") + " ↓").click();
    assert.equal(matches()[0].attributes["aria-current"], "true");
    assert.ok(matches()[0].scrolled);
    set(byId.search, "not found");
    assert.equal(main.textContent, t("none"));
    await byId.smart.click();
    await byId.checks.click();
    set(input(t("checks")), "uncited");
    assert.ok(main.textContent.includes("Table 1"));
    assert.ok(!main.textContent.includes("Supplementary Fig."));
    await button("Table 1").click();
    assert.ok(main.textContent.includes(t("no_mentions")));
    await byId.checks.click();
    await click("scan_again");
    await byId.codex.click();
    const mode = input(t("question"));
    set(mode, "mentions");
    set(input(t("find_figure")), "Fig. 3");
    await click("copy_prompt");
    assert.match(copied.at(-1), /kosaji_docs_find_references/);
    assert.match(copied.at(-1), /"query": "Fig\. 3"/);
    set(mode, "abstracts");
    await click("copy_prompt");
    assert.match(copied.at(-1), /Introduction/);
    assert.doesNotMatch(copied.at(-1), /Early work|Example abstract/);
  });

  await ctx.test("citation selection, reading, cluster traversal and local results stay bound to exact items", async () => {
    const selected = { documentId, fieldId: "BBBBBB" };
    Object.assign(overrides, {
      selection: () => selected,
      library: () => ({ items: [{ uri: otherUri, title: "Existing" }, { uri: exampleUri.replace("ABCD", "DEFG"), title: "Local item" }] }),
      reading: ({ itemUri }) => ({ itemUri, abstract: "Record abstract", notes: ["Plain text"],
        pdfs: [{ key: "ABCD2346", title: "File" }], highlights: [{ key: "ABCD2346", annotation: "DEFG2345", page: "4", text: "Example" }],
        truncated: true }),
    });
    await notify();
    assert.ok(main.textContent.includes("Lee et al."));
    assert.ok(main.textContent.includes("2 / 2"));
    await click("verify_paragraph");
    const prompt = input(t("prompt")).value;
    assert.match(prompt, /"sameParagraphAs": "BBBBBB"/);
    assert.doesNotMatch(prompt, /Lee et al.|Example abstract/);
    await button("‹ " + t("back")).click();
    await click("reading");
    assert.ok(main.textContent.includes("Plain text"));
    assert.ok(main.descendants().some(e => e.href?.endsWith("?annotation=DEFG2345")));
    await main.descendants().find(e => e.tag === "button" && e.textContent.startsWith("Roe")).click();
    assert.ok(main.textContent.includes("Another example"));
    await click("reading");
    assert.equal(sent.at(-1).params.itemUri, otherUri);
    await byId.literature.click();
    set(byId.search, "Roe");
    await click("search_local");
    await main.descendants().find(e => e.tag === "button" && e.textContent.startsWith("Local item")).click();
    assert.ok(main.textContent.includes(t("no_mentions")));
    selected.fieldId = "AAAAAA";
    await notify();
    assert.ok(main.textContent.includes("1 / 2"));
    selected.fieldId = "MISSING";
    await notify();
    assert.equal(byId.status.textContent, t("rescan"));
    selected.documentId = extra.documentId;
    await notify();
    assert.equal(byId.status.textContent, t("wrong_doc"));
  });

  await ctx.test("edits require preview, confirmation is single-use, and a failed refresh never retries a write", async () => {
    const replacement = exampleUri.replace("ABCD", "CDEF");
    let fail = false;
    Object.assign(overrides, {
      library: () => ({ items: [{ uri: replacement, author: "Reed", date: "2020", title: "New item" }] }),
      prepare: params => ({ ...params, title: "Reviewed destination", ticket: "once", count: params.mode === "all" ? 2 : 1,
        examples: [{ before: "See ", match: "citation", after: "." }] }),
      confirm: () => fail ? { code: "STALE_PREVIEW" } : { refreshed: false },
      refresh: () => ({ refreshed: true }),
    });
    const open = async mode => {
      await byId.literature.click();
      await main.querySelector("button.entry").click();
      await click(mode);
    };
    await open("edit");
    input(t("locator")).value = "27";
    await click("preview");
    assert.equal(sent.at(-1).params.options.locator, "27");
    assert.equal(sent.at(-1).params.fieldId, "AAAAAA");
    assert.ok(main.textContent.includes("Reviewed destination"));
    await click("cancel");
    assert.ok(!sent.some(m => m.action === "confirm"));
    await click("all");
    assert.equal(button(t("preview")).disabled, true);
    input(t("find_paper")).value = "Reed";
    await click("search_local");
    await main.querySelector(".entry").click();
    await click("preview");
    assert.deepEqual(sent.at(-1).params, { documentId, mode: "all", itemUri: replacement, fromUri: exampleUri, revisionId: "revision-1" });
    const confirm = button(t("confirm"));
    await confirm.click();
    assert.equal(confirm.disabled, true);
    assert.equal(sent.filter(m => m.action === "confirm").length, 1);
    assert.equal(byId.status.textContent, t("needs_refresh"));
    await open("cite");
    await click("preview");
    assert.equal(sent.at(-1).params.itemUri, exampleUri);
    fail = true;
    await click("confirm");
    assert.equal(byId.status.textContent, t("stale"));
    await click("refresh_zotero");
    await button(mainDoc.title).click();
    assert.equal(byId.status.textContent, t("changed"));
  });
  await ctx.test("AI tasks, scopes, provider handoffs, result navigation and guarded edits", async sub => {
    await aiSession({ main, byId, input, button, click, set, sent, copied, notify }, overrides, sub.mock.timers);
  });
});

async function aiSession({ main, byId, input, button, click, set, sent, copied, notify }, overrides, timers) {
  const raw = documentFixture(exampleLines);
  const a = key => t("ai_" + key);
  const choose = key => click("ai_" + key);
  const send = label => button(a("send") + " · " + label).click();
  const fill = (key, value) => set(input(a(key)), value);
  const contains = key => assert.ok(main.textContent.includes(a(key)), key + " in " + main.textContent.slice(0, 200));
  const starts = [];
  let response, ticket, actionCount = 0;
  const poll = () => ({ state: "ready", result: response });
  const launch = params => {
    starts.push(params);
    response = exampleAIReply(params.input);
    ticket = params.transport === "mcp" ? "ticket-" + starts.length : undefined;
    return { id: String(starts.length), expires: Date.now() + 60000, ticket };
  };
  const current = () => starts.at(-1).input;
  let matches = [], active = true;
  Object.assign(overrides, {
    selection: () => ({}),
    aiProviders: () => ({ clients: [] }),
    aiSelection: () => ({ documentId, text: mainDoc.paragraphs[1].text }),
    aiStart: launch, aiPoll: poll, aiCancel: () => ({ cancelled: true }),
    aiSearch: () => ({ items: matches }),
    aiPassage: params => maskedPassage(raw, params),
    aiEvidence: ({ itemUri }) => ({ itemUri, sources: [{ kind: "fulltext", key: "2345ABCD", page: "4", text: "PDF excerpt" }], incomplete: true }),
    prepare: params => params.mode === "rewrite" ? { ...prepareRewrite(raw, params).preview, ticket: "once" } :
      { mode: "cite", itemUri: params.itemUri, count: 1, ticket: "single", examples: [], title: "Work" },
    confirm: () => { actionCount++; return active ? { changed: 1 } : { code: "STALE_PREVIEW" }; },
  });
  await byId.codex.click();
  await choose("chat");
  await choose("detect");
  contains("not_detected");
  overrides.aiProviders = () => ({ clients: ["codex", "claude", "copilot"] });
  await choose("detect");
  assert.match(main.textContent, /Codex, Claude Code, GitHub Copilot/);
  await choose("preview");
  assert.equal(byId.status.textContent, a("empty"));
  fill("question", "Which passages are related?");
  fill("scope", "section");
  set(input(t("document")), "0");
  set(input(t("section")), "Results");
  fill("language", "ja");
  await choose("preview");
  assert.equal(starts.length, 0);
  assert.ok(!main.textContent.includes("Early work"));
  await send("Codex");
  assert.equal(current().language, "ja");
  assert.equal(starts.at(-1).client, "codex");
  assert.ok(main.textContent.includes("Fixture response <b>chat</b>"));
  await choose("copy");
  assert.ok(copied.at(-1).includes("<b>chat"));
  await choose("see_work");
  await byId.codex.click();
  await choose("follow");
  contains("history");
  fill("question", "What else?");
  await choose("preview");
  assert.ok(main.textContent.includes("Fixture response"));
  await choose("edit");
  await click("remove");
  fill("scope", "changes");
  contains("changes_hint");
  await choose("preview");
  assert.equal(byId.status.textContent, a("empty"));

  // Manual flow works without a Companion or AI account.
  await choose("review");
  fill("transport", "manual");
  fill("client", "copilot");
  await choose("preview");
  const preview = main.querySelector(".ai-prompt");
  assert.equal(preview.childElementCount, 1);
  preview.emit("toggle");
  assert.equal(preview.querySelector("textarea").readOnly, true);
  await choose("copy_request");
  assert.equal(preview.querySelector("textarea").value, copied.at(-1));
  assert.match(copied.at(-1), /"mode":"review"/);
  const reviewed = JSON.parse(copied.at(-1).split("\n").at(-1));
  input(a("paste_json")).value = "invalid";
  await choose("import");
  assert.equal(byId.status.textContent, a("invalid"));
  input(a("paste_json")).value = JSON.stringify(exampleAIReply(reviewed));
  await choose("import");
  contains("major");
  contains("unreviewed");
  assert.equal(starts.length, 1);
  await choose("new");

  // A chat can respond later. An untrusted page cannot create a ticket.
  await choose("response");
  fill("comments", "1. First comment\n\n2. Second comment");
  fill("transport", "mcp");
  fill("client", "claude");
  await choose("preview");
  overrides.aiPoll = () => ({ state: "waiting" });
  await button(a("issue") + " · Claude Code").click();
  await choose("copy_ticket");
  assert.match(copied.at(-1), /kosaji_docs_ai_request.*ticket-2.*kosaji_docs_ai_reply/);
  assert.doesNotMatch(copied.at(-1), /First comment|test-document/);
  await byId.figures.click();
  set(byId.search, "Fig. 1");
  await main.querySelector("button.entry").click();
  await choose("figures");
  assert.equal(byId.status.textContent, a("in_progress"));
  overrides.aiPoll = poll;
  await choose("poll");
  contains("draft");
  await button(a("export") + " (2)").click();
  await choose("new");

  // Navigation shortcuts preselect the correct figure group or citation paragraph.
  await byId.figures.click();
  set(byId.search, "Fig. 1");
  await main.querySelector("button.entry").click();
  await choose("figures");
  assert.equal(input(t("find_figure")).value, "Fig. 1");
  fill("transport", "cli");
  await choose("preview");
  await send("Claude Code");
  assert.equal(current().mode, "figures");
  assert.equal(current().sources.filter(s => s.kind === "caption").length, 1);
  await byId.literature.click();
  await main.querySelector("button.entry").click();
  await choose("verify");
  assert.equal(input(a("paste")).value, mainDoc.paragraphs[1].text);
  const checkbox = key => main.descendants().find(el => el.type === "checkbox" && el.parent.textContent === a(key));
  checkbox("pdf").checked = true;
  checkbox("pdf").emit("change");
  await choose("preview");
  contains("incomplete");
  await send("Claude Code");
  contains("quote_checked");
  await choose("new");
  const original = overrides.aiPoll;
  overrides.aiPoll = () => {
    const source = current().sources.find(s => s.kind === "paragraph").id;
    const evidence = current().sources.find(s => s.kind === "fulltext").id;
    return { state: "ready", result: { answer: "Answer", rows: [{ source, evidence, reason: "Expected", verdict: "supports" }] } };
  };
  checkbox("pdf").checked = true;
  checkbox("pdf").emit("change");
  await choose("preview");
  await send("Claude Code");
  contains("no_quote");
  assert.ok(main.descendants().some(el => el.href?.endsWith("2345ABCD?page=4")));
  overrides.aiPoll = original;
  await choose("new");

  // Only an exact catalog match may reach the existing citation preview.
  await choose("recommend");
  fill("catalog", "crossref");
  fill("keywords", "example");
  await choose("find");
  assert.equal(byId.status.textContent, t("none"));
  matches = [{ provider: "crossref", title: "Candidate", doi: "10.1234/example" }];
  await choose("find");
  const selectPaper = main.querySelector("label.entry").querySelector("input");
  for (const value of [true, false, true]) {
    selectPaper.checked = value;
    selectPaper.emit("change");
  }
  await choose("preview");
  await send("Claude Code");
  matches = [];
  await choose("find_doi");
  assert.equal(byId.status.textContent, a("match_doi"));
  matches = [{ title: "Found", doi: "10.1234/example", uri: exampleUri }];
  await choose("find_doi");
  await click("preview");
  assert.equal(sent.at(-1).params.itemUri, exampleUri);
  assert.equal(actionCount, 0);
  await byId.codex.click();
  await choose("new");
  await choose("recommend");
  await choose("preview");
  await send("Claude Code");
  await click("cite");
  assert.ok(main.textContent.includes(t("cite_hint")));
  await byId.codex.click();
  await choose("new");
  await choose("matrix");
  await choose("preview");
  await send("Claude Code");
  contains("organism");
  contains("relation");
  await button(a("export") + " (2)").click();
  await choose("new");

  // Exact selection, NBSP equivalence and multiple occurrences.
  await byId.figures.click();
  await byId.literal.click();
  set(byId.search, "Early work");
  await choose("rewrite");
  assert.equal(input(a("paste")).value, "Early work");
  fill("paste", "Not a matching phrase");
  contains("refine");
  fill("paste", "Lee et al.");
  assert.equal(input(a("which")).value, "");
  fill("which", "2");
  await choose("selection_read");
  fill("style", "hedge");
  fill("client", "copilot");
  await choose("preview");
  contains("protected");
  await send("GitHub Copilot");
  assert.doesNotMatch(JSON.stringify(current()), /Lee et al\.|zotero\.org/);
  await choose("check_edit");
  assert.ok(main.textContent.includes("Revised Early work"));
  assert.equal(actionCount, 0);
  await click("cancel");
  active = false;
  await choose("check_edit");
  await choose("apply");
  assert.equal(byId.status.textContent, t("stale"));
  assert.equal(actionCount, 1);
  overrides.confirm = () => ({ code: "BRIDGE_UNAVAILABLE" });
  await choose("check_edit");
  await choose("apply");
  assert.equal(byId.status.textContent, t("unconfirmed"));
  overrides.confirm = () => ({ changed: 1 });
  await choose("check_edit");
  await choose("apply");
  assert.equal(byId.status.textContent, a("applied"));

  // Lost and late replies, failed providers, explicit cancellation and retry.
  await choose("review");
  await choose("preview");
  overrides.aiPoll = () => ({ state: "failed", error: "AI_CLI_FAILED" });
  await send("GitHub Copilot");
  contains("cli_failed");
  overrides.aiPoll = () => ({ code: "AI_EXPIRED" });
  await send("GitHub Copilot");
  contains("expired");
  overrides.aiStart = () => ({ code: "AI_UPDATE_REQUIRED" });
  await send("GitHub Copilot");
  contains("update");
  overrides.aiStart = () => ({ id: "stale", expires: 0 });
  overrides.aiPoll = () => ({ state: "running" });
  await send("GitHub Copilot");
  contains("expired");
  const late = Promise.withResolvers();
  overrides.aiStart = () => late.promise;
  const pending = send("GitHub Copilot");
  await click("cancel");
  late.resolve({ id: "late" });
  await pending;
  assert.deepEqual(sent.at(-1).params, { id: "late" });
  overrides.aiStart = launch;
  const incomplete = Promise.withResolvers();
  overrides.aiPoll = () => incomplete.promise;
  const started = send("GitHub Copilot");
  await tick();
  await choose("poll");
  await click("cancel");
  incomplete.resolve(poll());
  await started;
  assert.ok(!main.textContent.includes("Fixture response"));

  // A notice during a pending poll needs just one follow-up. Late, invalid
  // or unrelated notices cannot awaken another window's job.
  timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const emit = notice => notify({ type: "kosaji.aiChanged", notice });
  const firstPoll = Promise.withResolvers();
  let polls = 0;
  overrides.aiStart = params => ({ ...launch(params), notice: "watch-A" });
  overrides.aiPoll = () => ++polls === 1 ? firstPoll.promise : poll();
  const inFlight = send("GitHub Copilot");
  await tick();
  await emit("watch-A");
  await emit("watch-A");
  assert.equal(polls, 1);
  firstPoll.resolve({ state: "running" });
  await inFlight;
  await tick();
  assert.equal(polls, 2);
  contains("major");
  await emit("watch-A");
  assert.equal(polls, 2);
  await choose("new");
  await choose("preview");
  overrides.aiStart = params => ({ ...launch(params), notice: "watch-B" });
  overrides.aiPoll = () => { polls++; return { state: "running" }; };
  await send("GitHub Copilot");
  await emit("watch-A");
  await emit();
  timers.tick(14999);
  await tick();
  assert.equal(polls, 3);
  timers.tick(1);
  await tick();
  assert.equal(polls, 4);
  await emit("watch-B");
  assert.equal(polls, 5);
  await click("cancel");
  await emit("watch-B");
  timers.tick(15000);
  await tick();
  assert.equal(polls, 5);
  // Without the optional capability, use the original 1.8 s fallback.
  overrides.aiStart = launch;
  await send("GitHub Copilot");
  timers.tick(1800);
  await tick();
  assert.equal(polls, 7);
  await click("cancel");
  timers.reset();

  // Per-block navigation and explicit opt-in to send the rest sequentially.
  const large = referenceDocument(documentFixture(Array.from({ length: 132 }, (_, i) => "Line " + i + " " + "x".repeat(1900))));
  overrides.document = () => ({ index: large, companion: true });
  overrides.aiPoll = poll;
  await byId.reload.click();
  await choose("review");
  await choose("preview");
  contains("chunks");
  fill("block", "1");
  const before = starts.length;
  await button(a("run_all") + " (3)").click();
  await tick();
  assert.equal(starts.length, before + 3);
  assert.ok(main.textContent.includes(a("answer") + " 3/3"));
  const groups = main.querySelector(".ai-results").children;
  assert.deepEqual(groups.map(group => group.querySelector("summary").textContent.slice(0, -1)),
    [1, 2, 3].map(i => a("answer") + " " + i + "/3"));
  groups[0].open = false;
  await byId.figures.click();
  await byId.codex.click();
  assert.equal(main.querySelector(".ai-results").children[0], groups[0]);
  assert.equal(groups[0].open, false);
  assert.ok(starts.at(-2).input.sources[0].text.startsWith("Line 0 "));
  assert.deepEqual(starts.slice(-3).flatMap(s => s.input.sources.map(v => v.text)).sort(), large.paragraphs.map(p => p.text).sort());
  overrides.document = ({ documentId: id }) => ({ index: docs.find(d => d.documentId === id), companion: false, aiCompanion: false });
  await byId.reload.click();
  assert.equal(input(a("transport")).value, "manual");
  contains("update");
  overrides.document = ({ documentId: id }) => ({ index: docs.find(d => d.documentId === id), companion: true, aiCompanion: true });
  await byId.reload.click();
  assert.equal(input(a("transport")).value, "cli");
}
