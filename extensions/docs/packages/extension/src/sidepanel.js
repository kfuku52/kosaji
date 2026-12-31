import { localize } from "./i18n.js";
import { aiPanel } from "./ai-panel.js";
import { accessCheckMessage } from "./setup-actions.js";
import { figureKinds } from "./figure-references.js";
import { referenceProject, searchFigures, searchPapers, literalMatches, excerpt } from "./reference-index.js";
import { citePrompt, doiUrl, jumpTarget, savedProjects, saveProject, zoteroUrl } from "./panel-model.js";
import { issueCodes, mapReferenceReads, selectedDocuments } from "./lib/core.js";

localize();
const $ = id => document.querySelector("#" + id);
const t = key => chrome.i18n.getMessage("panel_" + key);
const main = document.querySelector("main");
const header = document.querySelector("header");
const status = $("status");
const search = $("search");
const tabs = ["figures", "literature", "checks", "codex"];
const state = { tab: "figures", mode: "smart", project: null, projectName: "", companion: false,
  windowId: undefined, issue: "", search: "", busy: false, view: "list" };

function node(tag, className, ...children) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children.filter(item => item !== undefined && item !== null));
  return el;
}
function button(label, run, style = "") {
  const el = node("button", style, label);
  el.type = "button";
  el.addEventListener("click", run);
  return el;
}
function action(label, href, style = "action") {
  if (!href) return;
  const el = node("a", style, label);
  el.href = href;
  el.rel = "noreferrer noopener";
  if (href.startsWith("https://")) el.target = "_blank";
  return el;
}
function input(label, value = "", limit = 128) {
  const el = node("input");
  el.type = "text";
  el.maxLength = limit;
  el.setAttribute("aria-label", label);
  el.placeholder = label;
  el.value = value;
  return el;
}
function select(label, choices, selected) {
  const el = node("select");
  el.setAttribute("aria-label", label);
  for (const [value, text] of choices) {
    const option = node("option", "", text);
    option.value = value;
    el.append(option);
  }
  el.value = selected;
  return el;
}
const actions = (...children) => node("div", "actions", ...children);
const card = (...children) => node("section", "card", ...children);
const muted = text => node("p", "muted", text);
const pill = (n, warn = false) => node("span", warn ? "pill warn" : "pill", String(n));
const h = text => node("h2", "", text);
const empty = key => node("p", "empty", t(key));
const back = run => actions(button("‹ " + t("back"), run, "link"));
function section(title, count, warn = false) {
  const group = node("details", "", node("summary", "", title, pill(count, warn)));
  group.open = true;
  return group;
}
function entry(label, description, count, run) {
  const body = node("span", "grow", node("strong", "", label),
    description && node("small", "ellipsis", description));
  const el = button(body, run, "entry");
  if (count !== undefined) el.append(pill(count, count === 0));
  if (description) el.title = description;
  return el;
}

function message(value, error = false) {
  status.dataset.error = String(error);
  status.hidden = !value;
  status.replaceChildren(...(value ? [value] : []));
}

