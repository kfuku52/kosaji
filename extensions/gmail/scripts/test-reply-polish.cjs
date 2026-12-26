"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { launchExtension, waitFor, stubClipboard } = require("../../../packages/shared/extension-browser.cjs");

const polishButton = ".kosaji-polish";
const preview = ".kosaji-polish-preview";
const original = "承知しました。\n日時は［要確認：日時］です。";
const revised = "承知いたしました。\n日時は［要確認：日時］です。";
const history = '<div dir="ltr" class="gmail_attr">2026年12月24日(木) 10:30 送信者 &lt;<a href="mailto:sender@example.test">sender@example.test</a>&gt;:<br></div><blockquote class="gmail_quote">Private quote</blockquote>';
const thread = `<h2 class="hP">Private subject</h2>
  <div class="adn" data-message-id="original">
    <span class="gD" email="sender@example.test">Sender</span>
    <div class="a3s">Private received mail</div>
    <input name="to" value="sender@example.test">
    <input name="cc" value="cc@example.test">
    <input name="bcc" value="bcc@example.test">
    <div id="attachment">notes.pdf</div>
    <div role="textbox" contenteditable="true" g_editable="true"><div>承知しました。</div><div>日時は<span style="color:#c5221f;font-weight:700">［要確認：日時］</span>です。</div><div><br><span class="gmail_signature_prefix">-- </span><br><div class="gmail_signature">Private signature</div></div>${history}</div>
    <div role="textbox" contenteditable="true">Auxiliary input</div>
    <button id="send" onclick="window.sent++">Send</button>
  </div>`;
const other = '<h2 class="hP">Other thread</h2><div class="adn" data-message-id="other"><div class="a3s">Other mail</div><div role="textbox" contenteditable="true" g_editable="true">Other draft</div></div>';
const fixture = `<!doctype html><html><body>
  <a id="account" href="https://accounts.google.com/" data-email="owner@example.test">Account</a>
  <button id="original-thread">Original thread</button><button id="other-thread">Other thread</button>
  <main>${thread}</main><script>
    window.sent = 0;
    document.querySelector('#original-thread').onclick = () => {
      location.hash = '#inbox/original'; document.querySelector('main').innerHTML = ${JSON.stringify(thread)};
    };
    document.querySelector('#other-thread').onclick = () => {
      location.hash = '#inbox/other'; document.querySelector('main').innerHTML = ${JSON.stringify(other)};
    };
  </script></body></html>`;

async function click(browser, page, selector) {
  const point = await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
    el.scrollIntoView(); const rect = el.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browser.cdp.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, page.sessionId);
  }
}

