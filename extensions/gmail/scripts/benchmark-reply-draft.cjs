"use strict";
// Offline Chrome fixture. Supply only a trusted content.js file or local Git ref.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { execFileSync } = require("node:child_process");
const { launchExtension, waitFor } = require("../../../packages/shared/extension-browser.cjs");
const { VERSION } = require("../../../packages/shared/browser.cjs");
const root = path.resolve(__dirname, ".."), script = "src/reply-draft/content.js";
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const warmups = 3, trials = 9;

function original(mode, value) {
  if (mode === "--file" && value) return fs.readFileSync(value, "utf8");
  if (mode === "--ref" && value && /^[\w./-]+$/.test(value) && !value.startsWith("-")) {
    return execFileSync("git", ["show", `${value}:./${script}`], { cwd: root, encoding: "utf8" });
  }
  throw new Error("Usage: node scripts/benchmark-reply-draft.cjs --file original/content.js | --ref f06edb2");
}

function fixture({ messages, lines, rows }) {
  const row = '<div role="row"><button aria-label="Star"></button><b>Sender</b><a href="#list">Subject</a>' +
    '<div><span>Label</span></div>'.repeat(8) + '</div>';
  const line = '<div><span>Note</span> <b>important text</b> <a href="#link">link to reference</a></div>';
  return `<!doctype html><style>${read("src/reply-draft/content.css")}</style>
    <a href="https://accounts.google.com/" aria-label="Account (owner@example.test)">Account</a>
    <aside hidden>${row.repeat(rows)}</aside><main><h2 class="hP">Review</h2>
    ${Array.from({ length: messages }, (_, i) => `<div class="h7" role="listitem">
      <div class="adn" data-message-id="m${i}"><span class="gD" email="reader@example.test">Reader</span>
      <button aria-label="Star"></button><div class="a3s">Question ${i}${line.repeat(lines)}
      <blockquote class="gmail_quote" hidden>Earlier note</blockquote></div></div></div>`).join("")}</main>
    <div contenteditable="true" role="textbox">Auxiliary field</div>
    <div id="other" hidden class="editable" contenteditable="true" role="textbox">Another draft</div>`;
}

// Run the unmodified script. Flush only the 120 ms scan timer, leaving the
// actual observer, editor settling and preview handlers in place.
function install(source) {
  const last = document.querySelector("main .h7:last-child"), star = last.querySelector("button");
  last.insertAdjacentHTML("beforeend", '<div id="reply" contenteditable="true" g_editable="true" role="textbox">' +
    '<div class="gmail_signature">Signature</div><blockquote class="gmail_quote">Original quote</blockquote></div>');
  const requests = [], copies = [];
  Object.defineProperty(navigator, "clipboard", { value: { async writeText(text) { copies.push(text); } } });
  const chrome = {
    storage: { local: { get(key, done) { return done ? done({}) : Promise.resolve({}); } }, onChanged: { addListener() {} } },
    runtime: { id: "fixture", sendMessage({ request: { id, ...request } }, done) {
      requests.push(request);
      done({ ok: true, body: "Fixture reply", recipientPlan: { unresolved: true, recipients: [] } });
    } }
  };
  let pending;
  const timer = (fn, ms) => {
    if (ms !== 120) return setTimeout(fn, ms);
    pending = fn;
    return 1;
  };
  const flush = () => { const scan = pending; pending = null; scan(); };
  new Function("chrome", "KosajiI18n", "setTimeout", source)(chrome, { message: key => key, getUiLocale: () => "en" }, timer);
  flush();
  window.sample = async count => {
    if (pending) flush();
    const start = performance.now();
    for (let i = 0; i < count; i++) {
      star.classList.toggle("starred");
      await Promise.resolve();
      flush();
    }
    return (performance.now() - start) * 1000 / count;
  };
  window.audit = async () => {
    if (pending) flush();
    const query = document.querySelectorAll.bind(document), matches = Element.prototype.matches;
    const work = { documentQueries: 0, fullEditorQueries: 0, editorMatches: 0, elements: query("*").length };
    document.querySelectorAll = selector => {
      work.documentQueries++;
      if (selector === KosajiGmailComposeBodySelector) work.fullEditorQueries++;
      return query(selector);
    };
    Element.prototype.matches = function (selector) {
      if (selector === KosajiGmailComposeBodySelector) work.editorMatches++;
      return matches.call(this, selector);
    };
    try { await window.sample(1); }
    finally { delete document.querySelectorAll; Element.prototype.matches = matches; }
    return work;
  };
  window.state = () => {
    if (pending) flush();
    return {
      requests, copies, editor: document.querySelector("#reply").innerHTML, other: document.querySelector("#other").innerHTML,
      controls: document.querySelectorAll(".kosaji-draft-tools").length,
      preview: last.querySelector(".kosaji-draft-preview textarea")?.value,
      actions: [...last.querySelectorAll(".kosaji-draft-tools button")].map(b => [b.textContent, b.hidden, b.disabled]),
      status: last.querySelector(".kosaji-draft-tools [role=status]").textContent,
      feedback: last.querySelector(".kosaji-draft-preview [role=status]")?.textContent
    };
  };
}

