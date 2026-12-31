// Fixture only. The staged extension has neither identity nor nativeMessaging.
// Intercept Google and Zotero boundaries; never contact a real host or account.
import { main, extra, fileCount } from "./fixtures.js";
const on = { addListener() {} };
const port = { onDisconnect: on, onMessage: { addListener(fn) { port.receive = fn; } },
  postMessage(message) {
    const { id, method, params } = message.request;
    const result = method === "reading"
      ? { itemUri: params.itemUri, pdfs: [{ key: "2345ABCD", title: "Test PDF" }], abstract: "From Zotero",
          notes: ["<b>Plain note</b>"], highlights: [{ key: "2345ABCD", annotation: "2345BCDE", text: "Text selection", page: "12" }] }
      : { items: [] };
    void port.receive({ type: "kosaji.panelResult", response: { id, ok: true, result } });
  } };
chrome.runtime.connectNative = () => {
  queueMicrotask(() => port.receive({ type: "kosaji.bridgeReady", productVersion: chrome.runtime.getManifest().version, protocolVersion: 3,
    capabilities: ["request-deadline-v1", "document-session-v1", "safe-anchor-rollback-v1", "zotero-long-deadline-v1", "reference-panel-v1"] }));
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
