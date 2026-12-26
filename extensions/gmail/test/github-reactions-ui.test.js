"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), vm = require("node:vm");
const { runSource } = require("../../../packages/shared/vm-source.cjs");
const { installUiLocale } = require("./helpers/ui-locale.cjs");
const api = require("../src/github-reactions/shared.js");
const tick = () => new Promise(resolve => setImmediate(resolve));
const account = { id: 17, login: "fixture" };
const saved = { enabled: true, account, auto: true, counts: true };
const target = { owner: "org", repo: "tool", kind: "issues", number: "1", comment: "8000000001" };
const counts = Object.fromEntries(Object.keys(api.EMOJI).map(c => [c, Number(c === "eyes")]));
const github = { protocol: 1, mine: ["eyes"], counts };
const options = { id: "ext", frameId: 0, url: "chrome-extension://ext/src/options.html#github-reactions" };
const gmail = { ...options, url: "https://mail.google.com/mail/u/1/" };
const list = { action: "list", accountId: account.id, target };
const check = { action: "status" };

function worker(initial = saved) {
  let listen, timeout;
  const state = { settings: initial, permission: true, posted: [], mode: "ok", account };
  const chrome = {
    storage: { local: {
      async get() { return { [api.KEY]: await state.settings }; },
      async set(items) { if (state.failSave) throw new Error(); state.settings = items[api.KEY]; }
    } },
    permissions: { async contains() { return state.permission; } },
    runtime: { id: "ext", onMessage: { addListener(fn) { listen = fn; } }, connectNative() {
      let receive, disconnect;
      return {
        onMessage: { addListener(fn) { receive = fn; } }, onDisconnect: { addListener(fn) { disconnect = fn; } },
        disconnect() {},
        postMessage(request) {
          state.posted.push(request);
          state.onPost?.(request);
          const result = { ok: true, id: request.id, github: request.action === "status" ? { protocol: 1, account: state.account } : github };
          if (state.mode === "disconnect") return disconnect();
          if (state.mode === "timeout") return timeout();
          if (state.mode === "id") result.id = "invalid";
          if (state.mode === "malformed") result.github = { protocol: 1 };
          if (state.mode === "old") result.github = {};
          if (state.mode === "failed") { result.ok = false; result.error = "access"; }
          if (state.mode === "false-string") result.ok = "false";
          if (state.mode === "mixed") result.error = "access";
          if (state.mode === "duplicate") result.github = { ...github, mine: ["eyes", "eyes"] };
          if (state.mode === "ok" && request.action === "remove") result.github = { ...github, mine: [] };
          receive(result);
        }
      };
    } }
  };
  runSource("src/github-reactions/background.js", vm.createContext({
    KosajiGitHub: api, KosajiReplyDraft: { HOST: "fixture" }, chrome, URL, crypto,
    setTimeout(fn) { timeout = fn; }, clearTimeout() {}
  }));
  state.expire = () => timeout();
  state.send = (message, sender = gmail) => new Promise(resolve => {
    if (!listen({ channel: api.CHANNEL, ...message }, sender, resolve)) resolve(null);
  });
  return state;
}

test("worker validates sender, channel, binding, permissions and data crossing the native boundary", async () => {
  const w = worker();
  assert.equal(await w.send({ channel: "other" }), null);
  for (const sender of [options, { ...gmail, frameId: 7 }, { ...gmail, id: "foreign" }, { ...gmail, url: "https://mail.google.com.invalid/mail/" }]) {
    assert.equal((await w.send(list, sender)).ok, false);
  }
  for (const message of [check, { action: "save" }, { ...list, accountId: 37 },
    { ...list, target: { ...target, comment: "x" } }, { ...list, action: "add", content: "bad" }]) {
    assert.equal((await w.send(message)).ok, false);
  }
  w.permission = false;
  assert.equal((await w.send(list)).error, "permission");
  assert.equal(w.posted.length, 0);
  w.permission = true;
  assert.deepEqual((await w.send({ ...list, action: "remove", content: "eyes", email_token: "secret", body: "private" })).mine, []);
  assert.deepEqual(Object.keys(w.posted[0]).sort(), ["account", "action", "content", "id", "target", "type", "version"]);
  for (const [mode, error] of Object.entries({ old: "update", malformed: "update", id: "update", timeout: "timeout", failed: "access", disconnect: "helper" })) {
    w.mode = mode;
    assert.equal((await w.send(list)).error, error);
  }
});

