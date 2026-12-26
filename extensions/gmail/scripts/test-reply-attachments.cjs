"use strict";
const assert = require("node:assert/strict"), path = require("node:path"), { createHash } = require("node:crypto");
const { launchExtension, waitFor } = require("../../../packages/shared/extension-browser.cjs");
const api = require("../src/reply-draft/shared.js");
async function click(browser, page, selector) {
  const point = await page.evaluate(`(() => { const element=document.querySelector(${JSON.stringify(selector)});element.scrollIntoView();const r=element.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  for (const type of ["mousePressed", "mouseReleased"]) await browser.cdp.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, page.sessionId);
}
function fixture(drop = false) {
  return `<!doctype html><html><head><style>body{font:15px system-ui;margin:24px}form{border:1px solid #ccc;padding:16px}[contenteditable]{min-height:100px}.dL{padding:8px;background:#eef3fd;margin:8px 0}.kosaji-draft-tools{max-width:760px}</style></head><body>
  <a id="account" href="https://accounts.google.com/" data-email="owner@example.test" aria-label="Google Account: Test (owner@example.test)">Account</a>
  <div role="main"><h2 class="hP">募集要項について — 検証用</h2><div class="h7" role="listitem"><div class="adn" data-message-id="selected"><span class="gD" email="reader@example.test">Reader</span><div class="a3s">募集の資料を教えてください。</div><button id="reply" aria-label="Reply">返信</button><div id="draft"></div></div></div></div>
  <script>window.sent=0;window.uploaded=[];window.insertedAfterUpload=false;document.querySelector('#reply').onclick=()=>{
    document.querySelector('#draft').innerHTML='<form class="M9"><div role="textbox" contenteditable="true" g_editable="true"><div class="gmail_signature">Test signature</div><blockquote class="gmail_quote">元のメール</blockquote></div><div id="auxiliary" role="textbox" contenteditable="true">Auxiliary input</div>${drop ? "" : '<input type="file" multiple>'}<button type="button" id="send">送信</button></form>';
    const form=document.querySelector('form');document.querySelector('#send').onclick=()=>window.sent++;
    const receive=async files=>{for(const file of files){window.uploaded.push({name:file.name,size:file.size,type:file.type,data:Array.from(new Uint8Array(await file.arrayBuffer()))});const row=document.createElement('div');row.className='dL';const receipt=document.createElement('input');receipt.type='hidden';receipt.name='attach';receipt.value='server-attachment-id';const link=document.createElement('a');link.className='dO';const name=document.createElement('div');name.className='vI';name.textContent=file.name;const size=document.createElement('div');size.className='vJ';size.textContent='（1 KB）';link.append(name,size);row.append(receipt,link);form.append(row);}};
    ${drop ? "form.addEventListener('drop',event=>{event.preventDefault();void receive(event.dataTransfer.files);});" : "form.querySelector('input').addEventListener('change',event=>void receive(event.target.files));"}
    form.querySelector('[contenteditable]').addEventListener('input',()=>{window.insertedAfterUpload=window.uploaded.length>0;});
  };</script></body></html>`;
}
async function main() {
  const browser = await launchExtension(path.resolve(__dirname, ".."));
  try {
    let worker;
    await waitFor(async () => { const result = await browser.cdp.send("Target.getTargets"); worker = result.targetInfos.find(target => target.type === "service_worker" && target.url.startsWith(browser.extensionUrl)); return worker; }, "attachment worker");
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    await browser.cdp.send("Runtime.enable", {}, sessionId);
    await browser.cdp.evaluate(`chrome.permissions.contains=(_p,callback)=>callback(true);globalThis.requests=[];globalThis.pending=null;chrome.runtime.connectNative=()=>{
      let receive;return {onMessage:{addListener(fn){receive=fn;}},onDisconnect:{addListener(){}},disconnect(){},postMessage(request){requests.push(request);
      if(request.type==='gmail_status'){receive({id:request.id,ok:true,gmail:{email:'owner@example.test'}});return;}
      globalThis.pending=()=>{const result=globalThis.response||{};if(result.error){receive({id:request.id,ok:false,error:result.error});return;}if(result.old){receive({id:request.id,ok:true,body:'Do not insert an unverified attachment claim.'});return;}if(result.candidates){receive({id:request.id,ok:true,attachmentProtocol:1,candidates:result.candidates});return;}
        const files=result.files||[];for(let index=0;index<files.length;index++){const {metadata,data}=files[index];receive({id:request.id,ok:true,attachmentProtocol:1,part:'attachment',kind:'start',index,file:metadata});for(let offset=0,sequence=0;offset<data.length;offset+=65536,sequence++)receive({id:request.id,ok:true,attachmentProtocol:1,part:'attachment',kind:'chunk',index,sequence,data:data.slice(offset,offset+65536)});receive({id:request.id,ok:true,attachmentProtocol:1,part:'attachment',kind:'end',index});}receive({id:request.id,ok:true,attachmentProtocol:1,body:result.body||'募集要項を添付しました。',attachments:files.map(file=>file.metadata)});};}};};`, sessionId);
    await browser.cdp.evaluate(`chrome.storage.local.set({[${JSON.stringify(api.KEY)}]:${JSON.stringify(api.settings({ provider: "copilot" }))}})`, sessionId);
    const bytes = Buffer.from("%PDF-1.4\nIsolated Kosaji attachment verification.\n"), metadata = { key: "aaaaaaaaaaaaaaaa:1", filename: "募集要項2026.pdf", mimeType: "application/pdf", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    const file = { metadata, data: bytes.toString("base64") };
    async function page(name, { drop = false } = {}) {
      const url = `https://mail.google.com/mail/u/0/#inbox/${name}`, current = await browser.page(url, { [url.split("#")[0]]: fixture(drop) });
      await waitFor(() => current.evaluate("!!document.querySelector('.kosaji-draft-guidance textarea')"), "attachment guidance control");
      await current.evaluate("const guidance=document.querySelector('.kosaji-draft-guidance textarea');guidance.value='別のメールの募集要項を探して添付してください。';guidance.dispatchEvent(new Event('input',{bubbles:true}));"); return current;
    }
    async function generate(current, response) {
      await browser.cdp.evaluate(`globalThis.response=${JSON.stringify(response)};globalThis.pending=null`, sessionId);
      await click(browser, current, ".kosaji-draft-tools button");
      await waitFor(() => browser.cdp.evaluate("!!globalThis.pending", sessionId), "attachment generation request");
      assert.equal(await browser.cdp.evaluate("globalThis.requests.at(-1).attachmentSearch", sessionId), true);
      assert.equal(await browser.cdp.evaluate("globalThis.requests.at(-1).userEmail", sessionId), "owner@example.test");
      await browser.cdp.evaluate("globalThis.pending();globalThis.pending=null", sessionId);
    }
    const attached = await page("automatic-attachment");
    await generate(attached, { files: [file] });
    await waitFor(() => attached.evaluate("document.querySelector('[contenteditable]').textContent.includes('募集要項を添付しました')"), "verified upload before reply insertion");
    const uploaded = await attached.evaluate("window.uploaded"); assert.equal(uploaded.length, 1); assert.equal(uploaded[0].name, metadata.filename); assert.deepEqual(Buffer.from(uploaded[0].data), bytes);
    assert.equal(await attached.evaluate("window.insertedAfterUpload"), true); assert.equal(await attached.evaluate("document.querySelector('.gmail_signature').textContent"), "Test signature"); assert.equal(await attached.evaluate("document.querySelector('.gmail_quote').textContent"), "元のメール");
    assert.equal(await attached.evaluate("window.sent"), 0);
    const removed = await page("removed-before-insert");
    await removed.evaluate(`document.addEventListener("focus", event => {
      if (event.target.matches("[contenteditable]")) document.querySelector(".dL")?.remove();
    }, true);
    document.addEventListener("change", event => {
      if (event.target.type === "file") document.querySelector("#send").focus();
    });`);
    await generate(removed, { files: [file] });
    await waitFor(() => removed.evaluate("document.querySelector('.kosaji-draft-tools [role=status]').textContent.includes('Could not verify the upload')"), "removed attachment stops insertion after focus");
    assert.deepEqual(await removed.evaluate("[window.uploaded.length,document.querySelectorAll('.dL').length,document.querySelector('[contenteditable]').textContent.includes('添付しました'),window.sent]"), [1, 0, false, 0]);
    const dropped = await page("file-drop-attachment", { drop: true }); await generate(dropped, { files: [file] });
    assert.equal(await attached.evaluate("document.querySelector('#auxiliary').textContent"), "Auxiliary input");
    await waitFor(() => dropped.evaluate("document.querySelector('[contenteditable]').textContent.includes('募集要項を添付しました')"), "scoped Gmail file-drop upload"); assert.equal(await dropped.evaluate("window.uploaded.length"), 1);
    const choices = await page("ambiguous-attachments");
    const candidates = [{ ...metadata, subject: "2026 recruitment", sender: "Office <office@example.test>", date: "2026-10-16" }];
    await generate(choices, { candidates });
    await waitFor(() => choices.evaluate("!!document.querySelector('.kosaji-draft-attachments input')"), "attachment candidate selection");
    assert.equal(await choices.evaluate("window.uploaded.length"), 0); assert.equal(await choices.evaluate("document.querySelector('[contenteditable]').textContent.includes('添付しました')"), false);
    const chooser = ".kosaji-draft-attachments input";
    assert.equal(await choices.evaluate("document.querySelector('" + chooser + "').click();document.querySelector('" + chooser + "').checked"), false);
    await click(browser, choices, chooser);
    await choices.evaluate("document.querySelector('.kosaji-draft-attachments input').value='other:2'");
    const requestCount = await browser.cdp.evaluate("globalThis.requests.length", sessionId);
    await click(browser, choices, ".kosaji-draft-tools button");
    const stopped = () => choices.evaluate("!document.querySelector('.kosaji-draft-attachments') && document.querySelector('.kosaji-draft-tools [role=status]').textContent.includes('choices or contents changed')");
    await waitFor(stopped, "changed checkbox cannot request another file");
    assert.equal(await browser.cdp.evaluate("globalThis.requests.length", sessionId), requestCount);
    await generate(choices, { candidates });
    await waitFor(() => choices.evaluate("!!document.querySelector('.kosaji-draft-attachments input')"), "fresh list after changed checkbox");
    await click(browser, choices, chooser);
    await generate(choices, { files: [{ ...file, metadata: { ...metadata, filename: "replacement.pdf" } }] });
    await waitFor(stopped, "changed filename stops upload");
    assert.deepEqual(await choices.evaluate("[window.uploaded.length,window.sent]"), [0, 0]);
    await generate(choices, { candidates });
    await waitFor(() => choices.evaluate("!!document.querySelector('.kosaji-draft-attachments input')"), "fresh list after changed filename");
    await click(browser, choices, ".kosaji-draft-attachments input"); await generate(choices, { files: [file] });
    await waitFor(() => choices.evaluate("window.uploaded.length===1 && document.querySelector('[contenteditable]').textContent.includes('募集要項を添付しました')"), "selected attachment upload");
    assert.deepEqual(await browser.cdp.evaluate("globalThis.requests.at(-1).attachmentSelection", sessionId), [metadata.key]);
    for (const [name, response, expected] of [["old-helper", { old: true }, "Update"], ["checksum-mismatch", { files: [{ metadata, data: Buffer.alloc(bytes.length, 42).toString("base64") }] }, "choices or contents changed"], ["wrong-account", { error: "gmail_account_mismatch" }, "differs from the account in this tab"]]) {
      const current = await page(name); await generate(current, response);
      await waitFor(() => current.evaluate(`document.querySelector('.kosaji-draft-tools [role=status]').textContent.includes(${JSON.stringify(expected)})`), name);
      assert.equal(await current.evaluate("window.uploaded.length"), 0); assert.equal(await current.evaluate("document.querySelector('[contenteditable]').textContent.includes('添付しました')"), false);
      assert.equal(await current.evaluate("window.sent"), 0);
    }
    const changed = await page("account-changed");
    await browser.cdp.evaluate(`globalThis.response=${JSON.stringify({ files: [file] })};globalThis.pending=null`, sessionId);
    await click(browser, changed, ".kosaji-draft-tools button"); await waitFor(() => browser.cdp.evaluate("!!globalThis.pending", sessionId), "request before account change");
    await changed.evaluate("document.querySelector('#account').setAttribute('data-email','other@example.test');document.querySelector('#account').setAttribute('aria-label','Google Account: Other (other@example.test)')");
    await browser.cdp.evaluate("globalThis.pending();globalThis.pending=null", sessionId);
    await waitFor(() => changed.evaluate("document.querySelector('.kosaji-draft-tools [role=status]').textContent.includes('stopped')"), "account change cancels upload"); assert.equal(await changed.evaluate("window.uploaded.length"), 0);
    const options = await browser.page(`${browser.extensionUrl}/src/options.html#reply-draft`);
    await options.evaluate("chrome.permissions.request=(_p,cb)=>cb(true)"); await click(browser, options, "#reply-draft-gmail-check");
    await waitFor(() => options.evaluate("document.querySelector('#reply-draft-gmail-status').textContent.includes('Connected as owner@example.test')"), "Gmail attachment settings connection");
    assert.equal(browser.fixtureErrors.length, 0);
    process.stdout.write("Reply attachment loaded-extension checks passed: native chunks, exact uploaded bytes, file input/drop, candidate selection, signature/quote preservation, old-helper refusal, checksum/account safeguards, connection settings and zero sends.\n");
  } finally { await browser.close(); }
}
if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
