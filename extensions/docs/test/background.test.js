import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { ANCHOR_TEXT_CAPABILITY, BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY, DOCUMENT_ITEM_REUSE_CAPABILITY, DOCUMENT_METADATA_CAPABILITY, PRODUCT_VERSION, BRIDGE_PROTOCOL_VERSION, BRIDGE_CAPABILITIES, UNMANAGED_CITATION_COUNT_CAPABILITY } from "../packages/core/src/version.js";
import { decodeNamedRanges, encodeNamedRanges } from "../packages/core/src/citation-field.js";

const documentId = "1Abcdefghijklmnop";
const anchor = "⟦FD-Ab3xY9Cd7kLm9Pq2Rs4T⟧";
const marker = "[Zotero: Fixture 2006, key HVG8QRU8]";
const baseDocument = {
  revisionId: "revision-before-anchor",
  tabs: [{
    tabProperties: { tabId: "t.0" },
    documentTab: {
      body: {
        content: [{
          paragraph: {
            elements: [{ startIndex: 1, textRun: { content: "ready\n" } }],
          },
        }],
      },
    },
  }],
};
const anchoredDocument = {
  revisionId: "revision-with-anchor",
  tabs: [{
    tabProperties: { tabId: "t.0" },
    documentTab: {
      body: {
        content: [{
          paragraph: {
            elements: [{ startIndex: 1, textRun: { content: `${anchor}\n` } }],
          },
        }],
      },
    },
  }],
};
const markerDocument = {
  revisionId: "revision-with-marker",
  tabs: [{
    tabProperties: { tabId: "t.0" },
    documentTab: { body: { content: [{ paragraph: { elements: [
      { startIndex: 1, textRun: { content: `before ${marker} after\n` } },
    ] } }] } },
  }],
};
const duplicateMarkerDocument = {
  ...markerDocument,
  tabs: [{
    ...markerDocument.tabs[0],
    documentTab: { body: { content: [{ paragraph: { elements: [
      { startIndex: 1, textRun: { content: `${marker} and ${marker}\n` } },
    ] } }] } },
  }],
};
const unmanagedFieldCode = `ITEM CSL_CITATION ${JSON.stringify({ citationItems: [
  { uris: ["http://zotero.org/users/local/7/items/HVG8QRU8"], itemData: { title: "Private fixture title" } },
] })}`;
const unmanagedFieldName = `Z_FLocal1000${unmanagedFieldCode}`;
const unmanagedDocument = {
  ...anchoredDocument,
  tabs: [{
    ...anchoredDocument.tabs[0],
    documentTab: {
      ...anchoredDocument.tabs[0].documentTab,
      namedRanges: {
        [unmanagedFieldName]: { namedRanges: [{
          name: unmanagedFieldName, namedRangeId: "unmanaged-range", ranges: [{ startIndex: 5, endIndex: 6 }],
        }] },
      },
    },
  }],
};
const overlappingMarkerDocument = {
  ...markerDocument,
  tabs: [{
    ...markerDocument.tabs[0],
    documentTab: {
      ...markerDocument.tabs[0].documentTab,
      namedRanges: {
        [unmanagedFieldName]: { namedRanges: [{
          name: unmanagedFieldName, namedRangeId: "overlapping-range",
          ranges: [{ startIndex: 8, endIndex: 9 }],
        }] },
      },
    },
  }],
};