test("the worker requires explicit success and confirmation of the requested GitHub reaction", async () => {
  const w = worker();
  for (const mode of ["false-string", "mixed", "duplicate"]) {
    w.mode = mode;
    assert.equal((await w.send(list)).error, "update");
  }
  w.mode = "unchanged";
  for (const [action, content] of [["add", "heart"], ["remove", "eyes"]]) {
    const result = await w.send({ ...list, action, content });
    assert.equal(result.ok, false);
    assert.equal(result.error, "unavailable");
  }
  assert.equal((await w.send({ ...list, action: "add", content: "eyes" })).ok, true);
  assert.equal(w.posted.length, 6);
});

test("late Mail reaction prerequisites cannot launch a helper or block a later save", async () => {
  for (const field of ["settings", "permission"]) {
    const w = worker();
    const waiting = Promise.withResolvers();
    w[field] = waiting.promise;
    const save = { action: "save", expected: saved, next: { ...saved, counts: false } };
    const result = w.send(save, options);
    await tick();
    w.expire();
    assert.equal((await Promise.race([result, tick()]))?.error, "timeout");
    waiting.resolve(field === "permission" ? true : saved);
    await tick();
    assert.equal(w.posted.length, 0);
    w[field] = field === "permission" ? true : saved;
    assert.equal((await w.send(save, options)).ok, true);
  }
});

test("disabled reactions and changed accounts take effect while permission checks are pending", async () => {
  for (const next of [api.settings(), { ...saved, account: { ...account, id: 42 } }]) {
    const w = worker();
    const permissions = Promise.withResolvers();
    w.permission = permissions.promise;
    const result = w.send({ ...list, action: "add", content: "eyes" });
    await tick();
    w.settings = next;
    permissions.resolve(true);
    assert.equal((await result).error, "mismatch");
    assert.equal(w.posted.length, 0);
  }
});

test("a delayed CLI check cannot overwrite newer settings or enable reactions after permission loss", async () => {
  for (const reason of ["conflict", "permission"]) {
    const w = worker();
    const expected = reason === "conflict" ? api.settings() : saved;
    w.onPost = () => { w.settings = expected; w.permission = reason !== "permission"; };
    const result = await w.send({ action: "save", expected: saved, next: { ...saved, counts: false } }, options);
    assert.equal(result.error, reason);
    assert.deepEqual(w.settings, expected);
  }
});

test("settings writes serialize, verify the selected account and allow disabling without CLI access", async () => {
  const w = worker(api.settings());
  const save = { action: "save", expected: api.settings(), next: saved };
  assert.equal((await w.send(list)).ok, false);
  assert.deepEqual((await w.send(check, options)).account, account);
  w.account = { ...account, id: 18 };
  assert.equal((await w.send(save, options)).error, "mismatch");
  w.account = account;
  w.failSave = true;
  assert.equal((await w.send(save, options)).error, "storage");
  w.failSave = false;
  const [first, stale] = await Promise.all([w.send(save, options), w.send(save, options)]);
  assert.equal(first.ok, true);
  assert.equal(stale.error, "conflict");
  assert.equal((await w.send({ action: "save", expected: saved, next: { ...saved, account: { ...account, id: 18 } } }, options)).error, "mismatch");
  w.permission = false;
  assert.equal((await w.send({ action: "save", expected: saved, next: api.settings() }, options)).ok, true);
  assert.equal(w.settings.account, null);
});

class Element {
  constructor() { this.children = []; this.events = {}; this.isConnected = true; }
  addEventListener(name, fn) { this.events[name] = fn; }
  click(trusted = true) { return this.events.click({ isTrusted: trusted, preventDefault() {}, stopPropagation() {} }); }
  append(...items) { this.children.push(...items); }
  get childNodes() { return this.children; }
  replaceChildren(...items) { this.children = items; }
  setAttribute(name, value) { this[name] = value; }
  getAttribute(name) { return this[name]; }
  closest() { return null; }
  remove() { this.isConnected = false; }
  after(el) { this.nextElementSibling = el; }
  getClientRects() { return this.hidden ? [] : [1]; }
}

