import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const server = resolve("packages/mcp/src/server.js");

function runServer(input, nodeArguments = [], args = []) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [...nodeArguments, server, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolveResult({ status, stdout, stderr }));
    child.stdin.end(input);
  });
}

function syntheticBridge(t, implementation) {
  const directory = mkdtempSync(join(tmpdir(), "fdd-mcp-adapter-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const callsPath = join(directory, "calls.jsonl");
  const loaderPath = join(directory, "synthetic-loader.mjs");
  const clientUrl = pathToFileURL(resolve("packages/bridge/src/client.js")).href;
  const errorsUrl = pathToFileURL(resolve("packages/core/src/errors.js")).href;
  // Intercept only this Kosaji-owned adapter in the child process. No real
  // runtime directory, credentials, extension or user document are accessed.
  const syntheticClient = `import { appendFileSync } from 'node:fs';
    import { KosajiError } from ${JSON.stringify(errorsUrl)};
    export async function bridgeRequest(method, params) {
      appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify({ method, params }) + '\\n');
      ${implementation}
    }`;
  writeFileSync(loaderPath, `export async function load(url, context, nextLoad) {
    if (url === ${JSON.stringify(clientUrl)}) return { format: 'module', shortCircuit: true,
      source: ${JSON.stringify(syntheticClient)} };
    return nextLoad(url, context);
  }\n`);
  return {
    run: input => runServer(input, ["--no-warnings", "--experimental-loader", loaderPath]),
    calls: () => readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse),
  };
}

test("ticket-only config denies every Docs operation even if a client bypasses discovery", async () => {
  const messages = [
    { method: "initialize" }, { method: "tools/list" },
    { method: "tools/call", params: { name: "kosaji_docs_list_documents" } },
    { method: "tools/call", params: { name: "kosaji_docs_insert_citation" } },
  ].map((r, id) => JSON.stringify({ jsonrpc: "2.0", id, ...r }));
  const { status, stdout } = await runServer(messages.join("\n") + "\n", [], ["--ai-only"]);
  assert.equal(status, 0);
  const replies = stdout.trim().split("\n").map(s => JSON.parse(s)).sort((a, b) => a.id - b.id);
  assert.match(replies[0].result.instructions, /ticket/);
  assert.deepEqual(replies[1].result.tools.map(tool => tool.name), ["kosaji_docs_ai_request", "kosaji_docs_ai_reply"]);
  assert.deepEqual(replies.slice(2).map(r => r.error.code), [-32602, -32602]);
});

test("serves protocol metadata and tool schemas without bridge access", async () => {
  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2026-07-28" } },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  ].map((value) => JSON.stringify(value)).join("\n");
  const result = await runServer(`${requests}\n`);
  assert.equal(result.status, 0, result.stderr);
  const responses = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(responses[0].result.protocolVersion, "2026-07-28");
  const readOnly = responses[1].result.tools.filter(tool => tool.annotations?.readOnlyHint);
  assert.deepEqual(readOnly.map(tool => tool.name).sort(), [
    "kosaji_docs_ai_request", "kosaji_docs_audit_duplicate_items", "kosaji_docs_check_references", "kosaji_docs_citation_evidence",
    "kosaji_docs_find_references", "kosaji_docs_inspect_document", "kosaji_docs_list_citations",
    "kosaji_docs_list_documents", "kosaji_docs_preview_citation", "kosaji_docs_request_status", "kosaji_docs_status",
  ]);
  assert.ok(readOnly.every(tool => tool.annotations.destructiveHint === false));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "kosaji_docs_insert_citation"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "kosaji_docs_list_citations"));
  const documentsTool = responses[1].result.tools.find((tool) => tool.name === "kosaji_docs_list_documents");
  assert.ok(documentsTool);
  assert.deepEqual(Object.keys(documentsTool.inputSchema.properties), ["pageToken"]);
  assert.equal(documentsTool.inputSchema.additionalProperties, false);
  assert.match(documentsTool.description, /documentId/);
  const inspectionTool = responses[1].result.tools.find((tool) => tool.name === "kosaji_docs_inspect_document");
  assert.ok(inspectionTool);
  assert.equal(inspectionTool.annotations.readOnlyHint, true);
  assert.equal(inspectionTool.annotations.destructiveHint, false);
  assert.equal(inspectionTool.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(inspectionTool.inputSchema.properties), ["documentId"]);
  assert.equal(inspectionTool.inputSchema.required, undefined);
  assert.match(inspectionTool.description, /Does not repair/);
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "kosaji_docs_refresh_citations"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "kosaji_docs_insert_bibliography"));
  const refreshTool = responses[1].result.tools.find((tool) => tool.name === "kosaji_docs_refresh_citations");
  assert.deepEqual(refreshTool.inputSchema.properties.reapplyPreferences.type, "boolean");
  assert.equal(refreshTool.inputSchema.properties.reapplyPreferences.default, false);
  const bibliographyTool = responses[1].result.tools.find((tool) => tool.name === "kosaji_docs_insert_bibliography");
  assert.equal(Object.hasOwn(bibliographyTool.inputSchema.properties, "reapplyPreferences"), false);
  assert.equal(bibliographyTool.inputSchema.properties.anchorText.maxLength, 1024);
  assert.deepEqual(bibliographyTool.inputSchema.allOf[0].then.required, ["documentId"]);
  assert.deepEqual(bibliographyTool.inputSchema.allOf[0].then.not.required, ["fieldId"]);
  assert.match(bibliographyTool.description, /refuses an existing bibliography/);
  const insertTool = responses[1].result.tools.find((tool) => tool.name === "kosaji_docs_insert_citation");
  assert.equal(insertTool.inputSchema.properties.anchorText.maxLength, 1024);
  assert.deepEqual(insertTool.inputSchema.not.required, ["anchorText", "replaceFieldId"]);
  const style = insertTool.inputSchema.properties.styleId;
  assert.equal(style.maxLength, 256);
  const invalidStyle = new RegExp(style.not.pattern);
  assert.match("http://www.zotero.org/styles/..", invalidStyle);
  assert.doesNotMatch("http://www.zotero.org/styles/nature", invalidStyle);
  const previewTool = responses[1].result.tools.find((tool) => tool.name === "kosaji_docs_preview_citation");
  assert.ok(previewTool.inputSchema.properties.documentId);
  assert.equal(previewTool.inputSchema.properties.reuseDocumentItems.default, true);
  assert.equal(insertTool.inputSchema.properties.reuseDocumentItems.default, true);
  assert.deepEqual(insertTool.inputSchema.properties.selections.items.properties.source.enum, ["document"]);
  const auditTool = responses[1].result.tools.find(tool => tool.name === "kosaji_docs_audit_duplicate_items");
  assert.ok(auditTool);
  assert.deepEqual(Object.keys(auditTool.inputSchema.properties), ["documentId"]);
  assert.match(auditTool.description, /Read-only/);
});

