import test from "node:test";
import assert from "node:assert/strict";
import { buildEmptyField } from "../packages/core/src/active-fields.js";
import { decodeNamedRanges, encodeNamedRanges } from "../packages/core/src/citation-field.js";
import { GoogleDocsIntegration } from "../packages/extension/src/google-docs-integration.js";

const documentId = "1Abcdefghijklmnop";
const anchor = "⟦FD-Ab3xY9Cd7kLm9Pq2Rs4T⟧";

function emptyDocument(revisionId = "empty") {
  return { revisionId, tabs: [] };
}

function anchoredDocument(revisionId = "anchored") {
  return {
    revisionId,
    tabs: [{
      tabProperties: { tabId: "t.0" },
      documentTab: {
        body: {
          content: [{
            paragraph: {
              elements: [{
                startIndex: 1,
                endIndex: anchor.length + 1,
                textRun: { content: `${anchor}\n` },
              }],
            },
          }],
        },
      },
    }],
  };
}

function activeFieldDocument(fieldId = "Ab3xY9", code = "") {
  const names = encodeNamedRanges(`Z_F${fieldId}`, code);
  const namedRanges = Object.fromEntries(names.map((name, index) => [
    name,
    {
      namedRanges: [{
        name,
        namedRangeId: `field-${index}`,
        ranges: [{ startIndex: 1, endIndex: 2 }],
      }],
    },
  ]));
  return {
    revisionId: "active-field-revision",
    tabs: [{
      tabProperties: { tabId: "t.0" },
      documentTab: {
        namedRanges,
        body: {
          content: [{
            paragraph: {
              elements: [{
                startIndex: 1,
                endIndex: 2,
                textRun: { content: "\u2060" },
              }],
            },
          }],
        },
      },
    }],
  };
}

function withPreferences(document, data, range = { startIndex: 1, endIndex: 2 }, { tabIndex = 0, copies = 1 } = {}) {
  const tab = document.tabs[tabIndex].documentTab;
  tab.namedRanges ??= {};
  for (const [index, name] of encodeNamedRanges("Z_D", data).entries()) {
    tab.namedRanges[name] = { namedRanges: Array.from({ length: copies }, (_, copy) => ({
      name, namedRangeId: `preferences-${index}-${copy}`, ranges: [{ ...range }],
    })) };
  }
  return document;
}

function createdPreferences(rows) {
  return rows.flatMap(row => row.createNamedRange?.name.startsWith("Z_D") ? [row.createNamedRange] : []);
}

function chromeHarness(overrides = {}) {
  const messages = [];
  const focusCalls = [];
  return {
    messages, focusCalls,
    chromeApi: {
      tabs: {
        async sendMessage(_tabId, message) {
          messages.push(message);
          assert.equal(message.documentId, documentId, "every editor command is bound to its document");
          if (message.type === "kosaji.captureAnchor") return { ok: true, anchor };
          if (message.type === "kosaji.rollbackAnchor") return { ok: true, removed: true };
          if (message.type === "kosaji.displayAlert") return { ok: true, choice: 2 };
          if (message.type === "kosaji.canInsertField") return { ok: true, canInsert: true };
          if (message.type === "kosaji.selectField") return { ok: true, selected: true };
          return { ok: true };
        },
        async update(tabId, options) {
          focusCalls.push({ type: "tab", tabId, options });
          return { id: tabId, active: true, windowId: 4 };
        },
        ...overrides,
      },
      windows: {
        async update(windowId, options) {
          focusCalls.push({ type: "window", windowId, options });
          return { id: windowId, focused: true };
        },
      },
    },
  };
}

function integration(options = {}) {
  const harness = options.harness ?? chromeHarness();
  const adapter = new GoogleDocsIntegration({
      chromeApi: harness.chromeApi,
      getContext: options.getContext ?? (async () => ({ documentId, chromeTabId: 7 })),
      getToken: options.getToken ?? (async () => "token"),
      getDocument: options.getDocument ?? (async () => emptyDocument()),
      request: options.request ?? (async () => ({})),
    });
  adapter.begin({ documentId, chromeTabId: 7 }, Date.now() + 150_000);
  return { harness, adapter };
}