function settingsPage(w, read = async () => ({ [api.KEY]: w.settings })) {
  const fields = {};
  const get = name => fields["github-" + name];
  let expire;
  const context = vm.createContext({
    KosajiGitHub: api, document: { getElementById: id => fields[id] = new Element() },
    setTimeout(fn) { expire = fn; }, clearTimeout() {},
    chrome: { storage: { local: { get: read } },
      permissions: { request: async () => w.permission }, runtime: { sendMessage: msg => w.send(msg, options) } }
  });
  installUiLocale(context);
  runSource("src/github-reactions/options.js", context);
  return { get, expire: () => expire() };
}

test("Mail reaction settings keep failed reads locked and retry without reloading other modules", async () => {
  const w = worker();
  const slow = Promise.withResolvers();
  let reads = 0;
  const { get, expire } = settingsPage(w, () => {
    if (++reads === 1) return slow.promise;
    if (reads === 2) throw new Error("private details");
    return { [api.KEY]: saved };
  });
  expire();
  await tick();
  for (const field of ["enabled", "save", "auto", "counts", "check"]) assert.equal(get(field).disabled, true);
  assert.equal(get("reload").hidden, false);
  await get("save").click();
  await get("reload").click();
  assert.doesNotMatch(get("status").textContent, /private/);
  assert.equal(get("reload").disabled, false);
  await get("reload").click();
  slow.resolve({});
  await tick();
  assert.equal(get("reload").hidden, true);
  assert.equal(get("enabled").checked, true);
  assert.equal(get("account").textContent, "@fixture");
  assert.equal(get("status").textContent, "");
  assert.equal(w.posted.length, 0);
});

test("settings conflicts preserve unsaved reaction choices until explicit reload", async () => {
  const w = worker();
  const { get } = settingsPage(w);
  await tick();
  get("counts").checked = false;
  w.settings = { ...saved, auto: false };
  await get("save").click();
  assert.equal(get("counts").checked, false);
  assert.equal(get("auto").checked, true);
  assert.equal(get("save").disabled, true);
  assert.equal(get("reload").hidden, false);
  assert.match(get("reload").textContent, /破棄/);
  await get("reload").click();
  assert.equal(get("auto").checked, false);
  assert.equal(get("counts").checked, true);
  assert.equal(get("save").disabled, false);
  assert.equal(get("reload").hidden, true);
});

test("a renamed login with the same numeric ID requires disabling before rebinding", async () => {
  const w = worker();
  const { get } = settingsPage(w);
  await tick();
  w.account = { ...account, login: "renamed" };
  await get("check").click();
  assert.equal(get("account").textContent, "—");
  assert.equal(get("save").disabled, true);
  assert.match(get("status").textContent, /アカウント/);
  get("enabled").checked = false;
  get("enabled").events.change();
  await get("save").click();
  assert.equal(w.settings.enabled, false);
  await get("check").click();
  assert.equal(get("account").textContent, "@renamed");
});

test("reaction settings require explicit permission, valid status and the exact saved preferences", async () => {
  const w = worker(api.settings());
  const { get } = settingsPage(w);
  await tick();
  w.permission = "false";
  let sends = 0;
  let result = { ok: true, account };
  w.send = async () => { sends++; return result; };
  await get("check").click();
  assert.equal(sends, 0);
  w.permission = true;
  for (result of [undefined, { ok: "true", account }, { ok: true, account: { id: -1, login: "private" } }]) {
    await get("check").click();
    assert.equal(get("enabled").disabled, true);
    assert.equal(get("account").textContent, "—");
  }
  result = { ok: true, account };
  await get("check").click();
  get("enabled").checked = true;
  get("enabled").events.change();
  for (result of [{ ok: true }, { ok: true, settings: api.settings() }]) {
    await get("save").click();
    assert.equal(get("enabled").checked, true);
    assert.equal(get("account").textContent, "@fixture");
    assert.equal(get("status").textContent, require("../_locales/ja/messages.json").reply_draft_could_not_save_try_again.message);
  }
});

test("localized settings require explicit permission, display login, and refuse silent rebinding", async () => {
  const w = worker(api.settings());
  const { get } = settingsPage(w);
  await tick();
  assert.ok(get("enabled").disabled);
  w.permission = false;
  await get("check").click();
  assert.ok(get("status").textContent);
  assert.equal(w.posted.length, 0);
  w.permission = true;
  await get("check").click();
  assert.equal(get("account").textContent, "@fixture");
  get("enabled").checked = get("counts").checked = true;
  get("enabled").events.change();
  await get("save").click();
  assert.deepEqual(w.settings, saved);
  w.account = { ...account, id: 50 };
  await get("check").click();
  assert.ok(get("save").disabled);
  assert.match(get("status").textContent, /アカウント/);
  get("enabled").checked = false;
  get("enabled").events.change();
  await get("save").click();
  assert.equal(w.settings.enabled, false);
});