function explain(error) {
  const key = error?.code;
  const known = {
    BRIDGE_UPDATE_REQUIRED: "needs_companion", BRIDGE_UNAVAILABLE: "needs_companion",
    STALE_PREVIEW: "stale", DOCS_REVISION_MISMATCH: "stale", DOCUMENT_MISMATCH: "wrong_doc",
    ZOTERO_API_ERROR: "local_error", ZOTERO_UNAVAILABLE: "local_error", ITEM_NOT_FOUND: "local_not_found",
    LIBRARY_MISMATCH: "local_not_found", DUPLICATE_ITEM: "duplicate_item", INVALID_PROJECT: "project_error",
    INVALID_FIELD_RANGE: "unsafe_field", INCONSISTENT_DOCUMENT_ITEM: "unsafe_field",
    CHANGE_TOO_LARGE: "too_large", CUSTOM_CITATION: "unsafe_field", CHANGE_UNVERIFIED: "unconfirmed",
    CURSOR_UNAVAILABLE: "cursor_error", ROLLBACK_INCOMPLETE: "anchor_error", NO_ACTIVE_DOCUMENT: "choose_active",
    PANEL_ERROR: "failed", DOCUMENT_TOO_LARGE: "too_large", REQUEST_EXPIRED: "timeout",
    NO_CHANGE: "no_change", AMBIGUOUS_DOCUMENT_ITEM: "unsafe_field", FIELD_NOT_FOUND: "rescan",
    INVALID_FIELD_CODE: "unsafe_field", ANCHOR_TEXT_OVERLAPS_FIELD: "cursor_error",
    ZOTERO_TIMEOUT: "local_error", INVALID_ITEM_DATA: "local_not_found",
    AI_NO_SOURCES: "ai_empty", AI_TOO_LARGE: "ai_large", AI_PROTECTED: "ai_unsafe", AI_SELECTION: "ai_paste_hint",
    AI_LOCK_CHANGED: "ai_locks", AI_SEARCH_FAILED: "ai_search_failed", AI_UPDATE_REQUIRED: "ai_update",
    INVALID_AI_RESULT: "ai_invalid", INVALID_AI_REQUEST: "ai_empty", AI_CLI_MISSING: "ai_cli_missing",
    AI_CLI_FAILED: "ai_cli_failed", AI_TIMEOUT: "timeout", AI_EXPIRED: "ai_expired", AI_BUSY: "ai_busy",
  };
  if (Object.hasOwn(known, key)) return t(known[key]);
  return key ? chrome.i18n.getMessage(accessCheckMessage(key)) : t("failed");
}

async function call(action, params) {
  const response = await chrome.runtime.sendMessage({ type: "kosaji.referencePanel", action, params });
  if (!response?.ok) throw Object.assign(new Error(), { code: response?.code });
  return response.result;
}

async function task(work, label = "loading") {
  if (state.busy) return;
  state.busy = true;
  header.inert = main.inert = true;
  main.setAttribute("aria-busy", "true");
  message(t(label));
  try {
    const feedback = await work();
    message(feedback);
  } catch (error) {
    message(explain(error), true);
    if (!state.project && !main.childElementCount) welcome();
  } finally {
    main.setAttribute("aria-busy", "false");
    header.inert = main.inert = false;
    state.busy = false;
  }
}

function view(name, ...content) {
  state.view = name;
  $("tools").hidden = !(name === "list" && ["figures", "literature"].includes(state.tab));
  $("modes").hidden = state.tab !== "figures";
  for (const tab of tabs) $(tab).setAttribute("aria-current", state.tab === tab && name !== "project" ? "page" : "false");
  main.replaceChildren(...content);
  main.scrollTop = 0;
  if (!state.busy) message("");
}

function scope() {
  const p = state.project;
  if (!p) return;
  $("scope-name").textContent = state.projectName || p.documents[0].title || t("current");
  $("scope-size").textContent = p.documents.length + " " + t(p.documents.length === 1 ? "doc" : "docs") + " · " + t("manage");
  $("issue-count").textContent = p.issues.length ? String(p.issues.length) : "";
}

async function load(ids, name = "") {
  let completed = 0;
  // Swap the whole project only after every requested document succeeds.
  const replies = await mapReferenceReads(selectedDocuments(ids), async id => {
    const reply = await call("document", { documentId: id });
    if (reply.index.documentId !== id) throw new Error();
    message(t("loading") + " " + (++completed) + "/" + ids.length);
    return reply;
  });
  const project = referenceProject(replies.map(reply => reply.index));
  ai.reset(state.project, project, replies.at(-1).aiCompanion);
  state.project = project;
  state.projectName = name;
  state.companion = replies.at(-1).companion;
  state.search = search.value = "";
  state.issue = "";
  scope();
  list();
}

async function current() {
  const active = await call("current", { windowId: state.windowId });
  await load([active.documentId]);
}

const ids = () => state.project?.documents.map(doc => doc.documentId) ?? [];
const reload = () => state.project ? load(ids(), state.projectName) : current();

async function authorize() {
  const response = await chrome.runtime.sendMessage({ type: "kosaji.authorizeGoogle" });
  if (!response?.ok) throw Object.assign(new Error(), { code: response?.code });
  await current();
}
function addDocuments(draft) {
  return button(t("add"), () => task(async () => {
    const { documentIds } = await call("pick");
    await projects(draft?.(), documentIds);
  }, "picker"));
}
function accessButtons() {
  return actions(addDocuments(), button(t("authorize"), () => task(authorize)));
}
function welcome() {
  view("project", card(node("h1", "", t("welcome")), muted(t("welcome_hint")),
    button(t("current"), () => task(current), "primary"), accessButtons()),
  stored(), button(t("project"), () => task(projects), "link"));
}

