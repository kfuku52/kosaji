"use strict";
const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { launchExtension, waitFor } = require("../../../packages/shared/extension-browser.cjs");

async function checkManualExpansion(browser) {
  const url = "https://github.com/kosaji-synthetic/review/pull/52";
  const page = await browser.page(url, { [url]: `<!doctype html><main>
    <p id="kosaji-timeline-controls">Original page content</p>
    <div><button data-testid="issue-timeline-load-more-load-top" id="load">Load more</button>
      <span data-testid="issue-timeline-load-more-count" id="remaining">240</span></div>
  </main>` });
  const evaluate = page.evaluate;
  const pressEnter = async () => {
    for (const type of ["keyDown", "keyUp"]) {
      await browser.cdp.send("Input.dispatchKeyEvent",
        { type, key: "Enter", code: "Enter", text: type === "keyDown" ? "\r" : "", windowsVirtualKeyCode: 13 }, page.sessionId);
    }
  };
  await waitFor(() => evaluate("!!document.querySelector('section.kosaji-timeline-controls input')"), "timeline batch");
  assert.equal(await evaluate("document.getElementById('kosaji-timeline-controls').textContent"), "Original page content");
  await evaluate(`
    window.loads = 0;
    document.getElementById('load').onclick = () => window.loads++;
    window.panel = () => document.querySelector('section.kosaji-timeline-controls');
    window.batch = () => panel().querySelector('input');
    batch().value = '';
    panel().querySelector('button').focus();
  `);
  await pressEnter();
  assert.equal(await evaluate("document.activeElement === batch() && !batch().validity.valid && !window.loads"), true);
  await browser.cdp.send("Input.insertText", { text: "125" }, page.sessionId);
  await evaluate("batch().remove()");
  await waitFor(() => evaluate("batch()?.value === '125'"), "edited count after replacement");
  await evaluate("panel().querySelector('button').focus()");
  await pressEnter();
  await waitFor(() => evaluate("window.loads === 1"), "first manual request");
  assert.equal(await evaluate("document.activeElement.matches('.kosaji-timeline-controls__button--stop')"), true);
  await pressEnter();
  assert.equal(await evaluate("document.activeElement.matches('[role=status]')"), true);
  await evaluate("document.getElementById('remaining').textContent = '190'");
  await waitFor(() => evaluate("panel().querySelector('.kosaji-timeline-controls__summary').textContent.includes('190')"),
    "remaining count after stopping");
  assert.equal(await evaluate("panel().querySelector('.kosaji-timeline-controls__button--stop').hidden"), true);
  assert.equal(await evaluate("window.loads"), 1);
  await browser.cdp.send("Target.closeTarget", { targetId: page.targetId });
}