async function main() {
  const browser = await launchExtension(path.resolve(__dirname, ".."));
  try {
    let worker;
    await waitFor(async () => {
      worker = (await browser.cdp.send("Target.getTargets")).targetInfos.find(target => target.type === "service_worker" && target.url.startsWith(browser.extensionUrl));
      return worker;
    }, "extension worker");
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    const workerEval = script => browser.cdp.evaluate(script, sessionId);
    await waitFor(() => workerEval("typeof chrome !== 'undefined' && !!chrome.runtime?.onMessage"), "worker APIs");
    await workerEval(`chrome.permissions.contains = (_, done) => done(true);
      chrome.runtime.connectNative = () => {
        let receive;
        return { onMessage: { addListener(fn) { receive = fn; } }, onDisconnect: { addListener() {} }, disconnect() {},
          postMessage(request) { globalThis.latest = request; globalThis.complete = (body, error) => { globalThis.complete = null;
            receive(error ? { id: request.id, ok: false, error } : { id: request.id, ok: true, polishProtocol: 1, body }); }; }
        };
      };
    `);
    const base = "https://mail.google.com/mail/u/0/", page = await browser.page(`${base}#inbox/original`, { [base]: fixture });
    const evaluate = script => page.evaluate(script);
    const visiblePreview = () => evaluate(`!!document.querySelector('${preview}')`);
    const ready = () => evaluate(`document.querySelector('${polishButton}')?.disabled === false`);
    const apply = `${preview} button:first-of-type`;
    const copy = `${preview} button:nth-of-type(2)`;
    const enabledApply = () => evaluate(`document.querySelector('${apply}')?.disabled === false`);
    const disabledApply = () => evaluate(`document.querySelector('${apply}')?.disabled === true`);
    const start = async () => {
      await waitFor(ready, "polish button ready");
      await click(browser, page, polishButton);
      await waitFor(() => workerEval("typeof globalThis.complete === 'function'"), "pending polish");
    };
    const complete = async (body = revised) => workerEval(`globalThis.complete(${JSON.stringify(body)}); true`);
    const contents = () => evaluate("document.querySelector('[contenteditable]').innerHTML");
    const initial = await contents();
    const footer = ".gmail_signature_prefix, .gmail_signature, .gmail_attr, .gmail_quote";
    await evaluate(`window.footer = [...document.querySelectorAll(${JSON.stringify(footer)})]; true`);
    await waitFor(ready, "original reply controls");
    await evaluate(`window.tools = document.querySelector('.kosaji-draft-tools');
      document.body.append(window.tools); true`);
    await waitFor(() => evaluate("document.querySelector('.adn > .kosaji-draft-tools') === window.tools"), "moved controls return to the original message");
    await evaluate("document.querySelector('.a3s').hidden = true");
    await waitFor(() => evaluate("!window.tools.isConnected"), "collapsed message hides reply tools");
    await evaluate("document.querySelector('.a3s').hidden = false");
    await waitFor(() => evaluate("window.tools.isConnected"), "expanded message restores the same reply tools");
    await start();
    const request = await workerEval("globalThis.latest");
    assert.equal(request.type, "polish");
    assert.equal(request.draftBody, original);
    assert.doesNotMatch(JSON.stringify(request), /Private|sender@example|notes\.pdf/);
    assert.deepEqual(Object.keys(request).sort(), ["draftBody", "effort", "id", "instructions", "model", "provider", "type", "version"]);
    await complete();
    await waitFor(enabledApply, "safe preview");
    assert.equal(await contents(), initial);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('${preview} textarea'), field => field.value)`), [original, revised]);
    await evaluate(`window.firstPreview = document.querySelector('${preview}');
      window.firstPreview.querySelectorAll("textarea")[1].remove(); true`);
    await waitFor(() => evaluate(`!window.firstPreview.isConnected && document.querySelectorAll('${preview} textarea').length === 2`),
      "removed suggestion field is restored from the existing result");
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('${preview} textarea'), field => field.value)`), [original, revised]);
    await evaluate(`document.querySelector('[contenteditable]').addEventListener("focus", () => {
      document.body.append(document.querySelector('${preview}'));
    }, { once: true }); true`);
    await click(browser, page, apply);
    assert.equal(await contents(), initial);
    await waitFor(() => evaluate(`document.querySelectorAll('.kosaji-draft-tools > ${preview}').length === 1`), "original suggestion restored after focus");
    await evaluate("document.querySelector('[contenteditable]').firstChild.textContent = 'Gmail-side change'; true");
    await waitFor(disabledApply, "programmatic changes invalidate the preview state");
    const edited = await contents();
    assert.equal(await evaluate(`document.querySelector('${copy}').textContent`), "Copy suggestion");
    const clipboard = await stubClipboard(browser, page);
    assert.equal(await clipboard("!!globalThis.KosajiReplyDraft"), true);
    await click(browser, page, copy);
    await waitFor(() => evaluate(`document.querySelector('${preview} [role=status]')?.textContent === 'Suggestion copied.'`), "copy confirmation");
    assert.deepEqual(await clipboard("copies"), [revised]);
    await clipboard("globalThis.denyCopy = true");
    await click(browser, page, copy);
    await waitFor(() => evaluate(`document.querySelector('${preview} [role=status]')?.textContent.includes('Ctrl+C')`), "manual suggestion copy");
    assert.equal(await evaluate(`document.activeElement === document.querySelectorAll('${preview} textarea')[1] &&
      document.activeElement.selectionStart === 0 && document.activeElement.selectionEnd === document.activeElement.value.length`), true);
    assert.deepEqual(await clipboard("copies"), [revised]);
    assert.equal(await contents(), edited);
    assert.equal(await disabledApply(), true);
    await evaluate("document.querySelector('[contenteditable]').firstChild.textContent = '承知しました。'; true");
    await waitFor(enabledApply, "matching original body re-enables apply");
    await click(browser, page, apply);
    await waitFor(() => evaluate("document.querySelector('[contenteditable]').innerText.startsWith('承知いたしました。')"), "revised text inserted");
    assert.equal(await evaluate(`[...document.querySelectorAll(${JSON.stringify(footer)})].every((node, i) => node === window.footer[i]) && window.footer.every(node => node.isConnected)`), true, await contents());
    assert.ok((await contents()).endsWith(history));
    assert.equal(await evaluate("getComputedStyle(document.querySelector('[contenteditable] span')).color"), "rgb(197, 34, 31)");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('main input')].map(input => input.value)"), ["sender@example.test", "cc@example.test", "bcc@example.test"]);
    assert.equal(await evaluate("document.querySelector('#attachment').textContent"), "notes.pdf");
    assert.equal(await evaluate("document.execCommand('undo')"), true);
    assert.equal(await contents(), initial);

    await evaluate(`document.querySelector('[contenteditable]').innerHTML = '<div><br></div>${history}'; true`);
    await waitFor(() => evaluate(`document.querySelector('${polishButton}')?.disabled === true`), "expanded history alone leaves Polish disabled");

    await evaluate(`document.querySelector('[contenteditable]').innerHTML = '14時に伺います。<div class="gmail_signature">Signature</div>'; true`);
    await start();
    await complete("15時にお伺いします。");
    await waitFor(() => evaluate(`document.querySelector('${preview} p')?.textContent.includes('Numbers')`), "changed numbers require manual review");
    assert.equal(await disabledApply(), true);
    await start();
    await complete("14時にお伺いします。");
    await waitFor(enabledApply, "plain text before a signature can be polished");
    await click(browser, page, apply);
    await waitFor(() => evaluate("document.querySelector('[contenteditable]').innerText.startsWith('14時にお伺いします。')"), "plain text replacement");
    assert.equal(await evaluate("document.querySelector('.gmail_signature')?.textContent"), "Signature");

    await click(browser, page, "#original-thread");
    await start();
    await evaluate("const editor = document.querySelector('[contenteditable]'); editor.firstChild.textContent = '手動で追記'; editor.dispatchEvent(new InputEvent('input', { bubbles: true })); true");
    await complete();
    await waitFor(disabledApply, "edits disable applying a stale preview");
    assert.match(await contents(), /手動で追記/);

    await evaluate(`document.querySelector('[contenteditable]').firstChild.innerHTML = '<a href="https://example.test/">リンク</a><span style="display:none">Private hidden draft text</span>'; true`);
    await start();
    assert.doesNotMatch((await workerEval("globalThis.latest")).draftBody, /Private hidden draft text/);
    await complete("こちらのリンクをご覧ください。［要確認：日時］");
    await waitFor(() => evaluate(`document.querySelector('${preview} p')?.textContent.includes('preserve the format')`), "formatted draft is copy-only");
    assert.match(await contents(), /https:\/\/example.test/);

    await click(browser, page, "#original-thread");
    await start();
    await click(browser, page, "#other-thread");
    await complete();
    assert.equal(await visiblePreview(), false);
    assert.match(await contents(), /Other draft/);
    await click(browser, page, "#original-thread");
    await waitFor(disabledApply, "background preview returns to the original message without replacing a recreated draft");
    assert.equal(await contents(), initial);
    await start();
    await click(browser, page, "#other-thread");
    await workerEval("globalThis.complete(null, 'timeout'); true");
    await click(browser, page, "#original-thread");
    await waitFor(() => evaluate("document.querySelector('.kosaji-draft-tools [role=status]')?.textContent.includes('timed out')"), "failure is shown after returning to the original message");
    assert.equal(await visiblePreview(), true, "a failed retry retains the previous preview");
    await evaluate("document.querySelector('h2.hP').textContent = 'Different subject'; true");
    await waitFor(async () => !(await visiblePreview()), "changed source subject hides the previous preview");
    await click(browser, page, "#original-thread");
    await waitFor(visiblePreview, "original subject restores the matching preview");
    await evaluate("document.querySelector('#account').dataset.email = 'other@example.test'; true");
    await waitFor(async () => !(await visiblePreview()), "account change hides the original preview");
    assert.equal(await evaluate("window.sent"), 0);
    assert.deepEqual(browser.fixtureErrors, []);
    process.stdout.write("Reply polish browser checks passed: explicit preview, clipboard, protected fields, undo, edits, rich text, background navigation and account isolation.\n");
  } finally { await browser.close(); }
}
if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
