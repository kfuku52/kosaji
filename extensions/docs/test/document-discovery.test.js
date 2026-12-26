import test from "node:test";
import assert from "node:assert/strict";
import { BRIDGE_CAPABILITIES, BRIDGE_PROTOCOL_VERSION, PRODUCT_VERSION } from "../packages/core/src/version.js";

test("authorized document discovery and multi-selection preserve exact targets across tab switches", async (t) => {
  const first = "1Abcdefghijklmnop", second = "2OtherDocumentId", closed = "3ClosedDocumentId";
  let bridgeListener, runtimeListener;
  let selected = [first, second], callbackOverride, denied;
  let fetchOverride;
  let activeId = 7;
  let page = { files: [
    { id: first, name: "Fixture Alpha", capabilities: { canEdit: true } },
    { id: second, name: "Fixture Beta", capabilities: { canEdit: true } },
    { id: closed, name: "Fixture Read Only", capabilities: { canEdit: false } },
  ], nextPageToken: "opaque+/=&token" };
  const created = [], focused = [], calls = [], replies = [], flows = [], tokenCalls = [];
  const tabs = [{ id: 7 }, { id: 9 }, { id: 11 }, { id: 12, discarded: true }];
  const contexts = new Map([[7, first], [9, second], [11, "4UnselectedDocId"], [12, closed]]);
  const previousChrome = globalThis.chrome, previousFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: { onInstalled: { addListener() {} }, onStartup: { addListener() {} },
      onMessage: { addListener(fn) { runtimeListener = fn; } },
      connectNative() { return { onMessage: { addListener(fn) { bridgeListener = fn; } },
        onDisconnect: { addListener() {} }, postMessage(value) { replies.push(value); } }; } },
    tabs: {
      async query(filter) { return filter?.active ? [{ id: activeId, windowId: 1, active: true }] : tabs; },
      async sendMessage(tabId, message) {
        assert.equal(message.type, "kosaji.documentContext");
        const documentId = contexts.get(tabId);
        return documentId ? { ok: true, documentId } : { ok: false };
      },
      async create(value) {
        created.push(value);
        return { id: 100 + created.length, active: value.active ?? true, windowId: value.windowId ?? 1 };
      },
      async update(tabId, options) {
        focused.push({ tabId, options }); activeId = tabId;
        return { id: tabId, windowId: 1, active: true };
      },
    },
    identity: {
      async getAuthToken(value) { tokenCalls.push(value); return { token: "synthetic-token-value" }; },
      async removeCachedAuthToken() {},
      getRedirectURL(path) { return `https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/${path}`; },
      async launchWebAuthFlow({ url }) {
        flows.push(url);
        const params = new URLSearchParams(new URL(url).hash.slice(1));
        assert.equal(params.get("multiselect"), "1");
        const response = new URL(params.get("redirect_uri"));
        response.searchParams.set("state", params.get("state"));
        for (const id of selected) response.searchParams.append("document_id", id);
        return callbackOverride ? callbackOverride(response) : response.toString();
      },
    },
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    if (fetchOverride) return fetchOverride(url, init);
    const isDrive = new URL(url).hostname === "www.googleapis.com";
    const requestedId = new URL(url).pathname.split("/").at(-1);
    return new Response(JSON.stringify(isDrive ? page : { documentId: requestedId }), {
      status: String(url).includes(`/documents/${denied}?`) ? 403 : 200,
      headers: { "content-type": "application/json" },
    });
  };
  t.after(() => { globalThis.chrome = previousChrome; globalThis.fetch = previousFetch; });
  await import("../packages/extension/src/background.js");
  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION,
    protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES });
  const request = async (method, params = {}) => {
    const id = `request-${replies.length}`;
    await bridgeListener({ id, method, params, deadlineAt: Date.now() + 20_000 });
    return replies.find(r => r.id === id);
  };
  const message = type => new Promise(resolve => runtimeListener({ type }, {}, resolve));
  const picker = () => message("kosaji.openPicker");

  await t.test("multi-selection verifies grants, reuses loaded tabs and opens only missing documents", async () => {
    assert.equal((await picker()).ok, true);
    assert.deepEqual(created, []);
    assert.deepEqual(focused, []);
    assert.deepEqual(calls.map(c => c.url.searchParams.get("fields")), ["documentId", "documentId"]);
    for (const { init } of calls) {
      assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
    }
    selected = [second, first];
    assert.equal((await picker()).ok, true);
    assert.deepEqual(focused, [{ tabId: 9, options: { active: true } }]);
    assert.equal(created.length, 0);
    selected = [closed];
    assert.equal((await picker()).ok, true);
    assert.deepEqual(created.at(-1), { url: `https://docs.google.com/document/d/${closed}/edit` });
    denied = second; selected = [first, second];
    const count = created.length;
    assert.equal((await picker()).code, "DOCUMENT_ACCESS_DENIED");
    assert.equal(created.length, count);
    selected = ["5NewDocumentId", "6NewDocumentId"];
    assert.equal((await picker()).ok, true);
    assert.deepEqual(created.slice(-2), [
      { url: `https://docs.google.com/document/d/${selected[0]}/edit`, active: true },
      { url: `https://docs.google.com/document/d/${selected[1]}/edit`, active: false, windowId: 1 },
    ]);
    activeId = 7;
    denied = undefined;
  });

  await t.test("simultaneous popup and setup requests share one Picker flow and can retry after cancellation", async () => {
    const flowCount = flows.length, tabCount = created.length, tokenCount = tokenCalls.length;
    selected = [];
    callbackOverride = url => {
      url.searchParams.set("error", "cancelled");
      return url.toString();
    };
    const cancelled = await Promise.all([picker(), picker()]);
    callbackOverride = undefined;
    assert.deepEqual(cancelled.map(result => result.code), ["PICKER_CANCELLED", "PICKER_CANCELLED"]);
    assert.equal(flows.length, flowCount + 1);
    assert.equal(tokenCalls.length, tokenCount + 2);
    assert.equal(created.length, tabCount);
    selected = [closed];
    assert.deepEqual(await Promise.all([picker(), picker()]), [{ ok: true }, { ok: true }]);
    assert.equal(flows.length, flowCount + 2);
    assert.equal(created.length, tabCount + 1);
  });

  await t.test("access checks verify every returned identity before opening or focusing any document", async () => {
    const counts = [created.length, focused.length];
    selected = [closed, second];
    for (const unexpected of [{}, null, { documentId: first }, { documentId: ["private"] }]) {
      fetchOverride = url => Response.json(String(url).includes(closed) ? { documentId: closed } : unexpected);
      const response = await picker();
      assert.equal(response.code, "DOCUMENT_MISMATCH");
      assert.equal(response.ok, false);
      assert.doesNotMatch(response.message, /private|1Abcdefghijklmnop|2OtherDocumentId/);
      assert.deepEqual([created.length, focused.length], counts);
    }
    fetchOverride = () => Response.json({ documentId: second });
    assert.equal((await message("kosaji.popupStatus")).documentAuthorized, false);
    assert.equal((await message("kosaji.authorizeGoogle")).code, "DOCUMENT_MISMATCH");
    fetchOverride = undefined;
  });

  await t.test("success payloads with a provider error cannot authorize, list or open a document", async () => {
    const counts = [created.length, focused.length];
    const error = { message: "private-provider-error" };
    fetchOverride = () => Response.json({ documentId: first, files: page.files, error });
    try {
      assert.equal((await message("kosaji.popupStatus")).documentAuthorized, false);
      for (const [action, code] of [
        ["kosaji.authorizeGoogle", "DOCS_API_ERROR"],
        ["kosaji.createDocument", "DOCUMENT_CREATE_UNCONFIRMED"],
      ]) {
        const response = await message(action);
        assert.equal(response.code, code);
        assert.doesNotMatch(JSON.stringify(response), /private-provider-error/);
      }
      const result = await request("extension.listDocuments");
      assert.equal(result.error?.code, "INVALID_GOOGLE_RESPONSE");
      assert.doesNotMatch(JSON.stringify(result), /private-provider-error|Fixture Alpha/);
      assert.deepEqual([created.length, focused.length], counts);
    } finally { fetchOverride = undefined; }
  });

  await t.test("Picker rechecks loaded documents even when their tabs need no activation", async () => {
    const counts = [created.length, focused.length];
    const query = chrome.tabs.query;
    try {
      for (const tab of [7, 9]) {
        selected = [first, second, closed];
        chrome.tabs.query = async filter => {
          // A tab navigates or closes between discovery and reuse.
          if (filter.active) contexts.set(tab, tab === 7 ? second : undefined);
          return query(filter);
        };
        const result = await picker();
        contexts.set(tab, tab === 7 ? first : second);
        assert.equal(result.code, "DOCUMENT_MISMATCH");
        assert.deepEqual([created.length, focused.length], counts);
      }
    } finally {
      chrome.tabs.query = query;
    }
  });

  await t.test("Picker brings the first selected document forward across windows and checks the result", async () => {
    const { query, update } = chrome.tabs;
    const windows = [];
    const tabCount = created.length;
    let allowFocus = true;
    try {
      chrome.tabs.query = async filter => filter.active
        ? [{ id: activeId, active: true, windowId: activeId === 7 ? 1 : 2 }] : tabs;
      chrome.tabs.update = async (id, options) => {
        assert.equal(id, 9);
        assert.deepEqual(options, { active: true });
        return { id, active: true, windowId: 2 };
      };
      chrome.windows = { async update(id, options) {
        windows.push({ id, options });
        if (allowFocus) activeId = 9;
        return { id, focused: allowFocus };
      } };
      selected = [second, first];
      assert.equal((await picker()).ok, true);
      assert.deepEqual(windows, [{ id: 2, options: { focused: true } }]);
      assert.equal(activeId, 9);
      activeId = 7;
      allowFocus = false;
      selected = [second, closed];
      assert.equal((await picker()).code, "PICKER_TABS_FAILED");
      // Chrome can grant focus while the user is already switching tabs.
      chrome.windows.update = async id => ({ id, focused: true });
      assert.equal((await picker()).code, "DOCUMENT_MISMATCH");
      assert.equal(created.length, tabCount);
    } finally {
      activeId = 7;
      Object.assign(chrome.tabs, { query, update });
      delete chrome.windows;
    }
  });

  await t.test("Picker rechecks focus before opening more tabs even when the first tab was active", async () => {
    const { query } = chrome.tabs;
    const before = created.length;
    let reads = 0;
    selected = [first, closed];
    chrome.tabs.query = async filter => {
      if (filter.active && ++reads === 2) activeId = 9;
      return query(filter);
    };
    try {
      assert.equal((await picker()).code, "DOCUMENT_MISMATCH");
      assert.equal(created.length, before);
    } finally {
      activeId = 7;
      chrome.tabs.query = query;
    }
  });

  await t.test("Picker opens remaining tabs in the first document's window and stops on inconsistent acknowledgements", async () => {
    const { query, update, create } = chrome.tabs;
    const opened = created.length;
    const windows = [];
    try {
      selected = [second, closed, "7MoreDocumentId"];
      chrome.windows = { async update(id) {
        windows.push(id);
        activeId = 9;
        return { id, focused: true };
      } };
      const target = { id: 9, active: true, windowId: 2 };
      for (const receipt of [undefined, { ...target, id: 11 }, { ...target, active: false }, { ...target, windowId: -1 }]) {
        chrome.tabs.update = async () => receipt;
        assert.equal((await picker()).code, "PICKER_TABS_FAILED");
        assert.deepEqual(windows, []);
        assert.equal(created.length, opened);
      }
      chrome.tabs.update = async () => target;
      chrome.tabs.query = async filter => filter.active && activeId === 9 ? [target] : query(filter);
      assert.equal((await picker()).ok, true);
      assert.deepEqual(windows, [2]);
      assert.deepEqual(created.slice(opened).map(tab => [tab.windowId, tab.active]), [[2, false], [2, false]]);
      for (const mismatch of [{ windowId: 3 }, { id: 9 }]) {
        const before = created.length;
        chrome.tabs.create = async value => ({ ...await create(value), ...mismatch });
        assert.equal((await picker()).code, "PICKER_TABS_FAILED");
        assert.equal(created.length, before + 1);
      }
      activeId = 7;
      chrome.windows.update = async () => ({ id: 1, focused: true });
      assert.equal((await picker()).code, "PICKER_TABS_FAILED");
    } finally {
      activeId = 7;
      Object.assign(chrome.tabs, { query, update, create });
      delete chrome.windows;
    }
  });

  await t.test("a browser error after Picker verification gives recovery advice without tab or URL details", async () => {
    for (const operation of ["query", "create", "update"]) {
      const original = chrome.tabs[operation];
      try {
        selected = [operation === "update" ? second : closed];
        chrome.tabs[operation] = async () => { throw new Error("private tab and URL"); };
        const failure = await picker();
        assert.equal(failure.code, "PICKER_TABS_FAILED");
        assert.doesNotMatch(JSON.stringify(failure), /private/);
      } finally {
        chrome.tabs[operation] = original;
      }
    }
  });

  await t.test("missing or inconsistent tab confirmations stop a selection and never repeat a document write", async () => {
    const { create } = chrome.tabs;
    try {
      const tab = { id: 101, active: true, windowId: 1 };
      for (const result of [undefined, null, {}, { ...tab, id: -1 }, { ...tab, id: "private" },
        { ...tab, windowId: -1 }, { ...tab, active: false }, { ...tab, discarded: true }]) {
        selected = [closed, "6NewDocumentId"];
        const opened = created.length;
        chrome.tabs.create = async value => { created.push(value); return result; };
        const selection = await picker();
        assert.equal(selection.code, "PICKER_TABS_FAILED");
        assert.equal(created.length, opened + 1);
        const before = calls.length;
        fetchOverride = () => Response.json({ documentId: closed });
        const creation = await message("kosaji.createDocument");
        fetchOverride = undefined;
        assert.equal(creation.code, "DOCUMENT_OPEN_FAILED");
        assert.equal(calls.length, before + 1);
        assert.equal(created.length, opened + 2);
        assert.doesNotMatch(JSON.stringify([selection, creation]), /private|3ClosedDocumentId/);
      }
      const opened = created.length;
      selected = [closed, "6NewDocumentId", "7MoreDocumentId"];
      chrome.tabs.create = async value => { created.push(value); return { ...tab, id: 100 + created.length }; };
      assert.equal((await picker()).code, "PICKER_TABS_FAILED");
      assert.equal(created.length, opened + 2, "an unexpected foreground tab stops the batch");
    } finally {
      chrome.tabs.create = create;
      fetchOverride = undefined;
    }
  });

  await t.test("ambiguous or stale active tabs never select an arbitrary document for consent or Picker placement", async () => {
    const original = chrome.tabs.query;
    const previousSelection = selected;
    const send = chrome.tabs.sendMessage;
    const tab = { id: 7, active: true, windowId: 1 };
    let probes = 0;
    chrome.tabs.sendMessage = (...args) => { probes++; return send(...args); };
    const before = [tokenCalls.length, calls.length, created.length, focused.length];
    try {
      for (const active of [[tab, { ...tab, id: 9 }], [{ ...tab, active: false }], [{ ...tab, discarded: true }],
        [{ ...tab, id: -1 }], [{ ...tab, id: Number.MAX_SAFE_INTEGER + 1 }], [null], null]) {
        chrome.tabs.query = async filter => filter.active ? active : original(filter);
        assert.equal((await message("kosaji.authorizeGoogle")).code, "DOCUMENT_MISMATCH");
        assert.equal((await message("kosaji.popupStatus")).errorCode, "DOCUMENT_MISMATCH");
      }
      assert.equal(probes, 0);
      assert.deepEqual([tokenCalls.length, calls.length, created.length, focused.length], before);
      chrome.tabs.query = async filter => filter.active ? [tab, { ...tab, id: 9 }] : original(filter);
      selected = [closed];
      assert.equal((await picker()).code, "DOCUMENT_MISMATCH");
      assert.deepEqual([created.length, focused.length], before.slice(2));
    } finally {
      selected = previousSelection;
      chrome.tabs.query = original;
      chrome.tabs.sendMessage = send;
    }
  });

  await t.test("active document checks stay with the tab and document selected before consent", async () => {
    const authorize = () => message("kosaji.authorizeGoogle");
    const before = calls.length;
    const tokenCount = tokenCalls.length;
    activeId = 99;
    assert.equal((await authorize()).code, "NO_ACTIVE_DOCUMENT");
    assert.equal(tokenCalls.length, tokenCount);
    activeId = 7;
    const getToken = chrome.identity.getAuthToken;
    chrome.identity.getAuthToken = options => { activeId = 9; return getToken(options); };
    assert.equal((await authorize()).code, "DOCUMENT_MISMATCH");
    assert.equal(calls.length, before);
    chrome.identity.getAuthToken = getToken;
    activeId = 7;
    fetchOverride = () => {
      contexts.set(7, second);
      return Response.json({ documentId: first });
    };
    assert.equal((await authorize()).code, "DOCUMENT_MISMATCH");
    contexts.set(7, first);
    assert.equal((await message("kosaji.popupStatus")).errorCode, "DOCUMENT_MISMATCH");
    contexts.set(7, first);
    fetchOverride = undefined;
    assert.equal((await authorize()).ok, true);
    assert.equal((await message("kosaji.popupStatus")).documentAuthorized, true);
  });

  await t.test("access checks share a post-consent deadline even when a Docs response stalls", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    const { getAuthToken } = chrome.identity;
    const { query } = chrome.tabs;
    const pending = Promise.withResolvers();
    const reading = Promise.withResolvers();
    let queries = 0;
    chrome.identity.getAuthToken = options => {
      t.mock.timers.tick(45_000); // The user may need time to grant consent.
      return getAuthToken(options);
    };
    chrome.tabs.query = filter => {
      if (++queries === 2) t.mock.timers.tick(8_000);
      return query(filter);
    };
    fetchOverride = () => { reading.resolve(); return pending.promise; };
    const action = message("kosaji.authorizeGoogle");
    try {
      await reading.promise;
      t.mock.timers.tick(12_000);
      const result = await Promise.race([action, new Promise(resolve => setImmediate(resolve))]);
      assert.equal(result?.code, "REQUEST_EXPIRED");
    } finally {
      fetchOverride = undefined;
      chrome.identity.getAuthToken = getAuthToken;
      pending.resolve(Response.json({ documentId: first }));
      await action;
      chrome.tabs.query = query;
    }
    assert.equal(queries, 2);
    assert.equal((await message("kosaji.authorizeGoogle")).ok, true);
  });

  await t.test("tab responses after sleep cannot start consent or confirm expired document access", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const { query, sendMessage } = chrome.tabs;
    let reads = 0;
    const before = tokenCalls.length;
    try {
      chrome.tabs.query = filter => { t.mock.timers.tick(20_001); return query(filter); };
      chrome.tabs.sendMessage = (...args) => { reads++; return sendMessage(...args); };
      assert.equal((await message("kosaji.authorizeGoogle")).code, "REQUEST_EXPIRED");
      assert.equal(reads, 0);
      assert.equal(tokenCalls.length, before);
      chrome.tabs.query = query;
      for (const type of ["kosaji.popupStatus", "kosaji.authorizeGoogle"]) {
        reads = 0;
        chrome.tabs.sendMessage = (...args) => {
          if (++reads === (type === "kosaji.popupStatus" ? 2 : 3)) t.mock.timers.tick(20_001);
          return sendMessage(...args);
        };
        const result = await message(type);
        assert.equal(result.errorCode ?? result.code, "REQUEST_EXPIRED");
      }
    } finally {
      Object.assign(chrome.tabs, { query, sendMessage });
    }
  });

  await t.test("final tab replies after suspension cannot confirm Create, Picker or Drive discovery", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const { create, query, sendMessage } = chrome.tabs;
    const selection = selected;
    const opened = created.length;
    const posts = () => calls.filter(call => call.init.method === "POST").length;
    const writes = posts();
    try {
      fetchOverride = () => Response.json({ documentId: closed });
      chrome.tabs.create = async value => { t.mock.timers.tick(20_000); return create(value); };
      assert.equal((await message("kosaji.createDocument")).code, "DOCUMENT_OPEN_FAILED");
      assert.equal(posts(), writes + 1);
      fetchOverride = undefined;
      selected = [closed];
      assert.equal((await picker()).code, "PICKER_TABS_FAILED");
      assert.equal(created.length, opened + 2);
      chrome.tabs.create = create;
      selected = [first, second];
      let probes = 0;
      chrome.tabs.sendMessage = async (id, message) => {
        if (id === 9 && ++probes === 2) t.mock.timers.tick(20_000);
        return sendMessage(id, message);
      };
      assert.equal((await picker()).code, "PICKER_TABS_FAILED");
      chrome.tabs.sendMessage = sendMessage;
      chrome.tabs.query = async filter => {
        if (filter.active) t.mock.timers.tick(20_000);
        return query(filter);
      };
      assert.equal((await request("extension.listDocuments")).error?.code, "REQUEST_EXPIRED");
    } finally {
      selected = selection;
      fetchOverride = undefined;
      Object.assign(chrome.tabs, { create, query, sendMessage });
    }
  });

  await t.test("passive setup checks share one deadline and ignore late identity results", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    const { getAuthToken } = chrome.identity;
    const { query } = chrome.tabs;
    const before = calls.length;
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    chrome.tabs.query = filter => {
      t.mock.timers.tick(8_000);
      return query(filter);
    };
    chrome.identity.getAuthToken = () => { started.resolve(); return pending.promise; };
    const status = message("kosaji.popupStatus");
    try {
      await started.promise;
      t.mock.timers.tick(12_000);
      const failure = await Promise.race([status, new Promise(resolve => setImmediate(resolve))]);
      assert.equal(failure?.errorCode, "REQUEST_EXPIRED");
    } finally {
      chrome.tabs.query = query;
      chrome.identity.getAuthToken = getAuthToken;
      pending.resolve({ token: "synthetic-late" });
      await status;
    }
    assert.equal(calls.length, before);
    assert.equal((await message("kosaji.popupStatus")).documentAuthorized, true);
  });

  await t.test("a late identity result on the setup tab cannot publish a stale report after sleep", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const { getAuthToken } = chrome.identity;
    activeId = 99;
    chrome.identity.getAuthToken = options => { t.mock.timers.tick(21_000); return getAuthToken(options); };
    try {
      assert.equal((await message("kosaji.popupStatus")).errorCode, "REQUEST_EXPIRED");
      assert.equal((await message("kosaji.diagnostics")).ok, false);
    } finally {
      chrome.identity.getAuthToken = getAuthToken;
      activeId = 7;
    }
  });

  await t.test("failed tab discovery cannot produce a misleading setup or diagnostics report", async () => {
    const { query } = chrome.tabs;
    chrome.tabs.query = async () => { throw new Error("private tab details"); };
    try {
      const status = await message("kosaji.popupStatus");
      assert.equal(status.errorCode, "STATUS_FAILED");
      const diagnostics = await message("kosaji.diagnostics");
      assert.equal(diagnostics.ok, false);
      assert.equal(diagnostics.report, undefined);
      assert.doesNotMatch(JSON.stringify(diagnostics), /private/);
    } finally {
      chrome.tabs.query = query;
    }
  });

  await t.test("only Kosaji errors may carry codes and messages back to setup", async () => {
    const { query } = chrome.tabs;
    const rejected = async () => { throw Object.assign(new Error("private browser details"), { code: "PRIVATE_CODE" }); };
    chrome.tabs.query = rejected;
    try {
      const status = await message("kosaji.popupStatus");
      const authorization = await message("kosaji.authorizeGoogle");
      assert.doesNotMatch(JSON.stringify([status, authorization]), /private/i);
      assert.equal(authorization.code, "GOOGLE_AUTH_FAILED");
      chrome.tabs.query = query;
      fetchOverride = rejected;
      selected = [first];
      for (const result of [await picker(), await message("kosaji.authorizeGoogle")]) {
        assert.equal(result.code, "DOCS_API_UNAVAILABLE");
        assert.doesNotMatch(JSON.stringify(result), /private/i);
      }
    } finally {
      chrome.tabs.query = query;
      fetchOverride = undefined;
    }
  });

  await t.test("setup distinguishes revoked grants, disabled Docs API and temporary access failures", async () => {
    const original = chrome.identity.removeCachedAuthToken;
    const removed = [];
    chrome.identity.removeCachedAuthToken = async ({ token }) => {
      removed.push(token);
      throw new Error("private cache details");
    };
    try {
      for (const [status, reason, code, googleAuthorized] of [
        [401, "private", "GOOGLE_AUTH_REQUIRED", false],
        [403, "insufficientPermissions", "GOOGLE_AUTH_REQUIRED", false],
        [403, "SERVICE_DISABLED", "DOCS_API_NOT_ENABLED", true],
        [403, "private", undefined, true],
        [503, "private", "DOCUMENT_CHECK_FAILED", true],
      ]) {
        fetchOverride = () => Response.json({ error: { message: "private data", details: [{ reason }] } }, { status });
        const result = await message("kosaji.popupStatus");
        assert.equal(result.googleAuthorized, googleAuthorized);
        assert.equal(result.documentAuthorized, false);
        assert.equal(result.accessCheckError, code);
        assert.equal(tokenCalls.at(-1).interactive, false);
        const action = await message("kosaji.authorizeGoogle");
        assert.equal(action.code, status === 503 ? "DOCS_API_ERROR" : code ?? "DOCUMENT_ACCESS_DENIED");
        assert.doesNotMatch(JSON.stringify([result, action]), /private|synthetic-token/);
      }
      assert.deepEqual(removed, ["synthetic-token-value", "synthetic-token-value"]);
      const refresh = await picker();
      assert.equal(refresh.code, "GOOGLE_AUTH_REQUIRED");
      assert.doesNotMatch(JSON.stringify(refresh), /private|synthetic-token/);
      fetchOverride = () => { throw new Error("private network details"); };
      const diagnostics = await message("kosaji.diagnostics");
      assert.match(diagnostics.report, /Active document access: unverified/);
      assert.doesNotMatch(diagnostics.report, /private|synthetic-token/);
    } finally {
      chrome.identity.removeCachedAuthToken = original;
      fetchOverride = undefined;
    }
  });

  await t.test("a stalled token eviction cannot hide a 401 or block later Picker requests", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    const remove = chrome.identity.removeCachedAuthToken;
    const pending = Promise.withResolvers();
    const before = flows.length;
    chrome.identity.removeCachedAuthToken = () => pending.promise;
    fetchOverride = () => new Response(null, { status: 401 });
    try {
      const denied = message("kosaji.authorizeGoogle");
      const result = await Promise.race([denied, new Promise(resolve => setImmediate(resolve))]);
      assert.equal(result?.code, "GOOGLE_AUTH_REQUIRED");
      const refresh = picker();
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(20_000);
      const failure = await Promise.race([refresh, new Promise(resolve => setImmediate(resolve))]);
      assert.equal(failure?.code, "GOOGLE_AUTH_REQUIRED");
    } finally {
      chrome.identity.removeCachedAuthToken = remove;
      fetchOverride = undefined;
      pending.resolve();
    }
    selected = [first];
    assert.equal((await picker()).ok, true);
    assert.equal(flows.length, before + 1);
  });

  await t.test("identity errors and malformed tokens do not expose account details or reach Google APIs", async () => {
    const original = chrome.identity.getAuthToken;
    const before = calls.length;
    try {
      for (const getToken of [
        async () => { throw new Error("private account details"); },
        async () => ({ token: ["private"] }),
        async () => ({ token: "synthetic-value", error: "private account failure" }),
        async () => "private\ninvalid",
        async () => "private value",
        async () => "   ",
      ]) {
        chrome.identity.getAuthToken = getToken;
        for (const type of ["kosaji.authorizeGoogle", "kosaji.createDocument", "kosaji.openPicker"]) {
          const result = await message(type);
          assert.equal(result.code, "GOOGLE_AUTH_REQUIRED");
          assert.doesNotMatch(JSON.stringify(result), /private/);
        }
        const status = await message("kosaji.popupStatus");
        assert.equal(status.googleAuthorized, false);
        assert.equal(status.accessCheckError, "GOOGLE_AUTH_REQUIRED");
      }
      assert.equal(calls.length, before);
    } finally {
      chrome.identity.getAuthToken = original;
    }
  });

  await t.test("malformed callback identities, origins, states and mixed errors never open tabs", async () => {
    const count = created.length;
    for (const ids of [[], [first, first], [first, "../invalid"], Array.from({ length: 33 }, (_, i) => `FixtureDocument${i}`)]) {
      selected = ids;
      assert.equal((await picker()).code, "INVALID_DOCUMENT_ID");
    }
    selected = [first];
    for (const [mutate, code] of [
      [url => { url.host = "example.com"; }, "INVALID_PICKER_ORIGIN"],
      [url => { url.searchParams.append("state", "duplicate"); }, "PICKER_STATE_MISMATCH"],
      [url => { url.searchParams.set("error", "cancelled"); }, "INVALID_PICKER_RESPONSE"],
      [url => { url.searchParams.set("access_token", "private"); }, "INVALID_PICKER_RESPONSE"],
    ]) {
      callbackOverride = url => { mutate(url); return url.toString(); };
      assert.equal((await picker()).code, code);
    }
    callbackOverride = undefined;
    assert.equal(created.length, count);
  });

  await t.test("Drive grants determine discovery, including closed docs, without authorizing other open tabs", async () => {
    const count = flows.length;
    const response = await request("extension.listDocuments");
    assert.equal(response.ok, true);
    assert.deepEqual(response.result, { documents: [
      { documentId: first, title: "Fixture Alpha", canEdit: true, open: true, active: true },
      { documentId: second, title: "Fixture Beta", canEdit: true, open: true, active: false },
      { documentId: closed, title: "Fixture Read Only", canEdit: false, open: false, active: false },
    ], incompleteSearch: false, nextPageToken: "opaque+/=&token" });
    const driveCall = calls.at(-1);
    assert.equal(driveCall.init.cache, "no-store");
    assert.equal(driveCall.init.redirect, "error");
    assert.equal(driveCall.url.pathname, "/drive/v3/files");
    assert.equal(driveCall.url.searchParams.get("q"), "mimeType = 'application/vnd.google-apps.document' and trashed = false");
    assert.equal(driveCall.url.searchParams.get("pageSize"), "100");
    assert.equal(driveCall.url.searchParams.get("fields"), "nextPageToken,incompleteSearch,files(id,name,capabilities(canEdit))");
    assert.equal(tokenCalls.at(-1).interactive, false);
    activeId = 9;
    assert.equal((await request("extension.listDocuments")).result.documents[1].active, true);
    const original = page;
    page = { files: [], nextPageToken: "continue-after-empty", incompleteSearch: true };
    const empty = await request("extension.listDocuments", { pageToken: original.nextPageToken });
    assert.deepEqual(empty.result, { documents: [], incompleteSearch: true, nextPageToken: "continue-after-empty" });
    assert.equal(calls.at(-1).url.searchParams.get("pageToken"), original.nextPageToken);
    const repeated = await request("extension.listDocuments", { pageToken: page.nextPageToken });
    assert.equal(repeated.error?.code, "INVALID_GOOGLE_RESPONSE");
    assert.doesNotMatch(JSON.stringify(repeated), /continue-after-empty/);
    page = { files: [original.files[0]] }; // Revoked grants disappear; no local cache retains them.
    assert.equal((await request("extension.listDocuments")).result.documents.length, 1);
    page = original;
    assert.equal(flows.length, count);
  });

  await t.test("discovery probes each usable tab once and never treats invalid tab IDs as open documents", async () => {
    const original = chrome.tabs.query, send = chrome.tabs.sendMessage;
    const probes = [];
    chrome.tabs.query = async filter => filter.active ? original(filter) :
      [null, { id: -1 }, { id: Number.MAX_SAFE_INTEGER + 1 }, { id: 7 }, { id: 7 }, { id: 9, discarded: true }];
    chrome.tabs.sendMessage = async id => {
      probes.push(id);
      return { ok: true, documentId: id === 7 ? first : closed };
    };
    try {
      const documents = (await request("extension.listDocuments")).result.documents;
      assert.deepEqual(probes, [7]);
      assert.deepEqual(documents.filter(item => item.open).map(item => item.documentId), [first]);
      const result = await request("extension.beginIntegration", { documentId: closed });
      assert.equal(result.error?.code, "DOCUMENT_TAB_NOT_FOUND");
      assert.deepEqual(probes, [7, 7]);
      chrome.tabs.query = async () => null;
      assert.equal((await request("extension.listDocuments")).error?.code, "DOCUMENT_MISMATCH");
    } finally {
      chrome.tabs.query = original;
      chrome.tabs.sendMessage = send;
    }
  });

  await t.test("contradictory tab responses cannot establish a document identity or start consent", async () => {
    const { sendMessage } = chrome.tabs;
    const before = tokenCalls.length;
    try {
      for (const extra of [{ code: "DOCUMENT_MISMATCH" }, { error: "private" }]) {
        chrome.tabs.sendMessage = async () => ({ ok: true, documentId: first, ...extra });
        assert.equal((await message("kosaji.authorizeGoogle")).code, "NO_ACTIVE_DOCUMENT");
        const result = await request("extension.beginIntegration", { documentId: first });
        assert.equal(result.error?.code, "DOCUMENT_TAB_NOT_FOUND");
        assert.equal(tokenCalls.length, before);
      }
    } finally { chrome.tabs.sendMessage = sendMessage; }
  });

  await t.test("tab focus and explicit document IDs switch targets without Picker", async () => {
    const count = flows.length;
    for (const [tabId, documentId] of [[7, first], [9, second]]) {
      activeId = tabId;
      assert.equal((await request("extension.status")).result.documentId, documentId);
    }
    activeId = 11; // An unrelated foreground tab must not override an explicit ID.
    for (const documentId of [first, second, first]) {
      const opened = await request("extension.beginIntegration", { documentId });
      assert.deepEqual(opened.result, { documentId });
      await request("extension.endIntegration");
    }
    assert.equal(flows.length, count);
  });

  await t.test("empty and rejected Drive pages do not ask tabs for document identities", async () => {
    const original = page, query = chrome.tabs.query;
    let queries = 0;
    chrome.tabs.query = async filter => { queries++; return query(filter); };
    try {
      page = { files: [], nextPageToken: "more" };
      assert.deepEqual((await request("extension.listDocuments")).result, {
        documents: [], nextPageToken: "more", incompleteSearch: false,
      });
      assert.equal(queries, 0);
      for (const invalid of [original.files[0], { ...original.files[1], name: false }, null]) {
        page = { files: [original.files[0], invalid] };
        const result = await request("extension.listDocuments");
        assert.equal(result.error.code, "INVALID_GOOGLE_RESPONSE");
        assert.equal(queries, 0);
      }
    } finally {
      page = original;
      chrome.tabs.query = query;
    }
  });

  await t.test("invalid page tokens and malformed provider results fail without exposing raw data", async () => {
    const count = calls.length;
    for (const params of [{ pageToken: "" }, { pageToken: 5 }, { pageToken: "\ud800" }, { pageToken: "x".repeat(4097) }, { q: "private" }]) {
      assert.equal((await request("extension.listDocuments", params)).ok, false);
    }
    assert.equal(calls.length, count);
    for (const bad of [null, [], "private-provider-data", {}, { files: [page.files[0], page.files[0]] }, { files: [{ ...page.files[0], id: "../bad" }] },
      { files: [{ ...page.files[0], capabilities: {} }] }, { files: [], nextPageToken: "" },
      { files: [{ ...page.files[0], name: "broken\ud800" }] }, { files: [], nextPageToken: "\udfff" },
      { files: [{ ...page.files[0], name: "x".repeat(1025) }] },
      { files: [], incompleteSearch: "private" }]) {
      page = bad;
      const result = await request("extension.listDocuments");
      assert.equal(result.ok, false);
      assert.doesNotMatch(JSON.stringify(result), /Fixture Alpha|synthetic-token|\.\.\/bad/);
    }
  });

  await t.test("Drive titles preserve split UTF-8 characters and reject corrupted byte sequences", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({
      files: [{ id: first, name: "文献", capabilities: { canEdit: true } }],
    }));
    const split = bytes.findIndex(byte => byte > 127) + 1;
    fetchOverride = () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split));
        controller.close();
      },
    }));
    try {
      assert.equal((await request("extension.listDocuments")).result.documents[0].title, "文献");
      bytes[split] = 0xff;
      const result = await request("extension.listDocuments");
      assert.equal(result.error?.code, "DOCS_API_ERROR");
      assert.doesNotMatch(JSON.stringify(result), /文献|�|1Abcdefghijklmnop/);
    } finally {
      fetchOverride = undefined;
    }
  });

  await t.test("oversized metadata and cancellation during a hung request do not block subsequent reads", async () => {
    page = { files: [] };
    fetchOverride = () => new Response("{}", { headers: { "content-length": String(1024 * 1024 + 1) } });
    assert.equal((await request("extension.listDocuments")).error.code, "DOCS_RESPONSE_TOO_LARGE");
    const started = Promise.withResolvers(), late = Promise.withResolvers();
    fetchOverride = () => { started.resolve(); return late.promise; };
    const id = "cancel-discovery-fetch";
    const pending = bridgeListener({ id, method: "extension.listDocuments", params: {}, deadlineAt: Date.now() + 20_000 });
    await started.promise;
    await bridgeListener({ type: "kosaji.cancelRequest", requestId: id });
    await pending;
    assert.equal(replies.find(r => r.id === id).error.code, "CANCELLED");
    late.resolve(new Response(JSON.stringify({ files: [] })));
    await new Promise(resolve => setImmediate(resolve));
    fetchOverride = undefined;
    assert.equal((await request("extension.listDocuments")).ok, true);
  });

  await t.test("oversized and unread Google responses release their streams without masking the original failure", async () => {
    const limit = 1024 * 1024;
    try {
      for (const [status, declared, code] of [
        [200, false, "DOCS_RESPONSE_TOO_LARGE"],
        [200, true, "DOCS_RESPONSE_TOO_LARGE"],
        [503, false, "DRIVE_API_ERROR"],
      ]) {
        let cancelled = 0;
        const body = new ReadableStream({
          start(controller) {
            if (!declared && status === 200) {
              controller.enqueue(new Uint8Array(limit));
              controller.enqueue(new Uint8Array(1));
            }
          },
          cancel() { cancelled++; throw new Error("private cancellation failure"); },
        });
        fetchOverride = () => new Response(body, { status, headers: declared ? { "content-length": String(limit + 1) } : {} });
        const result = await request("extension.listDocuments");
        assert.equal(result.error.code, code);
        assert.doesNotMatch(JSON.stringify(result), /private/);
        assert.equal(cancelled, 1);
        assert.equal(body.locked, false);
      }
      const valid = Response.json({ files: [] });
      fetchOverride = () => valid;
      assert.equal((await request("extension.listDocuments")).ok, true);
      assert.equal(valid.body.locked, false);
      const cleanup = Promise.withResolvers();
      const started = Promise.withResolvers();
      fetchOverride = () => new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(limit + 1)); },
        cancel() { started.resolve(); return cleanup.promise; },
      }));
      const result = request("extension.listDocuments");
      try {
        await started.promise;
        const early = await Promise.race([result, new Promise(resolve => setImmediate(resolve))]);
        assert.equal(early?.error.code, "DOCS_RESPONSE_TOO_LARGE");
      } finally {
        cleanup.resolve();
        await result;
      }
    } finally {
      fetchOverride = undefined;
    }
  });

  await t.test("Drive setup and authorization failures return actionable codes without private provider details", async () => {
    for (const [status, reason, code] of [[401, "private", "GOOGLE_AUTH_REQUIRED"],
      [403, "SERVICE_DISABLED", "DRIVE_API_NOT_ENABLED"], [403, "accessNotConfigured", "DRIVE_API_NOT_ENABLED"],
      [403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "GOOGLE_AUTH_REQUIRED"], [403, "insufficientPermissions", "GOOGLE_AUTH_REQUIRED"],
      [403, "private-provider-reason", "DRIVE_API_ERROR"], [500, "private-provider-reason", "DRIVE_API_ERROR"]]) {
      for (const field of ["errors", "details"]) {
        fetchOverride = () => new Response(JSON.stringify({ error: { message: "private document data", [field]: [{ reason }] } }), { status });
        const result = await request("extension.listDocuments");
        assert.equal(result.error.code, code);
        assert.doesNotMatch(JSON.stringify(result), /private document data|private-provider-reason/);
      }
    }
    fetchOverride = () => new Response("private invalid provider body", { status: 403 });
    assert.equal((await request("extension.listDocuments")).error.code, "DRIVE_API_ERROR");
    fetchOverride = undefined;
  });

  await t.test("Create distinguishes a stalled Google write from a stalled Chrome tab and never retries either", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    const { create } = chrome.tabs;
    const start = calls.length, opened = created.length;
    for (const phase of ["write", "tab"]) {
      const pending = Promise.withResolvers();
      const started = Promise.withResolvers();
      fetchOverride = async () => {
        t.mock.timers.tick(8_000);
        if (phase === "write") {
          started.resolve();
          await pending.promise;
        }
        return Response.json({ documentId: first });
      };
      chrome.tabs.create = async tab => {
        await create(tab);
        started.resolve();
        await pending.promise;
      };
      const result = message("kosaji.createDocument");
      try {
        await started.promise;
        t.mock.timers.tick(12_000);
        const failure = await Promise.race([result, new Promise(resolve => setImmediate(resolve))]);
        assert.equal(failure?.code, phase === "write" ? "DOCUMENT_CREATE_UNCONFIRMED" : "DOCUMENT_OPEN_FAILED");
      } finally {
        pending.resolve();
        await result;
        chrome.tabs.create = create;
        fetchOverride = undefined;
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(created.length, opened + (phase === "write" ? 0 : 1));
    }
    assert.equal(calls.length, start + 2);
  });

  await t.test("overlapping Create actions share one document and recover after an uncertain result", async () => {
    const create = () => message("kosaji.createDocument");
    const start = calls.length;
    const opened = created.length;
    const pending = Promise.withResolvers();
    fetchOverride = async () => { await pending.promise; return Response.json({ documentId: closed }); };
    const actions = [create(), create()];
    pending.resolve();
    assert.deepEqual(await Promise.all(actions), [{ ok: true }, { ok: true }]);
    assert.equal(calls.length, start + 1);
    assert.equal(calls.at(-1).init.method, "POST");
    assert.equal(calls.at(-1).init.redirect, "error");
    assert.equal(calls.at(-1).init.cache, "no-store");
    assert.equal(created.length, opened + 1);
    assert.deepEqual(created.at(-1), { url: `https://docs.google.com/document/d/${closed}/edit` });

    for (const response of [
      () => Response.json(null),
      () => Response.json({ documentId: "private/bad" }),
      () => { throw new Error("private network failure"); },
    ]) {
      fetchOverride = response;
      const result = await create();
      assert.equal(result.code, "DOCUMENT_CREATE_UNCONFIRMED");
      assert.doesNotMatch(JSON.stringify(result), /private/);
    }
    assert.equal(calls.length, start + 4);
    assert.equal(created.length, opened + 1);
    fetchOverride = () => new Response(null, { status: 401 });
    assert.equal((await create()).code, "GOOGLE_AUTH_REQUIRED");
    fetchOverride = () => Response.json({ documentId: first });
    const open = chrome.tabs.create;
    chrome.tabs.create = async () => { throw new Error("private tab details"); };
    try {
      const result = await create();
      assert.equal(result.code, "DOCUMENT_OPEN_FAILED");
      assert.doesNotMatch(JSON.stringify(result), /private|1Abcdefghijklmnop/);
      assert.equal(calls.length, start + 6);
    } finally {
      chrome.tabs.create = open;
      fetchOverride = undefined;
    }
  });
});