async function click(browser, page, selector) {
  const point = await page.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    button.scrollIntoView({ block: "center" });
    const { x, y, width, height } = button.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browser.cdp.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, page.sessionId);
  }
}

async function compare(browser, sources, workload) {
  const url = "https://example.test/mail/u/0/", pages = [], times = [[], []], work = [], states = [];
  const generate = "main .h7:last-child .kosaji-draft-tools > button";
  for (const source of sources) {
    const page = await browser.page(url, { [url]: fixture(workload) });
    pages.push(page);
    await page.evaluate(`(${install})(${JSON.stringify(source)})`);
    await waitFor(() => page.evaluate(`!document.querySelector("${generate}").disabled`), "guidance");
    await click(browser, page, generate);
    await waitFor(() => page.evaluate('!!document.querySelector(".kosaji-draft-preview")'), "preview");
  }
  const front = page => browser.cdp.send("Page.bringToFront", {}, page.sessionId);
  for (let round = -warmups; round < trials; round++) {
    for (const index of round % 2 ? [1, 0] : [0, 1]) {
      await front(pages[index]);
      const us = await pages[index].evaluate(`sample(${workload.scans})`);
      if (round >= 0) times[index].push(us);
    }
  }
  for (const page of pages) {
    await front(page);
    work.push(await page.evaluate("audit()"));
    const before = await page.evaluate("state()");
    assert.equal(before.controls, workload.messages);
    assert.equal(before.requests.length, 1);
    assert.equal(before.requests[0].messages.length, workload.messages);
    assert.equal(before.requests[0].userEmail, "owner@example.test");
    assert.equal(before.requests[0].signaturePresent, true);
    assert.equal(before.editor, '<div class="gmail_signature">Signature</div><blockquote class="gmail_quote">Original quote</blockquote>');
    assert.equal(before.preview, "Fixture reply");
    await click(browser, page, ".kosaji-draft-copy");
    await page.evaluate('document.querySelector("#other").hidden = false');
    await click(browser, page, ".kosaji-draft-insert");
    const blocked = await page.evaluate("state()");
    assert.deepEqual(blocked.copies, ["Fixture reply"]);
    assert.equal(blocked.editor, before.editor);
    assert.equal(blocked.preview, before.preview);
    assert.equal(blocked.feedback, "reply_draft_another_draft_is_open_close_it");
    await page.evaluate('document.querySelector("#other").hidden = true');
    await click(browser, page, ".kosaji-draft-insert");
    const inserted = await page.evaluate("state()");
    assert.ok(inserted.editor.includes("Fixture reply") && inserted.editor.endsWith(before.editor));
    assert.equal(inserted.other, "Another draft");
    assert.equal(inserted.preview, undefined);
    assert.equal(inserted.requests.length, 1);
    states.push({ before, blocked, inserted });
  }
  assert.deepEqual(states[1], states[0]);
  const [before, after] = times.map((values, i) => {
    values.sort((a, b) => a - b);
    return { medianUs: values[Math.floor(trials / 2)], rangeUs: [values[0], values.at(-1)], workPerScan: work[i] };
  });
  return { ...workload, before, after, changePct: (after.medianUs / before.medianUs - 1) * 100, equivalent: true };
}

async function main() {
  const common = ["gmail-compose-body", "copy-rules/settings", "copy-rules/account-context", "reply-draft/shared"]
    .map(name => read(`src/${name}.js`)).join("\n");
  const sources = [original(...process.argv.slice(2)), read(script)].map(content => common + "\n" + content);
  const browser = await launchExtension(root);
  try {
    const results = [];
    for (const workload of [{ messages: 1, lines: 3, rows: 12, scans: 400 }, { messages: 30, lines: 30, rows: 120, scans: 60 }]) {
      results.push(await compare(browser, sources, workload));
    }
    const report = { node: process.version, platform: `${process.platform}-${process.arch}`, chrome: VERSION, warmups, trials, results };
    process.stdout.write(JSON.stringify(report, (_, v) => typeof v === "number" ? +v.toFixed(2) : v, 2) + "\n");
  } finally { await browser.close(); }
}
main().catch(error => { process.stderr.write(error.message + "\n"); process.exitCode = 1; });
