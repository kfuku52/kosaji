"use strict";
const path = require("node:path"), assert = require("node:assert/strict");
const { launchExtension, waitFor } = require("../../../packages/shared/extension-browser.cjs"), reply = require("../src/reply-draft/shared.js");
const settings = { enabled: false, account: "owner@example.test", calendarId: "owner@example.test", timezone: "Asia/Tokyo", intervalMinutes: 10 };
const panel = "#kosaji-calendar-panel", summary = `${panel} > summary`;
function center(page, selector) {
  return page.evaluate(`(async () => {
    const element = document.querySelector(${JSON.stringify(selector)});
    // Give ResizeObserver time to reposition the floating panel after its
    // event list changes. The old Run coordinates can land on the summary.
    if (element.closest('#kosaji-calendar-panel')) {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    element.scrollIntoView({ block: 'center' });
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
}
async function click(browser, page, selector) {
  const point = await center(page, selector);
  await browser.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point }, page.sessionId);
  await browser.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point }, page.sessionId);
}
async function checkPanelDragging(browser, gmail, options) {
  const bounds = () => gmail.evaluate(`document.querySelector('${panel}')?.getBoundingClientRect().toJSON()`);
  const isOpen = () => gmail.evaluate(`document.querySelector('${panel}').open`);
  const before = await bounds();
  const viewport = () => gmail.evaluate("({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight })");
  const size = await viewport();
  assert.ok(Math.abs(size.width - before.right - 18) < 1 && Math.abs(size.height - before.bottom - 18) < 1);

  const start = await center(gmail, summary);
  const end = { x: start.x - 160, y: start.y - 100 };
  const mouse = (type, point, extra) => browser.cdp.send("Input.dispatchMouseEvent", { type, ...point, ...extra }, gmail.sessionId);
  await mouse("mouseMoved", start, { buttons: 0 });
  await mouse("mousePressed", start, { button: "left", buttons: 1, clickCount: 1 });
  await mouse("mouseMoved", { x: start.x - 110, y: start.y - 75 }, { button: "left", buttons: 1 });
  await mouse("mouseReleased", end, { button: "left", clickCount: 1 });
  const moved = await bounds();
  assert.ok(Math.abs(moved.x - before.x + 160) < 1 && Math.abs(moved.y - before.y + 100) < 1,
    `drag should use the release position, moving the panel from (${before.x}, ${before.y}) by (-160, -100), got (${moved.x}, ${moved.y})`);
  assert.equal(await isOpen(), false, "drag release must not open the panel");

  const clickStart = await center(gmail, summary);
  const clickEnd = { x: clickStart.x + 2, y: clickStart.y + 1 };
  await mouse("mousePressed", clickStart, { button: "left", buttons: 1, clickCount: 1 });
  await mouse("mouseMoved", clickEnd, { button: "left", buttons: 1 });
  await mouse("mouseReleased", clickEnd, { button: "left", clickCount: 1 });
  assert.equal(await isOpen(), true, "the next click still opens the panel with slight pointer movement");
  // The status reply can resize and reposition the open panel a second time.
  await waitFor(() => gmail.evaluate("document.querySelector('#calendar-status').textContent.includes('owner@example.test')"), "panel status rendered");
  await waitFor(async () => {
    const opened = await bounds();
    return opened.right <= size.width && opened.bottom <= size.height;
  }, "expanded panel is within the viewport before the next click");
  await click(browser, gmail, summary);
  assert.equal(await isOpen(), false);
  await waitFor(() => options.evaluate("chrome.storage.local.get('kosajiCalendarPanelPosition').then(v => !!v.kosajiCalendarPanelPosition)"), "saved panel position");
  await gmail.reload();
  const matchesMovedPosition = async () => {
    const rect = await bounds();
    return rect && Math.abs(rect.x - moved.x) < 1 && Math.abs(rect.y - moved.y) < 1;
  };
  await waitFor(matchesMovedPosition, "restored panel position");

  await browser.cdp.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 200, deviceScaleFactor: 1, mobile: false }, gmail.sessionId);
  await waitFor(async () => {
    const rect = await bounds(), size = await viewport();
    return size.width === 320 && rect.left >= 0 && rect.top >= 0 && rect.right <= size.width && rect.bottom <= size.height;
  }, "panel stays visible in a smaller window");
  await browser.cdp.send("Emulation.clearDeviceMetricsOverride", {}, gmail.sessionId);
  await waitFor(matchesMovedPosition, "preferred position after enlarging the window");
}
async function checkPanelVisibility(browser, gmail, options) {
  const hidden = value => gmail.evaluate(`(() => {
    const element = document.querySelector('${panel}');
    return element?.hidden === ${value} && (element.getClientRects().length === 0) === ${value};
  })()`);
  await click(browser, gmail, "#calendar-hide-panel");
  await waitFor(() => hidden(true), "close button hides the collapsed panel");
  await waitFor(() => options.evaluate("!document.querySelector('#calendar-show-panel').checked"), "settings reflect the close");

  await gmail.reload();
  await waitFor(() => gmail.evaluate("document.querySelector('#calendar-hide-panel')?.disabled === false"), "restored visibility preference");
  assert.equal(await hidden(true), true);

  await click(browser, options, "#calendar-show-panel");
  await waitFor(() => hidden(false), "settings restore the panel without a Gmail reload");
  assert.equal(await gmail.evaluate(`document.querySelector('${panel}').open`), false);
}
async function main() {
  const browser = await launchExtension(path.resolve(__dirname, ".."));
  try {
    let worker;
    await waitFor(async () => { worker = (await browser.cdp.send("Target.getTargets")).targetInfos.find(t => t.type === "service_worker" && t.url.startsWith(browser.extensionUrl)); return worker; }, "Calendar worker");
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    await browser.cdp.send("Runtime.enable", {}, sessionId);
    await browser.cdp.evaluate(`chrome.permissions.contains=(_p,cb)=>cb(true);globalThis.calendarRequests=[];globalThis.calendarMode='ok';globalThis.calendarRaceReads=0;globalThis.calendarRaceDelivered=0;globalThis.calendarStatus={protocol:1,revision:0,settings:${JSON.stringify(settings)},ai:{provider:'codex',model:'',effort:''},running:false,lastAttempt:null,lastSuccess:null,error:null,migration:null,requests:[]};chrome.runtime.connectNative=()=>{let receive;return{onMessage:{addListener(fn){receive=fn}},onDisconnect:{addListener(){}},disconnect(){},postMessage(request){if(request.type!=='calendar'){receive({id:request.id,ok:true,providers:{codex:true,claude:true,copilot:true}});return;}calendarRequests.push(request);if(calendarMode==='race'&&request.action==='status'&&request.expectedAccount&&request.threadId==='a1'){const sequence=++calendarRaceReads,value=structuredClone(calendarStatus);if(sequence===1)value.requests=[];setTimeout(()=>{receive({id:request.id,ok:true,calendar:value});calendarRaceDelivered++;},sequence===1?500:20);return;}if(calendarMode==='old'){receive({id:request.id,ok:true,calendar:{protocol:0}});return;}if(request.expectedAccount&&request.expectedAccount!==calendarStatus.settings.account){receive({id:request.id,ok:false,error:'account_mismatch'});return;}if(request.action==='save'){calendarStatus.settings=request.settings;calendarStatus.ai=request.ai;calendarStatus.revision++;}receive({id:request.id,ok:true,calendar:structuredClone(calendarStatus)});}};};chrome.storage.local.set({kosajiReplyDraftPrototype:${JSON.stringify(reply.settings({ provider: "claude", models: { claude: "sonnet" }, efforts: { claude: "low" }, instructions: "PRIVATE_REPLY_PREFERENCES" }))}});`, sessionId);
    const options = await browser.page(`${browser.extensionUrl}/src/options.html#calendar-registration`);
    await options.evaluate("chrome.permissions.request=(_p,cb)=>cb(true)");
    await click(browser, options, "#calendar-refresh");
    await waitFor(() => options.evaluate("document.querySelector('#calendar-status').textContent.includes('owner@example.test')"), "Calendar settings");
    await options.evaluate("chrome.permissions.request=(_p,cb)=>cb(true);document.querySelector('#calendar-intervalMinutes').value='15';document.querySelector('#calendar-form').dispatchEvent(new Event('input',{bubbles:true}));");
    await click(browser, options, "#calendar-save");
    await waitFor(() => browser.cdp.evaluate("calendarRequests.some(r=>r.action==='save')", sessionId), "Calendar save");
    const saved = await browser.cdp.evaluate("calendarRequests.find(r=>r.action==='save')", sessionId);
    assert.deepEqual(saved.ai, { provider: "claude", model: "sonnet", effort: "low" }); assert.doesNotMatch(JSON.stringify(saved), /PRIVATE_REPLY_PREFERENCES/); assert.equal(saved.settings.intervalMinutes, 15);
    await waitFor(() => options.evaluate("!document.querySelector('#calendar-connect').disabled"), "Calendar save finished");
    await options.evaluate(`
      const interval = document.querySelector('#calendar-intervalMinutes');
      interval.value = '25';
      interval.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await browser.cdp.evaluate("calendarStatus.revision++; calendarStatus.settings.intervalMinutes = 30", sessionId);
    await click(browser, options, "#calendar-refresh");
    await waitFor(() => options.evaluate("!document.querySelector('#calendar-reload').hidden && document.querySelector('#calendar-save').disabled"), "Calendar settings conflict");
    assert.equal(await options.evaluate("document.querySelector('#calendar-intervalMinutes').value"), "25");
    await click(browser, options, "#calendar-reload");
    await waitFor(() => options.evaluate("document.querySelector('#calendar-reload').hidden && !document.querySelector('#calendar-save').disabled && document.querySelector('#calendar-intervalMinutes').value==='30'"), "Calendar settings reloaded");
    assert.equal(await browser.cdp.evaluate("calendarRequests.filter(r=>r.action==='save').length", sessionId), 1);
    await options.evaluate(`
      document.querySelector('#calendar-clientId').closest('details').open = true;
      document.querySelector('#calendar-clientId').value = 'client.apps.googleusercontent.com';
      document.querySelector('#calendar-clientSecret').value = 'PRIVATE_OAUTH_SECRET';
      chrome.permissions.request = (_p, cb) => { window.grantCalendarPermission = () => cb(true); };
    `);
    await click(browser, options, "#calendar-connect");
    await waitFor(() => options.evaluate("document.querySelector('#calendar-clientSecret').value===''"), "OAuth secret removed from form");
    assert.equal(await options.evaluate(`["run", "preview", "connect-calendar", "disconnect", "save"].every(
      id => document.getElementById("calendar-" + id).disabled)`), true);
    await options.evaluate(`
      document.querySelector('#calendar-clientSecret').value = 'NEXT_SECRET';
      window.grantCalendarPermission();
      chrome.permissions.request = (_p, cb) => cb(true);
    `);
    await waitFor(() => options.evaluate("!document.querySelector('#calendar-connect').disabled"), "connection finished");
    assert.equal(await options.evaluate("document.querySelector('#calendar-clientSecret').value"), "NEXT_SECRET");
    await options.evaluate("document.querySelector('#calendar-clientSecret').value = ''");
    assert.equal(await browser.cdp.evaluate("calendarRequests.filter(r => r.action === 'connect' && r.clientSecret === 'PRIVATE_OAUTH_SECRET').length", sessionId), 1);
    const stored = await options.evaluate("new Promise(r=>chrome.storage.local.get(null,r))"); assert.doesNotMatch(JSON.stringify(stored), /PRIVATE_OAUTH_SECRET|owner@example.test|calendarId/);
    const url = "https://mail.google.com/mail/u/0/#inbox/calendar-fixture";
    const fixture = '<!doctype html><html><body><a href="https://accounts.google.com" data-email="owner@example.test" aria-label="Google Account: Fixture (owner@example.test)">Account</a><div role="main"><h2 data-legacy-thread-id="a1">Current mail</h2><div class="a3s"><h2 data-legacy-thread-id="b2">Untrusted mail body heading</h2></div></div></body></html>';
    const gmail = await browser.page(url, { [url.split("#")[0]]: fixture });
    await waitFor(() => gmail.evaluate("document.querySelector('#kosaji-calendar-panel')?.hidden === false"), "Gmail Calendar controls");
    await checkPanelDragging(browser, gmail, options);
    await checkPanelVisibility(browser, gmail, options);
    const events = [{ title: "研究打合せ <img src=x onerror=alert(1)>", start: "2026-11-05T02:00:00Z", end: "2026-11-05T03:00:00Z", timezone: "Asia/Tokyo", allDay: false, location: "会議室A", url: "https://www.google.com/calendar/event?eid=verified&authuser=owner%40example.test" },
      { title: "提出期限", start: "2026-11-06", end: "2026-11-07", timezone: "Asia/Tokyo", allDay: true, location: "", url: "https://calendar.google.com/calendar/event?eid=deadline" }];
    await browser.cdp.evaluate(`calendarStatus.running=true;calendarStatus.requests=[{threadId:'a1',state:'done',reason:null,count:2,updatedAt:1,events:${JSON.stringify(events)}},{threadId:'b2',state:'done',reason:null,count:1,updatedAt:2,events:[{...${JSON.stringify(events[0])},title:'Unrelated calendar event'}]}]`, sessionId);
    await click(browser, gmail, summary);
    await waitFor(() => gmail.evaluate("document.querySelectorAll('.calendar-event-list > li').length===2 && document.querySelector('#calendar-status').textContent.includes('Processing')"), "event details on first open during registration");
    const before = await browser.cdp.evaluate("calendarRequests.length", sessionId);
    await gmail.evaluate("document.querySelector('#calendar-run').click()"); assert.equal(await browser.cdp.evaluate("calendarRequests.length", sessionId), before);
    // Content scripts use Chrome's optional permission API from their own world.
    // NativeMessaging is already granted by the fixture worker; a trusted click
    // must not request permissions through an unavailable content-script API.
    await click(browser, gmail, "#calendar-refresh");
    await waitFor(() => gmail.evaluate("document.querySelector('#calendar-status').textContent.includes('owner@example.test')"), "Gmail Calendar status");
    await click(browser, gmail, "#calendar-run");
    await waitFor(() => browser.cdp.evaluate("calendarRequests.some(r=>r.action==='run'&&r.expectedAccount==='owner@example.test')", sessionId), "account-bound manual run");
    await waitFor(() => gmail.evaluate("document.querySelectorAll('.calendar-event-list > li').length===2"), "registered event summaries");
    const displayed = await gmail.evaluate("Array.from(document.querySelectorAll('.calendar-event-list > li'),e=>({text:e.textContent,title:e.querySelector('strong').textContent,url:e.querySelector('a').href,target:e.querySelector('a').target,rel:e.querySelector('a').rel,images:e.querySelectorAll('img').length}))");
    assert.equal(displayed[0].title, events[0].title); assert.match(displayed[0].text, /11:00.*12:00.*会議室A/); assert.equal(displayed[0].url, events[0].url); assert.equal(displayed[0].target, "_blank"); assert.equal(displayed[0].rel, "noopener noreferrer"); assert.equal(displayed[0].images, 0);
    assert.match(displayed[1].text, /11\/6\/2026 \(all day\)/); assert.doesNotMatch(displayed[1].text, /11\/7/);
    await gmail.evaluate(`document.querySelector('.a3s').insertAdjacentHTML("beforeend", '<div id="calendar-requests">Mail text</div>')`);
    await click(browser, gmail, "#calendar-refresh");
    await waitFor(() => gmail.evaluate("!document.querySelector('#calendar-refresh').disabled"), "refresh after mail content update");
    assert.equal(await gmail.evaluate("document.querySelector('.a3s #calendar-requests').textContent"), "Mail text");
    await gmail.evaluate("document.querySelector('.a3s #calendar-requests').remove()");
    await click(browser, options, "#calendar-refresh");
    await waitFor(() => options.evaluate("document.querySelectorAll('.calendar-event-list > li').length===3"), "settings account-wide registered event summaries");
    await gmail.evaluate(`document.querySelector('[role="main"]').insertAdjacentHTML("beforeend",
      '<div class="gmail_quote"><h2 data-legacy-thread-id="b2">Quoted mail</h2></div>' +
      '<div inert><h2 data-legacy-thread-id="b2">Inactive pane</h2></div>')`);
    for (const style of ["visibility:hidden", "opacity:0"]) {
      await gmail.evaluate(`document.querySelector('h2[data-legacy-thread-id]').style.cssText=${JSON.stringify(style)}`);
      await waitFor(() => gmail.evaluate("document.querySelector('#calendar-requests').childElementCount===0"), "hidden conversation cleared");
      const prior = await browser.cdp.evaluate("calendarRequests.filter(r=>r.action==='run').length", sessionId);
      await gmail.evaluate(`window.runClicked = false;
        document.querySelector('#calendar-run').addEventListener('click', e => { window.runClicked = e.isTrusted; }, { once: true })`);
      await click(browser, gmail, "#calendar-run");
      assert.equal(await gmail.evaluate("window.runClicked"), true, "the hidden conversation check must actually click Run");
      assert.equal(await browser.cdp.evaluate("calendarRequests.filter(r=>r.action==='run').length", sessionId), prior);
      await gmail.evaluate("document.querySelector('h2[data-legacy-thread-id]').removeAttribute('style')");
      await waitFor(() => gmail.evaluate("document.querySelectorAll('.calendar-event-list > li').length===2"), "visible conversation restored");
    }
    await gmail.evaluate("document.querySelector('h2[data-legacy-thread-id]').setAttribute('data-legacy-thread-id','b2')");
    await waitFor(() => gmail.evaluate("document.querySelectorAll('.calendar-event-list > li').length===1 && document.querySelector('.calendar-event-list strong').textContent==='Unrelated calendar event'"), "preview-pane thread switch without a URL change");
    await gmail.evaluate("document.querySelector('h2[data-legacy-thread-id]').setAttribute('data-legacy-thread-id','c3')");
    await waitFor(() => gmail.evaluate("document.querySelectorAll('.calendar-event-list > li').length===0 && document.querySelector('#calendar-requests').textContent.includes('There are no calendar registration records for this email yet')"), "no unrelated events when current mail has no receipt");
    await gmail.evaluate("document.querySelector('h2[data-legacy-thread-id]').setAttribute('data-legacy-thread-id','a1')");
    await waitFor(() => gmail.evaluate("document.querySelectorAll('.calendar-event-list > li').length===2"), "restore the current conversation before response race");
    await browser.cdp.evaluate("calendarMode='race';calendarRaceReads=0;calendarRaceDelivered=0", sessionId);
    await gmail.evaluate("document.querySelector('#kosaji-calendar-panel').open=false"); await gmail.evaluate("document.querySelector('#kosaji-calendar-panel').open=true");
    await waitFor(() => browser.cdp.evaluate("calendarRaceReads===1", sessionId), "first pending panel read");
    await gmail.evaluate("document.querySelector('#kosaji-calendar-panel').open=false"); await gmail.evaluate("document.querySelector('#kosaji-calendar-panel').open=true");
    await waitFor(() => browser.cdp.evaluate("calendarRaceDelivered===2", sessionId), "reverse-order status replies");
    let stableSince = 0;
    await waitFor(async () => {
      assert.equal(await gmail.evaluate("document.querySelectorAll('.calendar-event-list > li').length"), 2, "an older status must not erase the latest event details");
      stableSince ||= Date.now(); return Date.now() - stableSince >= 200;
    }, "newer details preserved after the late response");
    await browser.cdp.evaluate("calendarMode='ok'", sessionId);
    await gmail.evaluate("document.querySelector('[data-email]').setAttribute('data-email','other@example.test');document.querySelector('[data-email]').setAttribute('aria-label','Google Account: Fixture (other@example.test)')");
    await waitFor(() => gmail.evaluate("!document.querySelector('.calendar-event-list') && document.querySelector('#calendar-status').textContent.includes('does not match')"), "account switch clears details without a manual refresh");
    await click(browser, gmail, "#calendar-run"); await waitFor(() => gmail.evaluate("document.querySelector('#calendar-status').textContent.includes('does not match')"), "changed account refusal");
    await browser.cdp.evaluate("calendarMode='old'", sessionId);
    await click(browser, options, "#calendar-refresh"); await waitFor(() => options.evaluate("document.querySelector('#calendar-status').textContent.includes('Update')"), "old helper refusal");
    assert.equal(browser.fixtureErrors.length, 0);
    process.stdout.write("Calendar browser checks passed: real settings/Gmail wiring, panel dragging, persistent hiding and restoration, event summaries/links, trusted clicks, CLI preference isolation, account switch refusal, old-helper refusal and no credential storage.\n");
  } finally { await browser.close(); }
}
module.exports = { main };
if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