test("coordinates successful insertion, API rollback, and drive.file document creation", async (t) => {
  let bridgeListener;
  let runtimeListener;
  const bridgeMessages = [];
  const tabMessages = [];
  const targetedMessages = [];
  const createdTabs = [];
  const pickerFlowUrls = [];
  const requests = [];
  let scenario = "success";
  let captureResponse = { ok: true, anchor };
  let documentOverride;
  let writeOverride;
  let getCount = 0;
  let postCount = 0;
  let fallbackRemoved = true;
  let pickerStateOverride;
  let pickerTokenSequence = [];
  let documentContextResponse = { ok: true, documentId };
  let duplicateDocumentContextResponse = { ok: true, documentId };
  let activeTabId = 7;
  let tabs = [{ id: 7 }];
  let switchFocusAfterCapture = false;
  let focusAfterCaptureTabId = 8;
  let switchDocumentAfterCapture = false;
  let cursorSnapshots = [];
  let cursorReadHook;
  let cursorWriteStartHook;
  let cursorTrace = [];
  globalThis.chrome = {
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: {
        addListener(listener) {
          runtimeListener = listener;
        },
      },
      connectNative() {
        return {
          onMessage: {
            addListener(listener) {
              bridgeListener = listener;
            },
          },
          onDisconnect: { addListener() {} },
          postMessage(message) {
            bridgeMessages.push(message);
          },
        };
      },
    },
    tabs: {
      async query(filter) {
        return filter?.active ? tabs.filter((tab) => tab.id === activeTabId).map(tab => ({ ...tab, windowId: 1, active: true })) : tabs;
      },
      async sendMessage(tabId, message) {
        tabMessages.push(message);
        targetedMessages.push({ tabId, message });
        if (message.type === "kosaji.documentContext") {
          if (scenario === "cursor-sync") cursorTrace.push({ kind: "context", tabId });
          if (tabId === 7) return documentContextResponse;
          if (tabId === 9) return duplicateDocumentContextResponse;
          throw new Error("No Google Docs content script in this tab.");
        }
        if (message.type === "kosaji.captureAnchor") {
          if (scenario === "cursor-sync") cursorTrace.push({ kind: "capture", tabId });
          if (switchFocusAfterCapture) activeTabId = focusAfterCaptureTabId;
          if (switchDocumentAfterCapture) documentContextResponse = { ok: true, documentId: "2OtherDocumentId" };
          return captureResponse;
        }
        if (message.type === "kosaji.anchorWriteStarted") cursorWriteStartHook?.();
        if (message.type === "kosaji.rollbackAnchor") {
          return { ok: fallbackRemoved, removed: fallbackRemoved };
        }
        return { ok: true };
      },
      async create(value) {
        createdTabs.push(value);
        return { id: 100 + createdTabs.length, active: value.active ?? true, windowId: 1 };
      },
    },
    identity: {
      async getAuthToken() {
        return { token: pickerTokenSequence.shift() ?? "test-google-token" };
      },
      async removeCachedAuthToken() {},
      getRedirectURL(path) {
        return `https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/${path}`;
      },
      async launchWebAuthFlow({ url, interactive }) {
        assert.equal(interactive, true);
        pickerFlowUrls.push(url);
        const requestUrl = new URL(url);
        const parameters = new URLSearchParams(requestUrl.hash.slice(1));
        const redirectUri = parameters.get("redirect_uri");
        const state = pickerStateOverride ?? parameters.get("state");
        return `${redirectUri}?state=${encodeURIComponent(state)}&document_id=${documentId}`;
      },
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (scenario === "create" || scenario === "picker" && String(url).endsWith("?fields=documentId")) {
      return new Response(JSON.stringify({ documentId }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if ((init.method ?? "GET") === "GET") {
      getCount += 1;
      if (scenario === "cursor-sync") {
        cursorTrace.push({ kind: "get", tabId: 7 });
        cursorReadHook?.(getCount);
        const snapshot = cursorSnapshots.shift() ?? { document: baseDocument };
        return new Response(JSON.stringify({ documentId, ...snapshot.document }), {
          status: snapshot.status ?? 200, headers: { "content-type": "application/json" },
        });
      }
      if (scenario === "docs-bad-request") {
        return new Response(JSON.stringify({ error: {
          status: "INVALID_ARGUMENT",
          message: "Invalid field selection for private-document-id and private manuscript text",
        } }), { status: 400, headers: { "content-type": "application/json" } });
      }
      if (scenario === "docs-too-large") {
        return new Response(JSON.stringify({ error: {
          status: "INVALID_ARGUMENT",
          message: "This document is too large: private-document-id",
        } }), { status: 400, headers: { "content-type": "application/json" } });
      }
      if (scenario === "docs-oversized-error") {
        return new Response(JSON.stringify({ error: {
          message: `private-document-id ${"private manuscript text ".repeat(500)}`,
        } }), { status: 400, headers: { "content-type": "application/json" } });
      }
      if (scenario === "docs-empty-error") return new Response(null, { status: 400 });
      if (scenario === "docs-unsafe-status") {
        return new Response(JSON.stringify({ error: { status: "PRIVATE_DOCUMENT_ID" } }), { status: 400 });
      }
      if (scenario === "failure-no-rollback" && getCount === 2) {
        return new Response("", { status: 403 });
      }
      const value = documentOverride ?? (scenario === "unmanaged" ? unmanagedDocument
        : scenario === "marker-revision-disappear" && getCount > 1 ? baseDocument
        : scenario.startsWith("marker-revision")
          ? { ...markerDocument, revisionId: getCount > 1 ? "revision-after-collaborator" : "revision-with-marker" }
        : ["marker", "marker-conflict", "marker-write-detail", "marker-sensitive-detail", "marker-unsafe-detail", "marker-large-detail", "marker-invalid-value", "marker-invalid-value-sensitive"].includes(scenario) ? markerDocument
        : scenario === "marker-duplicate" ? duplicateMarkerDocument
        : scenario === "marker-overlap" ? overlappingMarkerDocument
        : scenario === "marker-missing" ? baseDocument
        : scenario === "marker-no-revision" ? { ...markerDocument, revisionId: undefined }
        : anchoredDocument);
      return new Response(JSON.stringify({ documentId, ...value }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    postCount += 1;
    if (scenario === "marker-conflict") {
      return new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION", message: "Revision mismatch" } }), { status: 400 });
    }
    if (scenario.startsWith("marker-revision") && (postCount === 1 || scenario === "marker-revision-repeat" || scenario === "marker-revision-disappear")) {
      return new Response(JSON.stringify({ error: {
        status: "INVALID_ARGUMENT",
        message: "The provided required revision ID does not match the current revision ID of the document.",
      } }), { status: 400 });
    }
    if (["marker-invalid-value", "marker-invalid-value-sensitive"].includes(scenario)) {
      return new Response(JSON.stringify({ error: {
        status: "INVALID_ARGUMENT",
        message: scenario === "marker-invalid-value"
          ? "Invalid value at 'requests[4].createNamedRange.range.startIndex' (TYPE_INT32): private manuscript text"
          : "Invalid value at 'requests[4].createNamedRange.name.privateManuscriptText' (TYPE_STRING)",
      } }), { status: 400 });
    }
    if (["marker-write-detail", "marker-sensitive-detail", "marker-unsafe-detail", "marker-large-detail"].includes(scenario)) {
      const batch = JSON.parse(init.body);
      const name = batch.requests.find(request => request.createNamedRange).createNamedRange.name;
      const message = scenario === "marker-write-detail"
        ? "Invalid requests[4].createNamedRange: The range must be inside the document."
        : scenario === "marker-unsafe-detail"
          ? "Invalid requests[4].createNamedRange: private manuscript content"
        : scenario === "marker-large-detail"
          ? `Invalid requests[4].createNamedRange: ${"private manuscript content ".repeat(30)}`
        : `Invalid requests[4].createNamedRange: The name "${name}" is invalid for https://private.example/document.`;
      return new Response(JSON.stringify({ error: { status: "INVALID_ARGUMENT", message } }), { status: 400 });
    }
    if (scenario.startsWith("failure") && postCount === 1) {
      requests[requests.length - 1].failedInsertion = true;
      return new Response("", { status: 409 });
    }
    requests[requests.length - 1].rollbackRequest = true;
    return new Response(JSON.stringify({ documentId, writeControl: { requiredRevisionId: "revision-after" }, ...writeOverride }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  await import(pathToFileURL(resolve("packages/extension/src/background.js")).href);
  assert.deepEqual(bridgeMessages, []);
  for (const ready of [
    undefined,
    { productVersion: "incompatible", protocolVersion: BRIDGE_PROTOCOL_VERSION },
    { productVersion: PRODUCT_VERSION, protocolVersion: -1 },
  ]) {
    if (ready) await bridgeListener({ type: "kosaji.bridgeReady", ...ready });
    await bridgeListener({ id: "incompatible", method: "extension.endIntegration", params: {}, deadlineAt: Date.now() + 150_000 });
    assert.equal(bridgeMessages.pop().error.code, "VERSION_MISMATCH");
  }
  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES });

  await t.test("malformed bridge targets never default to foreground Docs or touch a cursor", async () => {
    const before = { messages: tabMessages.length, requests: requests.length };
    for (const method of ["listCitations", "auditDuplicateItems", "preview", "insertCitation", "beginIntegration", "inspectDocument"]) {
      for (const [params, code] of [[null, "INVALID_REQUEST"], [[], "INVALID_REQUEST"], [{ documentID: "WrongLevelDocumentId" }, "UNEXPECTED_PROPERTY"]]) {
        await bridgeListener({ id: "invalid-target", method: "extension." + method, params, deadlineAt: Date.now() + 150_000 });
        assert.equal(bridgeMessages.pop().error?.code, code, method);
      }
    }
    assert.deepEqual({ messages: tabMessages.length, requests: requests.length }, before);
  });

  await bridgeListener({
    deadlineAt: Date.now() + 150_000,
    id: "success",
    method: "extension.insertCitation",
    params: {
      items: [{
        itemKey: "HVG8QRU8",
        itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
        zoteroVersion: "9.0.6",
        itemData: { id: 4321, type: "article-journal", title: "Fixture" },
        options: {},
      }],
      citationNumber: 1,
      superscript: true,
      documentId,
      documentTabId: "t.0",
    },
  });
  const success = bridgeMessages.find((message) => message.id === "success");
  assert.equal(success.ok, true);
  assert.equal(getCount, 1);
  assert.equal(
    tabMessages.some((message) => message.type === "kosaji.documentContext"),
    true,
  );
  const documentReadUrl = new URL(requests.find((entry) => (entry.init.method ?? "GET") === "GET").url);
  assert.equal(documentReadUrl.searchParams.get("includeTabsContent"), "true");
  assert.equal(documentReadUrl.searchParams.get("fields"),
    "documentId,revisionId,tabs(tabProperties(tabId,index),documentTab(body,headers,footers,footnotes,namedRanges),childTabs)");
  assert.match(success.result.document.idHash, /^[a-f0-9]{64}$/);
  assert.equal(tabMessages.some((message) => message.type === "kosaji.commitAnchor"), true);
  const insertionBody = JSON.parse(requests.find((entry) => entry.init.method === "POST").init.body);
  assert.equal(insertionBody.writeControl.requiredRevisionId, "revision-with-anchor");
  assert.ok(insertionBody.requests.some(r => r.createNamedRange?.name.startsWith("Z_D")), "first insertion creates preferences");
  assert.equal(insertionBody.requests[0].deleteContentRange.range.tabId, "t.0");

  const cursorParams = {
    items: [{ itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      itemData: { id: 4321, type: "article-journal", DOI: "10.1234/cursor-sync", title: "Synthetic local" }, options: {} }],
    documentId, documentTabId: "t.0", citationNumber: 1,
  };
  const prepareCursorSync = snapshots => {
    scenario = "cursor-sync";
    cursorSnapshots = snapshots;
    cursorReadHook = undefined;
    cursorWriteStartHook = undefined;
    cursorTrace = [];
    getCount = 0;
    postCount = 0;
    documentContextResponse = { ok: true, documentId };
  };
  const runCursorSync = async (id, deadlineAt = Date.now() + 150_000) => {
    const requestsStart = requests.length;
    const messagesStart = tabMessages.length;
    await bridgeListener({ id, method: "extension.insertCitation", params: cursorParams, deadlineAt });
    return {
      response: bridgeMessages.find(message => message.id === id),
      requests: requests.slice(requestsStart), messages: tabMessages.slice(messagesStart),
    };
  };
  await t.test("invalid cursor replies cannot select arbitrary document text or trigger cleanup", async () => {
    for (const [index, response] of [
      { ok: true, anchor: "ready" }, { ok: "false", anchor }, { ok: true, anchor, code: "ANCHOR_EXPIRED" },
    ].entries()) {
      prepareCursorSync([{ document: baseDocument }]);
      captureResponse = response;
      const result = await runCursorSync(`cursor-invalid-${index}`);
      captureResponse = { ok: true, anchor };
      assert.equal(result.response.error?.code, "CURSOR_UNAVAILABLE");
      assert.equal(getCount, 0);
      assert.equal(postCount, 0);
      assert.equal(result.messages.some(message => ["kosaji.anchorWriteStarted", "kosaji.rollbackAnchor"].includes(message.type)), false);
    }
  });
  await t.test("cursor synchronization uses only the final snapshot for range, revision, style, and document-item reuse", async () => {
    const content = `before ${anchor} old\n`;
    const embedded = { id: 42, type: "article-journal", DOI: "10.1234/cursor-sync", title: "Synthetic embedded" };
    const docUri = "http://zotero.org/users/654321/items/ABCDEFGH";
    const namedRanges = {};
    const code = `ITEM CSL_CITATION ${JSON.stringify({ citationItems: [{ id: 42, uris: [docUri], itemData: embedded }] })}`;
    for (const [i, name] of encodeNamedRanges("Z_FSync01", code).entries()) {
      namedRanges[name] = { namedRanges: [{ name, namedRangeId: `sync-${i}`,
        ranges: [{ startIndex: content.indexOf("old") + 1, endIndex: content.indexOf("old") + 4 }] }] };
    }
    const finalSnapshot = { revisionId: "revision-after-server-sync", tabs: [{
      tabProperties: { tabId: "t.0", index: 0 }, documentTab: { namedRanges,
        body: { content: [{ paragraph: { elements: [{ startIndex: 1, endIndex: content.length + 1, textRun: { content,
          textStyle: { fontSize: { magnitude: 14, unit: "PT" }, italic: true } } }] } }] } },
    }] };
    prepareCursorSync([{ document: baseDocument }, { document: finalSnapshot }]);
    const result = await runCursorSync("cursor-sync-success");
    assert.equal(result.response.ok, true, JSON.stringify(result.response));
    assert.equal(getCount, 2);
    assert.equal(postCount, 1);
    assert.equal(result.messages.filter(message => message.type === "kosaji.captureAnchor").length, 1);
    assert.equal(result.messages.filter(message => message.type === "kosaji.anchorWriteStarted").length, 1);
    assert.equal(result.response.result.reusedItems[0].used.libraryUri, "http://zotero.org/users/654321");
    const batch = JSON.parse(result.requests.find(request => request.init.method === "POST").init.body);
    assert.equal(batch.writeControl.requiredRevisionId, "revision-after-server-sync");
    assert.deepEqual(batch.requests[0].deleteContentRange.range,
      { tabId: "t.0", startIndex: 8, endIndex: 8 + anchor.length });
    assert.equal(batch.requests.some(request => request.updateTextStyle?.textStyle?.fontSize?.magnitude === 14), true);
    for (const [i, event] of cursorTrace.entries()) {
      if (event.kind !== "get") continue;
      assert.equal(cursorTrace[i - 1].kind, "context");
      assert.equal(cursorTrace[i + 1].kind, "context");
    }
    assert.equal(cursorTrace.every(event => event.tabId === 7), true);
  });
  await t.test("cursor synchronization permits a unique token on the fifth and final read with only one POST", async () => {
    prepareCursorSync([
      ...Array.from({ length: 4 }, () => ({ document: baseDocument })),
      { document: { ...anchoredDocument, revisionId: "revision-at-final-read" } },
    ]);
    const result = await runCursorSync("cursor-sync-final-read");
    assert.equal(result.response.ok, true);
    assert.equal(getCount, 5);
    assert.equal(postCount, 1);
    assert.equal(result.messages.filter(message => message.type === "kosaji.captureAnchor").length, 1);
    const batch = JSON.parse(result.requests.find(request => request.init.method === "POST").init.body);
    assert.equal(batch.writeControl.requiredRevisionId, "revision-at-final-read");
  });
  await t.test("cursor synchronization stops after five absent reads and does not recreate an anchor or write", async () => {
    prepareCursorSync([]);
    const result = await runCursorSync("cursor-sync-missing");
    assert.equal(result.response.error.code, "ANCHOR_EXPIRED");
    assert.equal(getCount, 6, "five synchronization reads plus the existing independent cleanup read");
    assert.equal(postCount, 0);
    assert.equal(result.messages.filter(message => message.type === "kosaji.captureAnchor").length, 1);
    assert.equal(result.messages.some(message => message.type === "kosaji.anchorWriteStarted"), false);
  });
  await t.test("cursor synchronization fails immediately for duplicate tokens and API errors", async () => {
    const duplicate = structuredClone(anchoredDocument);
    duplicate.tabs[0].documentTab.body.content[0].paragraph.elements[0].textRun.content = `${anchor} ${anchor}\n`;
    for (const [id, snapshot, expected] of [
      ["cursor-sync-duplicate", { document: duplicate }, "ANCHOR_EXPIRED"],
      ["cursor-sync-api-error", { status: 500 }, "DOCS_API_ERROR"],
    ]) {
      prepareCursorSync([snapshot]);
      const result = await runCursorSync(id);
      assert.equal(result.response.error.code, expected);
      assert.equal(getCount, 2, "one synchronization read plus the existing cleanup read");
      assert.equal(postCount, 0);
      assert.equal(result.messages.some(message => message.type === "kosaji.anchorWriteStarted"), false);
    }
  });
  await t.test("cursor synchronization rechecks navigation after each read and immediately before writing", async () => {
    for (const [id, change] of [
      ["cursor-sync-navigation-read", () => { cursorReadHook = () => {
        documentContextResponse = { ok: true, documentId: "2OtherDocumentId" };
      }; }],
      ["cursor-sync-navigation-write", () => { cursorWriteStartHook = () => {
        documentContextResponse = { ok: true, documentId: "2OtherDocumentId" };
      }; }],
    ]) {
      prepareCursorSync([{ document: anchoredDocument }]);
      change();
      const result = await runCursorSync(id);
      assert.equal(result.response.error.code, "DOCUMENT_MISMATCH");
      assert.equal(getCount, 2);
      assert.equal(postCount, 0);
    }
  });
  await t.test("cursor synchronization delay observes cancellation, navigation, and the original deadline", async () => {
    for (const [id, expected, interrupt] of [
      ["cursor-sync-cancel", "CANCELLED", () => bridgeListener({ type: "kosaji.cancelRequest", requestId: "cursor-sync-cancel" })],
      ["cursor-sync-navigation-delay", "DOCUMENT_MISMATCH", () => {
        documentContextResponse = { ok: true, documentId: "2OtherDocumentId" };
      }],
    ]) {
      prepareCursorSync([{ document: baseDocument }, { document: baseDocument }]);
      let interruptTimer;
      cursorReadHook = count => { if (count === 1) interruptTimer = setTimeout(interrupt, 25); };
      const result = await runCursorSync(id);
      clearTimeout(interruptTimer);
      assert.equal(result.response.error.code, expected);
      assert.equal(getCount, 2, "no second synchronization read after interruption; only cleanup reads");
      assert.equal(postCount, 0);
      assert.equal(result.messages.filter(message => message.type === "kosaji.captureAnchor").length, 1);
    }
    prepareCursorSync([]);
    const expired = await runCursorSync("cursor-sync-deadline", Date.now() + 200);
    assert.equal(expired.response.error.code, "REQUEST_EXPIRED");
    assert.ok(getCount <= 2);
    assert.equal(postCount, 0);
  });
  scenario = "success";
  cursorReadHook = undefined;
  cursorWriteStartHook = undefined;
  documentContextResponse = { ok: true, documentId };
  getCount = 1;
  postCount = 1;

  tabs = [];
  scenario = "marker";
  const markerMessagesBefore = targetedMessages.length;
  const markerRequestsBefore = requests.length;
  await bridgeListener({ id: "marker-insert", method: "extension.insertCitation", params: {
    items: [{ itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      zoteroVersion: "9.0.6", itemData: { id: 4321, type: "article-journal", title: "Fixture" }, options: {} }],
    citationNumber: 1, superscript: true, documentId, documentTabId: "t.0", anchorText: marker,
  }, deadlineAt: Date.now() + 150_000 });
  const markerResult = bridgeMessages.find((message) => message.id === "marker-insert");
  assert.equal(markerResult.ok, true);
  assert.deepEqual(markerResult.result.anchor, { source: "existingDocumentText", shortLived: false });
  assert.equal(targetedMessages.length, markerMessagesBefore, "text replacement must not use a Chrome tab or cursor");
  const markerWrite = requests.slice(markerRequestsBefore).find((entry) => entry.init.method === "POST");
  const markerBatch = JSON.parse(markerWrite.init.body);
  assert.equal(markerBatch.writeControl.requiredRevisionId, "revision-with-marker");
  assert.deepEqual(markerBatch.requests[0].deleteContentRange.range, {
    tabId: "t.0", startIndex: 8, endIndex: 8 + marker.length,
  });
  assert.equal(markerBatch.requests[1].insertText.text, "1");
  assert.ok(markerBatch.requests.some((request) => request.createNamedRange));
  assert.doesNotMatch(JSON.stringify(markerResult.result), /Zotero: Fixture/);

  await t.test("a missing or contradictory batch acknowledgement never confirms or retries a citation write", async () => {
    try {
      for (const [index, override] of [
        { documentId: undefined },
        { documentId: "other-private-document" },
        { documentId: [documentId] },
        { error: { message: "private server error", status: "FAILED_PRECONDITION" } },
      ].entries()) {
        writeOverride = override;
        const before = postCount;
        const id = "marker-ack-" + index;
        await bridgeListener({ id, method: "extension.insertCitation", params: { ...cursorParams, anchorText: marker },
          deadlineAt: Date.now() + 150_000 });
        const response = bridgeMessages.find(message => message.id === id);
        assert.equal(response.error?.code, "DOCUMENT_UPDATE_UNCONFIRMED");
        assert.doesNotMatch(JSON.stringify(response), /private|revision-after|HVG8QRU8/);
        assert.equal(postCount, before + 1);
      }
    } finally { writeOverride = undefined; }
  });

  const plainMarkerRequestsBefore = requests.length;
  await bridgeListener({ id: "marker-insert-plain", method: "extension.insertCitation", params: {
    items: [{ itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      zoteroVersion: "9.0.6", itemData: { id: 4321, type: "article-journal", title: "Fixture" }, options: {} }],
    citationNumber: 1, superscript: false, documentId, documentTabId: "t.0", anchorText: marker,
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "marker-insert-plain").ok, true);
  const plainMarkerWrite = requests.slice(plainMarkerRequestsBefore).find((entry) => entry.init.method === "POST");
  const linkedMarkerStyle = JSON.parse(plainMarkerWrite.init.body).requests.find(request => request.updateTextStyle?.textStyle.link).updateTextStyle;
  assert.equal(linkedMarkerStyle.textStyle.baselineOffset, "NONE");

  for (const [invalidScenario, expectedCode] of [
    ["marker-missing", "ANCHOR_TEXT_MISMATCH"],
    ["marker-duplicate", "ANCHOR_TEXT_MISMATCH"],
    ["marker-overlap", "ANCHOR_TEXT_OVERLAPS_FIELD"],
    ["marker-no-revision", "DOCS_REVISION_UNAVAILABLE"],
  ]) {
    scenario = invalidScenario;
    const writesBefore = postCount;
    await bridgeListener({ id: invalidScenario, method: "extension.insertCitation", params: {
      documentId, anchorText: marker, documentTabId: "t.0", items: [],
    }, deadlineAt: Date.now() + 150_000 });
    assert.equal(bridgeMessages.find((message) => message.id === invalidScenario).error.code, expectedCode);
    assert.equal(postCount, writesBefore);
  }
  scenario = "marker-conflict";
  const messagesBeforeConflict = targetedMessages.length;
  const writesBeforeConflict = postCount;
  await bridgeListener({ id: "marker-conflict", method: "extension.insertCitation", params: {
    documentId, anchorText: marker, items: [{ itemKey: "HVG8QRU8",
      itemUri: "http://zotero.org/users/123456/items/HVG8QRU8", itemData: { title: "Fixture" }, options: {} }],
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "marker-conflict").error.code, "DOCS_API_ERROR");
  assert.equal(postCount, writesBeforeConflict + 1, "an unclassified 400 must not be retried");
  assert.equal(targetedMessages.length, messagesBeforeConflict, "a failed API write must not invoke local Undo");

  const markerParams = {
    documentId, anchorText: marker, documentTabId: "t.0", items: [{ itemKey: "HVG8QRU8",
      itemUri: "http://zotero.org/users/123456/items/HVG8QRU8", itemData: { title: "Fixture" }, options: {} }],
  };
  for (const [revisionScenario, expectedCode, expectedReads, expectedWrites] of [
    ["marker-revision-retry", undefined, 2, 2],
    ["marker-revision-repeat", "DOCS_REVISION_MISMATCH", 2, 2],
    ["marker-revision-disappear", "ANCHOR_TEXT_MISMATCH", 2, 1],
  ]) {
    scenario = revisionScenario;
    getCount = 0;
    postCount = 0;
    const requestsBefore = requests.length;
    await bridgeListener({ id: revisionScenario, method: "extension.insertCitation", params: markerParams,
      deadlineAt: Date.now() + 150_000 });
    const result = bridgeMessages.find((message) => message.id === revisionScenario);
    assert.equal(result.error?.code, expectedCode);
    assert.equal(getCount, expectedReads);
    assert.equal(postCount, expectedWrites);
    const writes = requests.slice(requestsBefore).filter((entry) => entry.init.method === "POST")
      .map((entry) => JSON.parse(entry.init.body));
    if (writes.length === 2) {
      assert.equal(writes[0].writeControl.requiredRevisionId, "revision-with-marker");
      assert.equal(writes[1].writeControl.requiredRevisionId, "revision-after-collaborator");
      assert.equal(writes[0].requests.find(request => request.createNamedRange).createNamedRange.name,
        writes[1].requests.find(request => request.createNamedRange).createNamedRange.name);
    }
  }
  scenario = "marker-invalid-value";
  getCount = 0;
  postCount = 0;
  await bridgeListener({ id: "marker-invalid-value", method: "extension.insertCitation", params: markerParams,
    deadlineAt: Date.now() + 150_000 });
  const invalidValue = bridgeMessages.find((message) => message.id === "marker-invalid-value");
  assert.equal(invalidValue.error.code, "DOCS_API_ERROR");
  assert.match(invalidValue.error.message, /Invalid value at requests\[4\]\.createNamedRange\.range\.startIndex/);
  assert.doesNotMatch(invalidValue.error.message, /private manuscript text/);
  assert.equal(postCount, 1);
  scenario = "marker-invalid-value-sensitive";
  await bridgeListener({ id: "marker-invalid-value-sensitive", method: "extension.insertCitation", params: markerParams,
    deadlineAt: Date.now() + 150_000 });
  const sensitiveValue = bridgeMessages.find((message) => message.id === "marker-invalid-value-sensitive");
  assert.match(sensitiveValue.error.message, /Invalid value at requests\[4\]\.createNamedRange\)/);
  assert.doesNotMatch(sensitiveValue.error.message, /privateManuscriptText/);

  for (const [failureScenario, expectedDetail] of [
    ["marker-write-detail", "Invalid requests[4].createNamedRange: The range must be inside the document."],
    ["marker-sensitive-detail", "Invalid requests[4].createNamedRange: The name [redacted] is invalid for [redacted]"],
    ["marker-unsafe-detail", "Invalid requests[4].createNamedRange)."],
    ["marker-large-detail", "Invalid requests[4].createNamedRange)."],
  ]) {
    scenario = failureScenario;
    await bridgeListener({ id: failureScenario, method: "extension.insertCitation", params: {
      documentId, anchorText: marker, items: [{ itemKey: "HVG8QRU8",
        itemUri: "http://zotero.org/users/123456/items/HVG8QRU8", itemData: { title: "Private fixture title" }, options: {} }],
    }, deadlineAt: Date.now() + 150_000 });
    const failure = bridgeMessages.find((message) => message.id === failureScenario);
    assert.equal(failure.error.code, "DOCS_API_ERROR");
    assert.ok(failure.error.message.includes(expectedDetail), failure.error.message);
    assert.doesNotMatch(failure.error.message, /Private fixture title|private\.example|private manuscript content|Z_F/);
  }

  const writesBeforeInvalid = postCount;
  await bridgeListener({ id: "marker-invalid", method: "extension.insertCitation", params: {
    documentId, anchorText: "", items: [],
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "marker-invalid").error.code, "INVALID_ANCHOR_TEXT");
  await bridgeListener({ id: "marker-combined", method: "extension.insertCitation", params: {
    documentId, anchorText: marker, replaceFieldId: "Ab3xY9", items: [],
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "marker-combined").error.code, "INVALID_REQUEST");
  assert.equal(postCount, writesBeforeInvalid);

  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
    capabilities: BRIDGE_CAPABILITIES.filter((entry) => entry !== ANCHOR_TEXT_CAPABILITY) });
  await bridgeListener({ id: "old-bridge-marker", method: "extension.insertCitation", params: {
    documentId, anchorText: marker, items: [],
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "old-bridge-marker").error.code, "BRIDGE_UPDATE_REQUIRED");
  assert.equal(postCount, writesBeforeInvalid);
  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
    capabilities: BRIDGE_CAPABILITIES });
  scenario = "marker";
  tabs = [{ id: 7 }];
  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
    capabilities: BRIDGE_CAPABILITIES.filter(c => c !== BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY) });
  await bridgeListener({ id: "bibliography-old-bridge", method: "extension.beginIntegration", params: { documentId, anchorText: marker }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find(message => message.id === "bibliography-old-bridge").error.code, "BRIDGE_UPDATE_REQUIRED");
  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
    capabilities: BRIDGE_CAPABILITIES });
  for (const params of [{ anchorText: marker }, { documentId, anchorText: marker, targetFieldId: "Ab3xY9" }]) {
    await bridgeListener({ id: "bibliography-invalid-params", method: "extension.beginIntegration", params, deadlineAt: Date.now() + 150_000 });
    assert.equal(bridgeMessages.at(-1).error.code, "INVALID_REQUEST");
  }
  scenario = "marker-missing";
  await bridgeListener({ id: "bibliography-missing", method: "extension.beginIntegration", params: { documentId, anchorText: marker }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.at(-1).error.code, "ANCHOR_TEXT_MISMATCH");
  scenario = "marker";
  const bibliographyMessagesBefore = targetedMessages.length;
  const bibliographyWritesBefore = postCount;
  await bridgeListener({ id: "bibliography-marker-begin", method: "extension.beginIntegration", params: { documentId, anchorText: marker }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.at(-1).ok, true, "failed preflight must release its document session");
  await bridgeListener({ id: "bibliography-marker-field", method: "extension.integrationCommand", params: { command: "Document.insertField", arguments: [documentId, "Http", 0] }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.at(-1).ok, true);
  assert.equal(postCount, bibliographyWritesBefore + 1);
  assert.equal(targetedMessages.slice(bibliographyMessagesBefore).some(({ message }) => /Anchor/.test(message.type)), false);
  await bridgeListener({ id: "bibliography-marker-end", method: "extension.endIntegration", params: {}, deadlineAt: Date.now() + 150_000 });
  scenario = "success";
  tabs = [{ id: 7 }, { id: 8 }];
  activeTabId = 8;
  const backgroundStart = targetedMessages.length;
  await bridgeListener({ id: "background-insert", method: "extension.insertCitation", params: {
    items: [{ itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      zoteroVersion: "9.0.6", itemData: { id: 4321, type: "article-journal", title: "Fixture" }, options: {} }],
    citationNumber: 1, superscript: true, documentId,
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "background-insert").ok, true);
  assert.ok(targetedMessages.slice(backgroundStart).filter(({ message }) => message.type !== "kosaji.documentContext")
    .every(({ tabId }) => tabId === 7));
  assert.ok(targetedMessages.slice(backgroundStart).some(({ tabId, message }) => tabId === 7 && message.type === "kosaji.captureAnchor"));

  const readsBefore = getCount;
  await bridgeListener({ id: "background-list", method: "extension.listCitations", params: { documentId }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "background-list").ok, true);
  assert.equal(getCount, readsBefore + 1);
  await bridgeListener({ id: "background-integration", method: "extension.beginIntegration", params: { documentId }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "background-integration").ok, true);
  await bridgeListener({ id: "background-can-insert", method: "extension.integrationCommand", params: { command: "Document.canInsertField", arguments: [documentId] }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "background-can-insert").ok, true);
  await bridgeListener({ id: "background-end", method: "extension.endIntegration", params: {}, deadlineAt: Date.now() + 150_000 });

  await bridgeListener({ id: "integration-navigate-begin", method: "extension.beginIntegration", params: { documentId }, deadlineAt: Date.now() + 150_000 });
  documentContextResponse = { ok: true, documentId: "2OtherDocumentId" };
  await bridgeListener({ id: "integration-navigated", method: "extension.integrationCommand", params: { command: "Document.canInsertField", arguments: [documentId] }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "integration-navigated").error.code, "DOCUMENT_MISMATCH");
  await bridgeListener({ id: "integration-poisoned", method: "extension.integrationCommand", params: { command: "Document.canInsertField", arguments: [documentId] }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "integration-poisoned").error.code, "INTEGRATION_NOT_STARTED");
  documentContextResponse = { ok: true, documentId };

  tabs = [{ id: 7, discarded: true }, { id: 8 }];
  await bridgeListener({ id: "discarded-tab", method: "extension.beginIntegration", params: { documentId }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "discarded-tab").error.code, "DOCUMENT_TAB_NOT_FOUND");
  tabs[0] = { id: 7 };
  await bridgeListener({ id: "no-active-fallback", method: "extension.beginIntegration", params: {}, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "no-active-fallback").error.code, "NO_ACTIVE_DOCUMENT");

  tabs = [{ id: 8 }];
  await bridgeListener({ id: "read-without-tab", method: "extension.listCitations", params: { documentId }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "read-without-tab").ok, true);
  tabs = [{ id: 7 }, { id: 8 }];

  tabs = [{ id: 9 }, { id: 8 }, { id: 7 }];
  activeTabId = 9;
  const foregroundDuplicateStart = targetedMessages.length;
  await bridgeListener({ id: "duplicate-foreground", method: "extension.insertCitation", params: {
    items: [{ itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      zoteroVersion: "9.0.6", itemData: { id: 4321, type: "article-journal", title: "Fixture" }, options: {} }],
    citationNumber: 1, superscript: true, documentId,
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "duplicate-foreground").ok, true);
  assert.ok(targetedMessages.slice(foregroundDuplicateStart).some(({ tabId, message }) => tabId === 9 && message.type === "kosaji.captureAnchor"));
  assert.ok(targetedMessages.slice(foregroundDuplicateStart).filter(({ message }) => message.type !== "kosaji.documentContext")
    .every(({ tabId }) => tabId === 9));

  activeTabId = 8;
  switchFocusAfterCapture = true;
  focusAfterCaptureTabId = 9;
  const backgroundDuplicateStart = targetedMessages.length;
  await bridgeListener({ id: "duplicate-background", method: "extension.insertCitation", params: {
    items: [{ itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      zoteroVersion: "9.0.6", itemData: { id: 4321, type: "article-journal", title: "Fixture" }, options: {} }],
    citationNumber: 1, superscript: true, documentId,
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "duplicate-background").ok, true);
  assert.equal(activeTabId, 9);
  assert.ok(targetedMessages.slice(backgroundDuplicateStart).some(({ tabId, message }) => tabId === 7 && message.type === "kosaji.captureAnchor"));
  assert.ok(targetedMessages.slice(backgroundDuplicateStart).filter(({ message }) => message.type !== "kosaji.documentContext")
    .every(({ tabId }) => tabId === 7));
  switchFocusAfterCapture = false;
  focusAfterCaptureTabId = 8;

  await bridgeListener({ id: "duplicate-integration", method: "extension.beginIntegration", params: { documentId }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "duplicate-integration").ok, true);
  duplicateDocumentContextResponse = { ok: true, documentId: "2OtherDocumentId" };
  await bridgeListener({ id: "duplicate-navigated", method: "extension.integrationCommand", params: { command: "Document.canInsertField", arguments: [documentId] }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "duplicate-navigated").error.code, "DOCUMENT_MISMATCH");
  duplicateDocumentContextResponse = { ok: true, documentId };
  tabs = [{ id: 7 }, { id: 8 }];

  activeTabId = 7;
  switchFocusAfterCapture = true;
  await bridgeListener({ id: "focus-switch", method: "extension.insertCitation", params: {
    items: [{ itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      zoteroVersion: "9.0.6", itemData: { id: 4321, type: "article-journal", title: "Fixture" }, options: {} }],
    citationNumber: 1, superscript: true, documentId,
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "focus-switch").ok, true);
  assert.equal(activeTabId, 8);
  switchFocusAfterCapture = false;

  switchDocumentAfterCapture = true;
  const requestsBeforeNavigation = requests.length;
  await bridgeListener({ id: "navigated-tab", method: "extension.insertCitation", params: {
    items: [{ itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      zoteroVersion: "9.0.6", itemData: { id: 4321, type: "article-journal", title: "Fixture" }, options: {} }],
    citationNumber: 1, superscript: true, documentId,
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "navigated-tab").error.code, "DOCUMENT_MISMATCH");
  assert.ok(requests.slice(requestsBeforeNavigation).filter((entry) => entry.init.method === "POST")
    .every((entry) => JSON.parse(entry.init.body).requests.every((request) => Object.hasOwn(request, "deleteContentRange"))));
  switchDocumentAfterCapture = false;
  documentContextResponse = { ok: true, documentId };
  activeTabId = 7;

  scenario = "failure";
  getCount = 0;
  postCount = 0;
  const failureStart = requests.length;
  await bridgeListener({
    deadlineAt: Date.now() + 150_000,
    id: "failure",
    method: "extension.insertCitation",
    params: {
      items: [{
        itemKey: "HVG8QRU8",
        itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
        zoteroVersion: "9.0.6",
        itemData: { id: 4321, type: "article-journal", title: "Fixture" },
        options: {},
      }],
      citationNumber: 1,
      superscript: true,
      documentId,
    },
  });
  const failure = bridgeMessages.find((message) => message.id === "failure");
  assert.equal(failure.ok, false);
  assert.equal(failure.error.code, "DOCS_API_ERROR");
  const failureRequests = requests.slice(failureStart);
  assert.equal(failureRequests.some((entry) => entry.failedInsertion), true);
  assert.equal(failureRequests.some((entry) => entry.rollbackRequest), true);

  scenario = "failure-no-rollback";
  fallbackRemoved = false;
  getCount = 0;
  postCount = 0;
  await bridgeListener({
    deadlineAt: Date.now() + 150_000,
    id: "failure-no-rollback",
    method: "extension.insertCitation",
    params: {
      items: [{
        itemKey: "HVG8QRU8",
        itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
        zoteroVersion: "9.0.6",
        itemData: { id: 4321, type: "article-journal", title: "Fixture" },
        options: {},
      }],
      citationNumber: 1,
      superscript: true,
      documentId,
    },
  });
  const incomplete = bridgeMessages.find((message) => message.id === "failure-no-rollback");
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.error.code, "ROLLBACK_INCOMPLETE");

  documentContextResponse = { ok: true, documentId: "../../not-a-document" };
  await bridgeListener({
    deadlineAt: Date.now() + 150_000,
    id: "invalid-document-context",
    method: "extension.status",
    params: {},
  });
  const invalidContext = bridgeMessages.find(
    (message) => message.id === "invalid-document-context",
  );
  assert.equal(invalidContext.ok, false);
  assert.equal(invalidContext.error.code, "NO_ACTIVE_DOCUMENT");
  documentContextResponse = { ok: true, documentId };

  scenario = "create";
  const creation = new Promise((resolveResponse) => {
    const asynchronous = runtimeListener({ type: "kosaji.createDocument" }, {}, resolveResponse);
    assert.equal(asynchronous, true);
  });
  assert.equal((await creation).ok, true);
  assert.deepEqual(createdTabs, [{
    url: `https://docs.google.com/document/d/${documentId}/edit`,
  }]);

  scenario = "picker";
  pickerTokenSequence = ["test-google-token", "test-google-token", "refreshed-google-token"];
  const pickerSelection = new Promise((resolveResponse) => {
    const asynchronous = runtimeListener({ type: "kosaji.openPicker" }, {}, resolveResponse);
    assert.equal(asynchronous, true);
  });
  assert.equal((await pickerSelection).ok, true);
  assert.equal(createdTabs.length, 1, "Selecting an already loaded document reuses its tab.");
  assert.equal(pickerFlowUrls.length, 1);
  const pickerRequest = new URL(pickerFlowUrls[0]);
  const pickerParameters = new URLSearchParams(pickerRequest.hash.slice(1));
  assert.equal(pickerRequest.origin, "https://picker.example.invalid");
  assert.equal(pickerRequest.pathname, "/picker/");
  assert.equal(pickerRequest.search, "");
  assert.equal(pickerParameters.get("access_token"), "test-google-token");
  assert.equal(
    pickerParameters.get("redirect_uri"),
    "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/picker",
  );
  assert.match(pickerParameters.get("state"), /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(createdTabs.at(-1), {
    url: `https://docs.google.com/document/d/${documentId}/edit`,
  });
  assert.match(requests.at(-1).url, /\?fields=documentId$/);
  assert.equal(requests.at(-1).init.headers.Authorization, "Bearer refreshed-google-token");

  pickerStateOverride = "wrong-picker-state";
  const mismatchedPicker = new Promise((resolveResponse) => {
    runtimeListener({ type: "kosaji.openPicker" }, {}, resolveResponse);
  });
  const mismatch = await mismatchedPicker;
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "PICKER_STATE_MISMATCH");

  const originalFlow = globalThis.chrome.identity.launchWebAuthFlow;
  globalThis.chrome.identity.launchWebAuthFlow = async () => {
    throw new Error("Network failure with private details");
  };
  const failedFlow = await new Promise((resolveResponse) => {
    runtimeListener({ type: "kosaji.openPicker" }, {}, resolveResponse);
  });
  assert.equal(failedFlow.ok, false);
  assert.equal(failedFlow.code, "PICKER_OPEN_FAILED");
  assert.match(failedFlow.message, /did not complete/);
  assert.doesNotMatch(failedFlow.message, /private details|closed before/);
  globalThis.chrome.identity.launchWebAuthFlow = originalFlow;

  const diagnostics = await new Promise((resolveResponse) => {
    runtimeListener({ type: "kosaji.diagnostics" }, {}, resolveResponse);
  });
  assert.equal(diagnostics.ok, true);
  assert.match(diagnostics.report, /Google Picker page URL: configured \(live service not checked\)/);

  scenario = "unmanaged";
  await bridgeListener({ id: "unmanaged-list", method: "extension.listCitations", params: {}, deadlineAt: Date.now() + 150_000 });
  const unmanagedList = bridgeMessages.find((message) => message.id === "unmanaged-list");
  assert.equal(unmanagedList.ok, true);
  assert.equal(unmanagedList.result.unmanagedCitationCount, 1);
  assert.deepEqual(unmanagedList.result.citations, []);
  assert.doesNotMatch(JSON.stringify(unmanagedList.result), /Private fixture title|users\/local/);
  await bridgeListener({ id: "unmanaged-replacement", method: "extension.preview", params: {
    items: [], replaceFieldId: "Local1",
  }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find((message) => message.id === "unmanaged-replacement").error.code, "FIELD_NOT_FOUND");

  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: "0.1.17", protocolVersion: BRIDGE_PROTOCOL_VERSION,
    capabilities: BRIDGE_CAPABILITIES.filter((entry) => entry !== UNMANAGED_CITATION_COUNT_CAPABILITY) });
  await bridgeListener({ id: "legacy-unmanaged-list", method: "extension.listCitations", params: {}, deadlineAt: Date.now() + 150_000 });
  const legacyList = bridgeMessages.find((message) => message.id === "legacy-unmanaged-list");
  assert.equal(legacyList.ok, true);
  assert.equal("unmanagedCitationCount" in legacyList.result, false);
  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
    capabilities: BRIDGE_CAPABILITIES });

  const insertNearUnmanaged = id => bridgeListener({ id, method: "extension.insertCitation", params: {
    items: [{ itemKey: "HVG8QRU8", itemUri: "http://zotero.org/users/123456/items/HVG8QRU8",
      zoteroVersion: "9.0.6", itemData: { id: 4321, type: "article-journal", title: "Fixture" }, options: {} }],
    citationNumber: 1, superscript: true, documentId, documentTabId: "t.0",
  }, deadlineAt: Date.now() + 150_000 });
  const beforeOverlap = postCount;
  fallbackRemoved = true;
  await insertNearUnmanaged("insert-inside-unmanaged");
  assert.equal(bridgeMessages.find(message => message.id === "insert-inside-unmanaged").error.code, "ANCHOR_TEXT_OVERLAPS_FIELD");
  assert.equal(postCount, beforeOverlap);
  documentOverride = structuredClone(unmanagedDocument);
  documentOverride.tabs[0].documentTab.body.content[0].paragraph.elements[0].textRun.content = "See [1] " + anchor;
  await insertNearUnmanaged("insert-with-unmanaged");
  assert.equal(bridgeMessages.find((message) => message.id === "insert-with-unmanaged").ok, true);
  documentOverride = undefined;

  for (const [failureScenario, expectedDetail] of [
    ["docs-bad-request", "field mask rejected"],
    ["docs-too-large", "document too large"],
    ["docs-oversized-error", "invalid request"],
    ["docs-empty-error", "invalid request"],
    ["docs-unsafe-status", "invalid request"],
  ]) {
    scenario = failureScenario;
    await bridgeListener({
      id: failureScenario,
      method: "extension.listCitations",
      params: {},
      deadlineAt: Date.now() + 150_000,
    });
    const failedRead = bridgeMessages.find((message) => message.id === failureScenario);
    assert.equal(failedRead.ok, false);
    assert.equal(failedRead.error.code, "DOCS_API_ERROR");
    assert.match(failedRead.error.message, new RegExp(expectedDetail));
    assert.doesNotMatch(failedRead.error.message, /private-document-id|private manuscript text|PRIVATE_DOCUMENT_ID/);
  }

  scenario = "success";
  tabs = [{ id: 7 }]; activeTabId = 7; fallbackRemoved = true;
  const docUri = "http://zotero.org/users/654321/items/ABCDEFGH";
  const embedded = { id: 42, type: "article-journal", DOI: "10.1234/reuse", title: "Private embedded fixture" };
  const body = `${anchor} ${marker} old\n`;
  const namedRanges = {};
  const addField = (fieldId, uri) => {
    const code = `ITEM CSL_CITATION ${JSON.stringify({ citationItems: [{ id: 42, uris: [uri], itemData: embedded }] })}`;
    for (const [i, name] of encodeNamedRanges(`Z_F${fieldId}`, code).entries()) {
      namedRanges[name] = { namedRanges: [{ name, namedRangeId: `${fieldId}-${i}`, ranges: [{ startIndex: body.indexOf("old") + 1, endIndex: body.indexOf("old") + 4 }] }] };
    }
  };
  addField("Reuse1", docUri);
  const opaquePreferences = ' { "style": {}, "number": 1e1, "unknown": "' + "x".repeat(400) + '" } ';
  const preferenceNames = encodeNamedRanges("Z_D", opaquePreferences);
  for (const [index, name] of preferenceNames.entries()) {
    namedRanges[name] = { namedRanges: [{ name, namedRangeId: `pref-${index}`,
      ranges: [{ startIndex: body.indexOf("old") + 1, endIndex: body.indexOf("old") + 4 }] }] };
  }
  documentOverride = { revisionId: "reuse-revision", tabs: [{ tabProperties: { tabId: "t.0", index: 0 },
    documentTab: { namedRanges, body: { content: [{ paragraph: { elements: [{ startIndex: 1, endIndex: body.length + 1, textRun: { content: body } }] } }] } } }] };
  const localItem = { itemUri: "http://zotero.org/users/123456/items/HVG8QRU8", itemKey: "HVG8QRU8", options: {},
    itemData: { id: 99, type: "article-journal", DOI: "https://doi.org/10.1234/REUSE", title: "Private local fixture" } };
  for (const [mode, extra] of [["cursor", {}], ["marker", { anchorText: marker }], ["replace", { replaceFieldId: "Reuse1" }]]) {
    const before = requests.length;
    await bridgeListener({ id: `reuse-${mode}`, method: "extension.insertCitation", params: { documentId, items: [localItem], ...extra }, deadlineAt: Date.now() + 150_000 });
    const result = bridgeMessages.find(m => m.id === `reuse-${mode}`);
    assert.equal(result.ok, true);
    assert.equal(result.result.reusedItems[0].used.libraryUri, "http://zotero.org/users/654321");
    const batch = JSON.parse(requests.slice(before).find(r => r.init.method === "POST").init.body);
    const preferenceCreates = batch.requests.filter(r => r.createNamedRange?.name.startsWith("Z_D"));
    if (mode === "replace") {
      assert.equal(decodeNamedRanges("Z_D", preferenceCreates.map(r => r.createNamedRange.name)), opaquePreferences);
      assert.deepEqual(preferenceCreates.map(r => r.createNamedRange.range), preferenceNames.map(() => ({
        tabId: "t.0", startIndex: body.indexOf("old") + 1, endIndex: body.indexOf("old") + 2,
      })));
      const firstDelete = batch.requests.findIndex(r => r.deleteContentRange);
      assert.equal(batch.requests.slice(0, firstDelete).filter(r => r.deleteNamedRange?.namedRangeId.startsWith("pref-")).length, preferenceNames.length);
      assert.equal(batch.requests.slice(firstDelete).some(r => r.deleteNamedRange?.namedRangeId.startsWith("pref-")), false);
      assert.equal(batch.writeControl.requiredRevisionId, "reuse-revision");
    } else assert.equal(preferenceCreates.length, 0, "ordinary insertion preserves existing carrier without duplication");
    const code = batch.requests.filter(r => r.createNamedRange?.name.startsWith("Z_F")).map(r => r.createNamedRange.name.slice(12)).join("");
    const citation = JSON.parse(code.slice(18));
    assert.equal(citation.citationItems[0].id, 42);
    assert.deepEqual(citation.citationItems[0].itemData, embedded);
    assert.doesNotMatch(JSON.stringify(result.result), /Private embedded|Private local|10\.1234/);
  }
  await t.test("marker replacement preserves preferences carried by the consumed marker", async () => {
    const snapshot = structuredClone(documentOverride);
    const targetStart = body.indexOf(marker) + 1;
    for (const name of preferenceNames) {
      documentOverride.tabs[0].documentTab.namedRanges[name].namedRanges[0].ranges = [
        { startIndex: targetStart, endIndex: targetStart + marker.length },
      ];
    }
    const before = requests.length;
    await bridgeListener({ id: "metadata-consumed-marker", method: "extension.insertCitation", params: {
      documentId, items: [localItem], anchorText: marker,
    }, deadlineAt: Date.now() + 150_000 });
    assert.equal(bridgeMessages.find(m => m.id === "metadata-consumed-marker").ok, true);
    const batch = JSON.parse(requests.slice(before).find(r => r.init.method === "POST").init.body);
    const names = batch.requests.filter(r => r.createNamedRange?.name.startsWith("Z_D"));
    assert.equal(decodeNamedRanges("Z_D", names.map(r => r.createNamedRange.name)), opaquePreferences);
    assert.ok(names.every(r => r.createNamedRange.range.startIndex === targetStart && r.createNamedRange.range.endIndex === targetStart + 1));
    assert.equal(batch.requests.slice(0, preferenceNames.length).every(r => r.deleteNamedRange?.namedRangeId.startsWith("pref-")), true);
    for (const name of preferenceNames) {
      documentOverride.tabs[0].documentTab.namedRanges[name].namedRanges[0].ranges =
        snapshot.tabs[0].documentTab.namedRanges[name].namedRanges[0].ranges;
    }
  });
  await t.test("replacement preview and writing require a confirmed snapshot of the requested document", async () => {
    const snapshot = documentOverride;
    const before = postCount;
    try {
      for (const [index, [override, expected]] of [
        [{ documentId: undefined }, "DOCUMENT_MISMATCH"],
        [{ documentId: "other-private-document" }, "DOCUMENT_MISMATCH"],
        [{ documentId: [documentId] }, "DOCUMENT_MISMATCH"],
        [{ tabs: {} }, "DOCS_API_ERROR"],
        [{ tabs: [] }, "DOCS_API_ERROR"],
        [{ error: { message: "private information" } }, "DOCS_API_ERROR"],
      ].entries()) {
        documentOverride = { ...snapshot, ...override };
        for (const method of ["extension.preview", "extension.insertCitation"]) {
          const id = `bad-snapshot-${index}-${method}`;
          await bridgeListener({ id, method, params: { documentId, items: [localItem], replaceFieldId: "Reuse1" }, deadlineAt: Date.now() + 150_000 });
          const response = bridgeMessages.find(m => m.id === id);
          assert.equal(response.error?.code, expected);
          assert.doesNotMatch(JSON.stringify(response), /private|10\.1234/i);
        }
      }
      assert.equal(postCount, before);
    } finally { documentOverride = snapshot; }
  });
  await t.test("replacement preview and writing reject a tab without an identity", async () => {
    const tab = documentOverride.tabs[0];
    const properties = tab.tabProperties;
    const before = postCount;
    try {
      delete tab.tabProperties;
      for (const method of ["extension.preview", "extension.insertCitation"]) {
        const id = "missing-tab-" + method;
        await bridgeListener({ id, method, params: { documentId, items: [localItem], replaceFieldId: "Reuse1" }, deadlineAt: Date.now() + 150_000 });
        assert.equal(bridgeMessages.find(m => m.id === id).error?.code, "INVALID_DOCUMENT_TAB_ID");
      }
      assert.equal(postCount, before);
    } finally { tab.tabProperties = properties; }
  });
  await t.test("overlapping active fields prevent both replacement preview and writing", async () => {
    const name = "Z_FOther1000BIBL fixture";
    const startIndex = body.indexOf("old");
    namedRanges[name] = { namedRanges: [{ name, namedRangeId: "other", ranges: [{ startIndex, endIndex: startIndex + 2 }] }] };
    const before = postCount;
    try {
      for (const method of ["extension.preview", "extension.insertCitation"]) {
        const id = "overlap-" + method;
        await bridgeListener({ id, method, params: { documentId, items: [localItem], replaceFieldId: "Reuse1" }, deadlineAt: Date.now() + 150_000 });
        assert.equal(bridgeMessages.find(m => m.id === id).error.code, "INVALID_FIELD_RANGE");
      }
      assert.equal(postCount, before);
    } finally { delete namedRanges[name]; }
  });
  const previewWrites = postCount;
  await bridgeListener({ id: "metadata-inspect", method: "extension.inspectDocument", params: { documentId }, deadlineAt: Date.now() + 150_000 });
  const metadata = bridgeMessages.find(m => m.id === "metadata-inspect");
  assert.equal(metadata.ok, true);
  assert.equal(metadata.result.documentData.syntax, "json");
  assert.equal(metadata.result.documentData.chunkCount, preferenceNames.length);
  assert.equal(metadata.result.documentData.duplicateChunkCount, 0);
  assert.equal(metadata.result.fields.citationCount, 1);
  assert.equal(postCount, previewWrites, "metadata inspection performs no mutation");
  assert.doesNotMatch(JSON.stringify(metadata.result), /Private|unknown|Reuse1|users|t\.0|idHash|revision/);
  await bridgeListener({ id: "metadata-forged", method: "extension.inspectDocument", params: { documentId, raw: true }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find(m => m.id === "metadata-forged").error.code, "UNEXPECTED_PROPERTY");
  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
    capabilities: BRIDGE_CAPABILITIES.filter(c => c !== DOCUMENT_METADATA_CAPABILITY) });
  const beforeOldRead = getCount;
  await bridgeListener({ id: "metadata-old-companion", method: "extension.inspectDocument", params: { documentId }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find(m => m.id === "metadata-old-companion").error.code, "BRIDGE_UPDATE_REQUIRED");
  assert.equal(getCount, beforeOldRead);
  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES });
  await bridgeListener({ id: "reuse-preview", method: "extension.preview", params: { documentId, items: [localItem] }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find(m => m.id === "reuse-preview").result.reusedItems[0].reason, "doiMatch");
  assert.equal(postCount, previewWrites);
  await bridgeListener({ id: "reuse-opt-out", method: "extension.preview", params: { documentId, items: [localItem], reuseDocumentItems: false }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find(m => m.id === "reuse-opt-out").result.reusedItems[0].reason, "reuseDisabled");
  addField("Other1", localItem.itemUri);
  await bridgeListener({ id: "reuse-ambiguous", method: "extension.preview", params: { documentId, items: [localItem] }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find(m => m.id === "reuse-ambiguous").error.code, "AMBIGUOUS_DOCUMENT_ITEM");
  await bridgeListener({ id: "reuse-explicit", method: "extension.preview", params: { documentId, items: [{ itemUri: docUri, source: "document", options: {} }] }, deadlineAt: Date.now() + 150_000 });
  assert.equal(bridgeMessages.find(m => m.id === "reuse-explicit").result.reusedItems[0].reason, "documentSelection");
  await bridgeListener({ id: "reuse-audit", method: "extension.auditDuplicateItems", params: { documentId }, deadlineAt: Date.now() + 150_000 });
  const audit = bridgeMessages.find(m => m.id === "reuse-audit").result;
  assert.equal(audit.duplicateGroups.length, 1);
  assert.doesNotMatch(JSON.stringify(audit), /10\.1234|Private embedded|DOI|title|processorId/);
  assert.equal(postCount, previewWrites);
  await bridgeListener({ type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
    capabilities: BRIDGE_CAPABILITIES.filter(c => c !== DOCUMENT_ITEM_REUSE_CAPABILITY) });
  for (const [id, method, params] of [["old-reuse", "extension.preview", { reuseDocumentItems: true, items: [localItem] }],
    ["old-doc-source", "extension.insertCitation", { items: [{ itemUri: docUri, source: "document" }] }],
    ["old-audit", "extension.auditDuplicateItems", {}]]) {
    await bridgeListener({ id, method, params, deadlineAt: Date.now() + 150_000 });
    assert.equal(bridgeMessages.find(m => m.id === id).error.code, "BRIDGE_UPDATE_REQUIRED");
  }
  await bridgeListener({ id: "legacy-preview", method: "extension.preview", params: { items: [localItem] }, deadlineAt: Date.now() + 150_000 });
  assert.equal(Object.hasOwn(bridgeMessages.find(m => m.id === "legacy-preview").result, "reusedItems"), false);
});
