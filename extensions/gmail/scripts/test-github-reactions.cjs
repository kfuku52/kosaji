"use strict";
const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { launchExtension, waitFor, delay } = require("../../../packages/shared/extension-browser.cjs");
const api = require("../src/github-reactions/shared.js");
const draft = require("../src/reply-draft/shared.js");

function mail(id, kind, comment, from = "notifications@github.com") {
  const link = `https://github.com/Example/Tools/${kind}/65`;
  return `<div id="${id}" class="adn" data-message-id="${id}"><span class="gD" email="${from}">Author</span>
    <div class="a3s"><b>Author</b> left a comment <a href="${link}#issuecomment-${comment}">(Example/Tools#65)</a>
    <p>Private mail <a href="${link}#issuecomment-999">another comment</a></p>
    <blockquote><a href="${link}#issuecomment-998">view it on GitHub</a></blockquote>
    — Reply directly or <a href="${link}?email_source=notifications_mention&amp;email_token=PRIVATE#issuecomment-${comment}">view it on GitHub</a>
    </div></div>`;
}
async function click(browser, page, selector) {
  const point = await page.evaluate(`(() => {
    const el = document.querySelector('${selector}');
    el.scrollIntoView({block:"center"});
    const r = el.getBoundingClientRect();
    return {x:r.left+r.width/2, y:r.top+r.height/2};
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browser.cdp.send("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point }, page.sessionId);
  }
}
async function main() {
  const browser = await launchExtension(resolve(__dirname, ".."));
  try {
    let worker;
    await waitFor(async () => {
      worker = (await browser.cdp.send("Target.getTargets")).targetInfos.find(v => v.type === "service_worker" && v.url.startsWith(browser.extensionUrl));
      return worker;
    }, "GitHub worker");
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    await browser.cdp.send("Runtime.enable", {}, sessionId);
    const background = code => browser.cdp.evaluate(code, sessionId);
    await waitFor(() => background("!!globalThis.chrome?.runtime?.onMessage && !!globalThis.KosajiGitHub"), "GitHub worker initialization");
    await background(`
      chrome.permissions.contains = async () => true;
      globalThis.calls = [];
      globalThis.mine = new Set();
      chrome.runtime.connectNative = () => {
        let receive;
        return {
          onMessage: {addListener(fn){receive=fn}}, onDisconnect: {addListener(){}}, disconnect(){},
          postMessage(r) {
            calls.push(r);
            const reply = github => receive({ok:true,id:r.id,github:{protocol:1,...github}});
            if(r.action === "status") return reply({account:{login:"fixture",id:18}});
            if (r.action === "add") mine.add(r.content);
            if (r.action === "remove") mine.delete(r.content);
            const finish = () => reply({mine:[...mine],counts:Object.fromEntries(Object.keys(KosajiGitHub.EMOJI).map(c=>[c,Number(mine.has(c))+Number(c==="+1")]))});
            if(r.action === "list") finish();
            else globalThis.complete = finish;
          }
        };
      };
    `);
    const options = await browser.page(browser.extensionUrl + "/src/options.html#github-reactions");
    await waitFor(() => options.evaluate("!document.querySelector('#github-check').disabled"), "GitHub settings");
    await options.evaluate("chrome.permissions.request=async()=>true");
    const url = "https://mail.google.com/mail/u/1/";
    const page = await browser.page(url + "#inbox/test", { [url]: `<!doctype html><body>
      ${mail("issue","issues",8000000001).replace("</span>", '</span><span class="gD" email="notifications@github.com">Author</span>')}
      ${mail("pr","pull",8000000002)}
      ${mail("wrong","issues",8000000003,"other@example.test")}
      ${mail("conflict","issues",8000000004).replace("PRIVATE#issuecomment-8000000004", "PRIVATE#issuecomment-7")}
      ${mail("hidden-footer","issues",8000000006).replace("— Reply directly or <a", "— Reply directly or <a style='opacity:0'")}
      ${mail("hidden-header","issues",8000000007).replace("comment <a", "comment <a aria-hidden='true'")}
      ${mail("hidden-sender","issues",8000000009).replace('class="gD"', 'class="gD" style="opacity:0"')}
      ${mail("mixed-hidden","issues",8000000010).replace('class="gD"', 'class="gD" aria-hidden="True"')}
      <div class="adn"><span class="gD" email="notifications@github.com">Outer</span>
        ${mail("nested","issues",8000000011,"other@example.test")}
      </div>
      ${mail("ambiguous-body","issues",8000000012).replace("</div>", '</div><div class="a3s">Other content</div>')}
      <div class="adn"><span class="gD" email="notifications@github.com">Outer</span><div class="a3s">
        ${mail("nested-links","issues",8000000013,"other@example.test")}
      </div></div>
      ${mail("second-header","issues",8000000008).replace("Private mail", '<a href="https://github.com/Example/Tools/issues/65#issuecomment-10">Example/Tools#65</a>')}
      <div contenteditable="true">${mail("draft","issues",8000000005)}</div>
      <button id="send">Send</button><script>window.sent=0;document.querySelector('#send').onclick=()=>window.sent++;</script>
    </body>` });
    const root = ".kosaji-github-reactions", like = "#issue " + root + " button";
    await delay(200);
    assert.equal(await page.evaluate(`document.querySelectorAll('${root}').length`), 0);
    assert.equal(await background("calls.length"), 0);
    await options.evaluate("document.querySelector('#github-check').click()");
    await waitFor(() => options.evaluate("document.querySelector('#github-account').textContent === '@fixture'"), "GitHub account verification");
    await options.evaluate("for (const name of ['enabled','counts','save']) document.querySelector('#github-'+name).click()");
    await waitFor(() => page.evaluate(`document.querySelector('${like}')?.textContent === '👍 1'`), "automatic reaction read");
    assert.equal(await page.evaluate(`document.querySelectorAll('${root}').length`), 2);
    assert.equal(await page.evaluate(`document.querySelectorAll('#issue ${root} [aria-pressed]').length`), 8);
    assert.equal(await page.evaluate(`document.querySelector('#issue ${root} a').href`), "https://github.com/example/tools/issues/65#issuecomment-8000000001");
    assert.equal(await page.evaluate(`document.querySelector('#issue .a3s').nextElementSibling.matches('${root}')`), true);
    await page.evaluate(`document.querySelector('${like}').click()`);
    await delay(80);
    assert.deepEqual(await background("calls.filter(c=>c.target).map(c=>c.target.kind).sort()"), ["issues", "pull"]);
    await click(browser, page, like);
    await waitFor(() => background("calls.at(-1).action==='add'"), "add");
    await click(browser, page, like);
    assert.equal(await background("calls.filter(c=>c.action==='add').length"), 1);
    assert.equal(await background("calls.at(-1).content"), "+1");
    await background("complete()");
    await waitFor(() => page.evaluate(`document.querySelector('${like}').getAttribute('aria-pressed')==='true'`), "selected");
    assert.equal(await page.evaluate(`document.querySelector('${like}').textContent`), "👍 2");
    assert.equal(await page.evaluate(`document.querySelector('#pr ${root} [aria-pressed=true]')`), null);
    await page.evaluate(`document.querySelector('#pr ${root}').append(document.querySelector('${like}'));
      document.querySelector('#issue ${root} a').href = 'https://example.test/';
      document.querySelector('#pr ${root} button').textContent = 'wrong'`);
    await waitFor(() => page.evaluate(`document.querySelector('${like}')?.textContent === '👍 2' &&
      document.querySelector('#pr ${root} button').textContent === '👍 1' &&
      document.querySelector('#issue ${root} a').href === 'https://github.com/example/tools/issues/65#issuecomment-8000000001'`), "restored reaction controls");
    assert.equal(await background("calls.filter(c=>c.action==='list').length"), 2);
    await click(browser, page, like);
    await waitFor(() => background("calls.at(-1).action==='remove'"), "remove");
    await background("complete()");
    await waitFor(() => page.evaluate(`document.querySelector('${like}').getAttribute('aria-pressed')==='false'`), "removed");
    assert.doesNotMatch(JSON.stringify(await background("calls")), /PRIVATE|email_token|Private mail|issuecomment-999|issuecomment-998/);
    await background(`chrome.storage.local.set({${draft.KEY}:${JSON.stringify(draft.settings({ enabled:false }))}})`);
    await page.evaluate(`document.querySelector('#issue ${root}').remove();document.querySelector('#pr').hidden=true`);
    await waitFor(() => page.evaluate(`document.querySelectorAll('${root}').length===1 && !!document.querySelector('${like}') && !document.querySelector('.kosaji-draft-tools')`), "independent UI after redraw");
    assert.equal(await background("calls.filter(c=>c.action==='list').length"), 2);
    assert.equal(await page.evaluate("window.sent"), 0);
    // Change automatic loading in another settings page while the first page
    // is editing counts. A conflict must not reload the entire options page.
    const second = await browser.page(browser.extensionUrl + "/src/options.html#github-reactions");
    await waitFor(() => second.evaluate("document.querySelector('#github-enabled').checked"), "second settings page");
    await options.evaluate("document.querySelector('#github-counts').click(); window.testEdit = true");
    await second.evaluate("document.querySelector('#github-auto').click(); document.querySelector('#github-save').click()");
    await waitFor(() => background(`chrome.storage.local.get('${api.KEY}').then(v=>!v.${api.KEY}.auto)`), "other settings saved");
    await options.evaluate("document.querySelector('#github-save').click()");
    await waitFor(() => options.evaluate("!document.querySelector('#github-reload').hidden"), "reaction settings conflict");
    assert.equal(await options.evaluate("document.querySelector('#github-counts').checked"), false);
    assert.equal(await options.evaluate("document.querySelector('#github-save').disabled"), true);
    await options.evaluate("document.querySelector('#github-reload').click()");
    await waitFor(() => options.evaluate("!document.querySelector('#github-auto').checked && document.querySelector('#github-counts').checked"), "reload reactions only");
    assert.equal(await options.evaluate("window.testEdit"), true);
    await options.evaluate("document.querySelector('#github-enabled').click();document.querySelector('#github-save').click()");
    await waitFor(() => page.evaluate(`!document.querySelector('${root}')`), "disable");
    assert.equal(await background(`chrome.storage.local.get('${api.KEY}').then(v=>v.${api.KEY}.account)`), null);
    assert.equal(browser.fixtureErrors.length, 0);
    process.stdout.write("GitHub reactions passed in isolated Chrome with a simulated native connection.\n");
  } finally { await browser.close(); }
}
main().catch(error => { process.stderr.write(error.stack + "\n"); process.exitCode = 1; });