test("document inspection MCP calls forward exact and omitted targets and return count-only structured content", async (t) => {
  const inspection = { documentData: { syntax: "missing", chunkCount: 0, rangeCount: 0,
    duplicateChunkCount: 0, conflictingChunkCount: 0 },
  fields: { citationCount: 0, bibliographyCount: 0, unmanagedCitationCount: 0, valid: true } };
  const adapter = syntheticBridge(t, `return ${JSON.stringify(inspection)};`);
  const requests = [{ jsonrpc: "2.0", id: "exact", method: "tools/call", params: {
    name: "kosaji_docs_inspect_document", arguments: { documentId: "FixtureDocumentId" } } },
  { jsonrpc: "2.0", id: "foreground", method: "tools/call", params: { name: "kosaji_docs_inspect_document" } }];
  const result = await adapter.run(requests.map(value => JSON.stringify(value)).join("\n"));
  assert.equal(result.status, 0, result.stderr);
  const responses = result.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(responses.length, 2);
  for (const response of responses) {
    assert.deepEqual(response.result.structuredContent, inspection);
    assert.deepEqual(JSON.parse(response.result.content[0].text), inspection);
    assert.equal(response.result.isError, false);
    assert.equal(response.result._meta["com.kosaji.docs/activeField"], false);
    assert.equal(JSON.stringify(response.result).includes("FixtureDocumentId"), false);
  }
  assert.deepEqual(adapter.calls(), [
    { method: "inspectDocument", params: { documentId: "FixtureDocumentId" } },
    { method: "inspectDocument", params: {} },
  ]);
});