function anchor(href, textContent, quoted = false) { return { href, textContent, closest: () => quoted }; }
const link = api.link(target);
const header = anchor(link, "(Org/Tool#1)");
const footer = anchor(link.replace("#", "?email_source=notifications_mention&email_token=hidden#"), "view it on GitHub");
async function content(settings = saved) {
  let changed, schedule, mutate;
  const msg = new Element(), body = new Element(), sender = new Element();
  const state = { body, msg, bodies: [body], sender, senders: [sender], anchors: [header, footer], calls: [], response: { ok: true, ...github } };
  sender.matches = () => !state.wrong;
  sender.closest = selector => selector === ".adn" ? msg : null;
  msg.querySelectorAll = () => state.bodies;
  body.closest = selector => selector.includes(".adn") ? msg : null;
  body.querySelectorAll = () => state.anchors.map(a => ({
    ...a, closest: selector => sender.closest(selector) || a.closest(selector)
  }));
  const context = vm.createContext({
    KosajiGitHub: api, document: { body, querySelectorAll: () => state.senders, createElement: () => new Element() },
    chrome: {
      runtime: { async sendMessage(message) { state.calls.push(message); return state.response; } },
      storage: { onChanged: { addListener(fn) { changed = fn; } }, local: { async get() { return { [api.KEY]: settings }; } } }
    },
    location: { href: gmail.url }, URL, getComputedStyle: () => ({ visibility: "visible" }),
    MutationObserver: class { constructor(fn) { mutate = fn; } disconnect() {} observe() {} },
    setTimeout(fn, delay) {
      if (delay === 95000) { state.expire = fn; return 2; }
      schedule = fn;
      return 1;
    },
    clearTimeout(id) { if (id === 2) state.expire = null; else schedule = null; }
  });
  installUiLocale(context, "en");
  runSource("src/github-reactions/content.js", context);
  await tick();
  state.configure = next => changed({ [api.KEY]: { newValue: next } }, "local");
  state.mutate = record => {
    mutate([record]);
    return !!schedule;
  };
  state.scan = async () => {
    state.mutate({ type: "childList", target: body, addedNodes: [], removedNodes: [] });
    const run = schedule;
    schedule = null;
    run();
    await tick();
  };
  state.root = () => body.nextElementSibling;
  await state.scan();
  return state;
}
test("Gmail reads the matched notification only, isolates settings and revalidates the target before clicks", async () => {
  const f = await content();
  const root = f.root(), eyes = root.children[8];
  assert.equal(eyes.textContent, "👀 1");
  assert.equal(eyes["aria-pressed"], "true");
  assert.equal(root.children[10].href, link);
  assert.doesNotMatch(JSON.stringify(f.calls), /email_token|hidden/);
  eyes.click(false);
  assert.equal(f.calls.length, 1);
  f.response = { ok: false, error: "access" };
  eyes.click();
  eyes.click();
  await tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].action, "remove");
  assert.match(root.children.at(-1).textContent, /repository/);
  assert.equal(eyes["aria-pressed"], "true");
  f.anchors = [header];
  eyes.click();
  await f.scan();
  assert.equal(f.calls.length, 2);
  assert.equal(root.isConnected, false);
  f.anchors = [header, footer];
  f.configure({ ...saved, auto: false, counts: false });
  await f.scan();
  assert.equal(f.calls.length, 2);
  f.response = { ok: true, ...github };
  f.root().children[9].click();
  await tick();
  assert.equal(f.calls.at(-1).action, "list");
  assert.equal(f.root().children[8].textContent, "👀");
  f.root().children[1].click();
  await tick();
  assert.equal(f.calls.at(-1).action, "add");
  f.wrong = true;
  await f.scan();
  assert.equal(f.root().isConnected, false);
  f.wrong = false;
  await f.scan();
  f.configure(api.settings());
  assert.equal(f.root().isConnected, false);
});
test("duplicate GitHub sender labels keep one stable reaction bar and one automatic lookup", async () => {
  const f = await content();
  const root = f.root();
  f.senders.push({ ...f.sender });
  await f.scan();
  await f.scan();
  assert.equal(f.calls.length, 1);
  assert.equal(f.root(), root);
  for (const sender of f.senders) sender.checkVisibility = () => false;
  root.children[1].click();
  await f.scan();
  assert.equal(f.calls.length, 1);
  assert.equal(root.isConnected, false);
  f.senders[1].checkVisibility = () => true;
  await f.scan();
  assert.equal(f.calls.length, 2);
  assert.equal(f.root().isConnected, true);
});

