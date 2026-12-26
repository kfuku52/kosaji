"use strict";
const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const { launchExtension, waitFor, delay } = require("../../../packages/shared/extension-browser.cjs");
const recipient = "alex.taylor+archive@example.com";
function compose(id, pending = "") {
  return `<div role="dialog" id="${id}"><div name="to"><span email="reader@example.test">Reader</span><input name="to"></div><div name="bcc"><div role="listbox" aria-multiselectable="true" aria-orientation="horizontal"><span role="option" email="someone.else@example.com" data-name="Alex Taylor" aria-label="Alex Taylor (example.com)"><span>${recipient}</span></span><input role="combobox" name="bcc" value="${pending}"></div><div role="listbox" aria-multiselectable="false" aria-orientation="horizontal"><span role="option" data-hovercard-id="${recipient}">${recipient}</span></div></div><input name="subjectbox"><div role="textbox" aria-label="Message Body" contenteditable="true" style="min-height:30px">Synthetic draft</div><button type="button" data-send="${id}" aria-label="Send">Send</button></div>`;
}
async function checkInboxHold(gmail, options) {
  const held = "[data-kosaji-inbox-guard-held-new-row]";
  const load = "[data-kosaji-inbox-guard-load-new-rows]";
  const count = "[data-kosaji-inbox-guard-new-row-count]";
  const setGuard = async enabled => {
    await options.evaluate(`(async () => {
      const { kosajiInboxGuardOptions } = await chrome.storage.sync.get("kosajiInboxGuardOptions");
      await chrome.storage.sync.set({ kosajiInboxGuardOptions: {
        ...kosajiInboxGuardOptions, enabled: ${enabled}, holdNewRowsUntilLoaded: true
      } });
    })()`);
    const status = enabled ? "active" : "disabled";
    await waitFor(() => gmail.evaluate(`document.documentElement.dataset.kosajiInboxGuardStatus === "${status}"`), status + " inbox guard");
  };
  await setGuard(false);
  await gmail.evaluate(`document.body.insertAdjacentHTML("beforeend",
    '<table><tbody id="inbox"><tr class="zA" hidden data-legacy-thread-id="hidden"><td>Collapsed</td></tr>' +
    '<tr class="zA" data-legacy-thread-id="base"><td>Existing</td></tr></tbody></table>')`);
  await setGuard(true);
  await gmail.evaluate(`document.querySelector("#inbox tr").insertAdjacentHTML("afterend",
    '<tr class="zA" id="one" data-legacy-thread-id="one"><td>First</td></tr>' +
    '<tr class="zA" id="two" data-legacy-thread-id="two"><td>Second</td></tr>')`);
  await waitFor(() => gmail.evaluate(`document.querySelectorAll("${held}").length === 2`), "held inbox rows");
  assert.equal(await gmail.evaluate("document.querySelector('#one').getClientRects().length"), 0);
  const previousLabel = await gmail.evaluate(`document.querySelector("${count}").textContent`);
  await gmail.evaluate(`(() => {
    const copy = document.querySelector("#one").cloneNode(true);
    copy.id = "copy";
    copy.dataset.legacyThreadId = "bottom";
    document.querySelector("#inbox").append(copy);
    document.querySelector("#one").dataset.legacyThreadId = "recycled";
  })()`);
  await waitFor(() => gmail.evaluate(`document.querySelectorAll("${held}").length === 1`), "recycled and cloned rows released");
  assert.equal(await gmail.evaluate(`document.querySelector("${held}").id`), "two");
  assert.notEqual(await gmail.evaluate(`document.querySelector("${count}").textContent`), previousLabel);
  await gmail.evaluate(`document.querySelector("${load}").click()`);
  assert.equal(await gmail.evaluate(`!!document.querySelector("${held},${load}")`), false);
  assert.equal(await gmail.evaluate("document.querySelector('#two').getClientRects().length > 0"), true);
  await gmail.evaluate(`(() => {
    const inbox = document.querySelector("#inbox");
    for (let i = 0; i < 1000; i++) inbox.append(document.createComment("redraw"));
    inbox.insertAdjacentHTML("afterbegin", '<tr class="zA" data-legacy-thread-id="third"><td>Third</td></tr>');
  })()`);
  await waitFor(() => gmail.evaluate(`!!document.querySelector("${load}")`), "inbox hold after a large redraw");
  await gmail.evaluate(`document.querySelector("${load}").remove()`);
  await waitFor(() => gmail.evaluate(`!document.querySelector("${held},${count}")`), "release after Load disappears");
}

