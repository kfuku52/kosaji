# Architecture

```text
AI agent
   │ MCP over stdio
   ▼
kosaji-docs-mcp
   │ authenticated JSON over a user-private Unix socket
   ▼
kosaji-docs-bridge
   ├──────────────► Zotero Desktop localhost HTTP APIs
   │
   ▼
Chrome Native Messaging proxy
   │
   ▼
Kosaji Cite extension
   ├──────────────► selected Google Docs tab cursor adapter
   ├──────────────► static hosted Google Picker page
   └──────────────► Google Docs / Drive metadata APIs with drive.file
```

The bridge serializes citation operations and owns idempotency. Separate bounded queues for receipt reads and Zotero health checks keep recovery available during a slow probe or write. The extension owns Chrome authorization and the pinned-tab cursor context. The MCP server exposes only predefined document actions. An explicit document ID finds a loaded Docs tab even when it is behind another tab. A missing ID keeps the foreground-tab default.

With the `drive.file` scope, the extension can create and open a blank Kosaji
document through the documented Docs API. Existing arbitrary documents are outside
that OAuth boundary unless they have been explicitly opened with the app.

Existing-document selection runs on an HTTPS page that you deploy because Google Picker does
not reliably populate a document list inside a Manifest V3 opaque sandbox. Chrome
opens that page through `launchWebAuthFlow`. The short-lived Chrome OAuth token is
placed in the URL fragment, removed from the address bar before Picker loads, and
used only in browser memory for a direct Google request. The static host never
receives the fragment. Cross-origin requests disclose only the fixed HTTPS origin,
which matches the Google Picker-only browser-key restriction. The callback accepts
only the configured extension redirect URL, returns only selected document IDs, and is bound to a fresh
random state value that the extension verifies before opening the document.

The extension opts into Picker multi-selection (up to 32 documents). Requests
from older extensions omit that flag and retain single-selection behavior. The
callback repeats `document_id`, validates every identity and refuses duplicates,
mixed success/error data or unexpected properties. All selected documents are
checked with the current OAuth token before opening their tabs. Deploy the
backward-compatible Picker page before updating the extension. Overlapping popup
and setup requests share one Picker window, token refresh and selection result.
The extension rechecks matching tabs before reuse and brings the first selected
document forward, including when its tab lives in a different window. Only missing
documents open new tabs. Subsequent new tabs open in the background in the
first selected document’s window, even if focus changes during the batch.
Kosaji checks Chrome’s tab and window confirmations before continuing.
Callback verification and tab setup share a bounded deadline after human
selection ends.

Google's per-file grants are the durable registration store. No local document
registry, titles, OAuth tokens or extra Chrome storage permission is needed.
`kosaji_docs_list_documents` uses a fixed Drive `files.list` request under
`drive.file` to return only authorized, non-trashed Google Docs, their names and
edit capabilities. Loaded/foreground flags come from content-script identity
reports, without inspecting browser URLs or titles. A bounded page and opaque
continuation token preserve pagination, including empty pages. These metadata
results go to the requesting agent and are excluded from audit/diagnostic logs.
Explicit IDs target matching background tabs; operations remain serialized and
pin the chosen document/tab until completion. Closed documents support existing
API-only read/marker actions; cursor and Zotero integration actions need a loaded
Docs tab. Discovery requires the optional `document-discovery-v1` capability;
older extension/companion citation behavior remains compatible.
New clients refuse an older companion before sending discovery and report an
explicit companion update; cancelled or oversized metadata reads fail promptly.

Document mutation is split into two layers:

1. Cursor mode uses a small DOM adapter to insert a unique short-lived placeholder and reports explicit failure if Google Docs no longer accepts the adapter behavior. Exact-text mode instead locates one caller-specified marker in an authorized document through the Docs API and needs no open tab or cursor.
2. The documented Google Docs API replaces the located text with the rendered citation, applies the Zotero field hyperlink, and creates the encoded named ranges atomically with a revision guard.

First-time bibliography insertion can explicitly use `anchorText` with a
document ID. The adapter validates the marker and absence of a bibliography
before starting Zotero, then replaces the same unique text with an active field
when Zotero issues `Document.insertField`. This uses the existing field batch and
revision guards, without temporary cursor anchors or an implicit fallback.
Subsequent Zotero field commands use the normal active-field adapter.

No component exposes arbitrary script execution, shell execution, HTTP requests, or generic Google Docs mutation.

Document identity, cancellation, safe anchor recovery, patch compatibility, and
read-only request outcome retrieval are specified in [BRIDGE_PROTOCOL.md](BRIDGE_PROTOCOL.md).
