import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fetchExactItem, runZoteroCitingCommand } from "../packages/core/src/index.js";

const selection = {
  library: { uri: "http://zotero.org/users/123456", type: "users", id: "123456" },
  itemKey: "HVG8QRU8",
  options: {},
};

test("resolves exactly one item through the documented Local API route", async () => {
  let requested;
  const result = await fetchExactItem(selection, {
    fetch: async (url) => {
      requested = url;
      return new Response(JSON.stringify({
        key: "HVG8QRU8",
        library: { id: 123456, type: "user" },
        csljson: JSON.stringify([{ id: 4321, type: "article-journal", title: "Fixture" }]),
      }), {
        status: 200,
        headers: { "content-type": "application/json", "x-zotero-version": "9.0.6" },
      });
    },
  });
  assert.equal(requested.pathname, "/api/users/0/items/HVG8QRU8");
  assert.equal(requested.searchParams.get("include"), "data,csljson");
  assert.equal(result.itemUri, "http://zotero.org/users/123456/items/HVG8QRU8");
  assert.equal(result.zoteroVersion, "9.0.6");
});

test("never chooses among ambiguous Local API results", async () => {
  await assert.rejects(fetchExactItem(selection, {
    fetch: async () => new Response(JSON.stringify({
      key: "HVG8QRU8",
      library: { id: 123456 },
      csljson: JSON.stringify([{ id: 1 }, { id: 2 }]),
    }), { status: 200, headers: { "x-zotero-version": "9.0.6" } }),
  }), { code: "AMBIGUOUS_ITEM" });
});

test("exact item lookups reject coercible IDs, conflicting library types and mismatched nested keys", async () => {
  const lookup = (library, data, target = selection) => fetchExactItem(target, {
    fetch: async () => Response.json({ key: target.itemKey, library, data, csljson: [{ id: 1 }] },
      { headers: { "x-zotero-version": "9.0.6" } }),
  });
  for (const library of [
    { id: [123456] }, { id: 123456, type: "group" }, { id: 123456, type: null }, { id: 123456, type: ["user"] },
  ]) {
    await assert.rejects(lookup(library), { code: "LIBRARY_MISMATCH" });
  }
  const group = { ...selection, library: { uri: "http://zotero.org/groups/123456", type: "groups", id: "123456" } };
  await assert.rejects(lookup({ id: "123456", type: "user" }, undefined, group), { code: "LIBRARY_MISMATCH" });
  await assert.rejects(lookup({ id: "123456" }, { key: "OTHERKEY" }), { code: "AMBIGUOUS_ITEM" });
  const unsafe = { ...selection, library: { ...selection.library, id: "9007199254740992", uri: "http://zotero.org/users/9007199254740992" } };
  await assert.rejects(lookup({ id: 9007199254740992 }, undefined, unsafe), { code: "LIBRARY_MISMATCH" });
  const item = await lookup({ id: "123456", type: "group" }, { key: selection.itemKey }, group);
  assert.equal(item.itemUri, "http://zotero.org/groups/123456/items/HVG8QRU8");
});

function lookupFixture(overrides) {
  const value = {
    key: selection.itemKey, library: { id: 123456 }, csljson: [{ id: 1, type: "book", title: "Private fixture" }],
    ...overrides,
  };
  return fetchExactItem(selection, {
    fetch: async () => Response.json(value, { headers: { "x-zotero-version": "9.0.6" } }),
  });
}

test("an error envelope or malformed optional item record cannot supply citation metadata", async () => {
  for (const value of [{ error: { message: "Private diagnostic" } }, { error: "Private" },
    { data: null }, { data: [] }, { data: "Private" }, { data: false }]) {
    await assert.rejects(lookupFixture(value), error => {
      assert.equal(error.code, "INVALID_ITEM_DATA");
      assert.doesNotMatch(error.message, /Private|HVG8QRU8|123456/);
      return true;
    });
  }
  assert.deepEqual(await lookupFixture({ data: { key: selection.itemKey }, error: null }), await lookupFixture({}));
});

test("deleted items cannot contribute stale citation data even with a matching key and CSL entry", async () => {
  for (const deleted of [1, true]) {
    await assert.rejects(lookupFixture({ deleted }), { code: "ITEM_NOT_FOUND" });
    await assert.rejects(lookupFixture({ data: { deleted } }), { code: "ITEM_NOT_FOUND" });
  }
  for (const deleted of ["1", [], null, 2]) {
    await assert.rejects(lookupFixture({ data: { deleted } }), { code: "INVALID_ITEM_DATA" });
  }
  assert.deepEqual(await lookupFixture({ deleted: false, data: { deleted: 0 } }), await lookupFixture({}));
});

