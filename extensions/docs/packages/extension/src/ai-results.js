import { candidateUrl, changedText, reviewCSV } from "./ai-model.js";
import { zoteroUrl } from "./panel-model.js";

// Links, locations and edits come exclusively from the local preview map.
// Model-generated strings are never interpreted as HTML, URLs or commands.
export function aiResults(ui) {
  const { node, t, a, h, section, actions, action, card, button, pill, muted, task, call, occurrence, showPaper,
    openEditor, paperLinks, reload, renderPage, copy, state, view, back } = ui;

  async function cite(item) {
    let local = item;
    if (!local.uri) {
      const response = await call("aiSearch", { provider: "zotero", query: item.doi });
      const matches = response.items.filter(m => m.doi && m.doi.toLowerCase() === item.doi.toLowerCase());
      if (matches.length !== 1) return a("match_doi");
      local = matches[0];
    }
    const paper = state.project.papers.get(local.uri) ?? { ...local, mentions: [], label: local.title };
    return openEditor("cite", paper, 0);
  }

  function source(target, recommend, claim) {
    const { source: s, loc, attachment, paper, candidate } = target;
    const body = node("div", "stack ai-source", node("small", "", s.id + " · " + s.title));
    if (loc) {
      const text = s.text.replaceAll("\u00a0", " ");
      const offset = claim ? text.indexOf(claim) : -1;
      const from = loc.from + offset;
      body.append(occurrence(offset >= 0 && text.lastIndexOf(claim) === offset ?
        { ...loc, from, to: from + claim.length } : loc));
    }
    else if (s.kind === "comment") body.append(node("strong", "ai-text", s.text));
    else {
      const item = paper ?? candidate;
      body.append(node("p", "ai-text reading", s.text));
      if (item?.uri) body.append(paperLinks(item));
      const links = actions();
      if (attachment?.key) {
        const page = attachment.kind === "fulltext" && /^[1-9][0-9]{0,5}$/.test(attachment.page) ? "?page=" + attachment.page : "";
        const url = zoteroUrl(paper.uri, attachment.key, attachment.annotation);
        if (url) links.append(action((attachment.page ? "p. " + attachment.page : "PDF") + " ↗", url + page));
      }
      if (candidate?.provider) {
        const href = candidateUrl(candidate);
        if (href) links.append(action(candidate.provider + " ↗", href));
      }
      if (paper) links.append(button(a("see_work"), () => showPaper(paper), "mini"));
      if (recommend && (item?.uri || item?.doi)) {
        links.append(button(item.uri ? t("cite") : a("find_doi"), () => task(() => cite(item)), "mini"));
      }
      if (links.childElementCount) body.append(links);
    }
    return body;
  }

  function difference(before, after) {
    const [prefix, removed, added, suffix] = changedText(before, after);
    return node("div", "stack", h(a("before")), node("p", "ai-text", prefix, node("del", "", removed), suffix),
      h(a("after")), node("p", "ai-text", prefix, node("ins", "", added), suffix));
  }
  function edit(target, suggestion, render) {
    const { locks, selection } = target;
    const replacement = suggestion.replace(/\[\[K(\d+)\]\]/g, (_, n) => locks[Number(n) - 1]);
    const preview = () => task(async () => {
      const plan = await call("prepare", { mode: "rewrite", ...selection, suggestion });
      const apply = button(a("apply"), () => task(async () => {
        apply.disabled = true;
        try { await call("confirm", { documentId: selection.documentId, ticket: plan.ticket }); }
        catch (error) {
          render();
          if (["STALE_PREVIEW", "DOCS_REVISION_MISMATCH", "DOCUMENT_MISMATCH"].includes(error.code)) throw error;
          throw Object.assign(new Error(), { code: "CHANGE_UNVERIFIED" });
        }
        try { await reload(); } catch { return t("rescan"); }
        return a("applied");
      }, "changing"), "primary");
      view("preview", back(render), card(h(a("apply_title")), occurrence(target.loc), difference(plan.before, plan.after),
        muted(a("apply_hint")), actions(apply, button(t("cancel"), render))));
    });
    const check = button(a("check_edit"), preview, "primary");
    check.disabled = replacement === selection.expected;
    return node("div", "stack", difference(selection.expected, replacement), actions(check, copy(replacement)));
  }

  function resultRow(mode, row, targets, render) {
    const body = card();
    const badges = actions();
    for (const key of ["role", "severity", "verdict", "status"]) {
      if (row[key]) badges.append(pill(a(row[key]), ["major", "partial", "contradicts", "uncertain", "open", "unclear"].includes(row[key])));
    }
    if (badges.childElementCount) body.append(badges);
    const target = targets.get(row.source);
    body.append(source(target, false, row.claim), node("p", "ai-text", row.reason));
    if (row.evidence) {
      if (row.quote) body.append(node("blockquote", "ai-text", row.quote), muted(a("quote_checked")));
      body.append(source(targets.get(row.evidence), mode === "recommend"));
    }
    if (mode === "verify" && !row.quote) body.append(muted(a("no_quote")));
    if (mode === "rewrite") body.append(edit(target, row.suggestion, render));
    if (mode === "response") body.append(h(a("draft")), node("p", "ai-text", row.reply), actions(copy(row.reply)));
    if (mode === "matrix") {
      for (const key of ["organism", "methods", "finding", "relation"]) {
        body.append(node("div", "ai-text", node("strong", "", a(key) + "  "), row[key]));
      }
    }
    return body;
  }

  function download(mode, rows, targets) {
    const csv = reviewCSV(mode, rows, targets);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = node("a");
    link.download = "kosaji-" + mode + ".csv";
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return function results(mode, prepared, render) {
    const { targets, replies, inputs } = prepared;
    // Each approved block is immutable after completion. Preserve expanded
    // rows and collapsed sections while later blocks arrive out of order.
    const output = prepared.output ??= { body: node("div", "stack ai-results"), groups: [], count: 0 };
    const { body, groups } = output;
    for (const [i, reply] of replies.entries()) {
      if (!reply || groups[i]) continue;
      output.count += reply.rows.length;
      const group = section(a("answer") + (inputs.length > 1 ? " " + (i + 1) + "/" + inputs.length : ""), reply.rows.length);
      const summary = node("div", "stack ai-summary", node("p", "ai-text", reply.answer), actions(copy(reply.answer)));
      if (!reply.rows.length) summary.append(muted(a("no_rows")));
      if (reply.pending.length) summary.append(node("p", "warning", a("unreviewed") + " " +
        reply.pending.map(id => mode === "review" ? a(id) : id).join(", ")));
      group.append(summary);
      renderPage(group, reply.rows, row => resultRow(mode, row, targets, render), 12);
      const next = groups.slice(i + 1).find(Boolean);
      if (next) body.insertBefore(group, next);
      else body.append(group);
      groups[i] = group;
    }
    if (output.count && ["matrix", "response"].includes(mode)) {
      if (!output.exportButton) {
        output.exportButton = button("", () => download(mode, replies.filter(Boolean).flatMap(r => r.rows), targets));
        body.insertBefore(actions(output.exportButton), body.firstChild);
      }
      output.exportButton.textContent = a("export") + " (" + output.count + ")";
    }
    return body;
  };
}