async function main() {
  const browser = await launchExtension(resolve(__dirname, ".."));
  try {
    const options = await browser.page(`${browser.extensionUrl}/src/options.html`);
    await waitFor(() => options.evaluate("!document.querySelector('#copy-rules-add-rule').disabled"), "Copy Rules settings initialization");
    await options.evaluate(`document.querySelector('#copy-rules-add-rule').click(); const input = document.querySelector('#copy-rules-list [data-field="recipient"]'); input.value=${JSON.stringify(recipient)}; input.dispatchEvent(new Event('input',{bubbles:true})); const guard=document.querySelector('#copy-rules-guard-before-send'); guard.checked=true; guard.dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('#copy-rules-save').click()`);
    await waitFor(() => options.evaluate(`chrome.storage.sync.get('copyRulesForGmailSettings').then(value => value.copyRulesForGmailSettings?.rules[0]?.recipient === ${JSON.stringify(recipient)} && value.copyRulesForGmailSettings.guardBeforeSend)`), "Copy Rules storage write");
    await options.reload();
    await waitFor(() => options.evaluate(`document.querySelector('#copy-rules-list [data-field="recipient"]')?.value === ${JSON.stringify(recipient)}`), "Copy Rules persistence");

    const otherOptions = await browser.page(`${browser.extensionUrl}/src/options.html`);
    await waitFor(() => otherOptions.evaluate("!document.querySelector('#save').disabled"), "second guard settings page");
    await options.evaluate(`(() => {
      const enabled = document.querySelector('#senderRulesEnabled');
      enabled.checked = true;
      enabled.dispatchEvent(new Event('change', { bubbles: true }));
      const senders = document.querySelector('#trustedSenders');
      senders.value = 'synced@example.test';
      senders.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#save').click();
    })()`);
    await waitFor(() => otherOptions.evaluate("document.querySelector('#trustedSenders').value === 'synced@example.test' && !document.querySelector('#save').disabled"), "sharded settings sync between actual extension pages");
    await waitFor(() => options.evaluate("!document.querySelector('#save').disabled"), "own settings save without conflict");
    await options.evaluate(`(() => {
      const senders = document.querySelector('#trustedSenders');
      senders.value = 'unsaved@example.test';
      senders.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await otherOptions.evaluate(`(() => {
      const confirm = document.querySelector('#confirmUnreadDeletes');
      confirm.checked = true;
      confirm.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#save').click();
    })()`);
    await waitFor(() => options.evaluate("document.querySelector('#status').textContent.includes('Settings changed in another tab')"), "external settings conflict");
    assert.equal(await options.evaluate("document.querySelector('#trustedSenders').value"), "unsaved@example.test", "a settings conflict must preserve local edits");
    assert.equal(await options.evaluate("document.querySelector('#save').disabled"), true, "a stale settings page must stop writing");

    const replyFixtureUrl = pathToFileURL(resolve(__dirname, "../test/fixtures/gmail-reply-subject.html")).href;
    for (const flags of ["", "?subject=off", "?quotes=off", "?copy=off"]) {
      const replyFixture = await browser.page(`${replyFixtureUrl}${flags}`);
      await waitFor(() => replyFixture.evaluate("!!document.documentElement.dataset.fixtureResult"), "reply integration fixture");
      assert.equal(await replyFixture.evaluate("document.documentElement.dataset.fixtureResult"), "pass", await replyFixture.evaluate("document.querySelector('#result').textContent"));
    }
    const url = "https://mail.google.com/mail/u/0/";
    const html = `<!doctype html><html><body>${compose("first")}${compose("second", recipient)}<script>
      window.sent={first:0,second:0}; window.commit={first:true,second:false}; window.attempts={first:0,second:0};
      document.addEventListener('keydown',event=>{
        const input=event.target, root=input.closest('[role="dialog"]');
        if(event.key!=='Enter'||input.name!=='bcc'||!root||!input.value)return;
        window.attempts[root.id]++;
        if(!window.commit[root.id])return;
        const chip=document.createElement('span');chip.setAttribute('email',input.value);chip.textContent=input.value;input.before(chip);input.value='';
      });
      document.addEventListener('click',event=>{const id=event.target.dataset.send;if(id)window.sent[id]++;});
    </script></body></html>`;
    const gmail = await browser.page(url, { [url]: html });
    await waitFor(() => gmail.evaluate("document.documentElement.getAttribute('data-kosaji-copy-rules') === 'active'"), "real manifest content scripts");
    await waitFor(() => gmail.evaluate(`!!document.querySelector('#first [email="${recipient}"]')`), "committed recipient despite misleading display name");
    assert.equal(await gmail.evaluate(`!!document.querySelector('#second [email="${recipient}"]')`), false);
    await waitFor(() => gmail.evaluate("window.attempts.second === 3"), "bounded automatic recipient retries");
    await delay(1600);
    assert.equal(await gmail.evaluate("window.attempts.second"), 3, "automatic retries must stop despite compose mutations");
    assert.equal(await gmail.evaluate("window.attempts.first"), 1, "PeopleKit's committed chip must be recognized after one addition");
    assert.equal(await gmail.evaluate(`document.querySelectorAll('#first [email="${recipient}"]').length`), 1);
    await gmail.evaluate("document.querySelector('#first [data-send]').click(); document.querySelector('#second [data-send]').click()");
    await waitFor(() => gmail.evaluate("window.sent.first === 1"), "verified send replay");
    await delay(1000); // Covers the two bounded recipient commit waits.
    assert.equal(await gmail.evaluate("window.sent.second"), 0, "pending address must not authorize send");
    assert.equal(await gmail.evaluate("document.querySelector('#second input[name=bcc]').value"), recipient);
    const point = await gmail.evaluate("(() => { const button = document.querySelector('#second [data-send]'); button.scrollIntoView(); const r = button.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
    for (const modifiers of [8, 2, 4, 1]) {
      await browser.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1, modifiers }, gmail.sessionId);
      await browser.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1, modifiers }, gmail.sessionId);
      await delay(1000);
      assert.equal(await gmail.evaluate("window.sent.second"), 0, "modified click must not bypass the missing-BCC guard");
    }
    await gmail.evaluate(`window.commit.second=true; document.querySelector('#second div[name=bcc]').innerHTML='<input name="bcc">'; document.querySelector('#second [data-send]').click()`);
    await waitFor(() => gmail.evaluate("window.sent.second === 1"), "verification after Gmail replaces recipient UI");
    assert.equal(await gmail.evaluate(`document.querySelectorAll('#first [email="${recipient}"]').length`), 1, "second compose must not duplicate first recipient");
    const blocked = await options.evaluate("chrome.i18n.getMessage('copy_rules_could_not_verify')");
    await gmail.evaluate(`(() => {
      const draft = document.querySelector('#first');
      draft.querySelector('div[name=bcc]').innerHTML = '<input name="bcc">';
      window.addEventListener('keydown', () => {
        draft.querySelector('[contenteditable]').textContent = 'Edited during verification';
      }, { once: true });
      draft.querySelector('[data-send]').click();
    })()`);
    await waitFor(() => gmail.evaluate(`document.getElementById('kosaji-copy-rules-status')?.textContent === ${JSON.stringify(blocked)}`), "edited draft blocked after BCC verification");
    assert.equal(await gmail.evaluate("window.sent.first"), 1, "a changed draft needs another send gesture");
    await gmail.evaluate("document.querySelector('#first [data-send]').click()");
    assert.equal(await gmail.evaluate("window.sent.first"), 2, "a fresh send gesture can use the verified chip");
    await gmail.evaluate(`(() => {
      const draft = document.querySelector('#first');
      const body = draft.querySelector('[contenteditable]');
      const quote = document.createElement('blockquote');
      quote.innerHTML = '<button type="button" aria-label="Send">Send</button>';
      quote.firstChild.addEventListener('click', () => { window.quotedSend = true; });
      body.append(quote);
      draft.querySelector('div[name=bcc]').innerHTML = '<input name="bcc">';
      window.repeatedShortcuts = 0;
      document.addEventListener('keydown', event => {
        if (event.repeat && event.key === 'Enter') window.repeatedShortcuts++;
      });
      window.repeatShortcut = (target, modifiers) => target.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', ...modifiers, repeat: true, bubbles: true, cancelable: true
      }));
      body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      repeatShortcut(draft.querySelector('input[name=bcc]'), { ctrlKey: true });
    })()`);
    await waitFor(() => gmail.evaluate("window.sent.first === 3"), "verified shortcut chooses the actual compose toolbar");
    assert.equal(await gmail.evaluate("repeatShortcut(document.querySelector('#first [contenteditable]'), { metaKey: true })"),
      false, "holding the shortcut after confirmation must not send again");
    assert.equal(await gmail.evaluate("window.repeatedShortcuts"), 0, "Gmail must never handle repeats during verification");
    assert.equal(await gmail.evaluate("!!window.quotedSend"), false, "a quoted Send control must never be activated");
    await gmail.evaluate(`(() => {
      const draft = document.querySelector('#first');
      const row = draft.querySelector('div[name=bcc]');
      const old = row.cloneNode(true);
      old.hidden = true;
      row.before(old);
      row.innerHTML = '<input name="bcc">';
      row.addEventListener('keydown', () => {
        draft.querySelector('[name=to] [email]').setAttribute('email', 'replacement@example.test');
      }, { once: true });
      draft.querySelector('[data-send]').click();
    })()`);
    await waitFor(() => gmail.evaluate(`document.getElementById('kosaji-copy-rules-status')?.textContent === ${JSON.stringify(blocked)}`),
      "changed To during Bcc verification");
    assert.equal(await gmail.evaluate("window.sent.first"), 3, "old recipient rows and a changed To must not authorize a send");
    const diagnostics = await otherOptions.evaluate("KosajiDiagnostics.collectReport({chromeApi:chrome,guardApi:Kosaji,copyRulesApi:KosajiCopyRules})");
    assert.match(diagnostics, /Responsive Gmail tabs: 1/);
    for (const privateValue of [recipient, "synced@example.test", "Synthetic draft"]) {
      assert.equal(diagnostics.includes(privateValue), false, "runtime diagnostics must exclude addresses and draft content");
    }
    const popup = await browser.page(`${browser.extensionUrl}/src/popup.html`);
    await waitFor(() => popup.evaluate("!document.querySelector('#reply-view-enabled').disabled"), "popup guard controls");
    await popup.evaluate(`(() => {
      const set = chrome.storage.sync.set.bind(chrome.storage.sync);
      window.guardWrites = [];
      chrome.storage.sync.set = (entries, done) => {
        window.guardWrites.push(Object.keys(entries));
        return set(entries, done);
      };
      document.querySelector('#reply-view-enabled').click();
    })()`);
    await waitFor(() => popup.evaluate("window.guardWrites.length && !document.querySelector('#reply-view-enabled').disabled"), "quick toggle save");
    assert.deepEqual(await popup.evaluate("window.guardWrites"), [["kosajiInboxGuardOptions"]]);
    await waitFor(() => otherOptions.evaluate("!document.getElementById('autoExpandQuotedText').checked"), "popup settings sync");
    assert.equal(await otherOptions.evaluate("document.querySelector('#trustedSenders').value"), "synced@example.test");
    assert.equal(await options.evaluate("document.querySelector('#trustedSenders').value"), "unsaved@example.test");
    await checkInboxHold(gmail, otherOptions);
    assert.equal(browser.fixtureErrors.length, 0);
    process.stdout.write("Loaded extension passed: settings persistence, cross-page sync/conflicts, reply/quote/BCC integration and independent opt-outs, PeopleKit chip/suggestion separation, bounded automatic retries, multiple compose windows, send protection, recipient UI replacement, and privacy-safe runtime diagnostics.\n");
  } finally { await browser.close(); }
}
main().catch((error) => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