test("session admission rejects coercible document and field IDs and invalid tab IDs without taking the slot", async () => {
  const { adapter } = integration();
  adapter.end();
  const context = { documentId, chromeTabId: 7 };
  const deadline = Date.now() + 150_000;
  for (const field of [123456, ["Cite01"], {}, null]) {
    assert.throws(() => adapter.begin(context, deadline, field), { code: "INVALID_FIELD_ID" });
  }
  for (const patch of [{ documentId: [documentId] }, { documentId: 1234567890 },
    { chromeTabId: -1 }, { chromeTabId: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.throws(() => adapter.begin({ ...context, ...patch }, deadline), { code: "NO_ACTIVE_DOCUMENT" });
  }
  adapter.begin(context, deadline, "123456");
  assert.deepEqual(await adapter.getContext(), context);
});

test("a missing tab invalidates the pinned session even if the tab later reappears", async () => {
  let current = null;
  const { adapter } = integration({ getContext: async () => current });
  await assert.rejects(adapter.getContext(), { code: "DOCUMENT_MISMATCH" });
  current = { documentId, chromeTabId: 7 };
  await assert.rejects(adapter.getContext(), { code: "INTEGRATION_NOT_STARTED" });
});

test("stores first-document preferences in the initial field mutation atomically", async () => {
  const requests = [];
  const documents = [emptyDocument(), anchoredDocument()];
  const { adapter, harness } = integration({
    getDocument: async () => documents.shift(),
    request: async (_url, _token, init) => {
      requests.push(JSON.parse(init.body));
      return {};
    },
  });
  const data = JSON.stringify({ style: { styleID: "test-style" }, prefs: { noteType: 0 } });
  await adapter.execute("Document.setDocumentData", [documentId, data]);
  const field = await adapter.execute("Document.insertField", [documentId, "Http", 0]);
  assert.match(field.id, /^[A-Za-z0-9]{6}$/);
  assert.deepEqual(field, { id: field.id, code: "", noteIndex: 0, text: "\u2060" });
  assert.equal(requests.length, 1);
  assert.ok(requests[0].requests.some((entry) => entry.createNamedRange?.name.startsWith("Z_D")));
  assert.ok(requests[0].requests.some((entry) => entry.createNamedRange?.name.startsWith(`Z_F${field.id}`)));
  assert.equal(adapter.pendingDocumentData.size, 0);
  assert.equal(harness.messages.some((entry) => entry.type === "kosaji.commitAnchor"), true);
});

test("first bibliography replaces exact text atomically without cursor capture and remains a normal processor field", async () => {
  const requests = [];
  let current = anchoredDocument("marker-v1");
  const { adapter, harness } = integration({
    getDocument: async () => current,
    request: async (_url, _token, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      if (requests.length === 1) {
        const name = body.requests.find(row => row.createNamedRange?.name.startsWith("Z_F")).createNamedRange.name;
        current = activeFieldDocument(name.slice(3, 9));
      }
      return {};
    },
  });
  await adapter.prepareTextBibliography(anchor);
  await adapter.execute("Document.setDocumentData", [documentId, JSON.stringify({ style: { styleID: "test-style" } })]);
  assert.equal(requests.length, 0);
  assert.equal(await adapter.execute("Document.canInsertField", [documentId]), true);
  const field = await adapter.execute("Document.insertField", [documentId, "Http", 0]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].writeControl.requiredRevisionId, "marker-v1");
  assert.ok(requests[0].requests.some(row => row.createNamedRange?.name.startsWith("Z_D")));
  assert.equal((await adapter.execute("Document.getFields", [documentId]))[0].id, field.id);
  await adapter.execute("Field.setCode", [documentId, field.id, "BIBL fixture"]);
  await assert.rejects(adapter.execute("Document.insertField", [documentId, "Http", 0]), { code: "ANCHOR_TEXT_MISMATCH" });
  assert.equal(harness.messages.some(message => /Anchor/.test(message.type)), false);
});

test("bibliography marker preflight rejects missing, duplicate, overlapping and existing-bibliography targets before writing", async () => {
  const duplicate = anchoredDocument();
  duplicate.tabs[0].documentTab.body.content[0].paragraph.elements[0].textRun.content = `${anchor} ${anchor}\n`;
  const overlap = activeFieldDocument();
  overlap.tabs[0].documentTab.body.content[0].paragraph.elements[0].textRun.content = `${anchor}\n`;
  for (const [document, code] of [
    [emptyDocument(), "ANCHOR_TEXT_MISMATCH"], [duplicate, "ANCHOR_TEXT_MISMATCH"],
    [overlap, "ANCHOR_TEXT_OVERLAPS_FIELD"], [activeFieldDocument("Ab3xY9", "BIBL fixture"), "BIBLIOGRAPHY_EXISTS"],
  ]) {
    const { adapter, harness } = integration({ getDocument: async () => document,
      request: async () => assert.fail("invalid marker must fail before any write") });
    await assert.rejects(adapter.prepareTextBibliography(anchor), { code });
    assert.equal(harness.messages.length, 0);
  }
});

test("bibliography marker preserves or atomically replaces existing preferences without duplicate document ranges", async () => {
  const originalData = JSON.stringify({ style: { styleID: "original" } });
  for (const pending of [originalData, JSON.stringify({ style: { styleID: "updated" } })]) {
    const document = activeFieldDocument();
    const tab = document.tabs[0].documentTab;
    tab.body.content[0].paragraph.elements[0].textRun.content = `\u2060${anchor}\n`;
    for (const [index, name] of encodeNamedRanges("Z_D", originalData).entries()) {
      tab.namedRanges[name] = { namedRanges: [{ name, namedRangeId: `old-preferences-${index}`,
        ranges: [{ startIndex: 1, endIndex: 2 }] }] };
    }
    const requests = [];
    const { adapter } = integration({ getDocument: async () => document,
      request: async (_url, _token, init) => { requests.push(JSON.parse(init.body)); return {}; } });
    await adapter.prepareTextBibliography(anchor);
    await adapter.execute("Document.setDocumentData", [documentId, pending]);
    assert.equal(requests.length, 0);
    await adapter.execute("Document.insertField", [documentId, "Http", 0]);
    const rows = requests[0].requests;
    const preferences = rows.filter(row => row.createNamedRange?.name.startsWith("Z_D"));
    if (pending === originalData) assert.equal(preferences.length, 0);
    else {
      assert.equal(preferences.length, encodeNamedRanges("Z_D", pending).length);
      assert.ok(rows.some(row => row.deleteNamedRange?.namedRangeId === "old-preferences-0"));
      assert.ok(rows.indexOf(preferences[0]) > rows.findIndex(row => row.insertText));
      assert.deepEqual(preferences[0].createNamedRange.range, { tabId: "t.0", startIndex: 2, endIndex: 3 });
    }
  }
});

test("cursor insertion preserves existing opaque preferences and applies explicit pending changes once on the new field", async () => {
  const original = '{\n  "style": {"styleID": "fixture"},\n  "prefs": {"noteType": 0}\n}';
  const updated = '{ "style": { "styleID": "updated" }, "prefs": { "noteType": 0 } }';
  for (const { carrier, pending, expected } of [
    { carrier: { startIndex: anchor.length + 1, endIndex: anchor.length + 2 }, expected: undefined },
    { carrier: { startIndex: 1, endIndex: anchor.length + 1 }, expected: original },
    { carrier: { startIndex: anchor.length + 1, endIndex: anchor.length + 2 }, pending: updated, expected: updated },
  ]) {
    const document = withPreferences(anchoredDocument(), original, carrier);
    const writes = [];
    const documents = pending === undefined ? [] : [emptyDocument()];
    const { adapter } = integration({ getDocument: async () => documents.shift() ?? document,
      request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
    if (pending !== undefined) await adapter.execute("Document.setDocumentData", [documentId, pending]);
    await adapter.execute("Document.insertField", [documentId, "Http", 0]);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].writeControl, { requiredRevisionId: document.revisionId });
    const rows = writes[0].requests;
    const created = createdPreferences(rows);
    if (expected === undefined) {
      assert.equal(created.length, 0, "an unaffected carrier stays in place without duplicate preferences");
      assert.equal(rows.some(row => row.deleteNamedRange?.namedRangeId.startsWith("preferences-")), false);
    } else {
      assert.equal(decodeNamedRanges("Z_D", created.map(row => row.name)), expected);
      assert.deepEqual(created[0].range, { tabId: "t.0", startIndex: 1, endIndex: 2 });
      assert.ok(rows.findIndex(row => row.deleteNamedRange?.namedRangeId === "preferences-0-0")
        < rows.findIndex(row => row.deleteContentRange));
      assert.ok(rows.findIndex(row => row.createNamedRange?.name.startsWith("Z_D"))
        > rows.findIndex(row => row.insertText));
    }
    assert.equal(adapter.pendingDocumentData.size, 0);
  }
});

test("bibliography marker overlapping the preference carrier retains raw data on its replacement", async () => {
  const data = '<data data-version="3">\n<style id="fixture"/>\n</data>';
  const document = withPreferences(anchoredDocument(), data, { startIndex: 1, endIndex: anchor.length + 1 });
  const writes = [];
  const { adapter } = integration({ getDocument: async () => document,
    request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
  await adapter.prepareTextBibliography(anchor);
  await adapter.execute("Document.insertField", [documentId, "Http", 0]);
  assert.equal(writes.length, 1);
  const created = createdPreferences(writes[0].requests);
  assert.equal(decodeNamedRanges("Z_D", created.map(row => row.name)), data);
  assert.deepEqual(created[0].range, { tabId: "t.0", startIndex: 1, endIndex: 2 });
  assert.deepEqual(writes[0].writeControl, { requiredRevisionId: document.revisionId });
});

test("field text replacement preserves raw multi-chunk preferences, removes duplicate carriers and uses the final UTF-16 range", async () => {
  const data = JSON.stringify({ style: { styleID: "fixture" }, extra: "x".repeat(300) }, null, 2);
  const document = withPreferences(activeFieldDocument(), data, undefined, { copies: 2 });
  const writes = [];
  const { adapter } = integration({ getDocument: async () => document,
    request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
  await adapter.execute("Field.setText", [documentId, "Ab3xY9", "<b>\ud83d\ude00 Longer</b>", true]);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].writeControl, { requiredRevisionId: document.revisionId });
  const rows = writes[0].requests;
  const removed = rows.flatMap(row => row.deleteNamedRange?.namedRangeId.startsWith("preferences-") ? [row.deleteNamedRange.namedRangeId] : []);
  assert.equal(removed.length, encodeNamedRanges("Z_D", data).length * 2);
  assert.equal(new Set(removed).size, removed.length, "each duplicate carrier is removed exactly once");
  assert.ok(rows.findIndex(row => row.deleteNamedRange?.namedRangeId === removed.at(-1))
    < rows.findIndex(row => row.deleteContentRange));
  const created = createdPreferences(rows);
  assert.equal(created.length, encodeNamedRanges("Z_D", data).length);
  assert.equal(decodeNamedRanges("Z_D", created.map(row => row.name)), data);
  assert.ok(created.every(row => row.range.startIndex === 1 && row.range.endIndex === 10 && row.range.tabId === "t.0"));
  assert.ok(rows.findIndex(row => row.createNamedRange?.name.startsWith("Z_D")) > rows.findIndex(row => row.insertText));
});

test("field replacement leaves same-offset preferences in another tab or segment untouched", async () => {
  for (const scope of ["tab", "segment"]) {
    const document = activeFieldDocument();
    const range = scope === "segment" ? { startIndex: 1, endIndex: 2, segmentId: "header-fixture" } : undefined;
    if (scope === "tab") document.tabs.push({ tabProperties: { tabId: "t.other" }, documentTab: {} });
    withPreferences(document, '{ "style": {} }', range, { tabIndex: scope === "tab" ? 1 : 0 });
    const writes = [];
    const { adapter } = integration({ getDocument: async () => document,
      request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
    await adapter.execute("Field.setText", [documentId, "Ab3xY9", "Longer", true]);
    assert.equal(createdPreferences(writes[0].requests).length, 0);
    assert.equal(writes[0].requests.some(row => row.deleteNamedRange?.namedRangeId.startsWith("preferences-")), false);
  }
});

test("changing field text or converting placeholders cannot overwrite another active field", async () => {
  for (const [command, args] of [
    ["Field.delete", ["Ab3xY9"]], ["Field.setText", ["Ab3xY9", "Edited", false]],
    ["Document.convertPlaceholdersToFields", [["pending"], 0, "Http"]],
  ]) {
    const document = activeFieldDocument();
    const tab = document.tabs[0].documentTab;
    const element = tab.body.content[0].paragraph.elements[0];
    element.endIndex = 4;
    element.textRun = { content: "[1]", textStyle: { link: { url: "https://www.zotero.org/?pending" } } };
    Object.values(tab.namedRanges)[0].namedRanges[0].ranges[0].endIndex = 4;
    const other = "Z_FOther1000BIBL fixture";
    tab.namedRanges[other] = { namedRanges: [{ name: other, namedRangeId: "other", ranges: [{ startIndex: 3, endIndex: 5 }] }] };
    const writes = [];
    const { adapter } = integration({ getDocument: async () => document,
      request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
    assert.equal(await adapter.execute("Field.getText", [documentId, "Ab3xY9"]), "[1]");
    await assert.rejects(adapter.execute(command, [documentId, ...args]), { code: "INVALID_FIELD_RANGE" });
    assert.deepEqual(writes, []);
  }
});

test("deleting a preference carrier retargets another field with only same-container offsets shifted", async () => {
  const data = '{\n "style": { "styleID": "fixture" }\n}';
  for (const scope of ["same", "tab", "segment"]) {
    const document = withPreferences(activeFieldDocument(), data);
    const otherTab = scope === "tab" ? { tabProperties: { tabId: "t.other" }, documentTab: { namedRanges: {} } } : document.tabs[0];
    if (scope === "tab") document.tabs.push(otherTab);
    const beforeRange = { startIndex: 5, endIndex: 9, ...(scope === "segment" ? { segmentId: "header-fixture" } : {}) };
    for (const name of encodeNamedRanges("Z_FOther1", "")) {
      otherTab.documentTab.namedRanges[name] = { namedRanges: [{ name, namedRangeId: "other-field", ranges: [{ ...beforeRange }] }] };
    }
    const writes = [];
    const { adapter } = integration({ getDocument: async () => document,
      request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
    await adapter.execute("Field.delete", [documentId, "Ab3xY9"]);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].writeControl, { requiredRevisionId: document.revisionId });
    const rows = writes[0].requests;
    const created = createdPreferences(rows);
    assert.equal(decodeNamedRanges("Z_D", created.map(row => row.name)), data);
    assert.deepEqual(created[0].range, {
      tabId: scope === "tab" ? "t.other" : "t.0",
      ...(scope === "segment" ? { segmentId: "header-fixture" } : {}),
      startIndex: scope === "same" ? 4 : 5,
      endIndex: scope === "same" ? 8 : 9,
    });
    assert.ok(rows.findIndex(row => row.deleteNamedRange?.namedRangeId === "preferences-0-0") < rows.findIndex(row => row.deleteContentRange));
    assert.ok(rows.findIndex(row => row.createNamedRange?.name.startsWith("Z_D")) > rows.findIndex(row => row.deleteContentRange));
  }
});

test("deleting the last field persists preferences on a real surviving newline and refuses an unavailable carrier before writing", async () => {
  const data = '<data data-version="3">\n<style id="fixture"/>\n</data>';
  for (const safeCarrier of [true, false]) {
    const document = withPreferences(activeFieldDocument(), data);
    if (safeCarrier) {
      const run = document.tabs[0].documentTab.body.content[0].paragraph.elements[0];
      run.textRun.content = "\u2060\n";
      run.endIndex = 3;
    }
    const writes = [];
    const { adapter } = integration({ getDocument: async () => document,
      request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
    if (!safeCarrier) {
      await assert.rejects(adapter.execute("Field.delete", [documentId, "Ab3xY9"]), { code: "DOCUMENT_DATA_PRESERVATION_UNAVAILABLE" });
      assert.equal(writes.length, 0);
      continue;
    }
    await adapter.execute("Field.delete", [documentId, "Ab3xY9"]);
    assert.equal(writes.length, 1);
    const created = createdPreferences(writes[0].requests);
    assert.equal(decodeNamedRanges("Z_D", created.map(row => row.name)), data);
    assert.deepEqual(created[0].range, { tabId: "t.0", startIndex: 1, endIndex: 2 });
    assert.equal(writes[0].requests.some(row => row.insertText), false);
    assert.equal(adapter.pendingDocumentData.size, 0, "preferences are persisted, not left in session memory");
    adapter.end();
  }
});

test("bibliography marker rereads revisions, keeps field identity on a stale-revision retry and never undoes caller text", async () => {
  const requests = [];
  let reads = 0;
  const { adapter, harness } = integration({
    getDocument: async () => anchoredDocument(`marker-${++reads}`),
    request: async (_url, _token, init) => {
      requests.push(JSON.parse(init.body));
      if (requests.length === 1) throw Object.assign(new Error("stale"), { code: "DOCS_REVISION_MISMATCH" });
      return {};
    },
  });
  await adapter.prepareTextBibliography(anchor);
  await adapter.execute("Document.insertField", [documentId, "Http", 0]);
  assert.equal(requests[0].writeControl.requiredRevisionId, "marker-2");
  assert.notEqual(requests[1].writeControl.requiredRevisionId, requests[0].writeControl.requiredRevisionId);
  const names = requests.map(body => body.requests.find(row => row.createNamedRange?.name.startsWith("Z_F")).createNamedRange.name);
  assert.equal(names[0], names[1]);
  assert.equal(harness.messages.some(message => /Anchor/.test(message.type)), false);
});

test("bibliography marker rechecks concurrent fields and navigation and preserves uncertain write outcomes", async () => {
  for (const failure of ["bibliography", "navigation", "unknown"]) {
    let reads = 0, moved = false, writes = 0;
    const { adapter, harness } = integration({
      getContext: async () => ({ documentId: moved ? "2OtherDocumentId" : documentId, chromeTabId: 7 }),
      getDocument: async () => {
        reads += 1;
        if (reads > 1 && failure === "bibliography") return activeFieldDocument("Ab3xY9", "BIBL fixture");
        if (reads > 1 && failure === "navigation") moved = true;
        return anchoredDocument();
      },
      request: async () => { writes += 1; throw Object.assign(new Error("unknown"), { code: "DOCS_API_UNAVAILABLE" }); },
    });
    await adapter.prepareTextBibliography(anchor);
    await assert.rejects(adapter.execute("Document.insertField", [documentId, "Http", 0]), {
      code: failure === "bibliography" ? "BIBLIOGRAPHY_EXISTS" : failure === "navigation" ? "DOCUMENT_MISMATCH" : "DOCS_API_UNAVAILABLE",
    });
    assert.equal(writes, failure === "unknown" ? 1 : 0);
    assert.equal(harness.messages.some(message => /Anchor/.test(message.type)), false);
  }
});

test("pending bibliography marker guards normal field writes against a concurrently created bibliography", async () => {
  const citation = { citationItems: [{ uris: ["http://zotero.org/users/123456/items/HVG8QRU8"] }] };
  const citationCode = `ITEM CSL_CITATION ${JSON.stringify(citation)}`;
  const withMarker = (code) => {
    const document = activeFieldDocument("Ab3xY9", code);
    const element = document.tabs[0].documentTab.body.content[0].paragraph.elements[0];
    element.textRun.content = `\u2060${anchor}\n`;
    element.endIndex = element.textRun.content.length + 1;
    return document;
  };
  for (const command of ["Field.setCode", "Field.setText"]) {
    for (const concurrent of [false, true]) {
      let reads = 0, writes = 0;
      const { adapter } = integration({
        getDocument: async () => {
          reads += 1;
          return withMarker(concurrent && reads >= 3 ? "BIBL fixture" : citationCode);
        },
        request: async (_url, _token, init) => {
          writes += 1;
          assert.equal(JSON.parse(init.body).writeControl.requiredRevisionId, "active-field-revision");
          return {};
        },
      });
      await adapter.prepareTextBibliography(anchor);
      const pending = adapter.execute(command, [documentId, "Ab3xY9", command === "Field.setText"
        ? "Updated fixture" : `ITEM CSL_CITATION ${JSON.stringify({ ...citation, citationID: "changed" })}`]);
      if (concurrent) await assert.rejects(pending, { code: "BIBLIOGRAPHY_EXISTS" });
      else await pending;
      assert.equal(writes, concurrent ? 0 : 1);
    }
  }
});

test("Zotero cursor insertions only accept an explicit success with a generated anchor", async () => {
  for (const response of [null, { ok: "false", anchor }, { ok: true, anchor: "user text" },
    { ok: true, anchor: [anchor] }, { ok: true, anchor, error: "failed" }, { ok: true, anchor: anchor + " " },
    { ok: true, anchor: "⟦FD-Ab3xY9Cd7kLm9Pq2Rs4Tu⟧" }, { ok: false },
    { ok: false, code: "ANCHOR_PENDING", message: "In progress." }]) {
    for (const [command, args] of [["Document.insertField", ["Http", 0]], ["Document.insertText", ["text"]]]) {
      const messages = [];
      const harness = chromeHarness({ async sendMessage(_id, message) { messages.push(message.type); return response; } });
      let reads = 0;
      const { adapter } = integration({ harness, getDocument: async () => { reads++; return anchoredDocument(); } });
      await assert.rejects(adapter.execute(command, [documentId, ...args]), { code: response?.code ?? "CURSOR_UNAVAILABLE" });
      assert.equal(reads, 0);
      assert.deepEqual(messages, ["kosaji.captureAnchor"]);
    }
  }
});

test("Zotero cursor writes inside an existing field only undo their own local marker", async () => {
  for (const [command, args] of [["Document.insertField", ["Http", 0]], ["Document.insertText", ["<i>text</i>"]]]) {
    const document = activeFieldDocument();
    const tab = document.tabs[0].documentTab;
    tab.body = anchoredDocument().tabs[0].documentTab.body;
    Object.values(tab.namedRanges)[0].namedRanges[0].ranges[0].endIndex = anchor.length + 2;
    const writes = [];
    const { adapter, harness } = integration({
      getDocument: async () => document,
      request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; },
    });
    await assert.rejects(adapter.execute(command, [documentId, ...args]), { code: "ANCHOR_TEXT_OVERLAPS_FIELD" });
    assert.deepEqual(writes, []);
    assert.deepEqual(harness.messages.map(m => m.type), ["kosaji.captureAnchor", "kosaji.rollbackAnchor"]);
  }
});

test("Zotero cursor writes wait for server synchronization and use only the matching revision", async () => {
  for (const [command, args] of [["Document.insertField", ["Http", 0]], ["Document.insertText", ["<i>text</i>"]]]) {
    const reads = [], writes = [];
    const { adapter, harness } = integration({
      getDocument: async (id, token, options) => {
        reads.push({ id, token, options });
        return reads.length === 1 ? emptyDocument("before") : anchoredDocument("synced");
      },
      request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; },
    });
    await adapter.execute(command, [documentId, ...args]);
    assert.equal(reads.length, 2);
    assert.ok(reads.every(({ id, token, options }) => id === documentId && token === "token" &&
      options.deadlineAt === adapter.session.current.deadlineAt && options.signal === adapter.session.current.controller.signal));
    assert.equal(writes.length, 1);
    assert.equal(writes[0].writeControl.requiredRevisionId, "synced");
    assert.equal(writes[0].requests[0].deleteContentRange.range.endIndex, anchor.length + 1);
    assert.deepEqual(harness.messages.map(m => m.type), ["kosaji.captureAnchor", "kosaji.anchorWriteStarted", "kosaji.commitAnchor"]);
  }
});

test("ending the Zotero session during cursor synchronization permits cleanup only", async () => {
  let reads = 0;
  const { adapter, harness } = integration({
    getDocument: async () => {
      if (++reads === 1) setImmediate(() => adapter.end());
      return emptyDocument();
    },
    request: async () => assert.fail("no mutation after cancellation"),
  });
  await assert.rejects(adapter.execute("Document.insertText", [documentId, "text"]), { code: "CANCELLED" });
  assert.equal(reads, 2, "first read and independent cleanup");
  assert.deepEqual(harness.messages.map(m => m.type), ["kosaji.captureAnchor", "kosaji.cancelAlert", "kosaji.rollbackAnchor"]);
});

test("reports incomplete rollback instead of hiding a stranded anchor", async () => {
  let getCount = 0;
  const harness = chromeHarness({
    async sendMessage(_tabId, message) {
      if (message.type === "kosaji.captureAnchor") return { ok: true, anchor };
      if (message.type === "kosaji.rollbackAnchor") return { ok: false, removed: false };
      return { ok: true };
    },
  });
  const { adapter } = integration({
    harness,
    getDocument: async () => {
      getCount += 1;
      if (getCount === 1) return anchoredDocument();
      throw Object.assign(new Error("rollback read failed"), { code: "READ_FAILED" });
    },
    request: async () => {
      throw Object.assign(new Error("insert failed"), { code: "INSERT_FAILED" });
    },
  });
  await assert.rejects(
    adapter.execute("Document.insertField", [documentId, "Http", 0]),
    { code: "ROLLBACK_INCOMPLETE" },
  );
});

test("does not locally undo an indeterminate API rollback", async () => {
  let requestCount = 0;
  const { adapter, harness } = integration({
    getDocument: async () => anchoredDocument(),
    request: async () => {
      requestCount += 1;
      throw Object.assign(new Error("request outcome unknown"), {
        code: "DOCS_API_UNAVAILABLE",
      });
    },
  });
  await assert.rejects(
    adapter.execute("Document.insertField", [documentId, "Http", 0]),
    { code: "ROLLBACK_INCOMPLETE" },
  );
  assert.equal(requestCount, 2);
  assert.equal(
    harness.messages.some((entry) => entry.type === "kosaji.rollbackAnchor"),
    false,
  );
});

test("validates and clears transaction-scoped document preferences", async () => {
  const { adapter } = integration();
  await assert.rejects(
    adapter.execute("Document.setDocumentData", [documentId, "null"]),
    { code: "INVALID_DOCUMENT_DATA" },
  );
  await adapter.execute("Document.setDocumentData", [documentId, JSON.stringify({ style: {} })]);
  assert.equal(adapter.pendingDocumentData.size, 1);
  adapter.end();
  assert.equal(adapter.pendingDocumentData.size, 0);
  adapter.begin({ documentId, chromeTabId: 7 }, Date.now() + 150_000);
  assert.equal(await adapter.execute("Document.getDocumentData", [documentId]), "");
});

test("writes document preferences immediately when an active field exists", async () => {
  const requests = [];
  const { adapter } = integration({
    getDocument: async () => activeFieldDocument(),
    request: async (_url, _token, init) => {
      requests.push(JSON.parse(init.body));
      return {};
    },
  });
  const xml = '<data data-version="3"><style id="fixture"/></data>';
  await adapter.execute("Document.setDocumentData", [documentId, xml]);
  assert.equal(requests.length, 1);
  const names = requests[0].requests.flatMap((entry) => entry.createNamedRange?.name ?? []);
  assert.equal(names.join("").replace(/^Z_D000/, ""), xml);
  assert.equal(adapter.pendingDocumentData.size, 0);
});

test("updates persisted preferences without fields instead of losing changes at session completion", async () => {
  const document = withPreferences(anchoredDocument(), '{ "style": {} }');
  const writes = [];
  const { adapter } = integration({ getDocument: async () => document,
    request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
  const data = '{\n "style": { "styleID": "updated" }\n}';
  await adapter.execute("Document.setDocumentData", [documentId, data]);
  await adapter.execute("Document.complete", [documentId]);
  assert.equal(writes.length, 1);
  assert.equal(decodeNamedRanges("Z_D", createdPreferences(writes[0].requests).map(row => row.name)), data);
  assert.deepEqual(writes[0].writeControl, { requiredRevisionId: document.revisionId });
  assert.equal(adapter.pendingDocumentData.size, 0);
});

test("passes opaque citation codes to Zotero without requiring a Kosaji item identity", async () => {
  const document = activeFieldDocument("Local1");
  const code = `ITEM CSL_CITATION ${JSON.stringify({ citationItems: [
    { uris: ["http://zotero.org/users/local/7/items/HVG8QRU8"] },
  ] })}`;
  document.tabs[0].documentTab.namedRanges = Object.fromEntries(
    encodeNamedRanges("Z_FLocal1", code).map((name, index) => [name, { namedRanges: [{
      name, namedRangeId: `local-${index}`, ranges: [{ startIndex: 1, endIndex: 2 }],
    }] }]),
  );
  const { adapter } = integration({ getDocument: async () => document });
  assert.deepEqual(await adapter.execute("Document.getFields", [documentId]), [{
    id: "Local1", code, noteIndex: 0, text: "\u2060",
  }]);
});

test("returns ordered Zotero field objects with exact text and a matching cursor field", async () => {
  const citation = { id: "Cite01", code: 'ITEM CSL_CITATION {"citationItems":[]}', text: "(Fixture, 2020)", start: 1 };
  const bibliography = { id: "Bibl01", code: "BIBL {}", text: "Fixture references.", start: citation.start + citation.text.length + 1 };
  const namedRanges = {};
  for (const field of [bibliography, citation]) {
    for (const name of encodeNamedRanges(`Z_F${field.id}`, field.code)) {
      namedRanges[name] = { namedRanges: [{ name, namedRangeId: field.id, ranges: [{
        startIndex: field.start, endIndex: field.start + field.text.length,
      }] }] };
    }
  }
  const document = {
    revisionId: "ordered-fields",
    tabs: [{ tabProperties: { tabId: "t.0" }, documentTab: {
      namedRanges,
      body: { content: [{ paragraph: { elements: [citation, bibliography].map((field) => ({
        startIndex: field.start, endIndex: field.start + field.text.length + 1,
        textRun: { content: `${field.text}\n` },
      })) } }] },
    } }],
  };
  const { adapter } = integration({ getDocument: async () => document });
  const expected = [citation, bibliography].map(({ id, code, text }) => ({ id, code, noteIndex: 0, text }));
  assert.deepEqual(await adapter.execute("Document.getFields", [documentId, "Http"]), expected);
  assert.equal(await adapter.execute("Document.cursorInField", [documentId, "Http"]), null);
  adapter.end();
  adapter.begin({ documentId, chromeTabId: 7 }, Date.now() + 150_000, "Cite01");
  assert.deepEqual(await adapter.execute("Document.cursorInField", [documentId, "Http"]), expected[0]);
  adapter.end();
  adapter.begin({ documentId, chromeTabId: 7 }, Date.now() + 150_000, "Absent");
  await assert.rejects(adapter.execute("Document.cursorInField", [documentId, "Http"]), { code: "FIELD_NOT_FOUND" });
});

test("never retargets an integration to another document or another Chrome tab", async () => {
  for (const changed of [
    { documentId: "1OtherDocumentXX", chromeTabId: 8 },
    { documentId: "1OtherDocumentXX", chromeTabId: 7 },
    { documentId, chromeTabId: 8 },
  ]) {
    let current = { documentId, chromeTabId: 7 };
    const requests = [];
    const { adapter } = integration({
      getContext: async () => current,
      getDocument: async () => activeFieldDocument(),
      request: async (...args) => requests.push(args),
    });
    await adapter.execute("Application.getActiveDocument", []);
    current = changed;
    await assert.rejects(adapter.execute("Document.setDocumentData", [documentId, JSON.stringify({ style: {} })]), { code: "DOCUMENT_MISMATCH" });
    assert.equal(requests.length, 0);
    current = { documentId, chromeTabId: 7 };
    await assert.rejects(adapter.execute("Document.getFields", [documentId]), { code: "INTEGRATION_NOT_STARTED" });
  }
});

test("rechecks the document after awaited reads and before issuing a write", async () => {
  let current = { documentId, chromeTabId: 7 };
  let writes = 0;
  const { adapter } = integration({
    getContext: async () => current,
    getDocument: async () => {
      current = { documentId: "1OtherDocumentXX", chromeTabId: 7 };
      return activeFieldDocument();
    },
    request: async () => { writes += 1; },
  });
  await assert.rejects(adapter.execute("Document.setDocumentData", [documentId, JSON.stringify({ style: {} })]), { code: "DOCUMENT_MISMATCH" });
  assert.equal(writes, 0);
});

test("navigation during a Docs read blocks stale fields, editor selection and queued preferences", async () => {
  for (const [command, args] of [
    ["Document.getFields", []],
    ["Field.getText", ["Ab3xY9"]],
    ["Field.select", ["Ab3xY9"]],
    ["Document.setDocumentData", [JSON.stringify({ style: {} })]],
  ]) {
    let current = { documentId, chromeTabId: 7 };
    const { adapter, harness } = integration({
      getContext: async () => current,
      getDocument: async () => {
        current = { documentId: "1OtherDocumentXX", chromeTabId: 7 };
        return command === "Document.setDocumentData" ? emptyDocument() : activeFieldDocument();
      },
    });
    await assert.rejects(adapter.execute(command, [documentId, ...args]), { code: "DOCUMENT_MISMATCH" });
    assert.deepEqual(harness.messages, []);
    assert.equal(adapter.pendingDocumentData.size, 0);
    assert.equal(adapter.documentSnapshots.size, 0);
  }
});

test("ending a session cancels a pending snapshot even when the same document is reopened", async () => {
  const started = Promise.withResolvers();
  const stale = Promise.withResolvers();
  let reads = 0;
  const { adapter } = integration({ getDocument: async () => {
    if (++reads > 1) return emptyDocument();
    started.resolve();
    return stale.promise;
  } });
  const old = adapter.execute("Document.getFields", [documentId]);
  await started.promise;
  adapter.end();
  adapter.begin({ documentId, chromeTabId: 7 }, Date.now() + 150_000);
  stale.resolve(activeFieldDocument());
  await assert.rejects(old, { code: "CANCELLED" });
  assert.deepEqual(await adapter.execute("Document.getFields", [documentId]), []);
  assert.equal(reads, 2);
});

test("reuses one document snapshot across consecutive read commands", async () => {
  let documentReads = 0;
  const { adapter } = integration({
    getDocument: async () => {
      documentReads += 1;
      return activeFieldDocument();
    },
  });

  await adapter.execute("Document.getFields", [documentId]);
  assert.equal(await adapter.execute("Field.getText", [documentId, "Ab3xY9"]), "\u2060");
  assert.equal(await adapter.execute("Field.getText", [documentId, "Ab3xY9"]), "\u2060");
  assert.equal(documentReads, 1);
});

test("all field mutations refuse an unavailable revision while reads remain available", async () => {
  const commands = [
    ["Field.setText", ["Ab3xY9", "<i>Text</i>", true]],
    ["Field.setCode", ["Ab3xY9", "ITEM CSL_CITATION {}"]],
    ["Field.removeCode", ["Ab3xY9"]],
    ["Field.delete", ["Ab3xY9"]],
    ["Document.setDocumentData", [JSON.stringify({ style: {} })]],
    ["Document.setBibliographyStyle", [-720, 720, 240, 0, [], 0]],
  ];
  for (const revisionId of [undefined, "", 42]) {
    for (const [command, args] of commands) {
      let writes = 0;
      const document = activeFieldDocument("Ab3xY9", 'BIBL {"uncited":[]}');
      document.revisionId = revisionId;
      const { adapter } = integration({ getDocument: async () => document,
        request: async () => { writes++; return {}; } });
      assert.equal((await adapter.execute("Document.getFields", [documentId])).length, 1);
      await assert.rejects(() => adapter.execute(command, [documentId, ...args]), { code: "DOCS_REVISION_UNAVAILABLE" });
      assert.equal(writes, 0, command);
      adapter.end();
    }
  }
});

test("cursor insertion refuses a missing revision before marking a remote write", async () => {
  for (const [command, args] of [["Document.insertField", ["Http", 0]], ["Document.insertText", ["<i>Text</i>"]]]) {
    const document = anchoredDocument();
    delete document.revisionId;
    let writes = 0;
    const { adapter, harness } = integration({ getDocument: async () => document,
      request: async () => { writes++; return {}; } });
    await assert.rejects(() => adapter.execute(command, [documentId, ...args]), { code: "DOCS_REVISION_UNAVAILABLE" });
    assert.equal(writes, 0);
    assert.equal(harness.messages.some(message => message.type === "kosaji.anchorWriteStarted"), false);
    assert.equal(harness.messages.some(message => message.type === "kosaji.rollbackAnchor"), true);
    adapter.end();
  }
});

test("cursor and field writes carry the original document typography into link isolation", async () => {
  const textStyle = { link: { url: "https://example.org/existing" },
    fontSize: { magnitude: 16, unit: "PT" }, weightedFontFamily: { fontFamily: "Georgia", weight: 400 } };
  for (const [command, args, document] of [
    ["Document.insertField", ["Http", 0], anchoredDocument()],
    ["Document.insertText", ["<i>Text</i>"], anchoredDocument()],
    ["Field.setText", ["Ab3xY9", "<i>Text</i>", true], activeFieldDocument()],
  ]) {
    document.tabs[0].documentTab.body.content[0].paragraph.elements[0].textRun.textStyle = textStyle;
    const writes = [];
    const { adapter } = integration({ getDocument: async () => document,
      request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
    await adapter.execute(command, [documentId, ...args]);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].writeControl, { requiredRevisionId: document.revisionId });
    const clear = writes[0].requests.find(request => request.updateTextStyle?.fields.split(",").includes("link")
      && !request.updateTextStyle.textStyle.link).updateTextStyle;
    assert.deepEqual(clear.textStyle.fontSize, textStyle.fontSize);
    assert.deepEqual(clear.textStyle.weightedFontFamily, textStyle.weightedFontFamily);
    adapter.end();
  }
});

test("identical field code preserves persisted ranges and the cached snapshot", async () => {
  let reads = 0;
  const writes = [];
  const code = 'ITEM CSL_CITATION {"citationItems":[]}';
  const document = activeFieldDocument("Ab3xY9", code);
  const initialDocument = structuredClone(document);
  const { adapter } = integration({
    getDocument: async () => { reads += 1; return document; },
    request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; },
  });
  await adapter.execute("Field.setText", [documentId, "Ab3xY9", "Text", false]);
  assert.equal(writes.length, 1);
  assert.equal(await adapter.execute("Field.setCode", [documentId, "Ab3xY9", code]), null);
  assert.equal(writes.length, 1, "no duplicate named-range write for identical code");
  assert.deepEqual(document, initialDocument, "the read snapshot is not modified locally");
  await adapter.execute("Document.getFields", [documentId]);
  assert.equal(reads, 2, "the post-text-write snapshot remains cached");

  const changed = 'ITEM CSL_CITATION {"citationItems":[],"citationID":"new"}';
  await adapter.execute("Field.setCode", [documentId, "Ab3xY9", changed]);
  assert.equal(writes.length, 2, "different code still issues its real guarded mutation");
  assert.deepEqual(writes[1].writeControl, { requiredRevisionId: document.revisionId });
  assert.ok(writes[1].requests.some(request => request.deleteNamedRange));
  assert.deepEqual(writes[1].requests.filter(request => request.createNamedRange).map(request => request.createNamedRange.name), encodeNamedRanges("Z_FAb3xY9", changed));
  await adapter.execute("Document.getFields", [documentId]);
  assert.equal(reads, 3, "a real code change invalidates the cached revision");
});

test("surplus Zotero control arguments cannot activate a prompt or end a pinned session", async () => {
  const { adapter, harness } = integration();
  for (const [command, args] of [["Document.displayAlert", ["Confirm?", 2, 3]], ["Document.complete", []], ["Document.activate", []]]) {
    await assert.rejects(adapter.execute(command, [documentId, ...args, "extra"]), { code: "INVALID_ZOTERO_COMMAND" });
    assert.deepEqual(harness.focusCalls, []);
    assert.equal((await adapter.activeDocument()).documentID, documentId);
  }
});

test("displays Zotero alerts and returns the exact selected button index", async () => {
  const { adapter, harness } = integration();
  await adapter.execute("Document.activate", [documentId]);
  assert.deepEqual(harness.focusCalls, []);
  assert.equal(
    await adapter.execute("Document.displayAlert", [documentId, "Continue?", 2, 3]),
    2,
  );
  assert.deepEqual(harness.focusCalls, [
    { type: "tab", tabId: 7, options: { active: true } },
    { type: "window", windowId: 4, options: { focused: true } },
  ]);
  assert.deepEqual(
    harness.messages.find((entry) => entry.type === "kosaji.displayAlert"),
    {
      type: "kosaji.displayAlert",
      documentId,
      deadlineAt: adapter.session.current.deadlineAt,
      dialogText: "Continue?",
      icon: 2,
      buttons: 3,
    },
  );
  await assert.rejects(
    adapter.execute("Document.displayAlert", [documentId, "Bad buttons", 0, 4]),
    { code: "INVALID_ZOTERO_COMMAND" },
  );
  await assert.rejects(
    adapter.execute("Document.displayAlert", [documentId, "Missing buttons", 0]),
    { code: "INVALID_ZOTERO_COMMAND" },
  );
});

test("a mismatched or inactive tab cannot direct a Zotero confirmation to another window", async () => {
  for (const tab of [null, { id: 8, active: true, windowId: 4 }, { id: 7, active: false, windowId: 4 },
    { id: 7, active: true, windowId: -1 }]) {
    const { adapter, harness } = integration({ harness: chromeHarness({ async update() { return tab; } }) });
    await assert.rejects(adapter.execute("Document.displayAlert", [documentId, "Continue?", 0, 1]),
      { code: "ALERT_UNAVAILABLE" });
    assert.deepEqual(harness.focusCalls, []);
    assert.deepEqual(harness.messages, []);
  }
});

test("Zotero confirmations and field selections require explicit success in the still-pinned document", async () => {
  for (const [command, args, code] of [["Field.select", ["Ab3xY9"], "FIELD_SELECTION_UNAVAILABLE"],
    ["Document.displayAlert", ["Confirm?", 0, 2], "ALERT_UNAVAILABLE"]]) {
    for (const reply of [{ ok: "false" }, { ok: true, error: "failed" }, { ok: true, code: "FAILED" }, { ok: true }]) {
      let changed = false;
      const moved = !reply.error && !reply.code && reply.ok === true;
      const harness = chromeHarness({ async sendMessage() {
        changed = moved;
        return { ...reply, choice: 1, selected: true };
      } });
      const { adapter } = integration({
        harness, getDocument: async () => activeFieldDocument(),
        getContext: async () => ({ documentId: changed ? "1OtherDocumentXX" : documentId, chromeTabId: 7 }),
      });
      await assert.rejects(adapter.execute(command, [documentId, ...args]), { code: moved ? "DOCUMENT_MISMATCH" : code });
      assert.equal(adapter.targetFieldId, undefined);
      if (moved) assert.equal(adapter.session.current, undefined);
    }
  }
});

test("does not wait for an invisible alert when the pinned tab cannot be focused", async () => {
  const { adapter, harness } = integration({ harness: chromeHarness({
    async update() { throw new Error("tab gone"); },
  }) });
  await assert.rejects(adapter.execute("Document.displayAlert", [documentId, "Continue?", 0, 1]),
    { code: "ALERT_UNAVAILABLE" });
  assert.equal(harness.messages.some((entry) => entry.type === "kosaji.displayAlert"), false);
});

test("shows a Zotero alert in the activated tab and draws attention when Chrome declines window focus", async () => {
  const harness = chromeHarness();
  const windowCalls = [];
  harness.chromeApi.windows.update = async (windowId, options) => {
    windowCalls.push({ windowId, options });
    return { id: windowId, focused: false };
  };
  const { adapter } = integration({ harness });
  assert.equal(await adapter.execute("Document.displayAlert", [documentId, "Continue?", 0, 3]), 2);
  assert.deepEqual(windowCalls, [
    { windowId: 4, options: { focused: true } },
    { windowId: 4, options: { drawAttention: true } },
  ]);
  assert.ok(harness.messages.some((entry) => entry.type === "kosaji.displayAlert"));
});

test("still shows a Zotero alert if Chrome cannot draw attention to the window", async () => {
  const harness = chromeHarness();
  harness.chromeApi.windows.update = async (windowId, options) => {
    if (options.drawAttention) throw new Error("window gone");
    return { id: windowId, focused: false };
  };
  const { adapter } = integration({ harness });
  assert.equal(await adapter.execute("Document.displayAlert", [documentId, "Continue?", 0, 3]), 2);
  assert.equal(harness.messages.some((entry) => entry.type === "kosaji.displayAlert"), true);
});

test("still shows a Zotero alert when the operating system denies Chrome window focus", async () => {
  const harness = chromeHarness();
  harness.chromeApi.windows.update = async () => { throw new Error("window focus denied"); };
  const { adapter } = integration({ harness });
  assert.equal(await adapter.execute("Document.displayAlert", [documentId, "Continue?", 0, 3]), 2);
  assert.ok(harness.messages.some((entry) => entry.type === "kosaji.displayAlert"));
});

test("cancelling a session releases an unresponsive alert and permits a new document operation", async () => {
  const messages = [];
  const { adapter } = integration({ harness: chromeHarness({
    sendMessage(_id, message) {
      messages.push(message);
      if (message.type === "kosaji.displayAlert") return new Promise(() => {});
      return Promise.resolve({ ok: true, canInsert: true });
    },
  }) });
  const pending = adapter.execute("Document.displayAlert", [documentId, "Synthetic confirmation", 0, 1]);
  await new Promise((resolve) => setImmediate(resolve));
  adapter.end();
  await assert.rejects(pending, { code: "CANCELLED" });
  assert.ok(messages.some((message) => message.type === "kosaji.cancelAlert" && message.documentId === documentId));
  adapter.begin({ documentId, chromeTabId: 7 }, Date.now() + 150_000);
  assert.equal(await adapter.execute("Document.canInsertField", [documentId]), true);
  assert.ok(messages.every((message) => message.documentId === documentId));
});

test("inserts bounded rich text with formatting and placeholder links", async () => {
  const requests = [];
  const { adapter } = integration({
    getDocument: async () => anchoredDocument(),
    request: async (_url, _token, init) => {
      requests.push(JSON.parse(init.body));
      return {};
    },
  });
  await adapter.execute(
    "Document.insertText",
    [
      documentId,
      '<b>Bold</b><i>Italic</i><u>Under</u><sup>Up</sup><sub>Down</sub>'
      + ' <a href="https://www.zotero.org/?placeholder_1">[1]</a>',
    ],
  );
  const updates = requests[0].requests.filter((entry) => entry.updateTextStyle);
  assert.ok(updates.some((entry) => entry.updateTextStyle.textStyle.bold === true));
  assert.ok(updates.some((entry) => entry.updateTextStyle.textStyle.italic === true));
  assert.ok(updates.some((entry) => entry.updateTextStyle.textStyle.underline === true));
  assert.ok(updates.some((entry) => (
    entry.updateTextStyle.textStyle.baselineOffset === "SUPERSCRIPT"
  )));
  assert.ok(updates.some((entry) => (
    entry.updateTextStyle.textStyle.baselineOffset === "SUBSCRIPT"
  )));
  assert.ok(updates.some((entry) => (
    entry.updateTextStyle.textStyle.link?.url === "https://www.zotero.org/?placeholder_1"
  )));
});

test("rich-text insertion preserves preferences carried by the replaced cursor anchor", async () => {
  const data = '{\n "style": { "styleID": "fixture" }\n}';
  const document = withPreferences(anchoredDocument(), data, { startIndex: 1, endIndex: anchor.length + 1 });
  const writes = [];
  const { adapter } = integration({ getDocument: async () => document,
    request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; } });
  await adapter.execute("Document.insertText", [documentId, "<i>\ud83d\ude00</i>"]);
  const rows = writes[0].requests;
  const preferences = createdPreferences(rows);
  assert.equal(decodeNamedRanges("Z_D", preferences.map(row => row.name)), data);
  assert.deepEqual(preferences[0].range, { tabId: "t.0", startIndex: 1, endIndex: 3 });
  assert.ok(rows.findIndex(row => row.deleteNamedRange?.namedRangeId === "preferences-0-0") < rows.findIndex(row => row.deleteContentRange));
  assert.ok(rows.findIndex(row => row.createNamedRange?.name.startsWith("Z_D")) > rows.findIndex(row => row.insertText));
  assert.deepEqual(writes[0].writeControl, { requiredRevisionId: document.revisionId });
});

test("converts Zotero placeholder links and returns their unchanged visible text", async () => {
  const requests = [];
  const placeholderDocument = {
    revisionId: "placeholder-revision",
    tabs: [{
      tabProperties: { tabId: "t.0" },
      documentTab: {
        body: {
          content: [{
            paragraph: {
              elements: [{
                startIndex: 1,
                endIndex: 4,
                textRun: {
                  content: "[1]",
                  textStyle: { link: { url: "https://www.zotero.org/?placeholder_1" } },
                },
              }],
            },
          }],
        },
      },
    }],
  };
  const { adapter } = integration({
    getDocument: async () => placeholderDocument,
    request: async (_url, _token, init) => {
      requests.push(JSON.parse(init.body));
      return {};
    },
  });
  const documentData = JSON.stringify({ style: { styleID: "test-style" } });
  await adapter.execute("Document.setDocumentData", [documentId, documentData]);
  const result = await adapter.execute(
    "Document.convertPlaceholdersToFields",
    [documentId, ["placeholder_1"], 0, "Http"],
  );
  assert.equal(result.length, 1);
  assert.deepEqual(result[0], { id: result[0].id, code: "", noteIndex: 0, text: "[1]" });
  assert.ok(requests[0].requests.some((entry) => (
    entry.updateTextStyle?.textStyle?.link?.url
      === `https://www.zotero.org/google-docs/?${result[0].id}`
  )));
  assert.ok(requests[0].requests.some((entry) => (
    entry.createNamedRange?.name.startsWith(`Z_F${result[0].id}`)
  )));
  assert.ok(requests[0].requests.some((entry) => (
    entry.createNamedRange?.name.startsWith("Z_D")
  )));
  assert.equal(adapter.pendingDocumentData.size, 0);
});

test("placeholder conversion replaces existing preferences once when pending native data changed", async () => {
  const original = '{ "style": { "styleID": "original" } }';
  const updated = '{\n "style": { "styleID": "updated" }\n}';
  let document = emptyDocument();
  const placeholder = withPreferences(anchoredDocument("placeholder-ready"), original);
  const run = placeholder.tabs[0].documentTab.body.content[0].paragraph.elements[0];
  run.endIndex = 4;
  run.textRun = { content: "[1]", textStyle: { link: { url: "https://www.zotero.org/?placeholder_1" } } };
  const writes = [];
  const { adapter } = integration({ getDocument: async () => document,
    request: async (_url, _token, init) => {
      writes.push(JSON.parse(init.body));
      if (writes.length === 1) document = placeholder;
      return {};
    } });
  await adapter.execute("Document.setDocumentData", [documentId, updated]);
  document = withPreferences(anchoredDocument(), original, { startIndex: anchor.length + 1, endIndex: anchor.length + 2 });
  await adapter.execute("Document.insertText", [documentId, '<a href="https://www.zotero.org/?placeholder_1">[1]</a>']);
  await adapter.execute("Document.convertPlaceholdersToFields", [documentId, ["placeholder_1"], 0, "Http"]);
  assert.equal(writes.length, 2);
  const rows = writes[1].requests;
  const created = createdPreferences(rows);
  assert.equal(created.length, encodeNamedRanges("Z_D", updated).length);
  assert.equal(decodeNamedRanges("Z_D", created.map(row => row.name)), updated);
  assert.deepEqual(created[0].range, { tabId: "t.0", startIndex: 1, endIndex: 4 });
  assert.equal(rows.filter(row => row.deleteNamedRange?.namedRangeId === "preferences-0-0").length, 1);
  assert.equal(rows.some(row => row.deleteContentRange), false, "conversion keeps placeholder text");
  assert.deepEqual(writes[1].writeControl, { requiredRevisionId: "placeholder-ready" });
  assert.equal(adapter.pendingDocumentData.size, 0);
});

test("rejects malformed bibliography style tab stops", async () => {
  const { adapter } = integration();
  await assert.rejects(
    () => adapter.setBibliographyStyle([-720, 720, 240, 0, [720], 0]),
    { code: "INVALID_BIBLIOGRAPHY_STYLE" },
  );
  assert.equal(await adapter.setBibliographyStyle([-720, 720, 240, 0, [], 0]), null);
  assert.deepEqual(adapter.bibliographyStyle.tabStops, []);
  await assert.rejects(
    () => adapter.setBibliographyStyle([-720, 720, 240, 0, [720], 1]),
    { code: "UNSUPPORTED_BIBLIOGRAPHY_STYLE" },
  );
  assert.deepEqual(adapter.bibliographyStyle.tabStops, []);
  await assert.rejects(
    () => adapter.setBibliographyStyle([-720, 720, 240, 0, [720, 360], 2]),
    { code: "INVALID_BIBLIOGRAPHY_STYLE" },
  );
});

test("writes bibliography text and supported paragraph formatting atomically", async () => {
  const writes = [];
  const { adapter } = integration({
    getDocument: async () => activeFieldDocument("Ab3xY9", 'BIBL {"uncited":[],"omitted":[],"custom":[]}'),
    request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; },
  });
  await adapter.execute("Document.setBibliographyStyle", [documentId, -720, 720, 240, 0, [], 0]);
  await adapter.execute("Field.setText", [documentId, "Ab3xY9", "<div>\n  <p>First entry</p>\n  <p>Second entry</p>\n</div>\n", true]);
  assert.equal(writes.length, 2);
  assert.ok(writes[0].requests.every(r => r.updateParagraphStyle));
  const batch = writes[1];
  assert.deepEqual(batch.writeControl, { requiredRevisionId: "active-field-revision" });
  assert.equal(batch.requests.find(request => request.insertText).insertText.text, "First entry\nSecond entry");
  assert.ok(batch.requests.some(request => request.createNamedRange));
  const paragraph = batch.requests.at(-1).updateParagraphStyle;
  assert.deepEqual(paragraph.range, { tabId: "t.0", startIndex: 1, endIndex: 25 });
  assert.equal(paragraph.paragraphStyle.indentFirstLine.magnitude, 0);
  assert.equal(paragraph.paragraphStyle.indentStart.magnitude, 36);
  assert.equal(paragraph.paragraphStyle.lineSpacing, 100);
  assert.equal(Object.hasOwn(paragraph.paragraphStyle, "tabStops"), false);
  assert.doesNotMatch(paragraph.fields, /tabStops/);
});

test("a rejected style change cannot silently reformat the next bibliography update", async () => {
  const writes = [];
  const { adapter } = integration({
    getDocument: async () => activeFieldDocument("Ab3xY9", "BIBL {}"),
    request: async (_url, _token, init) => {
      writes.push(JSON.parse(init.body));
      if (writes.length === 2) throw new Error("revision changed");
    },
  });
  await adapter.execute("Document.setBibliographyStyle", [documentId, -720, 720, 240, 0, [], 0]);
  await assert.rejects(adapter.execute("Document.setBibliographyStyle", [documentId, 0, 0, 480, 240, [], 0]), /revision changed/);
  await adapter.execute("Field.setText", [documentId, "Ab3xY9", "Entry", true]);
  const style = writes[2].requests.at(-1).updateParagraphStyle.paragraphStyle;
  assert.deepEqual(style, writes[0].requests[0].updateParagraphStyle.paragraphStyle);
  assert.notDeepEqual(style, writes[1].requests[0].updateParagraphStyle.paragraphStyle);
});

test("a late bibliography acknowledgement cannot prime a reopened session", async () => {
  const { adapter } = integration({
    getDocument: async () => activeFieldDocument("Ab3xY9", "BIBL {}"),
    request: async () => {
      adapter.end();
      adapter.begin({ documentId, chromeTabId: 7 }, Date.now() + 150_000);
    },
  });
  await adapter.execute("Document.setBibliographyStyle", [documentId, -720, 720, 240, 0, [], 0]);
  assert.equal(adapter.bibliographyStyle, undefined);
});

test("bibliography styling is applied even after text or in a style-only workflow", async () => {
  const writes = [];
  const { adapter } = integration({
    getDocument: async () => activeFieldDocument("Ab3xY9", "BIBL {}"),
    request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; },
  });
  await adapter.execute("Field.setText", [documentId, "Ab3xY9", "Entry", true]);
  await adapter.execute("Document.setBibliographyStyle", [documentId, -720, 720, 240, 240, [], 0]);
  await adapter.execute("Document.complete", [documentId]);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].requests[0].updateParagraphStyle.paragraphStyle.spaceBelow.magnitude, 12);
});

test("validates field conversion array counts and note styles", () => {
  const { adapter } = integration();
  assert.equal(
    adapter.convert([["Ab3xY9"], ["Http"], [0], 1]),
    null,
  );
  assert.throws(
    () => adapter.convert([["Ab3xY9"], ["Http"], [0], 0]),
    { code: "INVALID_ZOTERO_COMMAND" },
  );
  assert.throws(
    () => adapter.convert([["Ab3xY9"], ["Http"], [1], 1]),
    { code: "UNSUPPORTED_NOTE_STYLE" },
  );
});

test("requires a real DOM selection for Field.select", async () => {
  const { adapter, harness } = integration({
    getDocument: async () => activeFieldDocument(),
  });
  await adapter.execute("Field.select", [documentId, "Ab3xY9"]);
  const message = harness.messages.find((entry) => entry.type === "kosaji.selectField");
  assert.equal(message.fieldId, "Ab3xY9");
  assert.equal(message.linkUrl, "https://www.zotero.org/google-docs/?Ab3xY9");
  assert.equal("text" in message, false);

  const unavailableHarness = chromeHarness({
    async sendMessage(_tabId, request) {
      if (request.type === "kosaji.selectField") {
        return { ok: false, code: "FIELD_SELECTION_UNAVAILABLE" };
      }
      return { ok: true };
    },
  });
  const unavailable = integration({
    harness: unavailableHarness,
    getDocument: async () => activeFieldDocument(),
  }).adapter;
  await assert.rejects(
    unavailable.execute("Field.select", [documentId, "Ab3xY9"]),
    { code: "FIELD_SELECTION_UNAVAILABLE" },
  );
});

test("a ready cursor from a tab that navigated during the probe cannot authorize insertion", async () => {
  let current = { documentId, chromeTabId: 7 };
  const harness = chromeHarness({ async sendMessage() {
    current = { documentId: "1OtherDocumentXX", chromeTabId: 7 };
    return { ok: true, canInsert: true };
  } });
  const { adapter } = integration({ harness, getContext: async () => current });
  await assert.rejects(adapter.execute("Document.canInsertField", [documentId]), { code: "DOCUMENT_MISMATCH" });
  assert.equal(adapter.session.current, undefined);
});

test("returns false when the editor cannot accept an active field", async () => {
  const harness = chromeHarness({
    async sendMessage() {
      throw new Error("content script unavailable");
    },
  });
  const { adapter } = integration({ harness });
  assert.equal(await adapter.execute("Document.canInsertField", [documentId]), false);
});

test("ending a session releases hung context and cursor capture callbacks", async () => {
  for (const stage of ["context", "capture"]) {
    let entered;
    const ready = new Promise((resolve) => { entered = resolve; });
    const hang = () => { entered(); return new Promise(() => {}); };
    const harness = chromeHarness({
      async sendMessage(_id, message) {
        if (message.type === "kosaji.captureAnchor") return hang();
        return { ok: true };
      },
    });
    const { adapter } = integration({
      harness,
      ...(stage === "context" ? { getContext: hang } : {}),
      request: async () => assert.fail("cancelled browser callbacks must not lead to a write"),
    });
    const pending = adapter.execute("Document.insertField", [documentId, "Http", 0]);
    await ready;
    adapter.end();
    await assert.rejects(pending, { code: "CANCELLED" });
    adapter.begin({ documentId, chromeTabId: 7 }, Date.now() + 150_000);
    adapter.end();
  }
});

test("Zotero activation retains the pinned background tab without foregrounding it", async () => {
  let updates = 0;
  const harness = chromeHarness({ async update() { updates += 1; } });
  const { adapter } = integration({ harness });
  assert.equal(await adapter.execute("Document.activate", [documentId]), null);
  assert.equal(updates, 0);
});

test("conversion supports 100 citations and rejects more than the document limit", () => {
  const { adapter } = integration();
  const fields = Array.from({ length: 100 }, (_, index) => String(index).padStart(6, "0"));
  assert.equal(adapter.convert([fields, fields.map(() => "Http"), fields.map(() => 0), 100]), null);
  assert.throws(() => adapter.convert([Array(1001).fill("Ab3xY9"), Array(1001).fill("Http"), Array(1001).fill(0), 1001]), { code: "INVALID_ZOTERO_COMMAND" });
});

test("requires Zotero's leading document identity before any document access", async () => {
  let reads = 0;
  let writes = 0;
  const { adapter, harness } = integration({
    getDocument: async () => {
      reads += 1;
      return activeFieldDocument();
    },
    request: async () => {
      writes += 1;
      return {};
    },
  });
  await assert.rejects(
    adapter.execute("Document.setDocumentData", ["1Otherdocument00", JSON.stringify({ style: {} })]),
    { code: "DOCUMENT_MISMATCH", message: /string of length 16/ },
  );
  await assert.rejects(
    adapter.execute("Field.setText", ["Ab3xY9", "<b>Text</b>", true]),
    { code: "DOCUMENT_MISMATCH" },
  );
  await assert.rejects(
    adapter.execute("Document.displayAlert", ["Continue?", 0, 1]),
    { code: "DOCUMENT_MISMATCH" },
  );
  assert.equal(reads, 0);
  assert.equal(writes, 0);
  assert.equal(harness.messages.length, 0);
  assert.equal(harness.focusCalls.length, 0);
});

test("field writes never substitute the first tab for a damaged child and can retry a corrected snapshot", async () => {
  for (const [command, args] of [
    ["Field.setText", ["Ab3xY9", "<b>New</b>", true]], ["Field.delete", ["Ab3xY9"]],
    ["Field.removeCode", ["Ab3xY9"]], ["Field.setCode", ["Ab3xY9", "BIBL {}"]],
  ]) {
    const child = activeFieldDocument().tabs[0];
    const document = { revisionId: "test", tabs: [{ tabProperties: { tabId: "first" }, childTabs: [child] }] };
    const writes = [];
    const { adapter } = integration({
      getDocument: async () => structuredClone(document),
      request: async (_url, _token, init) => { writes.push(JSON.parse(init.body)); return {}; },
    });
    for (const tabId of [undefined, "first"]) {
      child.tabProperties = { tabId };
      await assert.rejects(adapter.execute(command, [documentId, ...args]), { code: "INVALID_DOCUMENT_TAB_ID" });
    }
    assert.equal(writes.length, 0);
    child.tabProperties.tabId = "second";
    await adapter.execute(command, [documentId, ...args]);
    assert.equal(writes.length, 1);
    for (const entry of writes[0].requests) {
      const { range, location } = Object.values(entry)[0];
      if (range || location) assert.equal((range ?? location).tabId, "second");
    }
  }
});

test("routes the field identity that follows the document identity", async () => {
  const requests = [];
  const { adapter } = integration({
    getDocument: async () => activeFieldDocument(),
    request: async (_url, _token, init) => {
      requests.push(JSON.parse(init.body));
      return {};
    },
  });
  await adapter.execute("Field.setText", [documentId, "Ab3xY9", "Replaced", false]);
  assert.equal(requests.length, 1);
  await assert.rejects(
    adapter.execute("Field.setText", [documentId, documentId, "Replaced", false]),
    { code: "INVALID_FIELD_ID", message: /string of length 17/ },
  );
});

test("decoded fields are reused only until a write, including a failed write", async () => {
  let enumerations = 0;
  let reads = 0;
  const { adapter } = integration({
    getDocument: async () => {
      const document = activeFieldDocument(++reads === 1 ? "Ab3xY9" : "New123");
      const tab = document.tabs[0].documentTab;
      const ranges = tab.namedRanges;
      Object.defineProperty(tab, "namedRanges", { get() { enumerations++; return ranges; } });
      return document;
    },
    request: async () => { throw new Error("write rejected"); },
  });
  await adapter.execute("Document.getFields", [documentId]);
  await adapter.execute("Field.getText", [documentId, "Ab3xY9"]);
  await adapter.execute("Field.setCode", [documentId, "Ab3xY9", ""]);
  assert.equal(enumerations, 1);
  await assert.rejects(adapter.execute("Field.setCode", [documentId, "Ab3xY9", "BIBL {}"]), /write rejected/);
  await assert.rejects(adapter.execute("Field.getText", [documentId, "Ab3xY9"]), { code: "FIELD_NOT_FOUND" });
  assert.equal(await adapter.execute("Field.getText", [documentId, "New123"]), "\u2060");
  assert.equal(reads, 2);
  assert.equal(enumerations, 2);
  adapter.end();
});