async function checkTimeline(browser, options) {
  const url = "https://github.com/kosaji-synthetic/review/issues/2";
  const button = id => `<button id="${id}" data-testid="issue-timeline-load-more-load-top">Load more</button>`;
  const html = `<!doctype html><main>
    <div hidden>${button("hidden")}</div>
    <div style="display:none">${button("collapsed")}<span data-testid="issue-timeline-load-more-count">999</span></div>
    <div style="visibility:hidden">${button("invisible")}</div>
    <div style="opacity:0">${button("transparent")}</div>
    <div class="markdown-body">${button("markdown")}<span data-testid="issue-timeline-load-more-count">999</span></div>
    <div inert>${button("inert")}</div>
    <div aria-hidden="true">${button("copy")}</div>
    <aside id="narrow" hidden>
      <div id="pagination" hidden>${button("real")}<span data-testid="issue-timeline-load-more-count">35</span></div>
    </aside>
    <aside id="wide" style="display:none">
      <div>${button("desktop")}<span data-testid="issue-timeline-load-more-count">35</span></div>
    </aside>
  </main>`;
  const page = await browser.page(url, { [url]: html });
  await waitFor(() => page.evaluate("document.documentElement.dataset.kosajiTimelineLoader === 'disabled'"), "initial timeline settings");
  assert.equal(await page.evaluate("!!document.querySelector('#kosaji-timeline-controls')"), false);
  await page.evaluate("document.querySelector('#wide').style.display = ''");
  await waitFor(() => page.evaluate("!!document.querySelector('#wide #kosaji-timeline-controls')"), "wide timeline controls");
  await page.evaluate(`
    window.controlPanel = document.querySelector('#kosaji-timeline-controls');
    document.querySelector('#wide').style.display = 'none';
    document.querySelector('#narrow').hidden = false;
    window.clicks = [];
    document.addEventListener('click', event => {
      if (event.target.closest('#kosaji-timeline-controls')) return;
      window.clicks.push(event.target.id);
      if (event.target.id === 'real') document.querySelector('#pagination').remove();
    });
    document.querySelector('#pagination').hidden = false;
  `);
  await waitFor(() => page.evaluate("document.querySelector('#narrow #kosaji-timeline-controls') === window.controlPanel"), "moved timeline controls");
  await page.evaluate("document.getElementById('real').dataset.direction = 'bottom'");
  await waitFor(() => page.evaluate("window.controlPanel.querySelector('button').disabled"), "conflicting directions");
  await page.evaluate("delete document.getElementById('real').dataset.direction");
  await waitFor(() => page.evaluate("!window.controlPanel.querySelector('button').disabled"), "top direction restored");
  await page.evaluate("document.getElementById('pagination').ariaBusy = 'true'");
  await waitFor(() => page.evaluate("!window.controlPanel.querySelector('button:enabled')"), "busy timeline region");
  await page.evaluate("document.getElementById('pagination').ariaBusy = 'false'");
  await waitFor(() => page.evaluate("!window.controlPanel.querySelector('button').disabled"), "ready timeline region");
  await waitFor(() => page.evaluate("document.querySelector('#kosaji-timeline-controls .kosaji-timeline-controls__summary')?.textContent.includes('35')"), "visible pagination count");
  await options.evaluate("chrome.storage.sync.set({'kosajiGithubSettings.timelineLoaderEnabled':true})");
  await waitFor(() => page.evaluate("document.documentElement.dataset.kosajiTimelineLoader === 'complete'"), "visible timeline expanded");
  assert.deepEqual(await page.evaluate("window.clicks"), ["real"]);
  await options.evaluate("chrome.storage.sync.set({'kosajiGithubSettings.timelineLoaderEnabled':false})");
  await waitFor(() => page.evaluate("document.documentElement.dataset.kosajiTimelineLoader === 'disabled'"), "automatic expansion off");
  await page.evaluate(`document.querySelector('main').insertAdjacentHTML('beforeend', '<div id="pagination">${button("real")}</div>')`);
  const expand = "#kosaji-timeline-controls .kosaji-timeline-controls__button--accent";
  await waitFor(() => page.evaluate(`document.querySelector('${expand}')?.disabled === false`), "manual controls available");
  const point = await page.evaluate(`(() => {
    const expand = document.querySelector('${expand}');
    expand.click();
    expand.scrollIntoView({ block: 'center' });
    const { x, y, width, height } = expand.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2, disabled: expand.disabled };
  })()`);
  assert.equal(point.disabled, false, "page scripts cannot start a manual expansion");
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browser.cdp.send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: 1 }, page.sessionId);
  }
  await waitFor(() => page.evaluate("window.clicks.length === 2"), "user-initiated expansion");
  assert.deepEqual(await page.evaluate("window.clicks"), ["real", "real"]);
  await page.evaluate(`document.querySelector('main').insertAdjacentHTML('beforeend', '<div id="issuecomment-42">Comment</div>');
    location.hash = 'issuecomment-42';`);
  await waitFor(() => page.evaluate("document.documentElement.dataset.kosajiScrollToLatest === 'skipped-anchor'"), "comment permalink");
  assert.equal(await page.evaluate("document.documentElement.dataset.kosajiTimelineLoadCount"), "2");

  await options.evaluate("chrome.storage.sync.set({'kosajiGithubSettings.timelineLoaderEnabled':true, 'kosajiGithubSettings.autoScrollToLatestEnabled':true})");
  const readingUrl = "https://github.com/kosaji-synthetic/review/issues/3";
  const reading = await browser.page(readingUrl, { [readingUrl]: `<!doctype html><main>
    <div style="height:4000px">Start</div>
    <div id="pager">${button("delayed")}<span data-testid="issue-timeline-load-more-count">80</span></div>
    <div id="issuecomment-39">Latest comment</div>
  </main>` });
  await waitFor(() => reading.evaluate("document.documentElement.dataset.kosajiTimelineLoadCount === '1'"), "pending timeline load");
  await browser.cdp.send("Input.dispatchMouseEvent", {
    type: "mouseWheel", x: 90, y: 90, deltaX: 0, deltaY: 300
  }, reading.sessionId);
  await waitFor(() => reading.evaluate("scrollY > 0"), "reader scroll");
  await reading.evaluate("document.getElementById('pager').remove()");
  await waitFor(() => reading.evaluate("document.documentElement.dataset.kosajiTimelineLoader === 'complete'"), "timeline settled after user scroll");
  assert.equal(await reading.evaluate("document.documentElement.dataset.kosajiScrollToLatest"), "interrupted");
  assert.ok(await reading.evaluate("scrollY > 0 && scrollY < 1000"), "the reader stays near the beginning");
}