test("Gmail ignores ambiguous, quoted, malformed and foreign URLs but accepts Google's encoded link", async () => {
  const f = await content({ ...saved, auto: false });
  const other = anchor(link + "2", "view it on GitHub");
  for (const links of [[header, other], [header, footer, other], [header, anchor(link, "view it on GitHub", true)],
    [footer], [header, anchor("invalid", "view it on GitHub")], [header, anchor(link.replace("github.com", "github.com.example.test"), "view it on GitHub")],
    [header, anchor(link.replace("issuecomment", "discussion_r"), "view it on GitHub")]]) {
    f.anchors = links;
    await f.scan();
    assert.equal(f.root().isConnected, false);
  }
  f.anchors = [anchor("https://www.google.com/url?q=" + encodeURIComponent(link), "Org/Tool#1"), anchor(link, "reference"), footer];
  await f.scan();
  assert.equal(f.root().isConnected, true);
  f.body.hidden = true;
  await f.scan();
  assert.equal(f.root().isConnected, false);
});

test("a GitHub sender cannot authorize a nested or ambiguous Gmail body during a redraw", async () => {
  const f = await content({ ...saved, auto: false });
  const original = f.root();
  const duplicate = new Element();
  duplicate.closest = f.body.closest;
  duplicate.querySelectorAll = f.body.querySelectorAll;
  f.bodies.push(duplicate);
  original.children[1].click();
  assert.equal(f.calls.length, 0);
  await f.scan();
  assert.equal(original.isConnected, false);
  await f.scan();
  assert.equal(duplicate.nextElementSibling, undefined);
  f.body.hidden = true;
  await f.scan();
  assert.ok(duplicate.nextElementSibling.isConnected);
  const previous = duplicate.nextElementSibling;
  const nested = new Element();
  duplicate.closest = selector => selector.includes(".adn") ? nested : null;
  previous.children[1].click();
  await f.scan();
  assert.equal(f.calls.length, 0);
  assert.equal(previous.isConnected, false);
  f.body.hidden = false;
  f.body.checkVisibility = () => false;
  await f.scan();
  assert.equal(f.root().isConnected, false);
  f.sender.closest = () => null;
  f.body.checkVisibility = () => true;
  await f.scan();
  assert.equal(f.root().isConnected, false);
  f.sender.closest = selector => selector.includes("[data-message-id]") ? f.msg : null;
  f.body.closest = f.sender.closest;
  await f.scan();
  assert.equal(f.root().isConnected, true);
});

test("reaction controls require visible, unambiguous links and stay next to the recognized message", async () => {
  const f = await content({ ...saved, auto: false });
  const conflicting = anchor(link + "2", "Org/Tool#1");
  const hidden = { ...footer, checkVisibility: () => false };
  for (const anchors of [[header, conflicting, footer], [conflicting, header, footer], [header, hidden],
    [{ ...header, innerText: "another reference" }, footer]]) {
    f.anchors = anchors;
    await f.scan();
    assert.equal(f.root().isConnected, false);
  }
  f.anchors = [header, header, footer, footer];
  await f.scan();
  const root = f.root();
  assert.equal(root.isConnected, true);
  f.body.nextElementSibling = new Element();
  root.children[1].click();
  assert.equal(f.calls.length, 0);
  await f.scan();
  assert.equal(f.root(), root);
  f.anchors = [header, hidden];
  root.children[1].click();
  assert.equal(f.calls.length, 0);
  f.anchors = [header, footer];
  const response = Promise.withResolvers();
  f.response = response.promise;
  root.children[1].click();
  assert.equal(root.children[1].disabled, true);
  f.body.nextElementSibling = null;
  response.resolve({ ok: true, ...github });
  await tick();
  await f.scan();
  assert.equal(root.children[1].disabled, false);
  assert.equal(root.children[8]["aria-pressed"], "false");
  assert.equal(root.children.at(-1).textContent, "");
});

