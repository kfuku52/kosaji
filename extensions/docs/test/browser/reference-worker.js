// Fixture only. The staged extension has neither identity nor nativeMessaging.
// Intercept Google and Zotero boundaries; never contact a real host or account.
import { main, extra, fileCount } from "./fixtures.js";
import { exampleAIReply } from "./ai-answers.js";
const answers = new Map();
function aiResponse(method, params) {
  if (method === "aiProviders") return { clients: ["codex", "claude", "copilot"] };
  if (method === "aiSearch") return { items: [{ title: "Fixture candidate", doi: "10.1234/example", id: "4567", provider: "pubmed" }] };
  if (method === "aiEvidence") return { itemUri: params.itemUri, sources: [] };
  if (method === "aiStart") {
    const id = crypto.randomUUID(), notice = crypto.randomUUID();
    answers.set(id, { notice, ready: main.documentId === "test-document-benchmark",
      reply: params.transport === "cli" ? exampleAIReply(params.input) : undefined });
    return { id, notice, expires: Date.now() + 60000, ticket: params.transport === "mcp" ? "example-ticket" : undefined };
  }
  if (method === "aiPoll") {
    const job = answers.get(params.id);
    if (job.ready) return { state: "ready", result: job.reply };
    if (job.reply) {
      job.ready = true;
      setTimeout(() => void port.receive({ type: "kosaji.aiChanged", notice: job.notice }), 10);
    }
    return { state: "waiting" };
  }
  if (method === "aiCancel") return { cancelled: answers.delete(params.id) };
  throw new Error("Unexpected panel action");
}
const on = { addListener() {} };
const port = { onDisconnect: on, onMessage: { addListener(fn) { port.receive = fn; } },
  postMessage(message) {
    const { id, method, params } = message.request;
    const result = method === "reading"
      ? { itemUri: params.itemUri, pdfs: [{ key: "2345ABCD", title: "Test PDF" }], abstract: "From Zotero",
          notes: ["<b>Plain note</b>"], highlights: [{ key: "2345ABCD", annotation: "2345BCDE", text: "Text selection", page: "12" }] }
      : method.startsWith("ai") ? aiResponse(method, params) : { items: [] };
    void port.receive({ type: "kosaji.panelResult", response: { id, ok: true, result } });
  } };
chrome.runtime.connectNative = () => {
  queueMicrotask(() => port.receive({ type: "kosaji.bridgeReady", productVersion: chrome.runtime.getManifest().version, protocolVersion: 3,
    capabilities: ["request-deadline-v1", "document-session-v1", "safe-anchor-rollback-v1", "zotero-long-deadline-v1",
      "reference-panel-v1", "ai-panel-v1", "ai-notice-v1"] }));
  return port;
};
Object.defineProperty(chrome, "identity", { value: { async getAuthToken() { return { token: "fixture" }; } } });
self.fetch = async (url, init) => {
  if (init.method && init.method !== "GET") throw new Error("Unexpected write");
  if (url.startsWith("https://www.googleapis.com/drive/")) {
    const offset = Number(new URL(url).searchParams.get("pageToken"));
    const end = Math.min(offset + 100, fileCount);
    const files = Array.from({ length: end - offset }, (_, i) => {
      const index = offset + i, doc = [main, extra][index];
      return { id: doc?.documentId ?? "example-document-" + index, name: doc?.title ?? "Example " + index,
        capabilities: { canEdit: true } };
    });
    return Response.json({ files, nextPageToken: end < fileCount ? String(end) : undefined });
  }
  const doc = [main, extra].find(d => url.includes("/documents/" + d.documentId + "?"));
  if (!doc) throw new Error("Unexpected fixture URL");
  return Response.json(doc);
};