function stored(saved = savedProjects(localStorage), onRemove) {
  if (!saved.length) return node("div");
  const group = section(t("saved"), saved.length);
  for (const p of saved) {
    const row = node("div", "entry", button(p.name + " (" + p.ids.length + ")", () => task(() => load(p.ids, p.name)), "link grow"));
    row.append(button(t("remove"), () => {
      saveProject(localStorage, p.name);
      onRemove?.(p.name);
      row.remove();
      if (state.projectName === p.name) { state.projectName = ""; scope(); }
      if (group.childElementCount === 1) group.remove();
      else group.querySelector(".pill").textContent = String(group.childElementCount - 1);
    }, "mini"));
    group.append(row);
  }
  return group;
}

async function projects(draft, added = []) {
  const docs = new Map(), tokens = new Set();
  let next, incomplete = false;
  do {
    const page = await call("documents", next ? { pageToken: next } : {});
    for (const doc of page.documents) docs.set(doc.documentId, doc);
    next = page.nextPageToken;
    if (next && tokens.has(next)) throw new Error();
    tokens.add(next);
    incomplete ||= page.incompleteSearch;
  } while (next && tokens.size < 50);
  let activeId;
  if (docs.size) {
    try {
      activeId = (await call("current", { windowId: state.windowId })).documentId;
    } catch (error) {
      if (error.code !== "NO_ACTIVE_DOCUMENT") throw error;
    }
  }
  const selected = [...new Set([...(draft?.ids ?? ids()), ...added])];
  const duplicateTitles = new Set(), titles = new Set(), candidates = [];
  for (const doc of docs.values()) {
    const { title } = doc;
    if (titles.has(title)) duplicateTitles.add(title);
    titles.add(title);
    candidates.push({ doc, term: title.toLowerCase() });
  }
  if (!selected.length && docs.has(activeId)) selected.push(activeId);
  const name = input(t("project_name"), draft?.name ?? state.projectName, 80);
  const choices = node("div", "stack");
  const used = node("div", "stack");
  const searchDocs = input(t("filter_docs"));
  const apply = save => task(async () => {
    const value = name.value.trim();
    if (save && !value) throw Object.assign(new Error(), { code: "INVALID_PROJECT" });
    await load(selected);
    if (save) {
      saveProject(localStorage, value, selected);
      state.projectName = value;
      scope();
    }
  });
  const save = button(t("save"), () => apply(true));
  const scan = button(t("scan"), () => apply(false), "primary");
  const saved = savedProjects(localStorage);
  const names = new Set(saved.map(p => p.name));
  const boxes = new Map();
  function updateSave() {
    const value = name.value.trim();
    save.disabled = scan.disabled || !value;
    save.textContent = t(names.has(value) ? "update_project" : "save");
  }
  function updateBox(box, id) {
    box.checked = selected.includes(id);
    box.disabled = !box.checked && selected.length >= 32;
  }
  function sync() {
    used.replaceChildren();
    scan.disabled = !selected.length || selected.length > 32;
    updateSave();
    boxes.forEach(updateBox);
    for (const [i, id] of selected.entries()) {
      const up = button("↑", () => {
        [selected[i - 1], selected[i]] = [id, selected[i - 1]];
        sync();
      }, "mini");
      up.disabled = i === 0;
      up.title = t("earlier");
      const title = docs.get(id)?.title;
      const label = title && !duplicateTitles.has(title) ? title : (title || t("unlisted")) + " · …" + id.slice(-8);
      const remove = button("×", () => { selected.splice(i, 1); sync(); }, "mini");
      remove.setAttribute("aria-label", t("unselect") + " " + label);
      up.setAttribute("aria-label", t("earlier") + " " + label);
      used.append(node("div", "row", pill(i + 1), node("span", "grow", label), up, remove));
    }
    if (selected.length > 32) used.append(muted(t("too_many")));
  }
  function showChoices() {
    const filter = searchDocs.value.toLowerCase();
    const matches = filter ? candidates.filter(c => c.term.includes(filter)) : candidates;
    choices.replaceChildren();
    boxes.clear();
    renderPage(choices, matches, ({ doc }) => {
      const id = doc.documentId;
      const box = node("input");
      box.type = "checkbox";
      boxes.set(id, box);
      updateBox(box, id);
      box.addEventListener("change", () => {
        if (box.checked) selected.push(id);
        else selected.splice(selected.indexOf(id), 1);
        sync();
      });
      const duplicate = duplicateTitles.has(doc.title);
      return node("label", "", box, node("span", "grow", doc.title +
        (duplicate ? " · …" + id.slice(-8) : "")), id === activeId ? pill(t("active")) : undefined);
    });
    if (!choices.childElementCount) choices.append(empty("no_docs"));
  }
  searchDocs.addEventListener("input", showChoices);
  name.addEventListener("input", updateSave);
  sync();
  showChoices();
  view("project", ...(state.project ? [back(list)] : []), node("h1", "", t("project")),
    actions(button(t("current"), () => task(current)), addDocuments(() => ({ name: name.value, ids: selected }))),
    stored(saved, key => { names.delete(key); updateSave(); }),
    card(h(t("order")), muted(t("order_hint")), used, name, actions(scan, save), muted(t("save_hint"))),
    card(h(t("authorized")), searchDocs, choices, incomplete || next ? muted(t("incomplete")) : undefined));
}