test("displaced reactions and altered permalinks cannot act and recover without another lookup", async () => {
  const f = await content();
  const root = f.root(), eyes = root.children[8], open = root.children[10];
  const blocked = (trusted = true, type = "click") => {
    let cancelled = false;
    open.events[type]({ isTrusted: trusted, preventDefault() { cancelled = true; }, stopPropagation() {} });
    return cancelled;
  };
  assert.equal(blocked(), false);
  assert.equal(blocked(false), true);
  open.href = link + "2";
  assert.equal(blocked(true, "auxclick"), true);
  eyes.click();
  await f.scan();
  assert.equal(open.href, link);
  assert.equal(blocked(), false);
  eyes.closest = () => root;
  eyes.textContent = "👍";
  assert.ok(f.mutate({ type: "childList", target: eyes }));
  eyes.click();
  await f.scan();
  assert.equal(eyes.textContent, "👀 1");
  root.children.splice(8, 1);
  eyes.click();
  await f.scan();
  assert.equal(root.children[8], eyes);
  assert.equal(f.calls.length, 1);
  const response = Promise.withResolvers();
  f.response = response.promise;
  eyes.click();
  root.children.reverse();
  await f.scan();
  assert.equal(root.children[8], eyes);
  assert.equal(eyes.disabled, true);
  eyes.click();
  assert.equal(f.calls.length, 2);
  response.resolve({ ok: true, ...github });
  await tick();
  assert.equal(eyes.disabled, false);
  assert.equal(f.mutate({ type: "childList", target: eyes }), false);
  f.anchors = [footer];
  assert.equal(blocked(), true);
  root.children.splice(8, 1);
  await f.scan();
  assert.equal(eyes.isConnected, false);
});

test("only message changes, moved notifications and ancestor visibility schedule a Gmail rescan", async () => {
  const f = await content();
  const pane = new Element();
  pane.querySelector = () => null;
  assert.equal(f.mutate({ type: "attributes", target: pane }), false);
  const text = { nodeType: 3 }, unrelated = { nodeType: 1, matches: () => false, querySelector: () => null };
  const change = { type: "childList", target: pane, addedNodes: [text, unrelated], removedNodes: [] };
  assert.equal(f.mutate(change), false);
  const own = new Element();
  own.closest = () => pane;
  assert.equal(f.mutate({ type: "attributes", target: own }), false);
  own.closest = () => f.root();
  assert.equal(f.mutate({ type: "attributes", target: own }), false);
  assert.equal(f.mutate({ ...change, removedNodes: [{ ...unrelated, querySelector: () => f.sender }] }), true);
  await f.scan();
  assert.equal(f.mutate({ ...change, addedNodes: [{ nodeType: 1, matches: () => true }] }), true);
  await f.scan();
  pane.querySelector = () => f.sender;
  assert.equal(f.mutate({ type: "attributes", target: pane }), true);
  await f.scan();
  assert.equal(f.calls.length, 1);
});

test("a lost GitHub reply releases controls and a late reply cannot undo a refresh", async () => {
  const f = await content();
  const eyes = f.root().children[8], refresh = f.root().children[9], status = f.root().children.at(-1);
  const response = Promise.withResolvers();
  f.response = response.promise;
  eyes.click();
  assert.equal(refresh.disabled, true);
  f.expire();
  await tick();
  assert.equal(f.expire, null);
  assert.equal(refresh.disabled, false);
  assert.match(status.textContent, /Refresh reactions/);
  assert.equal(eyes["aria-pressed"], "true");
  assert.equal(f.calls.length, 2);
  f.response = { ok: true, ...github, mine: [] };
  refresh.click();
  await tick();
  response.resolve({ ok: true, ...github });
  await tick();
  assert.equal(f.expire, null);
  assert.equal(status.textContent, "");
  assert.equal(eyes["aria-pressed"], "false");
  f.response = { ok: false, error: "timeout" };
  eyes.click();
  await tick();
  assert.match(status.textContent, /Refresh reactions/);
  refresh.click();
  await tick();
  assert.match(status.textContent, /timed out/);
  assert.deepEqual(f.calls.map(c => c.action), ["list", "remove", "list", "add", "list"]);
});

test("a failed connection after an asynchronous update keeps the previous GitHub selection", async () => {
  const f = await content();
  f.response = Promise.reject(new Error("unavailable"));
  f.root().children[8].click();
  await tick();
  assert.equal(f.root().children[8]["aria-pressed"], "true");
  assert.match(f.root().children.at(-1).textContent, /Refresh reactions/);
});
