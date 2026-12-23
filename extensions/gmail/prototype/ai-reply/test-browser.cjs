"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const { build } = require("./build.cjs");
const { launchExtension, waitFor, delay } = require("../../../../packages/shared/extension-browser.cjs");
async function click(browser, page, selector) {
  const point = await page.evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView(); const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  for (const type of ["mousePressed", "mouseReleased"]) await browser.cdp.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, page.sessionId);
}
async function main() {
  const dist = path.resolve(__dirname, "../../dist");
  fs.mkdirSync(dist, { recursive: true });
  const directory = fs.mkdtempSync(path.join(dist, "ai-reply-browser-"));
  let browser;
  try {
    build(directory);
    browser = await launchExtension(directory);
    let worker;
    await waitFor(async () => {
      const { targetInfos } = await browser.cdp.send("Target.getTargets");
      worker = targetInfos.find(t => t.type === "service_worker" && t.url.startsWith(browser.extensionUrl)); return worker;
    }, "prototype background worker");
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    await browser.cdp.send("Runtime.enable", {}, sessionId);
    await waitFor(() => browser.cdp.evaluate("typeof chrome !== 'undefined' && !!chrome.runtime?.connectNative", sessionId), "worker runtime initialization");
    await browser.cdp.evaluate(`globalThis.requests=[]; globalThis.pendingReply=null; chrome.runtime.connectNative=()=>{
      let receive, disconnected; return { onMessage:{addListener(fn){receive=fn;}}, onDisconnect:{addListener(fn){disconnected=fn;}},
      postMessage(request){ globalThis.requests.push(request); if(request.type==='status')receive({id:request.id,ok:true,providers:{codex:true,claude:true,copilot:true}}); else globalThis.pendingReply=()=>receive(globalThis.replyError?{id:request.id,ok:false,error:globalThis.replyError}:{id:request.id,ok:true,body:'ありがとうございます。\\n火曜日の予定を確認してご連絡します。'}); }, disconnect(){} }; };`, sessionId);
    const options = await browser.page(`${browser.extensionUrl}/src/ai-reply/options.html`);
    await waitFor(() => options.evaluate("!document.querySelector('#save').disabled"), "prototype options initialization");
    assert.equal(await options.evaluate("document.querySelectorAll('select[id$=\"-model\"]').length"), 3);
    assert.equal(await options.evaluate("document.querySelectorAll('input[id$=\"-model\"]').length"), 0);
    // Each provider retains its own selections; changing model removes an
    // unsupported effort instead of passing it to the CLI.
    await options.evaluate(`const model=document.querySelector('#claude-model'), effort=document.querySelector('#claude-effort'); model.value='sonnet'; model.dispatchEvent(new Event('change',{bubbles:true})); effort.value='xhigh'; model.value='claude-sonnet-4-6'; model.dispatchEvent(new Event('change',{bubbles:true}));`);
    assert.equal(await options.evaluate("document.querySelector('#claude-effort').value"), "");
    assert.equal(await options.evaluate("Array.from(document.querySelector('#claude-effort').options).some(o=>o.value==='xhigh')"), false);
    await options.evaluate("document.querySelector('#claude-model').value='claude-haiku-4-5'; document.querySelector('#claude-model').dispatchEvent(new Event('change',{bubbles:true}))");
    assert.equal(await options.evaluate("document.querySelector('#claude-effort').options.length"), 1);
    const choices = { codex: { model: "gpt-6.1-sol", effort: "low" }, claude: { model: "sonnet", effort: "medium" }, copilot: { model: "gpt-6-luna", effort: "high" } };
    await options.evaluate(`for(const [p,v] of Object.entries(${JSON.stringify(choices)})){const m=document.querySelector('#'+p+'-model'); m.value=v.model; m.dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('#'+p+'-effort').value=v.effort;} document.querySelector('#save').click();`);
    await waitFor(() => options.evaluate("!document.querySelector('#save').disabled && document.querySelector('#status').textContent.startsWith('保存しました')"), "model and effort save");
    const reopened = await browser.page(`${browser.extensionUrl}/src/ai-reply/options.html`);
    await waitFor(() => reopened.evaluate("!document.querySelector('#save').disabled"), "reopened settings");
    for (const [p, value] of Object.entries(choices)) {
      assert.equal(await reopened.evaluate(`document.querySelector('#${p}-model').value`), value.model);
      assert.equal(await reopened.evaluate(`document.querySelector('#${p}-effort').value`), value.effort);
    }
    await click(browser, options, "#check");
    await waitFor(() => options.evaluate("document.querySelector('#connection').textContent.includes('見つかりました')"), "native status through real service worker");
    const url = "https://mail.google.com/mail/u/0/#inbox/thread-one";
    const html = `<!doctype html><html><body><h2 class="hP">日程の確認</h2><div role="main"><div class="adn" data-message-id="one"><span class="gD" email="sender@example.test">Sender</span><div class="a3s">火曜日は空いていますか？<button aria-label="Reply" id="untrusted-reply"></button></div><button aria-label="Reply" id="reply">Reply</button><div id="draft"></div><button aria-label="Reply" id="reply-footer">Reply</button></div></div><script>
      window.sent=0; document.querySelector('#reply').onclick=()=>{document.querySelector('#draft').innerHTML='<div role="textbox" contenteditable="true" g_editable="true" style="min-height:80px;border:1px solid #ccc"><div class="gmail_signature">Fixture signature</div><blockquote class="gmail_quote">Original quote</blockquote></div><button id="send">Send</button>';document.querySelector('#send').onclick=()=>window.sent++;};
      document.querySelector('#untrusted-reply').onclick=()=>window.sent++;
      document.querySelector('#reply-footer').onclick=document.querySelector('#reply').onclick;
    </script></body></html>`;
    const gmail = await browser.page(url, { [url.split("#")[0]]: html });
    await waitFor(() => gmail.evaluate("!!document.querySelector('.kosaji-draft-tools button')"), "email draft button from actual manifest");
    await click(browser, gmail, ".kosaji-draft-tools button");
    await waitFor(() => browser.cdp.evaluate("!!globalThis.pendingReply", sessionId), "draft request through native boundary");
    const record = await browser.cdp.evaluate("globalThis.requests.at(-1)", sessionId);
    assert.equal(record.provider, "codex"); assert.equal(record.messages[0].body, "火曜日は空いていますか？");
    assert.equal(record.model, choices.codex.model); assert.equal(record.effort, choices.codex.effort);
    await browser.cdp.evaluate("globalThis.pendingReply();globalThis.pendingReply=null", sessionId);
    await waitFor(() => gmail.evaluate("document.querySelector('[contenteditable]').textContent.includes('ありがとうございます')"), "reply insertion");
    assert.equal(await gmail.evaluate("document.querySelector('.gmail_signature').textContent"), "Fixture signature");
    assert.equal(await gmail.evaluate("document.querySelector('.gmail_quote').textContent"), "Original quote");
    assert.equal(await gmail.evaluate("window.sent"), 0);
    // Existing authored text is never overwritten or submitted to the CLI.
    const count = await browser.cdp.evaluate("globalThis.requests.length", sessionId);
    await click(browser, gmail, ".kosaji-draft-tools button"); await delay(200);
    assert.equal(await browser.cdp.evaluate("globalThis.requests.length", sessionId), count);
    assert.match(await gmail.evaluate("document.querySelector('.kosaji-draft-tools [role=status]').textContent"), /入力内容があります/);
    // All provider switches travel through the actual settings/storage boundary.
    for (const provider of ["claude", "copilot"]) {
      await options.evaluate(`document.querySelector('#provider').value=${JSON.stringify(provider)}; document.querySelector('#settings').dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#save').click()`);
      await waitFor(() => gmail.evaluate(`document.querySelector('.kosaji-draft-tools').textContent.includes(${JSON.stringify(provider === "claude" ? "Claude Code" : "GitHub Copilot")})`), "provider change propagation");
      await gmail.evaluate("document.querySelector('[contenteditable]').innerHTML='<div class=\"gmail_signature\">Fixture signature</div>'");
      await click(browser, gmail, ".kosaji-draft-tools button");
      await waitFor(() => browser.cdp.evaluate("!!globalThis.pendingReply", sessionId), "provider draft request");
      assert.equal(await browser.cdp.evaluate("globalThis.requests.at(-1).provider", sessionId), provider);
      assert.equal(await browser.cdp.evaluate("globalThis.requests.at(-1).model", sessionId), choices[provider].model);
      assert.equal(await browser.cdp.evaluate("globalThis.requests.at(-1).effort", sessionId), choices[provider].effort);
      if (provider === "claude") {
        await browser.cdp.evaluate("globalThis.replyError='not_authenticated';globalThis.pendingReply();globalThis.pendingReply=null;globalThis.replyError=null", sessionId);
        await waitFor(() => gmail.evaluate("document.querySelector('.kosaji-draft-tools [role=status]').textContent.includes('claude auth login')"), "Claude login guidance");
        assert.equal(await gmail.evaluate("document.querySelector('[contenteditable]').textContent"), "Fixture signature");
        await click(browser, gmail, ".kosaji-draft-tools button");
        await waitFor(() => browser.cdp.evaluate("!!globalThis.pendingReply", sessionId), "Claude retry after reauthentication");
        await gmail.evaluate("const editor=document.querySelector('[contenteditable]'); editor.textContent='User edit'; editor.dispatchEvent(new InputEvent('input',{bubbles:true}))");
        await browser.cdp.evaluate("globalThis.pendingReply();globalThis.pendingReply=null", sessionId); await delay(100);
        assert.equal(await gmail.evaluate("document.querySelector('[contenteditable]').textContent"), "User edit");
      } else {
        await gmail.evaluate("location.hash='#inbox/other-thread'"); await delay(100);
        await browser.cdp.evaluate("globalThis.pendingReply();globalThis.pendingReply=null", sessionId); await delay(100);
        assert.equal(await gmail.evaluate("document.querySelector('[contenteditable]').textContent"), "Fixture signature");
      }
    }
    assert.equal(await gmail.evaluate("window.sent"), 0);
    // A page cannot force generation with a synthetic button click.
    const previous = await browser.cdp.evaluate("globalThis.requests.length", sessionId);
    await gmail.evaluate("document.querySelector('.kosaji-draft-tools button').click()"); await delay(200);
    assert.equal(await browser.cdp.evaluate("globalThis.requests.length", sessionId), previous);
    // Retain a pre-dropdown model ID and render it as text, never as HTML.
    await browser.cdp.evaluate(`chrome.storage.local.set({kosajiReplyDraftPrototype:{models:{codex:'legacy-<b>model</b>'}}})`, sessionId);
    await waitFor(() => reopened.evaluate("document.querySelector('#codex-model').value==='legacy-<b>model</b>'"), "legacy model setting");
    assert.equal(await reopened.evaluate("document.querySelector('#codex-model b')===null"), true);
    assert.equal(await reopened.evaluate("document.querySelector('#codex-effort').options.length"), 6);
    // Use the clean page after a concurrent external change.
    await reopened.evaluate("document.querySelector('#enabled').checked=false; document.querySelector('#save').click()");
    await waitFor(() => gmail.evaluate("!document.querySelector('.kosaji-draft-tools')"), "module disabled");
    assert.equal(browser.fixtureErrors.length, 0);
    process.stdout.write("Reply Draft loaded-extension checks passed: native messaging, 3 providers, settings, signature/quote preservation, existing text, editing/navigation cancellation and zero sends.\n");
  } finally { await browser?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
}
if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