function renderPage(container, entries, draw, size = 40) {
  let offset = 0;
  function more() {
    const end = Math.min(offset + size, entries.length);
    for (; offset < end; offset++) container.append(draw(entries[offset], offset));
    if (offset < entries.length) {
      const next = button(t("more") + " (" + (entries.length - offset) + ")", () => { next.remove(); more(); }, "link");
      container.append(next);
    }
  }
  more();
}

function where(loc) {
  const doc = state.project.documents[loc.d];
  const para = doc.paragraphs[loc.p];
  return [state.project.documents.length > 1 && doc.title, para.tabTitle, para.section,
    t("paragraph") + " " + (loc.p + 1)].filter(Boolean).join(" · ");
}

async function jump(loc) {
  const target = jumpTarget(state.project, loc, state.windowId);
  const reply = await call("jump", target);
  if (!reply.found) {
    return node("div", "", t("find_hint"), actions(button(t("copy_excerpt"),
      () => task(async () => { await navigator.clipboard.writeText(target.needle); return t("copied"); }), "mini")));
  }
}

function occurrence(loc, run, label) {
  const { before, match, after } = excerpt(state.project, loc);
  const el = button(node("small", "", label || where(loc)), run ?? (() => task(() => jump(loc), "locating")), "occurrence");
  el.append(node("span", "", before, node("mark", "", match), after));
  el.title = t("go");
  return el;
}

function occurrences(locations, selected = 0, onMove) {
  if (!locations.length) return muted(t("no_mentions"));
  let position = selected, pageStart, rows, active;
  const value = node("span"), list = node("div", "stack");
  const step = amount => move((position + amount + locations.length) % locations.length);
  function move(i) {
    position = i;
    show();
    onMove?.(i);
    active.scrollIntoView({ block: "nearest" });
    return task(() => jump(locations[i]), "locating");
  }
  function show() {
    value.textContent = (position + 1) + " / " + locations.length;
    const page = Math.floor(position / 20) * 20;
    if (pageStart !== page) {
      pageStart = page;
      rows = locations.slice(page, page + 20).map((loc, i) => occurrence(loc, () => move(page + i)));
      list.replaceChildren(...rows);
    }
    active?.setAttribute("aria-current", "false");
    active = rows[position - page];
    active.setAttribute("aria-current", "true");
  }
  show();
  return node("div", "stack", node("div", "pager", button("↑ " + t("prev"), () => step(-1)), value,
    button(t("next") + " ↓", () => step(1))), list);
}