test("MCP never silently substitutes the foreground document for malformed tool arguments", async t => {
  const adapter = syntheticBridge(t, "return { ok: true };");
  const name = "kosaji_docs_refresh_citations";
  const args = { idempotencyKey: "synthetic-refresh-key" };
  const invalid = [
    ...[null, false, "", 1, []].map(value => ({ name, arguments: value })),
    { name, arguments: args, documentId: "WrongLevelDocumentId" },
    { name, arguments: args, args: { documentId: "WrongLevelDocumentId" } },
    { name: "kosaji_docs_inspect_document", documentId: "WrongLevelDocumentId" },
    { name, arguments: args, _meta: [] },
  ];
  const input = [...invalid, { name, arguments: args, _meta: { progressToken: 1 } }]
    .map((params, id) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params })).join("\n");
  const result = await adapter.run(input);
  assert.equal(result.status, 0, result.stderr);
  const replies = result.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(replies.filter(reply => reply.error?.code === -32602).length, invalid.length);
  assert.equal(replies.find(reply => reply.id === invalid.length).result.structuredContent.ok, true);
  assert.doesNotMatch(result.stdout + result.stderr, /WrongLevelDocumentId|synthetic-refresh-key/);
  assert.deepEqual(adapter.calls(), [{ method: "refreshCitations", params: args }]);
});