test("malformed CSL identifiers and escaped incomplete title characters are never embedded", async () => {
  const malformed = [{ id: " " }, { id: "\ud800" }, { id: 1, title: "bad\udfff" },
    { id: 1, author: [{ family: "bad\ud800" }] }, { id: 1, ["\udfff"]: 1 }, [], null];
  for (const raw of [...malformed.map(item => JSON.stringify([item])),
    '[{"id":1,"issued":{"date-parts":[[1e400]]}}]',
    '[{"id":1,"nested":' + "[".repeat(100) + "0" + "]".repeat(100) + "}]"]) {
    await assert.rejects(fetchExactItem(selection, {
      fetch: async () => Response.json({ key: selection.itemKey, library: { id: 123456 }, csljson: raw },
        { headers: { "x-zotero-version": "9.0.6" } }),
    }), { code: "INVALID_ITEM_DATA" });
  }
});

test("maps malformed and oversized Local API payloads to safe item-data errors", async () => {
  await assert.rejects(fetchExactItem(selection, {
    fetch: async () => new Response("{broken", {
      status: 200,
      headers: { "x-zotero-version": "9.0.6" },
    }),
  }), { code: "INVALID_ITEM_DATA" });
  await assert.rejects(fetchExactItem(selection, {
    fetch: async () => new Response("{}", {
      status: 200,
      headers: {
        "content-length": String(2 * 1024 * 1024 + 1),
        "x-zotero-version": "9.0.6",
      },
    }),
  }), { code: "INVALID_ITEM_DATA" });
});

test("expired Zotero item headers and late body callbacks cannot populate a citation after sleep", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const phase of ["before", "headers", "body"]) {
    let requests = 0, reads = 0, cancelled = 0;
    await assert.rejects(fetchExactItem(selection, {
      timeoutMs: phase === "before" ? 0 : 5000,
      fetch: async () => {
        requests++;
        if (phase === "headers") t.mock.timers.tick(5000);
        return {
          ok: true, status: 200, headers: new Headers({ "x-zotero-version": "9.0.6" }),
          body: { cancel() { cancelled++; } },
          async text() {
            reads++;
            if (phase === "body") t.mock.timers.tick(5000);
            return JSON.stringify({ key: selection.itemKey, library: { id: 123456 }, csljson: [{ id: 5 }] });
          },
        };
      },
    }), { code: "ZOTERO_TIMEOUT" });
    assert.equal(requests, phase === "before" ? 0 : 1);
    assert.equal(reads, phase === "body" ? 1 : 0);
    assert.equal(cancelled, phase === "headers" ? 1 : 0);
  }
});

test("bounds an unresponsive Local API request", async () => {
  await assert.rejects(fetchExactItem(selection, {
    timeoutMs: 5,
    fetch: async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    }),
  }), { code: "ZOTERO_TIMEOUT" });
});

test("the Local API timeout covers a partial HTTP body and releases the connection", { timeout: 5000 }, async t => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "x-zotero-version": "9.0.6" });
    response.write('{"key":');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let advanceDeadline;
  t.after(() => {
    clearImmediate(advanceDeadline);
    server.closeAllConnections();
    server.close();
  });
  // A slow loopback connection must not consume the deadline before the body read.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  let signal;
  await assert.rejects(fetchExactItem(selection, {
    baseUrl: `http://127.0.0.1:${server.address().port}/api`,
    timeoutMs: 200,
    fetch: async (url, init) => {
      signal = init.signal;
      const response = await fetch(url, init);
      advanceDeadline = setImmediate(() => {
        t.mock.timers.tick(200);
        if (!signal.aborted) server.closeAllConnections();
      });
      return response;
    },
  }), { code: "ZOTERO_TIMEOUT" });
  assert.equal(signal.aborted, true);
});