function figures() {
  if (state.mode === "literal") {
    if (!state.search.trim()) return main.append(empty("literal_hint"));
    const matches = literalMatches(state.project, state.search, 501);
    if (!matches.length) return main.append(empty("none"));
    if (matches.length > 500) main.append(muted(t("first_500")));
    let selected = 0;
    main.append(button(t("ai_rewrite"), () => ai.open("rewrite", { loc: matches[selected] }), "link"));
    return main.append(occurrences(matches.slice(0, 500), 0, i => { selected = i; }));
  }
  const groups = searchFigures(state.project, state.search);
  if (!groups.length) return main.append(empty("none"));
  for (const type of figureKinds) {
    const rows = groups.filter(g => g.kind === type);
    if (!rows.length) continue;
    const group = section(t(type), rows.length);
    renderPage(group, rows, g => {
      const c = g.captions[0];
      const caption = c && state.project.documents[c.d].paragraphs[c.p].text.slice(c.to).replace(/^[\s.:–—|-]+/, "");
      return entry(g.label, c ? caption : t("missingCaption"), g.mentions.length, () => showFigure(g));
    });
    main.append(group);
  }
}

function showFigure(g) {
  view("detail", back(list), node("h1", "", g.label),
    button(t("ai_figures"), () => ai.open("figures", { figure: g.label }), "link"));
  for (const loc of g.captions) main.append(occurrence(loc, undefined, t("caption") + " · " + where(loc)));
  if (!g.captions.length) main.append(muted(t("missingCaption")));
  main.append(h(t("mentions")), occurrences(g.mentions));
}

function literature() {
  const rows = searchPapers(state.project, state.search);
  const group = section(t("cited"), rows.length);
  renderPage(group, rows, item => entry(item.label, item.title, item.mentions.length, () => showPaper(item)));
  main.append(group);
  if (!rows.length) main.append(empty("none"));
  if (state.search.trim().length >= 2) {
    const local = node("div", "stack");
    main.append(button(t("search_local"), () => task(async () => {
      const result = await call("library", { query: state.search });
      const found = section(t("library"), result.items.length);
      for (const item of result.items) {
        const existing = state.project.papers.get(item.uri);
        found.append(entry(item.title, [item.author, item.date].filter(Boolean).join(" · "), existing?.mentions.length,
          () => showPaper(existing ?? { ...item, label: [item.author, item.date].join(" "), mentions: [] })));
      }
      if (!result.items.length) found.append(empty("none"));
      local.replaceChildren(found);
    })), local);
  }
  if (!state.companion) main.append(muted(t("needs_companion")));
  main.append(button(t("refresh_zotero"), showRefresh, "link"));
}

function paperLinks(item) {
  return actions(action("Zotero ↗", zoteroUrl(item.uri)), action("DOI ↗", doiUrl(item.doi)));
}

async function reading(item, output) {
  const local = await call("reading", { itemUri: item.uri });
  if (local.itemUri !== item.uri) throw new Error();
  output.replaceChildren();
  if (local.pdfs.length) {
    const links = actions();
    for (const [i, file] of local.pdfs.entries()) {
      const link = action("PDF " + (local.pdfs.length > 1 ? i + 1 + " " : "") + "↗", zoteroUrl(item.uri, file.key));
      link.title = file.title;
      links.append(link);
    }
    output.append(links);
  }
  if (local.abstract) output.append(h(t("abstract")), node("p", "reading", local.abstract));
  if (local.notes.length) {
    const notes = section(t("notes"), local.notes.length);
    for (const note of local.notes) notes.append(node("p", "entry reading", note));
    output.append(notes);
  }
  if (local.highlights.length) {
    const highlights = section(t("highlights"), local.highlights.length);
    for (const hl of local.highlights) {
      highlights.append(node("div", "entry", node("div", "grow", node("p", "", hl.text), muted(hl.comment)),
        action((hl.page ? "p. " + hl.page : "PDF") + " ↗", zoteroUrl(item.uri, hl.key, hl.annotation))));
    }
    output.append(highlights);
  }
  if (local.truncated) output.append(muted(t("truncated")));
  if (!output.childElementCount) output.append(muted(t("no_data")));
}