async function checkReplyEditing(browser) {
  const page = await browser.page(`${browser.extensionUrl}/src/options.html#quick-replies`);
  const evaluate = script => page.evaluate(script);
  await waitFor(() => evaluate("!!document.querySelector('#add-quick-reply:enabled')"), "reply editor ready");
  await browser.cdp.send("Page.bringToFront", {}, page.sessionId);
  await evaluate("document.querySelector('#add-quick-reply').click()");
  assert.equal(await evaluate("document.activeElement.dataset.quickReplyField"), "label");
  await browser.cdp.send("Input.insertText", { text: "対応中" }, page.sessionId);
  await evaluate("document.querySelector('#save').click()");
  assert.deepEqual(await evaluate(`[document.activeElement.dataset.quickReplyField,
    document.activeElement.getAttribute('aria-invalid'),
    document.querySelector('.quick-reply-error')?.textContent === document.querySelector('#status').textContent,
    document.querySelector('#status').textContent.includes('5')]`), ["body", "true", true, true]);
  await browser.cdp.send("Input.imeSetComposition", {
    text: "かくにん", selectionStart: 4, selectionEnd: 4
  }, page.sessionId);
  // A local change should never replace the editor or end an IME session,
  // even if Chrome cannot read the download permission on the first try.
  await evaluate(`(() => {
    window.composingField = document.activeElement;
    const contains = chrome.permissions.contains.bind(chrome.permissions);
    chrome.permissions.contains = (_details, reply) => {
      chrome.permissions.contains = contains;
      reply(undefined);
    };
    return chrome.storage.local.set({[KosajiGithubSettings.ATTACHMENT_FILENAME_STORAGE_KEY]:false});
  })()`);
  await waitFor(() => evaluate("!document.querySelector('#retry-attachment-load').hidden"), "local retry during composition");
  assert.equal(await evaluate("document.activeElement === window.composingField && !document.querySelector('#save').disabled"), true);
  await evaluate("document.querySelector('#retry-attachment-load').click()");
  await waitFor(() => evaluate("!document.querySelector('#attachment-filename-preservation-enabled').disabled"), "attachment preference reloaded");
  assert.equal(await evaluate("document.activeElement === window.composingField"), true);
  await evaluate("document.querySelector('#options-form').requestSubmit()");
  assert.equal(await evaluate("document.querySelector('#save').disabled"), false);
  assert.equal(await evaluate("chrome.storage.sync.get('kosajiGithubQuickReplyIndex').then(v => v.kosajiGithubQuickReplyIndex.replies.length)"), 4);
  await browser.cdp.send("Input.insertText", { text: "確認します。🙂" }, page.sessionId);
  await evaluate("document.querySelector('#save').click()");
  await waitFor(() => evaluate(`chrome.storage.sync.get(null).then(values =>
    KosajiGithubSettings.readQuickReplySnapshot(values)?.replies[4]?.body === '確認します。🙂')`), "committed Quick Reply");
  assert.equal(await evaluate("!!document.querySelector('[aria-invalid=true], .quick-reply-error')"), false);
}