test("every advertised MCP action dispatches its exact companion method and arguments", async (t) => {
  const id = "FixtureDocumentId";
  const selections = [{ libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8" }];
  const tools = [
    ["kosaji_docs_request_status", "requestStatus", { idempotencyKey: "synthetic-prior-key" }],
    ["kosaji_docs_status", "status", {}],
    ["kosaji_docs_ai_request", "aiRequest", { client: "codex", ticket: "synthetic-ticket" }],
    ["kosaji_docs_ai_reply", "aiReply", { client: "codex", ticket: "synthetic-ticket", result: { answer: "OK", rows: [] } }],
    ["kosaji_docs_list_documents", "listDocuments", { pageToken: "synthetic-page-token" }],
    ["kosaji_docs_find_references", "findReferences", { documentIds: [id], query: "Fig. 1", includeContext: true }],
    ["kosaji_docs_check_references", "checkReferences", { documentIds: [id], issue: "uncited" }],
    ["kosaji_docs_citation_evidence", "citationEvidence", { documentIds: [id], section: "Results", includeAbstracts: true }],
    ["kosaji_docs_inspect_document", "inspectDocument", { documentId: id }],
    ["kosaji_docs_preview_citation", "previewCitation", { documentId: id, selections }],
    ["kosaji_docs_insert_citation", "insertCitation", { documentId: id, selections, idempotencyKey: "synthetic-insert-key" }],
    ["kosaji_docs_list_citations", "listCitations", { documentId: id }],
    ["kosaji_docs_audit_duplicate_items", "auditDuplicateItems", { documentId: id }],
    ["kosaji_docs_refresh_citations", "refreshCitations", { documentId: id, idempotencyKey: "synthetic-refresh-key", reapplyPreferences: true }],
    ["kosaji_docs_insert_bibliography", "insertBibliography", { documentId: id, idempotencyKey: "synthetic-bibliography-key", anchorText: "[Synthetic bibliography]" }],
  ];
  const adapter = syntheticBridge(t, "return { syntheticCompanionMethod: method };");
  const requests = tools.map(([name, , argumentsValue], index) => ({ jsonrpc: "2.0", id: index,
    method: "tools/call", params: { name, arguments: argumentsValue } }));
  const result = await adapter.run(requests.map(value => JSON.stringify(value)).join("\n"));
  assert.equal(result.status, 0, result.stderr);
  const responses = new Map(result.stdout.trim().split("\n").map(JSON.parse).map(response => [response.id, response]));
  assert.equal(responses.size, tools.length);
  for (const [index, [name, method]] of tools.entries()) {
    const actual = responses.get(index).result;
    assert.deepEqual(actual.structuredContent, { syntheticCompanionMethod: method });
    assert.deepEqual(JSON.parse(actual.content[0].text), actual.structuredContent);
    assert.equal(actual.isError, false);
    assert.equal(actual._meta["com.kosaji.docs/activeField"],
      !["kosaji_docs_list_documents", "kosaji_docs_inspect_document", "kosaji_docs_find_references", "kosaji_docs_ai_request", "kosaji_docs_ai_reply",
        "kosaji_docs_check_references", "kosaji_docs_citation_evidence"].includes(name));
  }
  assert.deepEqual(adapter.calls(), tools.map(([, method, params]) => ({ method, params })));
});

test("unknown tools and document inspection failures retain safe JSON-RPC errors and stream availability", async (t) => {
  const adapter = syntheticBridge(t, `
    if (params.documentId === 'DeniedDocumentId') {
      throw new KosajiError('DOCUMENT_ACCESS_DENIED', 'Synthetic document access denied.');
    }
    throw new Error('Synthetic private provider contents must not escape.');`);
  const requests = [
    { jsonrpc: "2.0", id: "unknown", method: "tools/call", params: { name: "not_a_tool" } },
    { jsonrpc: "2.0", id: "missing", method: "tools/call" },
    { jsonrpc: "2.0", id: "denied", method: "tools/call", params: {
      name: "kosaji_docs_inspect_document", arguments: { documentId: "DeniedDocumentId" } } },
    { jsonrpc: "2.0", id: "private", method: "tools/call", params: {
      name: "kosaji_docs_inspect_document", arguments: { documentId: "FixtureDocumentId" } } },
    { jsonrpc: "2.0", id: "ping-after-errors", method: "ping" },
  ];
  const result = await adapter.run(requests.map(value => JSON.stringify(value)).join("\n"));
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /Synthetic private provider/);
  const responses = new Map(result.stdout.trim().split("\n").map(JSON.parse).map(response => [response.id, response]));
  for (const id of ["unknown", "missing"]) {
    assert.deepEqual(responses.get(id).error, { code: -32602, message: "Unknown tool" });
  }
  assert.deepEqual(responses.get("denied").error,
    { code: -32000, message: "Synthetic document access denied.", data: { code: "DOCUMENT_ACCESS_DENIED" } });
  assert.deepEqual(responses.get("private").error,
    { code: -32000, message: "The operation failed.", data: { code: "INTERNAL_ERROR" } });
  assert.deepEqual(responses.get("ping-after-errors").result, {});
  assert.deepEqual(adapter.calls(), [
    { method: "inspectDocument", params: { documentId: "DeniedDocumentId" } },
    { method: "inspectDocument", params: { documentId: "FixtureDocumentId" } },
  ]);
});

test("rejects an oversized unterminated JSON-RPC request with bounded memory", async () => {
  const result = await runServer("x".repeat(1024 * 1024 + 1));
  assert.equal(result.status, 1);
  const response = JSON.parse(result.stdout.trim());
  assert.equal(response.error.code, -32700);
  assert.equal(response.error.message, "Request too large");
});

test("MCP rejects damaged UTF-8 before dispatch and recovers at the next line", async t => {
  const adapter = syntheticBridge(t, "return { ok: true };");
  const call = anchorText => JSON.stringify({
    jsonrpc: "2.0", id: "入稿", method: "tools/call", params: {
      name: "kosaji_docs_insert_bibliography", arguments: {
        documentId: "FixtureDocumentId", idempotencyKey: "synthetic-input-test", anchorText,
      },
    },
  });
  const [start, end] = call("INSERT").split("INSERT");
  const valid = call("文献 📚");
  const result = await adapter.run(Buffer.concat([
    Buffer.from(start), Buffer.from([0xc3]), Buffer.from(end + "\r\n"),
    Buffer.from(start), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from(end + "\n"),
    Buffer.from(valid + "\n"), Buffer.from([0xf0, 0x9f]),
  ]));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const replies = result.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(replies.length, 4);
  assert.equal(replies.filter(reply => reply.error?.code === -32700 && reply.id === null).length, 3);
  assert.equal(replies.find(reply => reply.id === "入稿").result.structuredContent.ok, true);
  assert.deepEqual(adapter.calls(), [{ method: "insertBibliography", params: JSON.parse(valid).params.arguments }]);
});

test("MCP input limits count original UTF-8 bytes across chunks and CRLF boundaries", async () => {
  const ping = JSON.stringify({ jsonrpc: "2.0", id: "文献📚", method: "ping" });
  const line = " ".repeat(1024 * 1024 - Buffer.byteLength(ping)) + ping;
  const result = await runServer(line + "\r\n" + ping);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n").map(JSON.parse).map(reply => reply.id), ["文献📚", "文献📚"]);
  const oversized = await runServer(line + " \n");
  assert.equal(oversized.status, 1);
  assert.equal(JSON.parse(oversized.stdout).error.message, "Request too large");
});

test("invalid envelopes and JSON do not terminate the stream before a valid ping", async () => {
  const invalid = [
    null, [], 3, "request", {},
    { jsonrpc: "2.0", id: 1, method: 3 },
    { jsonrpc: "2.0", id: {}, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized", params: null },
    { jsonrpc: "2.0", id: 1, method: "ping", params: [] },
    { jsonrpc: "2.0", id: 1, method: "ping", unexpected: true },
  ];
  const result = await runServer([
    ...invalid.map((value) => JSON.stringify(value)),
    "{broken",
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: "ping-after-invalid", method: "ping" }),
    "",
  ].join("\n"));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const responses = result.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(responses.length, invalid.length + 2);
  assert.ok(responses.slice(0, invalid.length).every((response) => response.error.code === -32600));
  assert.equal(responses.at(-2).error.code, -32700);
  assert.deepEqual(responses.at(-1), { jsonrpc: "2.0", id: "ping-after-invalid", result: {} });
});

