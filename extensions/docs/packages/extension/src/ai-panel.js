import { aiModes, aiPrompt, aiBytes, parseAIResult } from "./lib/core.js";
import { literalMatches, locationText } from "./reference-index.js";
import { changesSince, checkedReview, mcpRequest, prepareAI } from "./ai-model.js";
import { aiResults } from "./ai-results.js";

const clients = { codex: "Codex", claude: "Claude Code", copilot: "GitHub Copilot" };

export function aiPanel(ui) {
  const { node, button, t, input, select, h, actions, card, muted, call, task, view, state, where, section,
    renderPage, legacyPrompts, report, indicator, explain } = ui;
  const a = key => t("ai_" + key);
  const language = chrome.i18n.getUILanguage().startsWith("ja") ? "ja" : "en";
  const copy = (value, label = a("copy")) => button(label, () => task(async () => {
    await navigator.clipboard.writeText(value);
    return t("copied");
  }), "mini");
  const results = aiResults({ ...ui, a, copy });
  const lang = [["en", "English"], ["ja", "日本語"]];
  const transports = ["cli", "mcp", "manual"].map(key => [key, a(key)]);
  let client = "codex", transport = "cli", form, changed, prepared, job, timer;
  let detected, errorMessage, available;
  const show = () => { if (state.tab === "codex" && state.view === "ai") render(); };
  const active = () => prepared.inputs[prepared.page];
  const change = (el, fn) => {
    el.addEventListener("change", () => fn(el.value));
    return el;
  };
  function area(label, value, rows = 3, max = 8000) {
    const el = node("textarea");
    el.value = value;
    el.rows = rows;
    el.maxLength = max;
    el.placeholder = label;
    el.setAttribute("aria-label", label);
    return el;
  }
  function typed(el, name) {
    el.addEventListener("input", () => { form[name] = el.value; });
    return el;
  }
  function choice(label, key, options) {
    return change(select(label, options, String(form[key])), value => {
      form[key] = key === "docIndex" ? Number(value) : value;
      if (key === "docIndex") form.section = "";
      render();
    });
  }
  function toggle(key) {
    const el = node("input");
    el.type = "checkbox";
    el.checked = form[key];
    change(el, () => { form[key] = el.checked; });
    return node("label", "", el, a(key));
  }
  function cancel() {
    clearTimeout(timer);
    const old = job;
    job = undefined;
    indicator.textContent = "";
    if (old?.id) void call("aiCancel", { id: old.id }).catch(() => {});
  }
  globalThis.addEventListener?.("pagehide", cancel);
  function reset(previous, next, companion) {
    cancel();
    if (companion === false && available !== false) transport = "manual";
    if (companion && available === false) transport = "cli";
    available = companion;
    detected = undefined;
    changed = changesSince(previous, next);
    prepared = form = errorMessage = undefined;
  }
  function fresh(mode, options = {}) {
    const loc = options.loc;
    form = {
      mode, language: ["rewrite", "response"].includes(mode) ? "en" : language,
      scope: mode === "rewrite" || loc ? "selection" : "project", docIndex: loc?.d ?? 0, section: "",
      instruction: "", style: "grammar", loc, selection: loc ? locationText(state.project, loc) : "",
      figure: options.figure ?? "", comments: "", catalog: "zotero", query: "", candidates: [],
      abstract: ["verify", "matrix"].includes(mode), pdf: false, annotations: false,
    };
    prepared = errorMessage = undefined;
  }
  function open(mode, options) {
    state.tab = "codex";
    if (job) { render(); report(a("in_progress")); return; }
    fresh(mode, options);
    render();
  }

  function modeGrid() {
    const grid = node("div", "ai-grid");
    for (const mode of aiModes) {
      const el = button(a(mode), () => open(mode), "ai-mode");
      el.dataset.mode = mode;
      el.setAttribute("aria-pressed", String(mode === form.mode));
      grid.append(el);
    }
    return grid;
  }
  function provider() {
    const inspect = button(a("detect"), () => task(async () => {
      detected = (await call("aiProviders", {})).clients;
      available = true;
      render();
    }), "link mini");
    const display = node("div", "stack", node("div", "ai-pair",
      change(select(a("client"), Object.entries(clients), client), value => { client = value; render(); }),
      change(select(a("transport"), transports, transport), value => { transport = value; render(); })));
    display.append(muted(a(transport + "_hint")));
    if (available === false) display.append(node("small", "warning", a("update")));
    if (transport === "cli") display.append(actions(inspect, detected && muted(detected.length ?
      detected.map(c => clients[c]).join(", ") : a("not_detected"))));
    return display;
  }

  function selection() {
    const field = area(a("paste"), form.selection, 3, 12000);
    const matches = node("div", "stack");
    function locate(documentId) {
      form.selection = field.value;
      form.loc = undefined;
      const found = literalMatches(state.project, field.value, 101)
        .filter(loc => !documentId || state.project.documents[loc.d].documentId === documentId);
      matches.replaceChildren();
      if (!found.length || found.length > 100) {
        if (field.value) matches.append(muted(a("refine")));
        return;
      }
      const choose = value => { form.loc = value ? found[Number(value) - 1] : undefined; };
      const selected = found.length === 1 ? "1" : "";
      choose(selected);
      const choices = found.map((loc, index) => [String(index + 1), where(loc) + " · " + (loc.from + 1)]);
      if (!selected) choices.unshift(["", a("which")]);
      matches.append(change(select(a("which"), choices, selected), choose));
    }
    field.addEventListener("input", () => locate());
    if (form.loc) matches.append(muted(where(form.loc)));
    else if (field.value) locate();
    const read = button(a("selection_read"), () => task(async () => {
      const result = await call("aiSelection", { windowId: state.windowId,
        documentIds: state.project.documents.map(doc => doc.documentId) });
      field.value = result.text;
      locate(result.documentId);
    }), "link mini");
    return node("div", "stack", field, matches, actions(read, muted(a("paste_hint"))));
  }
  function boundaries() {
    const { documents } = state.project;
    const scopes = ["project", "document", "section", "selection"];
    if (changed) scopes.push("changes");
    const container = node("div", "stack");
    if (form.mode === "rewrite") container.append(h(a("selection")));
    else container.append(choice(a("scope"), "scope", scopes.map(k => [k, a(k) + (k === "changes" ? " (" + changed.size + ")" : "")])));
    if (form.scope === "selection") container.append(selection());
    if (form.scope === "document" || form.scope === "section") {
      container.append(choice(t("document"), "docIndex", documents.map((doc, d) => [String(d), doc.title || "¶ " + (d + 1)])));
      if (form.scope === "section") {
        const names = [...new Set(documents[form.docIndex].paragraphs.map(row => row.section))];
        if (!names.includes(form.section)) form.section = names[0];
        container.append(choice(t("section"), "section", names.map(name => [name, name || a("untitled")])));
      }
    }
    if (form.scope === "changes") container.append(muted(a("changes_hint")));
    return container;
  }

  function catalogs() {
    const provider = choice(a("catalog"), "catalog", [["zotero", "Zotero"], ["pubmed", "PubMed"],
      ["crossref", "Crossref"], ["openalex", "OpenAlex"]]);
    const query = typed(input(a("keywords"), form.query, 160), "query");
    const find = button(a("find"), () => task(async () => {
      const result = await call("aiSearch", { query: form.query, provider: form.catalog });
      form.matches = result.items;
      render();
      return !form.matches.length ? t("none") : undefined;
    }));
    const container = node("div", "stack", h(a("candidates")), node("div", "ai-pair", provider, find), query,
      muted(a(form.catalog === "zotero" ? "local_hint" : "external_hint")));
    const chosen = () => a("added") + " (" + form.candidates.length + ")";
    const summary = node("strong", "", chosen());
    if (form.matches?.length || form.candidates.length) {
      const items = [...new Set([...form.candidates, ...(form.matches ?? [])])];
      const list = section(a("candidates"), items.length);
      renderPage(list, items, item => {
        const box = node("input");
        box.type = "checkbox";
        box.checked = form.candidates.includes(item);
        change(box, () => {
          if (box.checked) form.candidates.push(item);
          else form.candidates = form.candidates.filter(other => other !== item);
          summary.textContent = chosen();
        });
        return node("label", "entry", box, node("span", "", item.title,
          node("small", "", [item.author, item.date, item.provider || "Zotero"].filter(Boolean).join(" · "))));
      }, 8);
      container.append(summary, list);
    }
    return container;
  }

  function compose() {
    const { mode } = form;
    const body = card(h(a(mode)), muted(a(mode + "_hint")));
    if (form.history) {
      const remove = button(t("remove"), () => { delete form.history; render(); }, "mini");
      body.append(actions(muted(a("history")), remove));
    }
    if (mode === "figures") body.append(typed(input(t("find_figure"), form.figure, 160), "figure"));
    if (mode === "response") body.append(typed(area(a("comments"), form.comments, 5, 30000), "comments"));
    if (mode === "rewrite") body.append(choice(a("style"), "style",
      ["grammar", "concise", "academic", "hedge", "logic", "journal"].map(k => [k, a(k)])));
    const question = typed(area(a(mode === "chat" ? "question" : "optional"), form.instruction), "instruction");
    body.append(question, boundaries());
    if (mode === "recommend") body.append(catalogs());
    if (["verify", "matrix", "chat", "review", "recommend"].includes(mode)) {
      const details = node("details", "ai-evidence", node("summary", "", a("evidence")),
        node("div", "stack ai-summary", toggle("abstract"), toggle("pdf"), toggle("annotations"), muted(a("evidence_hint"))));
      details.open = ["verify", "matrix"].includes(mode);
      body.append(details);
    }
    body.append(node("label", "", a("language"), choice(a("language"), "language", lang)),
      provider(), button(a("preview"), () => task(preview), "primary"), muted(a("preview_hint")));
    return [modeGrid(), body, node("details", "ai-legacy", node("summary", "", a("legacy")), legacyPrompts())];
  }

  async function preview() {
    let instruction = form.instruction.trim();
    if (form.mode === "rewrite") instruction = "Edit in English. " + a(form.style) + " " + instruction;
    if (form.mode !== "chat" && !instruction) instruction = a(form.mode + "_hint");
    const packet = await prepareAI(state.project, form, changed, call, instruction);
    prepared = { ...packet, page: 0, replies: [] };
    errorMessage = undefined;
    render();
  }

  function finish(result) {
    prepared.replies[prepared.page] = checkedReview(active(), result);
    const all = job?.all;
    cancel();
    errorMessage = undefined;
    if (all) {
      const next = prepared.inputs.findIndex((_, i) => !prepared.replies[i]);
      if (next !== -1) {
        prepared.page = next;
        void start(true);
        return;
      }
    }
    if (state.tab !== "codex" || state.view !== "ai") indicator.textContent = "✓";
    show();
  }
  function failed(error) {
    cancel();
    errorMessage = explain(error);
    show();
  }
  function notify(notice) {
    if (!notice || job?.notice !== notice) return;
    if (job.polling) job.again = true;
    else void poll(job);
  }
  async function poll(current) {
    if (job !== current || current.polling) return;
    current.polling = true;
    clearTimeout(timer);
    try {
      const response = await call("aiPoll", { id: current.id });
      if (job !== current) return;
      if (response.state === "ready") return finish(response.result);
      if (response.state === "failed") return failed({ code: response.error });
      const left = current.expires - Date.now();
      if (left <= 0) return failed({ code: "AI_EXPIRED" });
      // Keep the old cadence for companions without notices. A single
      // follow-up covers a completion racing with an in-flight poll.
      timer = setTimeout(() => void poll(current), Math.min(left, current.notice ? 15000 : 1800));
    } catch (error) {
      if (job === current) failed(error);
    } finally {
      current.polling = false;
      if (current.again && job === current) {
        current.again = false;
        void poll(current);
      }
    }
  }
  async function start(all) {
    if (job) return;
    const current = { all };
    job = current;
    errorMessage = undefined;
    indicator.textContent = "…";
    show();
    try {
      const result = await call("aiStart", { input: active(), client, transport });
      if (job !== current) {
        await call("aiCancel", { id: result.id });
        return;
      }
      Object.assign(current, result);
      if (current.ticket) show();
      else if (current.pollButton) current.pollButton.disabled = false;
      await poll(current);
    } catch (error) {
      if (job === current) failed(error);
    }
  }

  function promptPreview(input) {
    const details = node("details", "ai-prompt", node("summary", "", a("raw")));
    details.addEventListener("toggle", () => {
      const prompt = area(t("prompt"), aiPrompt(input), 9, 160000);
      prompt.readOnly = true;
      details.append(prompt);
    }, { once: true });
    return details;
  }
  function manual(input) {
    const reply = area(a("paste_json"), "", 5, 150000);
    const load = button(a("import"), () => task(async () => {
      finish(parseAIResult(input, reply.value));
    }), "primary");
    return node("div", "stack", copy(aiPrompt(input), a("copy_request")), reply, load);
  }
  function waiting() {
    const current = job;
    const container = node("div", "stack", h(a(current.ticket ? "waiting" : "running")));
    if (current.ticket) {
      const command = mcpRequest(current.ticket, client);
      const prompt = area(a("ticket"), command, 5, 1200);
      prompt.readOnly = true;
      container.append(muted(a("mcp_help")), prompt, copy(command, a("copy_ticket")));
    }
    const stop = button(t("cancel"), () => { cancel(); render(); });
    current.pollButton = button(a("poll"), () => poll(current));
    current.pollButton.disabled = !current.id;
    container.append(actions(current.pollButton, stop), muted(a("cancel_hint")));
    return container;
  }
  function sendControls(input) {
    if (job) return waiting();
    if (prepared.replies[prepared.page]) return muted(a("completed"));
    const body = node("div", "stack", provider());
    if (errorMessage) body.append(node("p", "warning", errorMessage));
    if (transport === "manual") body.append(manual(input));
    else {
      body.append(button(a(transport === "cli" ? "send" : "issue") + " · " + clients[client], () => start(false), "primary"));
      const n = prepared.inputs.length - prepared.replies.filter(Boolean).length;
      if (n > 1 && transport === "cli") body.append(button(a("run_all") + " (" + n + ")", () => start(true)));
    }
    return body;
  }
  function packet() {
    const input = active();
    const { inputs, summary, page } = prepared;
    const body = card(h(a("outgoing")), muted(a("consent")));
    if (inputs.length > 1) {
      const pager = change(select(a("block"), inputs.map((entry, i) => [String(i),
        (prepared.replies[i] ? "✓ " : "") + a("block") + " " + (i + 1) + "/" + inputs.length + " · " +
          entry.sources.length + " " + a("sources")]), String(page)), value => {
        prepared.page = Number(value);
        errorMessage = undefined;
        render();
      });
      pager.disabled = Boolean(job);
      body.append(pager, muted(a("chunks")));
    }
    const docs = new Set(input.sources.map(s => prepared.targets.get(s.id).loc?.d).filter(d => d !== undefined));
    for (const d of docs) body.append(muted("Doc " + (d + 1) + " · " + state.project.documents[d].title));
    body.append(node("p", "ai-text ai-instruction", input.instruction),
      muted(input.sources.length + " " + a("sources") + " · " + Math.ceil(aiBytes(input) / 1024) + " KiB"));
    for (const key of ["incomplete", "missing", "limited", "omitted"]) {
      if (summary[key]) body.append(node("small", "warning", a(key) + " " + summary[key]));
    }
    const list = section(a("inspect"), input.sources.length);
    list.open = false;
    renderPage(list, input.sources, s => {
      const item = prepared.targets.get(s.id);
      const source = node("div", "stack ai-summary", node("strong", "", s.id + " · " + s.title),
        node("p", "ai-text reading", s.text));
      if (item.locks?.length) source.append(muted(a("protected") + " " + item.locks.length));
      return source;
    }, 15);
    body.append(list, promptPreview(input), sendControls(input));
    return body;
  }
  function render() {
    if (!form) fresh("chat");
    if (!prepared) return view("ai", ...compose());
    if (!job) indicator.textContent = "";
    const { mode } = form;
    const header = actions(h(a(mode)));
    if (!job) {
      header.append(button(a("edit"), () => { prepared = errorMessage = undefined; render(); }, "mini"),
        button(a("new"), () => open(mode), "mini"));
    }
    const out = [header];
    const count = prepared.replies.filter(Boolean).length;
    if (count !== prepared.inputs.length) out.push(packet());
    if (count) {
      out.push(muted(a("verify_output")));
      if (mode === "chat" && !job) out.push(button(a("follow"), () => {
        const history = [form.instruction, ...prepared.replies.filter(Boolean).map(r => r.answer)].join("\n\n");
        form.history = history.slice(-30000).toWellFormed();
        form.instruction = "";
        prepared = undefined;
        render();
      }));
    }
    // Update controls in place so the browser need not lay out the entire
    // previous review again or reset the reader's position for each block.
    const controls = prepared.controls ??= node("div", "stack");
    controls.replaceChildren(...out);
    const answers = count ? results(mode, prepared, render) : undefined;
    if (!controls.isConnected || (answers && !answers.isConnected)) {
      view("ai", controls, ...(answers ? [answers] : []));
    } else if (!state.busy) report("");
  }
  return { open, render, reset, notify };
}