function showPaper(item, position = 0) {
  const info = card(h(item.label), node("p", "", item.title), muted(item.journal || item.doi || ""),
    paperLinks(item));
  const local = node("div", "stack");
  if (item.abstract) {
    const block = section(t("abstract"), t("document"));
    block.open = false;
    block.append(node("p", "entry reading", item.abstract));
    local.append(block);
  }
  info.append(button(t("reading"), () => task(() => reading(item, local))), local);
  const edits = node("div", "stack");
  function choose(i) {
    const loc = item.mentions[i];
    const cite = button(t("cite"), () => task(() => openEditor("cite", item, i)), "primary");
    const controls = actions(cite);
    edits.replaceChildren(controls);
    if (!loc) return;
    if (loc.editable) {
      controls.append(button(t("edit"), () => task(() => openEditor("edit", item, i))),
        button(t("all"), () => task(() => openEditor("all", item, i))));
    } else edits.append(muted(t("unsafe_field")));
    const paragraph = state.project.documents[loc.d].paragraphs[loc.p];
    controls.append(button(t("ai_verify"), () => ai.open("verify", { loc: { ...loc, from: 0, to: paragraph.text.length } })));
    edits.append(button(t("verify_paragraph"), () => {
      const prompt = promptBox();
      prompt.value = citePrompt(state.project, "support", "", instruction("support"), loc);
      view("detail", back(() => showPaper(item, i)), card(h(t("verify_paragraph")), occurrence(loc),
        muted(t("ask_hint")), prompt, copyPrompt(prompt), muted(t("privacy"))));
    }, "link"));
    if (loc.uris.length > 1) {
      const cluster = section(t("cluster"), loc.uris.length);
      for (const uri of loc.uris) {
        const other = state.project.papers.get(uri);
        const row = entry(other.label, other.title, undefined, () =>
          showPaper(other, other.mentions.findIndex(m => loc.d === m.d && loc.fieldId === m.fieldId)));
        row.setAttribute("aria-current", String(uri === item.uri));
        cluster.append(row);
      }
      edits.append(cluster);
    }
  }
  choose(position);
  view("detail", back(list), info, edits, h(t("mentions")), occurrences(item.mentions, position, choose));
}

function list() {
  if (!state.project) return welcome();
  view("list");
  search.value = state.search;
  search.placeholder = t(state.tab === "literature" ? "find_paper" : state.mode === "smart" ? "find_figure" : "find_text");
  search.setAttribute("aria-label", search.placeholder);
  for (const mode of ["smart", "literal"]) $(mode).setAttribute("aria-pressed", String(state.mode === mode));
  if (state.tab === "figures") figures();
  if (state.tab === "literature") literature();
  if (state.tab === "checks") checks();
  if (state.tab === "codex") ai.render();
}

function checks() {
  const { issues, figures, papers } = state.project;
  const codes = issueCodes.filter(code => issues.some(i => i.code === code));
  const filters = select(t("checks"), [["", t("all_checks")], ...codes.map(code => [code, t(code)])], state.issue);
  filters.addEventListener("change", () => { state.issue = filters.value; list(); });
  main.append(card(h(t("review")), muted(t("review_hint")), filters, button(t("scan_again"), () => task(reload))));
  if (!issues.length) return main.append(empty("clean"));
  for (const code of codes) {
    if (state.issue && code !== state.issue) continue;
    const rows = issues.filter(i => i.code === code);
    const group = section(t(code), rows.length, true);
    renderPage(group, rows, issue => {
      const paper = papers.get(issue.uri), other = papers.get(issue.other), figure = figures.get(issue.id);
      const el = node("div", "entry");
      const body = node("div", "grow stack");
      if (figure) body.append(actions(button(figure.label, () => showFigure(figure), "link")));
      if (paper) {
        const labels = actions(button(paper.label, () => showPaper(paper), "link"));
        if (other) labels.append(button(other.label, () => showPaper(other), "link"));
        body.append(labels);
        if (issue.missing) body.append(muted(issue.missing.map(key => t("meta_" + key)).join(", ")));
      }
      if (issue.p !== undefined) body.append(occurrence(issue));
      else body.append(muted(state.project.documents[issue.d].title + " · " + issue.fieldId));
      el.append(body);
      return el;
    }, 12);
    main.append(group);
  }
}

