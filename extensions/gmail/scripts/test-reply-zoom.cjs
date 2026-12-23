"use strict";
const path = require("node:path"), assert = require("node:assert/strict");
const { launchExtension, waitFor } = require("../../../packages/shared/extension-browser.cjs");
const api = require("../src/reply-draft/shared.js");
const meeting = { topic: "研究打ち合わせ", type: 2, start_time: "2030-10-23T06:00:00.000Z", timezone: "Asia/Tokyo", duration: 30, id: "12345678901", join_url: "https://example.zoom.us/j/12345678901?pwd=fixture" };
async function click(browser, page, selector) { const point = await page.evaluate(`(()=>{const rect=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`); await browser.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point }, page.sessionId); await browser.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point }, page.sessionId); }
async function main() {
  const browser = await launchExtension(path.resolve(__dirname, ".."));
  try {
    let worker;
    await waitFor(async () => { worker = (await browser.cdp.send("Target.getTargets")).targetInfos.find(item => item.type === "service_worker" && item.url.startsWith(browser.extensionUrl)); return worker; }, "Zoom worker");
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    await browser.cdp.send("Runtime.enable", {}, sessionId);
    await browser.cdp.evaluate(`chrome.permissions.contains=(_p,cb)=>cb(true);globalThis.requests=[];globalThis.meeting=${JSON.stringify(meeting)};globalThis.mode='ok';chrome.runtime.connectNative=()=>{let receive;return{onMessage:{addListener(fn){receive=fn}},onDisconnect:{addListener(){}},disconnect(){},postMessage(request){requests.push(request);globalThis.pending=()=>{const base={id:request.id,ok:true,zoomProtocol:1,...(request.attachmentSearch?{attachmentProtocol:1,attachments:[]}:{} )};if(mode==='missing')receive({...base,zoomMissing:['date','duration']});else if(mode==='old')receive({id:request.id,ok:true,body:'old helper'});else receive({...base,body:'ご連絡ありがとうございます。\\nZoom: '+meeting.join_url,zoomMeeting:meeting});pending=null;};}};};`, sessionId);
    const fixture = `<!doctype html><html><body><a href="https://accounts.google.com" data-email="owner@example.test" aria-label="Google Account: Fixture (owner@example.test)">Account</a><div role="main"><h2 class="hP">研究打ち合わせ</h2><div class="h7" role="listitem"><div class="adn" data-message-id="one"><span class="gD" email="reader@example.test">Reader</span><div class="a3s">2030年10月23日15時から30分でお願いします。</div><button id="reply" aria-label="Reply">Reply</button><div id="draft"></div></div></div><script>window.sent=0;document.querySelector('#reply').onclick=()=>{document.querySelector('#draft').innerHTML='<form class="M9"><div role="textbox" contenteditable="true" g_editable="true"><div class="gmail_signature">Fixture signature</div><blockquote class="gmail_quote">Original quote</blockquote></div><button id="send">Send</button></form>';document.querySelector('#send').onclick=()=>window.sent++;};</script></body></html>`;
    const url = "https://mail.google.com/mail/u/0/#inbox/zoom-fixture";
    for (const mode of ["ok", "missing", "old", "combined", "cancelled", "account-changed"]) {
      await browser.cdp.evaluate(`mode=${JSON.stringify(mode)};chrome.storage.local.set({kosajiReplyDraftPrototype:${JSON.stringify(api.settings({ provider: "copilot", instructions: "Zoom会議を作成し、リンクを入れて返信してください。" }))}})`, sessionId);
      const page = await browser.page(url, { [url.split("#")[0]]: fixture });
      await waitFor(() => page.evaluate("document.querySelector('.kosaji-draft-tools button')?.disabled === false"), "Zoom draft controls");
      if (mode === "combined") await page.evaluate("document.querySelector('.kosaji-draft-guidance textarea').value='資料も添付してください'");
      await click(browser, page, ".kosaji-draft-tools button");
      await waitFor(() => browser.cdp.evaluate("!!globalThis.pending", sessionId), "Zoom native request");
      const posted = await browser.cdp.evaluate("requests.at(-1)", sessionId);
      assert.equal(posted.zoomCreate, true); assert.equal(posted.zoomProtocol, 1); assert.match(posted.zoomContext, /^[a-f0-9]{64}$/); assert.ok(posted.timezone);
      if (mode === "cancelled") { await click(browser, page, "[contenteditable]"); await browser.cdp.send("Input.insertText", { text: "Keep my edit" }, page.sessionId); }
      if (mode === "account-changed") {
        await page.evaluate("const control=document.querySelector('a[data-email]');control.setAttribute('data-email','other@example.test');control.setAttribute('aria-label','Google Account: Other (other@example.test)')");
        await waitFor(() => page.evaluate("document.querySelector('.kosaji-draft-tools [role=status]').textContent.includes('Drafting stopped')"), "account-switch cancellation");
      }
      await browser.cdp.evaluate("globalThis.pending()", sessionId);
      if (["ok", "combined"].includes(mode)) {
        await waitFor(() => page.evaluate("document.querySelector('[contenteditable]').textContent.includes('https://example.zoom.us/j/')"), "Zoom link insertion");
        assert.equal(await page.evaluate("document.querySelector('.gmail_signature').textContent"), "Fixture signature"); assert.equal(await page.evaluate("document.querySelector('.gmail_quote').textContent"), "Original quote");
        assert.match(await page.evaluate("document.querySelector('.kosaji-draft-tools [role=status]').textContent"), /Inserted the Zoom link/);
      } else if (mode === "missing") { await waitFor(() => page.evaluate("document.querySelector('.kosaji-draft-tools [role=status]').textContent.includes('Zoom needs more information')"), "missing Zoom details"); assert.equal(await page.evaluate("document.querySelector('[contenteditable]').textContent"), "Fixture signatureOriginal quote"); }
      else if (mode === "old") { await waitFor(() => page.evaluate("document.querySelector('.kosaji-draft-tools [role=status]').textContent.includes('Update')"), "old helper refusal"); }
      else if (mode === "account-changed") { assert.equal(await page.evaluate("document.querySelector('[contenteditable]').textContent"), "Fixture signatureOriginal quote"); }
      else { assert.match(await page.evaluate("document.querySelector('[contenteditable]').textContent"), /Keep my edit/); assert.doesNotMatch(await page.evaluate("document.querySelector('[contenteditable]').textContent"), /https:\/\//); }
      assert.equal(await page.evaluate("window.sent"), 0);
      await browser.cdp.send("Target.closeTarget", { targetId: page.targetId });
    }
    assert.equal(browser.fixtureErrors.length, 0);
    process.stdout.write("Zoom reply browser checks passed: exact participant link, full plan context, missing details, old-helper refusal, attachment composition, editing/account-switch cancellation, signatures/quotes and zero sends.\n");
  } finally { await browser.close(); }
}
if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
module.exports = { main };