test("a notification method carrying a request id gets a protocol response", async () => {
  const result = await runServer(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "notifications/initialized" })}\n`);
  assert.equal(result.status, 0);
  const response = JSON.parse(result.stdout);
  assert.equal(response.id, 1);
  assert.equal(response.error.code, -32601);
});

test("an unaddressable MCP call never starts a silent document mutation", async t => {
  const adapter = syntheticBridge(t, "return { ok: true };");
  const mutation = { jsonrpc: "2.0", method: "tools/call", params: {
    name: "kosaji_docs_refresh_citations", arguments: { idempotencyKey: "synthetic-mutation-01" },
  } };
  const lines = [
    mutation,
    { ...mutation, id: null },
    { ...mutation, id: 1.5 },
    { ...mutation, id: Number.MAX_SAFE_INTEGER + 1 },
    { ...mutation, id: "\ud800" },
    { ...mutation, id: "valid-依頼" },
  ].map(value => JSON.stringify(value));
  const result = await adapter.run(lines.join("\n"));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(adapter.calls(), [{ method: "refreshCitations", params: mutation.params.arguments }]);
  const responses = result.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(responses.length, 5);
  assert.equal(responses.filter(reply => reply.error?.code === -32600 && reply.id === null).length, 4);
  assert.equal(responses.find(reply => reply.id === "valid-依頼").result.structuredContent.ok, true);
});

test("accepts pipelined requests beyond the bounded concurrent window", async () => {
  const requests = Array.from({ length: 40 }, (_, index) => JSON.stringify({
    jsonrpc: "2.0", id: index, method: "ping",
  })).join("\n");
  const result = await runServer(requests);
  assert.equal(result.status, 0, result.stderr);
  const responses = result.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(responses.length, 40);
  assert.deepEqual(new Set(responses.map((response) => response.id)), new Set(Array.from({ length: 40 }, (_, index) => index)));
});