const instruction = kind => t("prompt_" + kind) + " " + t("prompt_rules");
function promptBox() {
  const prompt = node("textarea");
  prompt.readOnly = true;
  prompt.rows = 10;
  prompt.setAttribute("aria-label", t("prompt"));
  return prompt;
}
function copyPrompt(prompt) {
  return button(t("copy_prompt"), () => task(async () => {
    await navigator.clipboard.writeText(prompt.value);
    return t("copied");
  }), "primary");
}
function legacyPrompts() {
  const kinds = ["unused", "mentions", "order", "abstracts", "support"];
  const mode = select(t("question"), kinds.map(k => [k, t("ask_" + k)]), "unused");
  const param = input(t("section"));
  const prompt = promptBox();
  const update = () => {
    const kind = mode.value;
    param.hidden = kind === "unused" || kind === "order";
    param.placeholder = t(kind === "mentions" ? "find_figure" : "section");
    param.setAttribute("aria-label", param.placeholder);
    prompt.value = citePrompt(state.project, kind, param.value, instruction(kind));
  };
  mode.addEventListener("change", () => {
    param.value = mode.value === "mentions" ? "Fig. 1" : mode.value === "abstracts" ? "Introduction" : "";
    update();
  });
  param.addEventListener("input", update);
  update();
  return card(h(t("ask")), muted(t("ask_hint")), mode, param, prompt, copyPrompt(prompt), muted(t("privacy")));
}

function optionForm(options) {
  const fields = ["locator", "label", "prefix", "suffix"];
  const controls = fields.map((name, i) => input(t(name), options[name] ?? "", [128, 64, 256, 256][i]));
  const suppress = node("input");
  suppress.type = "checkbox";
  suppress.checked = options.suppressAuthor === true;
  return {
    el: node("div", "stack", ...controls.map((control, i) => node("label", "", t(fields[i]), control)),
      node("label", "", suppress, t("suppress"))),
    read: () => ({ ...Object.fromEntries(controls.map((el, i) => [fields[i], el.value])), suppressAuthor: suppress.checked }),
  };
}

async function openEditor(mode, item, position) {
  const active = await call("current", { windowId: state.windowId });
  const loc = item.mentions[position];
  const doc = mode === "cite" ? state.project.documents.find(d => d.documentId === active.documentId)
    : state.project.documents[loc.d];
  if (!doc || doc.documentId !== active.documentId) throw Object.assign(new Error(), { code: "DOCUMENT_MISMATCH" });
  const options = mode === "edit" ? optionForm(loc.options[loc.uris.indexOf(item.uri)]) : undefined;
  const source = mode === "cite" ? "" : item.uri;
  const choices = doc.items.filter(row => mode !== "all" || row.uri !== source)
    .map(row => [row.uri, row.label + " · " + row.title]);
  if (mode === "all") choices.unshift(["", t("choose_work")]);
  const destination = select(t("destination"), choices, mode === "edit" ? item.uri : "");
  const query = input(t("find_paper"), "", 160);
  const local = node("div", "stack");
  const searchLibrary = () => task(async () => {
    const result = await call("library", { query: query.value });
    const candidates = result.items.filter(candidate => mode !== "all" || candidate.uri !== source);
    const results = section(t("library"), candidates.length);
    for (const candidate of candidates) {
      results.append(entry(candidate.title, [candidate.author, candidate.date].join(" "), undefined, () => {
        if (!choices.some(([uri]) => uri === candidate.uri)) {
          const row = node("option", "", candidate.title);
          row.value = candidate.uri;
          choices.push([candidate.uri, candidate.title]);
          destination.append(row);
        }
        destination.value = candidate.uri;
        updatePreview();
        local.replaceChildren();
      }));
    }
    local.replaceChildren(candidates.length ? results : empty("none"));
  });
  const cancel = () => showPaper(item, position);
  const editForm = card(h(t(mode)), muted(doc.title), node("strong", "", item.title || item.label));
  if (mode === "cite") editForm.append(muted(t("cite_hint")));
  else {
    const hint = mode === "all" ? t("all_hint") : t("edit_hint");
    editForm.append(muted(hint), node("label", "", t("destination"), destination),
      query, button(t("search_local"), searchLibrary), local);
    if (options) editForm.append(options.el);
  }
  const editView = () => view("editor", back(cancel), editForm);
  const preview = () => task(async () => {
    const params = { mode, documentId: doc.documentId, revisionId: doc.revisionId,
      itemUri: mode === "cite" ? item.uri : destination.value };
    if (mode !== "cite") params.fromUri = source;
    if (mode === "edit") Object.assign(params, { fieldId: loc.fieldId, options: options.read() });
    const plan = await call("prepare", params);
    const summary = card(h(t("preview")), muted(doc.title), node("p", "", t(mode) + " · " + plan.count),
      ...(source ? [muted(item.title || item.label), muted(source)] : []),
      node("strong", "", "→ " + plan.title), muted(plan.itemUri));
    if (plan.options) {
      for (const [key, value] of Object.entries(plan.options)) {
        summary.append(muted(t(key === "suppressAuthor" ? "suppress" : key) + " · " +
          (typeof value === "boolean" ? t(value ? "yes" : "no") : value || "—")));
      }
    }
    for (const e of plan.examples) summary.append(node("p", "note", e.before, node("mark", "", e.match), e.after));
    if (plan.examples.length && plan.count > plan.examples.length) summary.append(muted(t("examples")));
    summary.append(muted(t("refresh_hint")));
    const submit = button(t("confirm"), () => task(async () => {
      // Consume confirmation once even when Chrome loses the reply.
      submit.disabled = true;
      let result;
      try { result = await call("confirm", { documentId: doc.documentId, ticket: plan.ticket }); }
      catch (error) {
        list();
        if (["STALE_PREVIEW", "DOCUMENT_MISMATCH", "CURSOR_UNAVAILABLE", "ROLLBACK_INCOMPLETE",
          "BRIDGE_UPDATE_REQUIRED", "DOCS_REVISION_MISMATCH"].includes(error.code)) throw error;
        throw Object.assign(new Error(), { code: "CHANGE_UNVERIFIED" });
      }
      list();
      try { await reload(); } catch { return t("rescan"); }
      return result.refreshed ? t("changed") : t("needs_refresh");
    }, "changing"), "primary");
    if (!active.companion) {
      submit.disabled = true;
      summary.append(muted(t("needs_companion")));
    }
    summary.append(actions(submit, button(t("cancel"), cancel)));
    view("preview", back(editView), summary);
  });
  const previewButton = button(t("preview"), preview, "primary");
  function updatePreview() { previewButton.disabled = mode === "all" && !destination.value; }
  updatePreview();
  destination.addEventListener("change", updatePreview);
  editForm.append(actions(previewButton, button(t("cancel"), cancel)));
  editView();
}