test("Zotero item and citing HTTP requests never follow redirects", { timeout: 5000 }, async t => {
  const contacts = [];
  const server = createServer((request, response) => {
    contacts.push(request.url);
    request.resume();
    if (request.url === "/unexpected") response.writeHead(400);
    else response.writeHead(request.method === "GET" ? 308 : 307, { location: "/unexpected" });
    response.end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(fetchExactItem(selection, { baseUrl }), { code: "ZOTERO_API_ERROR" });
  await assert.rejects(runZoteroCitingCommand("refresh", "SyntheticDocumentId", () => assert.fail("unexpected adapter"),
    { baseUrl }), { code: "ZOTERO_PROTOCOL_ERROR" });
  assert.deepEqual(contacts, ["/users/0/items/HVG8QRU8?include=data,csljson", "/execCommand"]);
});

test("unusable item responses release the body without waiting for cancellation", { timeout: 2000 }, async () => {
  for (const [status, code] of [[404, "ITEM_NOT_FOUND"], [500, "ZOTERO_API_ERROR"], [200, "INVALID_ITEM_DATA"]]) {
    let cancellations = 0;
    const body = new ReadableStream({ cancel() { cancellations++; return new Promise(() => {}); } });
    await assert.rejects(fetchExactItem(selection, { fetch: async () => new Response(body, { status }) }), { code });
    assert.equal(cancellations, 1);
  }
});

test("stalled item requests and readers are bounded even if they ignore abort", { timeout: 2000 }, async () => {
  const stall = () => new Promise(() => {});
  for (const mode of ["request", "text", "stream"]) {
    let cancelled = 0;
    await assert.rejects(fetchExactItem(selection, {
      timeoutMs: 10,
      fetch: async () => {
        if (mode === "request") return stall();
        const headers = new Headers({ "x-zotero-version": "9.0.6" });
        if (mode === "text") return { ok: true, headers, text: stall };
        return new Response(new ReadableStream({
          pull: stall,
          cancel() { cancelled++; return Promise.reject(new Error("cancel failed")); },
        }), { headers });
      },
    }), { code: "ZOTERO_TIMEOUT" });
    assert.equal(cancelled, mode === "stream" ? 1 : 0);
  }
});

test("Local API failures retain their specific public errors", async () => {
  for (const [status, code] of [[404, "ITEM_NOT_FOUND"], [500, "ZOTERO_API_ERROR"]]) {
    await assert.rejects(fetchExactItem(selection, { fetch: async () => new Response("", { status }) }), { code });
  }
  await assert.rejects(fetchExactItem(selection, {
    fetch: async () => new Response(new ReadableStream({
      start(controller) { controller.error(new Error("internal transport details")); },
    }), { headers: { "x-zotero-version": "9.0.6" } }),
  }), { code: "ZOTERO_UNAVAILABLE" });
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(fetchExactItem(selection, {
    signal: controller.signal, fetch: async () => { calls++; },
  }), { code: "CANCELLED" });
  assert.equal(calls, 0);
});

test("an oversized streamed item releases its reader even if cancellation stalls", { timeout: 2000 }, async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
    cancel() { cancelled = true; return new Promise(() => {}); },
  });
  await assert.rejects(fetchExactItem(selection, {
    fetch: async () => new Response(body, { headers: { "x-zotero-version": "9.0.6" } }),
  }), { code: "INVALID_ITEM_DATA" });
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test("corrupt UTF-8 in a citation title cannot silently change the item text", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({
    key: selection.itemKey, library: { id: 123456 }, csljson: [{ id: "item", title: "文献" }],
  }));
  bytes[bytes.findIndex(byte => byte > 127)] = 0xff;
  await assert.rejects(fetchExactItem(selection, {
    fetch: async () => new Response(bytes, { headers: { "x-zotero-version": "9.0.6" } }),
  }), { code: "INVALID_ITEM_DATA" });
});

test("group lookups decode UTF-8 split across response chunks", async () => {
  const library = { uri: "http://zotero.org/groups/42", type: "groups", id: "42" };
  const data = { key: selection.itemKey, library: { id: 42 }, csljson: [{ id: "item", title: "文献" }] };
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const split = bytes.findIndex(byte => byte > 127) + 1;
  const item = await fetchExactItem({ ...selection, library }, {
    fetch: async url => {
      assert.equal(url.pathname, "/api/groups/42/items/HVG8QRU8");
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, split));
          controller.enqueue(bytes.slice(split));
          controller.close();
        },
      }), { headers: { "x-zotero-version": "9.0.6" } });
    },
  });
  assert.equal(item.itemData.title, "文献");
  assert.equal(item.itemUri, "http://zotero.org/groups/42/items/HVG8QRU8");
});
