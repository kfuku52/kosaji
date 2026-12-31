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

Google’s per-file grants determine access. An optional saved project holds a
name and ordered IDs in extension-origin local storage. It confers no access.
The extension does not persist Drive titles, OAuth tokens or document contents.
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

## Reference sidebar

The popup opens a window-scoped [Chrome side panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel).
The `sidePanel` permission adds no host or Drive scopes. The worker checks the
extension ID and the exact packaged panel URL before handling panel requests.
It reads documents using the existing bounded Docs client. The index contains
paragraphs, their tab and section, label spans and field metadata. The panel
swaps in a project snapshot only after every selected document loads.
Independent document, abstract and attachment reads run up to three at a time
within each request. Results retain the selected order even when a later read
finishes first. The project picker renders 40 choices at a time and filters
all authorized titles. Filtering, first-use checks and grouping run in memory.
Normalized search terms are tied to the lifetime of the index. Numbered MCP
searches skip citation decoding and omit top-level named ranges from their
Docs field selection. The quick Find content script still works independently
of authorization and the companion.

The parser recognizes English figure and table labels, supplementary numbers,
lettered panels, lists and bounded ranges. Supported short Cross Reference
fragments identify mentions, and their long counterparts indicate captions.
The suffix is a consistency check alongside the category and number. Heuristics
use paragraph position, punctuation and bold text for other labels. A damaged
field can be isolated during review. All writes use the strict field reader.
Bulk previews reuse one strict decode and check the selected links against
every tab and segment. Range overlap checks include unselected fields.
Writes still require the original revision and a single-use confirmation.

Navigation checks the selected document and tab before sending a bounded
literal excerpt and occurrence number to Docs Find. The content script never
searches a Replace input. It watches for a counter update and falls back to a
bounded wait when Docs leaves the count unchanged. A click in the editor can
briefly watch for a visible Zotero link. It reports only the document and
six-character field IDs. The panel
resolves those IDs in its own snapshot. No page receives local reading data.

The companion uses the [Zotero Local API](https://www.zotero.org/support/dev/web_api/v3/local_api)
for explicit library searches and item reads. It checks record, parent and
library identities before displaying [child items](https://www.zotero.org/support/dev/web_api/v3/basics).
It returns plain text and Zotero attachment keys. Only user-triggered deep
links open Zotero or a PDF. Separate MCP projections exclude notes and highlights.
See [reference review](BRIDGE_PROTOCOL.md#reference-review) for request bounds.

### AI sidebar

The panel builds a bounded set of numbered sources from the selected project
snapshot. It keeps the IDs, positions, attachments, masked field text and
revision guards required for navigation and writes in a separate local map.
Only the sources and instruction in the preview are approved for a job.
One-shot CLI processes receive input over stdin in an empty temporary
directory. Chat clients can instead use an expiring request/reply ticket.
Both paths and manual paste share the same strict result decoder. The UI
resolves local targets, checks excerpts against the submitted sources,
renders untrusted strings as text and flags missing rows. Completed blocks
stay mounted as new results arrive. The panel fetches results on a matching
completion notice and keeps a fallback timer for missed notifications.

Catalog searches and independent evidence reads have their own queues.
Neither holds the cancellation or write queue. The panel chooses up to 16
works in citation order before issuing concurrent reads. The companion
limits both active paper lookups and outstanding local HTTP reads for
evidence to three, including nested attachment requests. Only PDF ranking
uses manuscript excerpts as local queries. Recommendation scores for the
current draft are reused while its query and project snapshot are unchanged.

For English edits the worker rereads the paragraph and locks links, named
ranges and mixed emphasis before creating an editable source. A fresh local
preview verifies the expected text and the ordered placeholders. The user
confirms a two-minute single-use ticket. The worker checks the original
document, browser tab and revision. It edits unlocked spans from right to
left in a guarded batch and rereads both the text and protected identities.
A response never executes a mutation. See the [protocol](BRIDGE_PROTOCOL.md#ai-review).

### Document mutation

Document mutation is split into two layers.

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
