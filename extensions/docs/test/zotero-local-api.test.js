import test from "node:test";
import assert from "node:assert/strict";
import { fetchExactItem } from "../packages/core/src/index.js";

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

test("bounds an unresponsive Local API request", async () => {
  await assert.rejects(fetchExactItem(selection, {
    timeoutMs: 5,
    fetch: async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    }),
  }), { code: "ZOTERO_TIMEOUT" });
});