function showRefresh() {
  view("preview", back(list), card(h(t("refresh_zotero")), muted(t("refresh_hint")),
    ...state.project.documents.map(doc => button(doc.title, () => task(async () => {
      const result = await call("refresh", { documentId: doc.documentId });
      await reload();
      return result.refreshed ? t("changed") : t("needs_refresh");
    }, "changing")))));
}

async function selectedCitation() {
  const found = await call("selection", { windowId: state.windowId });
  if (!found.fieldId) return;
  if (!ids().includes(found.documentId)) return t("wrong_doc");
  const d = ids().indexOf(found.documentId);
  for (const paper of state.project.papers.values()) {
    const i = paper.mentions.findIndex(m => m.d === d && m.fieldId === found.fieldId);
    if (i === -1) continue;
    state.tab = "literature";
    state.search = search.value = "";
    showPaper(paper, i);
    return;
  }
  return t("rescan");
}

const ai = aiPanel({ node, button, t, input, select, h, actions, card, muted, call, task, view, state,
  where, section, renderPage, legacyPrompts, report: message, indicator: $("ai-indicator"), explain,
  action, pill, occurrence, showPaper, openEditor, paperLinks, reload, back });
$("scope").addEventListener("click", () => task(projects));
$("reload").addEventListener("click", () => task(reload));
$("reload").setAttribute("aria-label", t("reload"));
for (const tab of tabs) $(tab).addEventListener("click", () => {
  state.tab = tab;
  state.search = search.value = "";
  list();
});
for (const mode of ["smart", "literal"]) $(mode).addEventListener("click", () => {
  state.mode = mode;
  list();
});
search.addEventListener("input", () => {
  state.search = search.value;
  list();
});
search.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing) main.querySelector("button.entry,button.occurrence")?.click();
});
chrome.runtime.onMessage.addListener(message => {
  if (message?.type === "kosaji.aiChanged") ai.notify(message.notice);
  if (message?.type === "kosaji.referenceSelected" && message.windowId === state.windowId &&
      ["list", "detail", "ai"].includes(state.view)) void task(selectedCitation);
});
await task(async () => {
  state.windowId = (await chrome.windows.getCurrent()).id;
  await current();
  return selectedCitation();
});
