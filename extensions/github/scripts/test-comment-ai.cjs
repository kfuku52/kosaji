"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { launchExtension, stubClipboard, waitFor } = require("../../../packages/shared/extension-browser.cjs");
const { install, verify } = require("../prototype/ai-reply/install-github-host.cjs");

async function click(browser, page, label, root = "#kosaji-comment-ai") {
  await browser.cdp.send("Page.bringToFront", {}, page.sessionId);
  const position = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll(${JSON.stringify(root + " button")}))
      .find(node => node.textContent === ${JSON.stringify(label)} && !node.hidden && !node.disabled);
    if (!button) throw new Error("Missing button: " + ${JSON.stringify(label)});
    button.scrollIntoView({block: "center"});
    const {x, y, width, height} = button.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browser.cdp.send("Input.dispatchMouseEvent", { ...position, type, button: "left", clickCount: 1 }, page.sessionId);
  }
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-comment-ai-"));
  let browser;
  try {
    const root = path.resolve(__dirname, "..");
    const source = path.join(directory, "source");
    fs.mkdirSync(source);
    for (const name of ["src", "assets", "_locales"]) fs.cpSync(path.join(root, name), path.join(source, name), { recursive: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    // Pre-grant this permission only in the disposable extension. The options
    // test separately covers refusal of the optional permission.
    manifest.permissions.push("nativeMessaging");
    manifest.optional_permissions = manifest.optional_permissions.filter(permission => permission !== "nativeMessaging");
    fs.writeFileSync(path.join(source, "manifest.json"), JSON.stringify(manifest));

    const draft = "Could you describe `format` in #42?";
    const linkDraft = String.raw`As reported in https\://github.com/kosaji-synthetic/comment-ai/issues/520 , the results are almost ready.`;
    const linkProposal = "As noted in [#520](https://github.com/kosaji-synthetic/comment-ai/issues/520), the results are nearly ready.";
    const linkExpected = String.raw`As noted in https\://github.com/kosaji-synthetic/comment-ai/issues/520, the results are nearly ready.`;
    const japanese = "[Example](https://example.test/info/)に参加しました。\n\n月に[1000コミット以上](https://example.test/work)です。";
    const english = "I joined [Example](https://example.test/info/).\n\nI make [over 1,000 commits](https://example.test/work) per month.";
    const cli = path.join(directory, "claude-fixture");
    fs.writeFileSync(cli, `#!${process.execPath}
const assert = require("node:assert/strict");
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", data => prompt += data);
process.stdin.on("end", () => {
  const source = JSON.parse(prompt.split("Source (JSON): ").at(-1));
  const guidance = JSON.parse(prompt.split("User guidance (JSON): ")[1].split("\\n")[0]);
  if (guidance === "fail") { process.exitCode = 1; return; }
  if (guidance === "expired session") {
    process.stdout.write(JSON.stringify({ type: "result", is_error: true, terminal_reason: "api_error",
      result: "Failed to authenticate: OAuth session expired and could not be refreshed" }));
    process.exitCode = 1;
    return;
  }
  const modelFlag = process.argv.indexOf("--model");
  if (guidance === "cli default") assert.equal(modelFlag, -1);
  else assert.equal(process.argv[modelFlag + 1], "sonnet");
  if (guidance === "issue body") assert.equal(source, ${JSON.stringify(draft)});
  let result;
  if (prompt.includes("Return only the title on one line")) {
    assert.equal(source, ${JSON.stringify(japanese)});
    assert.equal(guidance, "短く");
    assert.ok(!prompt.includes("Export output is unclear"));
    result = "Example の月間コミット数";
  } else if (typeof source === "object") {
    assert.deepEqual(source, {
      title:"Export settings", body:"Description fixture",
      comments:[{author:"robin",body:"Please clarify the export format."}]
    });
    result = "The export format is ［要確認：形式］.";
  } else if (source === ${JSON.stringify(linkDraft)}) {
    result = ${JSON.stringify(linkProposal)};
  } else if (guidance === "英語版もつけて。") {
    assert.equal(source, ${JSON.stringify(japanese)});
    result = ${JSON.stringify(english)};
  } else {
    assert.match(source, /Could you describe/);
    result = "Please describe \`format\` in #42.";
  }
  setTimeout(() => process.stdout.write(JSON.stringify({type:"result",subtype:"success",result})), guidance === "hold" ? 1400 : 5);
});
`, { mode: 0o700 });

    browser = await launchExtension(source);
    const registration = install({ extensionId: browser.extensionId, home: directory, executables: { claude: cli }, platform: "darwin" });
    await verify(registration, browser.extensionId);
    const hosts = path.join(browser.profilePath, "NativeMessagingHosts");
    fs.mkdirSync(hosts, { recursive: true });
    fs.copyFileSync(registration, path.join(hosts, path.basename(registration)));

    const disconnectReady = "document.getElementById('comment-ai-disconnect')?.disabled === false";
    const modelReady = `document.getElementById('comment-ai-model-save')?.disabled === false &&
      document.getElementById('comment-ai-model')?.disabled === false`;
    const stale = await browser.page(`${browser.extensionUrl}/src/options.html#comment-ai`);
    await waitFor(() => stale.evaluate(disconnectReady), "second settings tab ready");
    const options = await browser.page(`${browser.extensionUrl}/src/options.html#comment-ai`);
    const selectProvider = name => options.evaluate(`(() => {
      const field = document.getElementById("comment-ai-provider");
      field.value = ${JSON.stringify(name)};
      field.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    const enterModel = value => options.evaluate(`(() => {
      const field = document.getElementById("comment-ai-model");
      field.value = ${JSON.stringify(value)};
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await waitFor(() => options.evaluate(modelReady), "Comment AI options loaded");
    assert.match(await options.evaluate("document.querySelector('[data-i18n=comment_ai_data]').textContent"), /Polishing sends only/);
    assert.equal(await options.evaluate("document.getElementById('comment-ai-model').value"), "");
    await selectProvider("codex");
    await enterModel("draft-model");
    await options.evaluate("chrome.storage.local.set({'kosajiGithubCommentAiProvider:model:codex':'other-model'.padEnd(160, 'x')})");
    await click(browser, options, "Save model", "#comment-ai");
    await waitFor(() => options.evaluate("!document.getElementById('comment-ai-model-reload').hidden"), "concurrent model change warning");
    assert.equal(await options.evaluate("document.getElementById('comment-ai-model').value"), "draft-model");
    assert.match(await options.evaluate("document.getElementById('comment-ai-model-status').textContent"), /other-model/);
    assert.equal(await options.evaluate("document.getElementById('comment-ai-model-status').getBoundingClientRect().right <= innerWidth"), true);
    await click(browser, options, "Use saved model", "#comment-ai");
    await waitFor(() => options.evaluate("document.getElementById('comment-ai-model').value==='other-model'.padEnd(160, 'x')"), "adopt saved model");
    await enterModel("gpt-6.1-sol");
    await click(browser, options, "Save model", "#comment-ai");
    await waitFor(() => options.evaluate("document.getElementById('comment-ai-model-status').textContent.includes('gpt-6.1-sol')"), "Codex model saved");
    await selectProvider("claude");
    assert.equal(await options.evaluate("document.getElementById('comment-ai-model').value"), "");
    assert.equal(await options.evaluate("document.getElementById('comment-ai-model').list.id"), "comment-ai-models-claude");
    await enterModel("sonnet");
    await click(browser, options, "Save model", "#comment-ai");
    await waitFor(() => options.evaluate("document.getElementById('comment-ai-model-status').textContent.includes('sonnet')"), "Claude model saved");
    await click(browser, options, "Connect CLI", "#comment-ai");
    await waitFor(() => options.evaluate("chrome.storage.local.get('kosajiGithubCommentAiProvider').then(value => value.kosajiGithubCommentAiProvider === 'claude')"), "CLI connection");
    await options.evaluate(`new Promise((ready, reject) => {
      window.pendingSave = navigator.locks.request('kosajiGithubCommentAiProvider', () =>
        new Promise(release => { window.finishSave = release; ready(true); })).catch(reject);
    })`);
    await click(browser, stale, "Disconnect", "#comment-ai");
    await waitFor(() => stale.evaluate(`${disconnectReady} && document.getElementById('comment-ai-settings-status')?.textContent.includes('Another tab')`), "busy CLI settings allow retry");
    await options.evaluate("window.finishSave(); window.pendingSave");
    await click(browser, stale, "Disconnect", "#comment-ai");
    await waitFor(() => stale.evaluate(`${disconnectReady} && document.getElementById('comment-ai-provider')?.value === 'claude'`), "stale disconnect stops at the new CLI");
    assert.match(await stale.evaluate("document.getElementById('comment-ai-settings-status').textContent"), /saved CLI changed.*Claude Code/);
    assert.equal(await options.evaluate("chrome.storage.local.get('kosajiGithubCommentAiProvider').then(value => value.kosajiGithubCommentAiProvider)"), "claude");

    const url = "https://github.com/kosaji-synthetic/comment-ai/issues/42";
    const html = `<!doctype html><html><body>
      <section hidden>
        <h1 data-testid="issue-title">Other Issue</h1>
        <div data-testid="issue-body-viewer"><p class="markdown-body">Old description</p></div>
        <ol data-testid="issue-timeline-container"></ol>
      </section>
      <div class="markdown-body">
        <span data-testid="issue-title">Quoted title</span>
        <div data-testid="issue-body-viewer"><p class="markdown-body">Quoted text</p></div>
        <div data-testid="issue-timeline-container"></div>
      </div>
      <h1><bdi data-testid="issue-title">Export settings</bdi></h1>
      <div data-testid="issue-body-viewer"><div data-testid="markdown-body">Description fixture</div></div>
      <div data-testid="issue-viewer-comments-container" id="issue-timeline">
        <button id="more" data-testid="issue-timeline-load-more-older">Load more</button>
        <div id="older-loading" aria-busy="true">Loading older comments</div>
        <ol data-testid="issue-timeline-container"><li>
          <div class="markdown-body">
            <div data-testid="comment-viewer-outer-box-IC_quoted"><p class="markdown-body">Quoted example</p></div>
          </div>
          <div data-testid="comment-viewer-outer-box-IC_unmounted">
            <p>Collapsed comment</p>
          </div>
          <details data-testid="comment-viewer-outer-box-IC_collapsed">
            <summary>Collapsed comment</summary>
            <div data-testid="markdown-body">Unexpanded comment text</div>
          </details>
          <div data-testid="comment-viewer-outer-box-IC_fixture">
            <div data-testid="comment-header-left-side-items"><a>robin</a></div>
            <div data-testid="markdown-body">Please clarify the export format.</div>
          </div>
          <div data-testid="comment-viewer-outer-box-IC_hidden" style="visibility: hidden">
            <div data-testid="markdown-body">Hidden comment text</div>
          </div>
        </li></ol>
      </div>
      <form class="js-new-comment-form">
        <div id="react-issue-comment-composer" data-testid="comment-composer">
          <fieldset><textarea id="new_comment_field" name="comment[body]"></textarea></fieldset>
        </div>
        <button type="submit">Comment</button>
      </form>
      <script>
        window.posted = 0;
        window.loads = 0;
        document.querySelector("#more").onclick = () => { window.loads++; };
        document.querySelector("form").onsubmit = event => { window.posted++; event.preventDefault(); };
      </script>
      </body></html>`;
    const issue = await browser.page(url, { [url]: html });
    const editor = "document.getElementById('new_comment_field')";
    const guidance = "document.getElementById('kosaji-comment-ai-guidance')";
    const status = "document.querySelector('#kosaji-comment-ai [role=status]').textContent";
    const preview = "document.querySelector('#kosaji-comment-ai .kosaji-comment-ai__preview')";
    const setDraft = value => issue.evaluate(`${editor}.value = ${JSON.stringify(value)}; ${editor}.dispatchEvent(new Event('input', {bubbles:true}))`);

    await waitFor(() => issue.evaluate("Array.from(document.querySelectorAll('#kosaji-comment-ai button')).some(button => button.textContent === 'Draft reply' && !button.hidden)"), "AI controls");
    const clipboard = await stubClipboard(browser, issue);
    await setDraft("Work in progress");
    await options.evaluate("chrome.storage.local.set({kosajiGithubCommentAiProvider:['claude']})");
    await waitFor(() => issue.evaluate(`${status}.includes("Could not read Comment AI settings")`), "unreadable provider");
    await browser.cdp.send("Page.bringToFront", {}, issue.sessionId);
    await issue.evaluate(`Array.from(document.querySelectorAll("#kosaji-comment-ai button"))
      .find(button => button.textContent === "Retry loading settings").focus()`);
    // Pause one read in this isolated content script while settings change.
    await clipboard(`const read = chrome.storage.local.get;
      chrome.storage.local.get = () => new Promise(resolve => {
        chrome.storage.local.get = read;
        globalThis.replyLate = () => resolve({});
      });`);
    for (const type of ["rawKeyDown", "char", "keyUp"]) {
      await browser.cdp.send("Input.dispatchKeyEvent", { type, key: " ", text: type === "char" ? " " : "", code: "Space", windowsVirtualKeyCode: 32 }, issue.sessionId);
    }
    await waitFor(() => issue.evaluate("document.activeElement.textContent === 'Loading Comment AI settings…'"), "retry keyboard focus");
    await options.evaluate("chrome.storage.local.set({kosajiGithubCommentAiProvider:'claude'})");
    await waitFor(() => issue.evaluate("document.activeElement.textContent === 'Polish comment'"), "restored action focus");
    await clipboard("replyLate()");
    assert.equal(await issue.evaluate("document.activeElement.textContent"), "Polish comment");
    assert.equal(await issue.evaluate(`${editor}.value`), "Work in progress");
    assert.equal(await issue.evaluate("window.posted"), 0);
    await setDraft("");
    assert.doesNotMatch(await issue.evaluate("document.querySelector('#kosaji-comment-ai').textContent"), /Drafting sends|Polishing sends/);
    await issue.evaluate(`${editor}.hidden = true`);
    await waitFor(() => issue.evaluate("!document.getElementById('kosaji-comment-ai')"), "Preview mode hides AI controls");
    await issue.evaluate(`${editor}.hidden = false`);
    await waitFor(() => issue.evaluate("!!document.getElementById('kosaji-comment-ai')"), "Write mode remounts AI controls");
    await issue.evaluate(`${guidance}.value = "Keep identifiers";
      document.querySelector("#kosaji-comment-ai .kosaji-comment-ai__actions").replaceChildren()`);
    await waitFor(() => issue.evaluate("!!document.querySelector('#kosaji-comment-ai button')"), "restore missing AI controls");
    assert.equal(await issue.evaluate(`${guidance}.value`), "Keep identifiers");
    await issue.evaluate(`${guidance}.value = ""`);
    await issue.evaluate(`${guidance}.focus()`);
    for (const type of ["keyDown", "keyUp"]) {
      await browser.cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, issue.sessionId);
    }
    assert.equal(await issue.evaluate("window.posted"), 0, "Enter in guidance does not submit the Issue form");
    const draftButton = "document.querySelector('#kosaji-comment-ai button')";
    await issue.evaluate(`${guidance}.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))`);
    assert.equal(await issue.evaluate(`${draftButton}.disabled`), true);
    await issue.evaluate(`${guidance}.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))`);
    assert.equal(await issue.evaluate(`${draftButton}.disabled`), false);
    await issue.evaluate("const duplicateTitle = document.querySelector('h1').cloneNode(true); document.body.append(duplicateTitle)");
    await click(browser, issue, "Draft reply");
    assert.match(await issue.evaluate(status), /could not be read/);
    await issue.evaluate("duplicateTitle.remove()");
    await issue.evaluate(`${editor}.maxLength = 5`);
    await click(browser, issue, "Draft reply");
    await waitFor(() => issue.evaluate(`Boolean(${preview})`), "oversized draft available for copying");
    assert.equal(await issue.evaluate(`${editor}.value`), "");
    assert.match(await issue.evaluate(status), /too long/);
    assert.equal(await issue.evaluate(`${preview}.querySelector('button').hidden`), true);
    await issue.evaluate(`${preview}.querySelectorAll('button')[1].focus()`);
    for (const type of ["keyDown", "keyUp"]) {
      await browser.cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, issue.sessionId);
    }
    assert.equal(await issue.evaluate(`!${preview} && document.activeElement === ${draftButton}`), true);
    await issue.evaluate(`${editor}.removeAttribute("maxlength")`);
    await click(browser, issue, "Draft reply");
    await waitFor(() => issue.evaluate(`${editor}.value.includes('［要確認：形式］')`), "draft from visible timeline content");
    assert.match(await issue.evaluate(status), /visible Issue content/);
    assert.equal(await issue.evaluate("!!document.querySelector('#more') && document.querySelector('#older-loading').getAttribute('aria-busy') === 'true'"), true);

    await setDraft(draft);
    await click(browser, issue, "Polish comment");
    await waitFor(() => issue.evaluate(`Boolean(${preview})`), "polish preview");
    assert.equal(await issue.evaluate(`${editor}.value`), draft);
    const proposal = `${preview}.querySelectorAll("pre")[1]`;
    const expected = await issue.evaluate(`${proposal}.textContent`);
    await issue.evaluate(`document.body.append(${preview}.querySelectorAll("button")[1])`);
    await waitFor(() => issue.evaluate(`${preview}?.querySelectorAll("button").length === 3`), "restore displaced proposal buttons");
    assert.equal(await issue.evaluate("document.querySelector('body > button') === null"), true);
    assert.equal(await issue.evaluate(`${proposal}.textContent`), expected);
    await clipboard("globalThis.denyCopy = true");
    await click(browser, issue, "Copy");
    await waitFor(() => issue.evaluate(`${status}.includes("proposal is selected")`), "manual copy fallback");
    assert.equal(await issue.evaluate("document.getSelection().toString()"), expected);
    await clipboard("globalThis.denyCopy = false");
    await click(browser, issue, "Copy");
    await waitFor(() => issue.evaluate(`${status}.includes("Proposal copied")`), "clipboard retry");
    assert.deepEqual(await clipboard("copies"), [expected]);
    await issue.evaluate(`${guidance}.value = "fail"`);
    await click(browser, issue, "Polish comment");
    await waitFor(() => issue.evaluate(`${status}.includes("AI CLI failed")`), "failed retry");
    assert.match(await issue.evaluate(`${preview}.textContent`), /Previous proposal/);
    assert.equal(await issue.evaluate(`${proposal}.textContent`), expected);
    await issue.evaluate(`${guidance}.value = ""`);
    await issue.evaluate(`${editor}.addEventListener("focus", () => { ${proposal}.textContent = "Changed"; }, {once:true})`);
    await click(browser, issue, "Apply");
    assert.equal(await issue.evaluate(`${editor}.value`), draft, "changed preview is not applied on focus");
    assert.equal(await issue.evaluate(`${proposal}.textContent`), "Changed");
    await issue.evaluate(`${proposal}.textContent = ${JSON.stringify(expected)}`);
    await click(browser, issue, "Apply");
    assert.equal(await issue.evaluate(`${editor}.value`), "Please describe `format` in #42.");

    await setDraft(linkDraft);
    await click(browser, issue, "Polish comment");
    await waitFor(() => issue.evaluate(`Boolean(${preview})`), "escaped URL polish preview");
    assert.equal(await issue.evaluate(`${editor}.value`), linkDraft);
    await click(browser, issue, "Apply");
    assert.equal(await issue.evaluate(`${editor}.value`), linkExpected);

    await setDraft("");
    await issue.evaluate(`${guidance}.value = 'hold'`);
    await click(browser, issue, "Draft reply");
    await waitFor(() => issue.evaluate(`${status}.includes('Generating')`), "draft in flight");
    const comment = `document.querySelector('[data-testid="comment-viewer-outer-box-IC_fixture"] [data-testid="markdown-body"]')`;
    await issue.evaluate(`${comment}.textContent = 'Updated while drafting'`);
    await waitFor(() => issue.evaluate(`${status}.includes('Issue changed')`), "reply based on previous conversation");
    assert.equal(await issue.evaluate(`${editor}.value`), "");
    assert.equal(await issue.evaluate(`${preview}.querySelector('button').hidden`), true);
    await click(browser, issue, "Close");
    await issue.evaluate(`${comment}.textContent = 'Please clarify the export format.'`);
    await click(browser, issue, "Draft reply");
    await waitFor(() => issue.evaluate(`${status}.includes('Generating')`), "second draft in flight");
    await setDraft("Keep my changes");
    await waitFor(() => issue.evaluate(`Boolean(${preview})`), "copy-only preview after editing");
    assert.equal(await issue.evaluate(`${editor}.value`), "Keep my changes");
    assert.equal(await issue.evaluate(`Array.from(${preview}.querySelectorAll('button')).find(button => button.textContent === 'Apply').hidden`), true);
    await click(browser, issue, "Close");

    await setDraft(draft);
    await click(browser, issue, "Polish comment");
    await issue.evaluate(`${editor}.replaceWith(Object.assign(document.createElement('textarea'), { id: 'new_comment_field', name: 'comment[body]', value: 'Replacement editor' }))`);
    await waitFor(() => issue.evaluate(`!!${guidance} && ${guidance}.value === ''`), "AI composer remount");
    assert.equal(await issue.evaluate(`${editor}.value`), "Replacement editor");
    assert.equal(await issue.evaluate(`Boolean(${preview})`), false);

    await setDraft(draft);
    await issue.evaluate(`${guidance}.value = 'fail'`);
    await click(browser, issue, "Polish comment");
    await waitFor(() => issue.evaluate(`${status}.includes('AI CLI failed')`), "CLI failure");
    assert.match(await issue.evaluate(status), /Run “claude” in Terminal.*“claude auth login”/);
    assert.equal(await issue.evaluate(`${editor}.value`), draft);

    await issue.evaluate(`${guidance}.value = 'expired session'`);
    await click(browser, issue, "Polish comment");
    await waitFor(() => issue.evaluate(`${status}.includes('Run “claude auth login” in Terminal')`), "CLI sign-in instructions");
    assert.equal(await issue.evaluate(`${editor}.value`), draft);

    await issue.evaluate(`${guidance}.value = 'hold'`);
    await click(browser, issue, "Polish comment");
    await issue.evaluate("history.pushState({}, '', '../pull/43'); window.dispatchEvent(new PopStateEvent('popstate'))");
    await waitFor(() => issue.evaluate("!document.getElementById('kosaji-comment-ai')"), "leaving Issue");
    assert.equal(await issue.evaluate(`${editor}.value`), draft);
    assert.equal(await issue.evaluate("window.posted"), 0);
    assert.equal(await issue.evaluate("window.loads"), 0);

    const newIssueUrl = "https://github.com/kosaji-synthetic/comment-ai/issues/new?template=bug.yml";
    const issueForm = `<section data-testid="issue-create-pane-container">
      <form>
        <label>Title <input id="issue-title" data-testid="issue-title-input" value="Export output is unclear"></label>
        <div class="formElementsContainer__fixture">
          <label>Steps <textarea id="issue-steps">Reproduction steps</textarea></label>
          <fieldset><textarea id="issue-description"></textarea></fieldset>
        </div>
        <textarea id="other-field">Unrelated data</textarea>
        <button type="submit">Create</button>
      </form>
    </section>`;
    const newIssue = await browser.page(newIssueUrl, { [newIssueUrl]: `<!doctype html><html><body>${issueForm}
      <script>
        window.created = 0;
        window.titleEdits = [];
        document.querySelector("form").oninput = event => {
          if (event.target.id === "issue-title") window.titleEdits.push(event.target.value);
        };
        document.querySelector("form").onsubmit = event => { window.created++; event.preventDefault(); };
      </script></body></html>` });
    const bodyField = "document.getElementById('issue-description')";
    const bodyControls = "document.querySelector('#issue-description').closest('fieldset').previousElementSibling?.id === 'kosaji-comment-ai'";
    await waitFor(() => newIssue.evaluate("Boolean(document.getElementById('kosaji-comment-ai'))"), "Issue form toolbar");
    await newIssue.evaluate(`${bodyField}.focus(); ${bodyField}.value = "入力";
      ${bodyField}.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))`);
    await waitFor(() => newIssue.evaluate(bodyControls), "polish follows the focused Issue body");
    assert.equal(await newIssue.evaluate("document.querySelector('#kosaji-comment-ai button').disabled"), true);
    await newIssue.evaluate(`${bodyField}.value = "";
      ${bodyField}.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))`);
    assert.doesNotMatch(await newIssue.evaluate("document.querySelector('#kosaji-comment-ai').textContent"), /Polishing sends/);
    assert.equal(await newIssue.evaluate("!!document.getElementById('kosaji-quick-replies')"), false);
    assert.deepEqual(await newIssue.evaluate("Array.from(document.querySelectorAll('#kosaji-comment-ai button')).filter(b=>!b.hidden).map(b=>b.textContent)"),
      ["Polish issue body", "Suggest title", "Comment AI settings"]);
    const canSuggest = "document.getElementById('kosaji-comment-ai')?.textContent.includes('Suggest title')";
    await newIssue.evaluate(`
      window.issueTitle = document.getElementById("issue-title");
      issueTitle.removeAttribute("id");
      issueTitle.removeAttribute("data-testid");
    `);
    await waitFor(() => newIssue.evaluate(`(${canSuggest}) === false`), "retire title action on loss of field markers");
    await newIssue.evaluate("issueTitle.placeholder = 'タイトル'");
    await waitFor(() => newIssue.evaluate(canSuggest), "title action for Japanese placeholder");
    await newIssue.evaluate("issueTitle.type = 'hidden'");
    await waitFor(() => newIssue.evaluate(`(${canSuggest}) === false`), "hidden title input");
    await newIssue.evaluate("issueTitle.type = 'text'; issueTitle.removeAttribute('placeholder')");
    await newIssue.evaluate("issueTitle.setAttribute('aria-label', 'Add a title')");
    await waitFor(() => newIssue.evaluate(canSuggest), "title action for accessible label");
    await newIssue.evaluate("issueTitle.removeAttribute('aria-label'); issueTitle.id = 'issue-title'; issueTitle.dataset.testid = 'issue-title-input'");
    await newIssue.evaluate("issueTitle.setAttribute('form', 'another-form')");
    await waitFor(() => newIssue.evaluate(`(${canSuggest}) === false`), "unresolved title form owner");
    await newIssue.evaluate("issueTitle.removeAttribute('form')");
    await waitFor(() => newIssue.evaluate(canSuggest), "title returns to the body form");
    assert.equal(await newIssue.evaluate("document.querySelector('#kosaji-comment-ai button').disabled"), true);
    await newIssue.evaluate(`${bodyField}.value = ${JSON.stringify(draft)}; ${bodyField}.dispatchEvent(new Event('input', { bubbles: true })); ${guidance}.value = 'issue body';`);
    await click(browser, newIssue, "Polish issue body");
    await waitFor(() => newIssue.evaluate(`Boolean(${preview})`), "Issue body polish preview");
    assert.equal(await newIssue.evaluate(`${bodyField}.value`), draft);
    await newIssue.evaluate(`window.bodyPreview = ${preview}; ${guidance}.focus(); issueTitle.readOnly = true`);
    await waitFor(() => newIssue.evaluate(`(${canSuggest}) === false`), "disable title action while retaining polish");
    await newIssue.evaluate("issueTitle.readOnly = false");
    await waitFor(() => newIssue.evaluate(canSuggest), "re-enable title action without replacing the body preview");
    assert.equal(await newIssue.evaluate(`bodyPreview === ${preview} && document.activeElement === ${guidance}`), true);
    await click(browser, newIssue, "Apply");
    assert.equal(await newIssue.evaluate(`${bodyField}.value`), "Please describe `format` in #42.");

    await newIssue.evaluate(`${bodyField}.value = ${JSON.stringify(japanese)}; ${bodyField}.dispatchEvent(new Event('input', { bubbles: true })); ${guidance}.value = '英語版もつけて。';`);
    await click(browser, newIssue, "Polish issue body");
    await waitFor(() => newIssue.evaluate(`Boolean(${preview})`), "bilingual Issue body preview");
    assert.equal(await newIssue.evaluate(`${bodyField}.value`), japanese);
    await click(browser, newIssue, "Apply");
    assert.equal(await newIssue.evaluate(`${bodyField}.value`), japanese + "\n\n---\n\n" + english);
    assert.equal(await newIssue.evaluate("document.getElementById('issue-title').value"), "Export output is unclear");
    const titleField = "document.getElementById('issue-title')";
    const setTitle = value => newIssue.evaluate(`${titleField}.value = ${JSON.stringify(value)}; ${titleField}.dispatchEvent(new Event("input", { bubbles: true }))`);
    await newIssue.evaluate(`${bodyField}.value = ${JSON.stringify(japanese)}; ${bodyField}.dispatchEvent(new Event("input", { bubbles: true })); ${guidance}.value = "短く";`);
    await click(browser, newIssue, "Suggest title");
    await waitFor(() => newIssue.evaluate(`Boolean(${preview})`), "existing title preview");
    const titleApply = `Array.from(${preview}.querySelectorAll('button')).find(button => button.textContent === 'Apply')`;
    await newIssue.evaluate(`${titleField}.maxLength = 3`);
    await waitFor(() => newIssue.evaluate(`${titleApply}.hidden`), "hide Apply after a tighter title limit");
    await newIssue.evaluate(`${titleField}.removeAttribute('maxlength')`);
    await waitFor(() => newIssue.evaluate(`!${titleApply}.hidden`), "restore Apply when the same title fits again");
    assert.equal(await newIssue.evaluate(`${titleField}.value`), "Export output is unclear");
    assert.deepEqual(await newIssue.evaluate(`Array.from(${preview}.querySelectorAll("pre"), field => field.textContent)`),
      ["Export output is unclear", "Example の月間コミット数"]);
    await click(browser, newIssue, "Apply");
    assert.equal(await newIssue.evaluate(`${titleField}.value`), "Example の月間コミット数");
    await setTitle("");
    await newIssue.evaluate(`Array.from(document.querySelectorAll('#kosaji-comment-ai button'))
      .find(button => button.textContent === "Suggest title")
      .addEventListener("click", () => document.getElementById("other-field").focus(), { once: true })`);
    await click(browser, newIssue, "Suggest title");
    await waitFor(() => newIssue.evaluate(`Boolean(${preview})`), "title preview while editing elsewhere");
    assert.equal(await newIssue.evaluate("document.activeElement.id"), "other-field");
    assert.equal(await newIssue.evaluate(`${titleField}.value`), "");
    await click(browser, newIssue, "Close");
    await click(browser, newIssue, "Suggest title");
    await waitFor(() => newIssue.evaluate(`${titleField}.value === "Example の月間コミット数"`), "fill blank title");
    assert.deepEqual(await newIssue.evaluate("window.titleEdits"), ["Example の月間コミット数", "", "Example の月間コミット数"]);
    assert.equal(await newIssue.evaluate(`${bodyField}.value`), japanese);
    assert.equal(await newIssue.evaluate("document.getElementById('issue-steps').value"), "Reproduction steps");
    assert.equal(await newIssue.evaluate("document.getElementById('other-field').value"), "Unrelated data");
    assert.equal(await newIssue.evaluate("window.created"), 0);
    await newIssue.evaluate(`${bodyField}.hidden = true; document.getElementById('issue-steps').hidden = true;`);
    await waitFor(() => newIssue.evaluate("!document.getElementById('kosaji-comment-ai')"), "Issue body preview hides the polish toolbar");

    const issuesUrl = "https://github.com/kosaji-synthetic/comment-ai/issues";
    const issues = await browser.page(issuesUrl, { [issuesUrl]: "<!doctype html><html><body><textarea id='unrelated'>Unrelated</textarea></body></html>" });
    assert.equal(await issues.evaluate("!!document.getElementById('kosaji-comment-ai')"), false);
    await issues.evaluate(`document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(issueForm)})`);
    await waitFor(() => issues.evaluate("document.getElementById('kosaji-comment-ai')?.textContent.includes('Suggest title')"), "Issue creation dialog opens in the issue list");
    await issues.evaluate("document.querySelector('[data-testid=issue-create-pane-container]').remove()");
    await waitFor(() => issues.evaluate("!document.getElementById('kosaji-comment-ai')"), "Issue creation dialog closes");

    const legacyUrl = "https://github.com/kosaji-synthetic/comment-ai/issues/new";
    const legacy = await browser.page(legacyUrl, { [legacyUrl]: "<!doctype html><html><body><form><input id='issue_title'><textarea id='issue_body' name='issue[body]'>Example issue body</textarea></form></body></html>" });
    await waitFor(() => legacy.evaluate("document.getElementById('issue_body').previousElementSibling?.id === 'kosaji-comment-ai'"), "legacy Issue body toolbar");
    assert.match(await legacy.evaluate("document.getElementById('kosaji-comment-ai').textContent"), /Suggest title/);

    const reloadOptions = async (condition, label) => {
      // Page.reload can return while the old document still reports complete.
      await options.evaluate("document.kosajiBeforeReload = true");
      await options.reload();
      await waitFor(() => options.evaluate(`!document.kosajiBeforeReload && document.readyState === 'complete' && (${condition})`), label);
    };
    await reloadOptions(`${modelReady} &&
      document.getElementById('comment-ai-provider')?.value === 'claude' &&
      document.getElementById('comment-ai-model')?.value === 'sonnet'`, "model preference survives reload");
    await enterModel("");
    await click(browser, options, "Save model", "#comment-ai");
    await waitFor(() => options.evaluate("document.getElementById('comment-ai-model-status').textContent.includes('CLI default')"), "CLI default restored");
    await legacy.evaluate(`document.getElementById("issue_body").value = ${JSON.stringify(draft)}; ${guidance}.value = "cli default";`);
    await click(browser, legacy, "Polish issue body");
    await waitFor(() => legacy.evaluate(`Boolean(${preview})`), "blank model omits the CLI flag");

    // Chrome cannot revoke the required permission in this disposable manifest.
    await click(browser, options, "Disconnect", "#comment-ai");
    const permissionRemaining = `${disconnectReady} && document.getElementById('comment-ai-settings-status')?.textContent.includes('may still allow native messaging')`;
    await waitFor(() => options.evaluate(permissionRemaining), "incomplete permission removal explained");
    assert.equal(await options.evaluate("document.getElementById('comment-ai-disconnect').disabled"), false);
    assert.equal(await options.evaluate("chrome.storage.local.get('kosajiGithubCommentAiProvider').then(value => Object.keys(value).length)"), 0);
    await waitFor(() => legacy.evaluate(`!${preview}`), "clearing the provider closes the preview");
    await reloadOptions(permissionRemaining, "remaining permission still visible after reload");

    assert.equal(browser.fixtureErrors.length, 0);
    process.stdout.write("GitHub Comment AI passed in isolated Chrome with the installed native helper and a synthetic CLI. No comments were posted.\n");
  } finally {
    await browser?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
