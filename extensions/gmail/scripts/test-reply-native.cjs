"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { launchExtension, waitFor } = require("../../../packages/shared/extension-browser.cjs");
const { install, verifyHost } = require("../prototype/ai-reply/install-host.cjs");
async function main() {
  const root = path.resolve(__dirname, ".."), directory = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-native-lifetime-"));
  let browser;
  try {
    const extension = path.join(directory, "source"); fs.mkdirSync(extension);
    for (const name of ["src", "assets", "_locales"]) fs.cpSync(path.join(root, name), path.join(extension, name), { recursive: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    // Native permission UX is checked separately. This isolated fixture grants
    // it at load time so there is no OS/browser prompt or user-profile change.
    manifest.permissions.push("nativeMessaging"); delete manifest.optional_permissions;
    fs.writeFileSync(path.join(extension, "manifest.json"), JSON.stringify(manifest));
    const cli = path.join(directory, "claude-fixture");
    fs.writeFileSync(cli, `#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>setTimeout(()=>process.stdout.write(JSON.stringify({type:'result',subtype:'success',result:JSON.stringify({body:'Reply after native idle',signature:'Robin'})})),35000));\n`, { mode: 0o700 });
    browser = await launchExtension(extension);
    const registration = install({ extensionId: browser.extensionId, home: directory, executables: { claude: cli }, platform: "darwin" });
    verifyHost(registration, browser.extensionId);
    const hosts = path.join(browser.profilePath, "NativeMessagingHosts"); fs.mkdirSync(hosts, { recursive: true });
    fs.copyFileSync(registration, path.join(hosts, path.basename(registration)));
    let worker;
    await waitFor(async () => { worker = (await browser.cdp.send("Target.getTargets")).targetInfos.find(t => t.type === "service_worker" && t.url.startsWith(browser.extensionUrl)); return worker; }, "native test worker");
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    await browser.cdp.evaluate(`chrome.storage.local.set({kosajiReplyDraftPrototype:{provider:'claude',enabled:true,models:{},efforts:{},instructions:'Synthetic native transport test. Sign as Robin.'}})`, sessionId);
    // DevTools would keep the worker alive and conceal an idle shutdown.
    await browser.cdp.send("Target.detachFromTarget", { sessionId });
    const url = "https://mail.google.com/mail/u/0/#inbox/native-lifetime";
    const html = '<!doctype html><html><body><h2 class="hP">Native fixture</h2><div class="adn"><span class="gD" email="sender@example.test">Sender</span><div class="a3s">Synthetic question</div><div role="textbox" contenteditable="true" g_editable="true" style="min-height:100px"></div><button id="send" onclick="window.sent++">Send</button></div><script>window.sent=0</script></body></html>';
    const page = await browser.page(url, { [url.split("#")[0]]: html });
    await waitFor(() => page.evaluate("!!document.querySelector('.kosaji-draft-tools button')"), "native draft control");
    const point = await page.evaluate("(()=>{const b=document.querySelector('.kosaji-draft-tools button');b.scrollIntoView();const r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
    for (const type of ["mousePressed", "mouseReleased"]) await browser.cdp.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, page.sessionId);
    const started = Date.now();
    await waitFor(async () => {
      const state = await page.evaluate("({body:document.querySelector('[contenteditable]').textContent,status:document.querySelector('.kosaji-draft-tools [role=status]').textContent,done:!document.querySelector('.kosaji-draft-tools button').disabled})");
      if (state.done) { assert.match(state.body, /Reply after native idle\s*Robin/, state.status); return true; }
      return false;
    }, "native response beyond worker idle timeout", 45000);
    assert.ok(Date.now() - started >= 35000);
    assert.equal(await page.evaluate("window.sent"), 0);
    assert.equal(browser.fixtureErrors.length, 0);
    process.stdout.write("Real native transport passed: 35-second Claude fixture, detached worker session, preserved response and zero sends.\n");
  } finally { await browser?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
}
if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