async function main() {
  const browser = await launchExtension(resolve(__dirname, ".."));
  try {
    const options = await browser.page(`${browser.extensionUrl}/src/options.html`);
    await waitFor(() => options.evaluate("!!document.querySelector('#quick-replies-list input')"), "stored quick replies");
    await options.evaluate("chrome.storage.sync.set({kosajiGithubQuickReplyIndex:['incoming']})");
    await waitFor(() => options.evaluate("document.querySelector('#save').disabled && document.querySelector('#status').textContent.includes('incomplete')"), "wait for partial Quick Replies sync");
    assert.equal(await options.evaluate("document.querySelector('#reset').disabled"), true);
    await options.evaluate("chrome.storage.sync.set({'kosajiGithubQuickReply:incoming':{label:'Review',body:'Checking now'}})");
    await waitFor(() => options.evaluate("!document.querySelector('#save').disabled && document.querySelector('#quick-replies-list textarea').value==='Checking now'"), "restore after the reply body arrives");
    await options.evaluate("chrome.storage.sync.remove(['kosajiGithubQuickReplyIndex','kosajiGithubQuickReply:incoming'])");
    await waitFor(() => options.evaluate("document.querySelectorAll('#quick-replies-list textarea').length === 4"), "restore starter replies");
    await options.evaluate(`document.querySelector('#load-delay').value = '500'; document.querySelector('#load-delay').dispatchEvent(new Event('change', {bubbles:true})); document.querySelector('#save').click()`);
    await waitFor(() => options.evaluate("chrome.storage.sync.get('kosajiGithubSettings.loadDelayMs').then(value => value['kosajiGithubSettings.loadDelayMs'] === 500)"), "settings save");
    await options.reload();
    await waitFor(() => options.evaluate("document.querySelector('#load-delay').value === '500'"), "settings persisted across reload");
    // Exercise the permission-denied path without opening a browser permission prompt.
    await options.evaluate(`(() => {
      const request = chrome.permissions.request;
      chrome.permissions.request = (_details, callback) => callback(false);
      const field = document.querySelector('#auto-expand-item-limit');
      field.value = '321';
      field.dispatchEvent(new Event('input', {bubbles:true}));
      document.querySelector('#attachment-filename-preservation-enabled').click();
      chrome.permissions.request = request;
    })()`);
    assert.equal(await options.evaluate("document.querySelector('#auto-expand-item-limit').value"), "321");
    await waitFor(() => options.evaluate("chrome.storage.sync.get('kosajiGithubSettings.autoExpandItemLimit').then(value => value['kosajiGithubSettings.autoExpandItemLimit'] === 321)"), "draft saved after permission denial");
    await waitFor(() => options.evaluate("!document.querySelector('#save').disabled"), "draft save completion");

    const otherOptions = await browser.page(`${browser.extensionUrl}/src/options.html`);
    await waitFor(() => otherOptions.evaluate("!!document.querySelector('#quick-replies-list input')"), "second options page");
    // Hold a real storage snapshot while the user edits, then deliver that older snapshot.
    await options.evaluate(`(() => {
      const get = chrome.storage.sync.get.bind(chrome.storage.sync);
      chrome.storage.sync.get = (keys, callback) => {
        if (!callback) return get(keys);
        return get(keys, result => {
          window.releaseSettingsRead = () => {
            chrome.storage.sync.get = get;
            callback(result);
          };
        });
      };
    })()`);
    await otherOptions.evaluate("chrome.storage.sync.set({'kosajiGithubSettings.manualBatchSize':75})");
    await waitFor(() => options.evaluate("typeof window.releaseSettingsRead === 'function'"), "external settings snapshot");
    await options.evaluate(`(() => {
      const field = document.querySelector('#auto-expand-item-limit');
      field.value = '777';
      field.dispatchEvent(new Event('input', {bubbles:true}));
      window.releaseSettingsRead();
    })()`);
    await waitFor(() => options.evaluate("document.querySelector('#status').classList.contains('is-error') && document.querySelector('#save').disabled"), "external settings conflict");
    assert.equal(await options.evaluate("document.querySelector('#auto-expand-item-limit').value"), "777");
    assert.equal(await options.evaluate("chrome.storage.sync.get('kosajiGithubSettings.autoExpandItemLimit').then(value => value['kosajiGithubSettings.autoExpandItemLimit'])"), 321);
    // Deliver an older pre-save snapshot after the other page commits a change.
    await waitFor(() => otherOptions.evaluate("document.querySelector('#manual-batch-size').value === '75'"), "second page settings updated");
    await otherOptions.evaluate(`(() => {
      const get = chrome.storage.sync.get.bind(chrome.storage.sync);
      chrome.storage.sync.get = (keys, callback) => get(keys, result => {
        chrome.storage.sync.get = get;
        window.releaseSaveRead = () => callback(result);
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'sync' && changes['kosajiGithubSettings.manualBatchSize']) window.sawNewBatchSize = true;
      });
      const field = document.querySelector('#quick-replies-list textarea');
      field.value = 'Pending reply';
      field.dispatchEvent(new Event('input', {bubbles:true}));
      document.querySelector('#save').click();
    })()`);
    await waitFor(() => otherOptions.evaluate("typeof window.releaseSaveRead === 'function'"), "pre-save snapshot");
    await options.evaluate("chrome.storage.sync.set({'kosajiGithubSettings.manualBatchSize':88})");
    await waitFor(() => otherOptions.evaluate("window.sawNewBatchSize === true"), "external change during save");
    await otherOptions.evaluate("window.releaseSaveRead()");
    await waitFor(() => otherOptions.evaluate("document.querySelector('#status').classList.contains('is-error') && document.querySelector('#save').disabled"), "stale save blocked");
    assert.equal(await otherOptions.evaluate("document.querySelector('#quick-replies-list textarea').value"), "Pending reply");
    assert.equal(await otherOptions.evaluate("chrome.storage.sync.get(null).then(values => !Object.values(values).some(item => item?.body === 'Pending reply'))"), true);
    const url = "https://github.com/kosaji-synthetic/review/issues/1";
    const html = '<!doctype html><html><body><form class="js-new-comment-form"><textarea id="new_comment_field" name="comment[body]" aria-label="Comment body"></textarea></form></body></html>';
    const issue = await browser.page(url, { [url]: html });
    async function clickToolbarButton(selector) {
      const position = await issue.evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify("#kosaji-quick-replies " + selector)});
        button.scrollIntoView();
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2 };
      })()`);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await browser.cdp.send("Input.dispatchMouseEvent", { ...position, type, button: "left", clickCount: 1 }, issue.sessionId);
      }
    }
    await waitFor(() => issue.evaluate("!!document.querySelector('#kosaji-quick-replies button')"), "manifest content-script toolbar");
    await issue.evaluate(`
      const editor = document.querySelector("textarea");
      editor.removeAttribute("name");
      editor.removeAttribute("id");
      document.querySelector("form").removeAttribute("class");
    `);
    const bothEditors = "['kosaji-quick-replies', 'kosaji-comment-ai'].filter(id => document.getElementById(id)).length";
    await waitFor(() => issue.evaluate(bothEditors + " === 0"), "retire actions after the last field marker disappears");
    await issue.evaluate("document.querySelector('textarea').id = 'new_comment_field'");
    await waitFor(() => issue.evaluate(bothEditors + " === 2"), "restore both toolbars after an ID-only change");
    await issue.evaluate("document.querySelector('textarea').removeAttribute('id')");
    await waitFor(() => issue.evaluate(bothEditors + " === 0"), "retire both toolbars after an ID-only change");
    await issue.evaluate("document.querySelector('form').action = '/kosaji-synthetic/review/issues/1/comments?via=web'");
    await waitFor(() => issue.evaluate(bothEditors + " === 2"), "recognize a comment action with a query string");
    await issue.evaluate("document.querySelector('form').action = '/search?next=/kosaji-synthetic/review/issues/1/comments'");
    await waitFor(() => issue.evaluate(bothEditors + " === 0"), "ignore a comment URL inside another action's query");
    await issue.evaluate("document.querySelector('form').removeAttribute('action')");
    await issue.evaluate("document.querySelector('form').className = 'js-new-comment-form'; document.querySelector('textarea').name = 'comment[body]'");
    await waitFor(() => issue.evaluate(bothEditors + " === 2"), "restore original composer");
    await issue.evaluate("document.querySelector('textarea').id = 'new_comment_field'");
    await issue.evaluate("document.querySelector('form').action = '/kosaji-synthetic/review/issues/2/comments'");
    await waitFor(() => issue.evaluate("!document.getElementById('kosaji-quick-replies')"), "outgoing comment form retired");
    await issue.evaluate("document.querySelector('form').action = '/kosaji-synthetic/review/issues/1/comments'");
    await waitFor(() => issue.evaluate("!!document.querySelector('#kosaji-quick-replies button')"), "current form recognized");
    const firstLabel = await issue.evaluate("document.querySelector('#kosaji-quick-replies button').textContent");
    await issue.evaluate("document.querySelector('#kosaji-quick-replies button').firstChild.data = 'Changed'");
    await waitFor(async () => (await issue.evaluate("document.querySelector('#kosaji-quick-replies button')?.textContent")) === firstLabel, "damaged reply label repaired");
    await issue.evaluate("document.querySelector('#kosaji-quick-replies button').click()");
    assert.equal(await issue.evaluate("document.querySelector('textarea').value"), "", "script clicks leave the draft alone");
    for (const onFocus of ["field.select()", "field.value = 'Restored'", "document.querySelector('#kosaji-quick-replies button').focus()"]) {
      await issue.evaluate(`(() => {
        const field = document.querySelector('textarea');
        field.value = 'Draft';
        field.setSelectionRange(2, 2);
        field.addEventListener('focus', () => { ${onFocus}; }, { once: true });
      })()`);
      await clickToolbarButton("button");
      assert.equal(await issue.evaluate("document.querySelector('textarea').value"), onFocus.includes("Restored") ? "Restored" : "Draft");
    }
    await issue.evaluate("document.querySelector('textarea').value = ''");
    await issue.evaluate("document.querySelector('textarea').dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))");
    assert.equal(await issue.evaluate("document.querySelector('#kosaji-quick-replies button').disabled"), true);
    await clickToolbarButton("button");
    assert.equal(await issue.evaluate("document.querySelector('textarea').value"), "");
    await issue.evaluate("document.querySelector('textarea').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))");
    assert.equal(await issue.evaluate("document.querySelector('#kosaji-quick-replies button').disabled"), false);
    for (const style of ["visibility:hidden", "opacity:0", "content-visibility:hidden"]) {
      await issue.evaluate(`document.querySelector('form').style.cssText = '${style}'`);
      await waitFor(() => issue.evaluate("!document.querySelector('#kosaji-quick-replies')"), `hide toolbar under ${style}`);
      await issue.evaluate("document.querySelector('form').style.cssText = ''");
      await waitFor(() => issue.evaluate("!!document.querySelector('#kosaji-quick-replies')"), "restore toolbar after styling");
    }
    await issue.evaluate("document.querySelector('form').append(document.querySelector('textarea').cloneNode())");
    await waitFor(() => issue.evaluate("!document.querySelector('#kosaji-quick-replies')"), "ambiguous composers");
    await issue.evaluate("document.querySelectorAll('textarea')[1].remove()");
    await waitFor(() => issue.evaluate("!!document.querySelector('#kosaji-quick-replies')"), "one composer remains");
    await issue.evaluate(`window.movedReply = document.querySelector('#kosaji-quick-replies button');
      document.querySelector('textarea').addEventListener('focus', () => document.body.append(window.movedReply), { once: true })`);
    await clickToolbarButton("button");
    assert.equal(await issue.evaluate("document.querySelector('textarea').value"), "", "moved buttons cannot edit the composer");
    await waitFor(() => issue.evaluate("!window.movedReply.isConnected && !!document.querySelector('form > #kosaji-quick-replies button')"), "repair a partially removed toolbar");
    for (const [attribute, value] of [
      ["inert", "true"], ["aria-disabled", "true"], ["aria-hidden", "true"], ["aria-disabled", "True"], ["aria-hidden", "TRUE"]
    ]) {
      await issue.evaluate(`document.querySelector('form').setAttribute('${attribute}', '${value}')`);
      await waitFor(() => issue.evaluate("!document.querySelector('#kosaji-quick-replies')"), `hide toolbar under ${attribute}`);
      await issue.evaluate(`document.querySelector('form').removeAttribute('${attribute}')`);
      await waitFor(() => issue.evaluate("!!document.querySelector('#kosaji-quick-replies button')"), `restore toolbar after ${attribute}`);
    }
    await issue.evaluate("document.querySelector('textarea').addEventListener('focus', event => event.target.setAttribute('aria-readonly', 'TRUE'), { once: true })");
    await clickToolbarButton("button");
    assert.equal(await issue.evaluate("document.querySelector('textarea').value"), "");
    await waitFor(() => issue.evaluate("!document.querySelector('#kosaji-quick-replies')"), "read-only composer retires toolbar");
    await issue.evaluate("document.querySelector('textarea').setAttribute('aria-readonly', 'false')");
    await waitFor(() => issue.evaluate("!!document.querySelector('#kosaji-quick-replies button')"), "restored editable composer");
    await clickToolbarButton("button");
    const text = await issue.evaluate("document.querySelector('textarea').value");
    assert.ok(text.length > 0, "real extension button inserts a stored reply");
    await issue.evaluate(`document.querySelector('textarea').maxLength = ${text.length}`);
    await clickToolbarButton("button");
    assert.equal(await issue.evaluate("document.querySelector('textarea').value"), text);
    assert.match(await issue.evaluate("document.querySelector('#kosaji-quick-replies [role=status]').textContent"), /field limit/);
    await issue.evaluate("document.querySelector('textarea').select()");
    await clickToolbarButton("button");
    assert.equal(await issue.evaluate("document.querySelector('textarea').value"), text);
    assert.equal(await issue.evaluate("document.querySelector('#kosaji-quick-replies [role=status]').textContent"), "");
    await issue.evaluate(`window.previousToolbar = document.querySelector('#kosaji-quick-replies');
      document.querySelector('textarea').replaceWith(Object.assign(document.createElement('textarea'), { id: 'new_comment_field', name: 'comment[body]' }))`);
    await waitFor(() => issue.evaluate("!window.previousToolbar.isConnected && document.querySelectorAll('#kosaji-quick-replies').length === 1"), "composer remount");
    await clickToolbarButton("button");
    assert.equal(await issue.evaluate("document.querySelector('textarea').value"), text);
    const { targetInfos } = await browser.cdp.send("Target.getTargets");
    const worker = targetInfos.find((target) => target.type === "service_worker" && target.url.startsWith(browser.extensionUrl));
    assert.ok(worker, "manifest service worker is loaded");
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    assert.equal(await browser.cdp.evaluate("chrome.runtime.onMessage.hasListeners()", sessionId), true);
    await browser.cdp.send("Target.detachFromTarget", { sessionId });
    // Stop the actual worker and wake it from the GitHub toolbar.
    await browser.cdp.send("ServiceWorker.enable", {}, options.sessionId);
    const workers = [];
    browser.cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => workers.push(...versions), options.sessionId);
    await browser.cdp.send("ServiceWorker.disable", {}, options.sessionId);
    await browser.cdp.send("ServiceWorker.enable", {}, options.sessionId);
    await waitFor(() => workers.some((entry) => entry.scriptURL === worker.url), "worker version");
    const version = workers.findLast((entry) => entry.scriptURL === worker.url);
    await browser.cdp.send("ServiceWorker.stopWorker", { versionId: version.versionId }, options.sessionId);
    await waitFor(() => workers.findLast((entry) => entry.scriptURL === worker.url)?.runningStatus === "stopped", "service worker stop");
    await clickToolbarButton("button:last-child");
    const settingsUrl = `${browser.extensionUrl}/src/options.html#quick-replies`;
    let settingsTarget;
    await waitFor(async () => {
      const { targetInfos } = await browser.cdp.send("Target.getTargets");
      settingsTarget = targetInfos.find((target) => target.type === "page" && target.url === settingsUrl);
      return Boolean(settingsTarget);
    }, "Quick Replies settings tab");
    const settingsTab = await browser.cdp.send("Target.attachToTarget", { targetId: settingsTarget.targetId, flatten: true });
    await waitFor(() => browser.cdp.evaluate(`Boolean(
      document.querySelector('#quick-replies:target #add-quick-reply:enabled') &&
      document.querySelector('#quick-replies:target #quick-replies-list textarea:enabled')
    )`, settingsTab.sessionId), "Quick Replies add and edit controls");
    assert.equal(await issue.evaluate("document.querySelector('textarea').value"), text);
    await waitFor(() => workers.findLast((entry) => entry.scriptURL === worker.url)?.runningStatus === "running", "service worker restart");
    const restarted = (await browser.cdp.send("Target.getTargets")).targetInfos.find((entry) => entry.type === "service_worker" && entry.url === worker.url);
    const restartedSession = await browser.cdp.send("Target.attachToTarget", { targetId: restarted.targetId, flatten: true });
    assert.equal(await browser.cdp.evaluate("chrome.runtime.onMessage.hasListeners()", restartedSession.sessionId), true);
    const popup = await browser.page(`${browser.extensionUrl}/src/popup.html`);
    await browser.cdp.send("Page.enable", {}, popup.sessionId);
    await browser.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 320, height: 600, deviceScaleFactor: 1, mobile: false
    }, popup.sessionId);
    await browser.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      window.removalAttempts = 0;
      chrome.permissions.contains = (_details, done) => done(window.removalAttempts < 2);
      chrome.permissions.remove = (_details, done) => done(++window.removalAttempts === 2);
      chrome.permissions.request = () => { throw new Error("Unexpected permission request"); };
      const get = chrome.storage.sync.get.bind(chrome.storage.sync);
      chrome.storage.sync.get = () => {
        chrome.storage.sync.get = get;
        throw new Error("Synthetic storage failure");
      };
    })()` }, popup.sessionId);
    await popup.reload();
    await waitFor(() => popup.evaluate("!document.querySelector('#retry-load').hidden"), "popup retry after load failure");
    assert.equal(await popup.evaluate("document.querySelectorAll('input:disabled').length"), 3);
    await popup.evaluate("document.querySelector('#retry-load').focus();document.querySelector('#retry-load').click()");
    await waitFor(() => popup.evaluate("document.querySelectorAll('input:enabled').length === 3"), "popup retry completion");
    assert.equal(await popup.evaluate("document.activeElement.id"), "timeline-enabled");
    assert.equal(await popup.evaluate("document.querySelector('#popup-status').textContent"), "");
    assert.equal(await popup.evaluate("document.querySelector('#retry-load').hidden"), true);
    const remove = "document.querySelector('#remove-download-permission')";
    assert.equal(await popup.evaluate(remove + ".hidden"), false);
    await popup.evaluate(remove + ".focus();" + remove + ".click()");
    await waitFor(() => popup.evaluate("window.removalAttempts === 1 && !!document.querySelector('#popup-status').textContent"), "failed permission removal");
    assert.equal(await popup.evaluate("document.activeElement.id"), "remove-download-permission");
    assert.equal(await popup.evaluate("document.body.scrollWidth <= 320 && document.body.scrollHeight <= 600"), true);
    await popup.evaluate(remove + ".click()");
    await waitFor(() => popup.evaluate(remove + ".hidden && window.removalAttempts === 2"), "permission removal retry");
    assert.equal(await popup.evaluate("document.activeElement.id"), "attachment-filename-enabled");
    assert.equal(await popup.evaluate("document.querySelector('#attachment-filename-enabled').checked"), false);
    await popup.evaluate(`(() => {
      const field = document.querySelector('#timeline-enabled');
      const original = window.setTimeout;
      let expire;
      window.setTimeout = (fn, delay) => { if (delay === 5000) expire = fn; return original(fn, delay); };
      chrome.storage.sync.set = (_entries, done) => { window.lateSave = done; };
      window.beforeSave = field.checked;
      field.focus();
      field.click();
      window.setTimeout = original;
      expire();
    })()`);
    await waitFor(() => popup.evaluate("!document.querySelector('#timeline-enabled').disabled"), "unconfirmed popup save");
    assert.equal(await popup.evaluate("window.lateSave();document.activeElement.id"), "timeline-enabled");
    assert.equal(await popup.evaluate("document.querySelector('#timeline-enabled').checked === window.beforeSave"), true);
    assert.equal(await popup.evaluate("document.querySelector('#popup-status').textContent.includes('confirm')"), true);
    await popup.evaluate("chrome.storage.local.remove(KosajiGithubSettings.ATTACHMENT_FILENAME_STORAGE_KEY)");
    await checkManualExpansion(browser);
    await checkTimeline(browser, options);
    await checkReplyEditing(browser);
    assert.equal(browser.fixtureErrors.length, 0);
    process.stdout.write("Loaded extension passed: popup recovery, options persistence and draft races, timeline controls and scroll position, composer replacement, and opening Quick Replies settings after service worker restart.\n");
  } finally { await browser.close(); }
}
main().catch((error) => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
