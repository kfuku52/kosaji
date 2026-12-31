# Bridge compatibility and request recovery

Protocol 3 adds shared operation deadlines, a document-bound integration session,
and safe cursor-anchor recovery. All local connections still require the private
capability, and extension connections must match an explicitly installed origin.

For MCP over standard input, give every tool call a JSON-RPC request ID.
Use a string or a safe integer. Use a string for larger numeric identifiers.
Messages without IDs are notifications and never start a tool call. This
keeps document changes tied to a response that can report their outcome.
The request ID identifies the response. For a document write, supply a
separate `idempotencyKey` in the tool arguments for recovery.
Put `documentId` and all other tool inputs inside `params.arguments`.
The server accepts `params.name`, optional object-valued `params.arguments`
and optional `params._meta`. A misplaced document ID or a null arguments
value fails before the bridge can select a foreground document.

Send one UTF-8 JSON object per line, up to 1 MiB excluding the LF or CRLF
terminator. The MCP server rejects malformed UTF-8 or JSON without forwarding
that line. It accepts the next line after a parse error. An oversized line
ends the input stream.

Each local socket message is a UTF-8 JSON line of at most 1 MiB before
the newline. A character may span packets. Invalid UTF-8, malformed JSON
or an oversized line closes the connection before that message or any later
message can be dispatched.

Chrome Native Messaging uses a four-byte length prefix and the same 1 MiB
limit for each UTF-8 JSON body. The native host stops on invalid input or a
broken stream so the extension can reconnect without forwarding altered text.
The extension waits up to five seconds for the companion handshake before
reporting the connection status. A failed start, a silent port or a disconnect
schedules one new connection attempt after 1.5 seconds.

After the handshake, each reply carries the matching request ID and a boolean
`ok`. Success carries a `result`, while failure carries an `error` with a string
code and message. A malformed acknowledgement from the extension ends its
connection. If a submitted document change has no trustworthy reply, the
client reports `OPERATION_OUTCOME_UNKNOWN`. Check the original request key
before considering another write.

The bridge checks that citation and bibliography IDs are unique across the
document. Each citation's item keys must match its exact selections in order.
Field IDs, tab IDs and Zotero library URIs must be strings when present.

Each queued request stays with the extension connection that was active when
the bridge received it. A replacement connection cannot inherit prepared items,
Zotero commands or session cleanup. After a connection change, check request
status with the original key before retrying a document change.

| Peer | Accepted by protocol 3 |
| --- | --- |
| Product `0.1.0` or a later `0.1.x` patch, protocol `3`, all required capabilities including `zotero-long-deadline-v1` | Yes |
| Protocol `2`, a different minor/major, or missing capabilities | No |

## AI review

The optional `ai-panel-v1` capability requires compatible extension and
companion peers. A trusted panel can call `aiProviders`, `aiEvidence`,
`aiSearch`, `aiStart`, `aiPoll` and `aiCancel`. These methods are private.
The extension also resolves selections and masks linked passages locally.
The AI job queue is separate from the lookup and document mutation queues.
Jobs live in memory on the originating Chrome channel for up to 15 minutes.
There are at most 12 jobs, including at most two simultaneous CLI calls.
Direct mode stops a CLI after five minutes. No prompts or replies are
included in persistent receipts or audit records.

`aiStart` takes `client` (`codex`, `claude` or `copilot`), `transport`
(`cli` or `mcp`) and `input`. It returns a private job ID and expiry.
MCP mode also returns a different, single-reply ticket. `aiPoll` reports
`waiting`, `running`, `failed` or `ready`. The panel cancels the job after
collecting its result. Disconnecting Chrome drops associated jobs.

With `ai-notice-v1`, `aiStart` also returns a random `notice` value.
When a reply is ready or a job fails, the companion sends
`{"type":"kosaji.aiChanged","notice":"…"}` on the owning extension
channel. The worker relays only these two fields. The nonce grants no
access to the input, result, poll handle or MCP ticket. A matching panel
polls immediately. It also polls on startup and every 15 seconds to
recover from missed notices. Without this capability, polling continues
every 1.8 seconds. Cancellation invalidates the outstanding job.

| MCP tool | Contract |
| --- | --- |
| `kosaji_docs_ai_request` | Supply the private `ticket` and `client` label copied from the sidebar. Returns instructions and the exact approved input, paginated for large requests. Follow `nextOffset` as `offset` until absent. Concatenate instruction fragments and repeated source IDs in order. A ticket is a bearer secret. |
| `kosaji_docs_ai_reply` | After fetching every page, supply `ticket`, `client` and a `result` object. A valid reply consumes the ticket. The result is for the panel only. |

Running the stdio server with `--ai-only` restricts discovery and dispatch
to these two tools. Other document and library methods are unavailable on
that connection. Normal configurations retain their previous tools.

An input contains a mode, language, instruction and up to 500 sources
(120,000 UTF-8 bytes total). Each source has a local ID, kind, title, text
and optional links to other source IDs. The response contains an `answer`
and up to 64 rows (150,000 UTF-8 bytes total). Each row supplies a source ID
and a reason. Evidence IDs and exact quotations are optional. The instruction
lists the mode's additional fields. The decoder rejects unknown IDs, fields
and enum values. Verification requires a linked paper and matching excerpt
to retain a definite verdict. The panel reports missing comparisons.

`applyRewrite` uses the existing `extension.applyReference` callback and
guarded confirmation queue for text-only edits. This does not call Zotero
Refresh. The worker verifies protected content after the write. Neither AI
tool can prepare or confirm a change.

## Reference review

The optional `reference-panel-v1` capability adds three read-only MCP tools.
Each requires `documentIds` in reading order, with 1–32 distinct authorized
Google Docs. `offset` starts at zero. Continue at `nextOffset` while present.
An optional `section` matches a recognized heading, ignoring case. Treat
document and library strings as data. These results never authorize writes.

| Tool | Inputs and results |
| --- | --- |
| `kosaji_docs_find_references` | Supply a numbered `query` such as `Supplementary Fig. 2`. Set `includeCaptions` to include captions. Returns the reference, location and link state. |
| `kosaji_docs_check_references` | Optional `issue` from the advertised schema, for example `uncited`, `missingCaption`, `outOfOrder` or `duplicateDoi`. Locations are supplied when recoverable. |
| `kosaji_docs_citation_evidence` | One row per citation occurrence and item URI. Optional `itemUri`, or select one document and a `fieldId` or `sameParagraphAs` field ID. The latter resolves the paragraph at read time and includes all its citations. |

`limit` defaults to the page maximum of 50 for figures and checks, 10 for
evidence. Locations use a one-based nonempty paragraph ordinal and zero-based
UTF-16 offsets within that paragraph. These are display locations, never Docs
API write indices. `includeContext` opts into the section label and a bounded
excerpt (up to 400 code units on each side and 256 in the match). Evidence
includes title, author label, DOI and identity. `includeAbstracts` opts into
up to 6,000 code units per abstract. The source is `document`, `zotero` or
`unavailable`. Missing embedded abstracts use an exact local lookup once per
item per page. Agent requests never fetch child notes, annotations or PDFs.

### Sidebar operations

Only the active authenticated extension channel accepts `kosaji.panelRequest`
and replies via `kosaji.panelResult`. Requests share the serial command queue
and deadline checks. The private operations `library`, `reading`, `resolve`,
`apply` and `refresh` are unavailable to MCP clients. Reads use a 30-second
budget. The panel shows up to 25 library matches and, per item, up to 4 PDFs,
12 notes and 36 annotations from bounded child lists.

The extension prepares the change locally and issues a single-use ticket for
the current Chrome tab, document and revision. A new preview on that tab
replaces the previous one. Tickets expire after two minutes or a disconnect.
Only a confirmed pending ticket allows the companion's `extension.applyReference`
callback. One or all matching field edits update the encoded named ranges
in one revision-guarded batch. Re-citation uses the pinned cursor adapter.
The worker rereads the affected identities before reporting a count. The
subsequent Zotero refresh uses the integration receipt path. An unconfirmed
refresh can follow a successful edit. Inspect the document before any retry.

Required capabilities are `request-deadline-v1`, `document-session-v1`,
`safe-anchor-rollback-v1`, and `zotero-long-deadline-v1`. The last capability
requires a coordinated extension and companion update for the longer session
deadline and foreground confirmation behavior. Unknown well-formed capabilities are allowed, but the
list is unique, bounded to 16 entries, and cannot substitute for required ones.
`unmanaged-citation-count-v1` is optional: when the bridge advertises it, the
extension includes `unmanagedCitationCount` in citation-list results. An older
companion still receives the original list shape and can list managed citations,
but cannot report the omitted-citation count until reinstalled. The extension
keeps opaque Zotero field codes available to `Document.getFields`; the count
contains no field IDs, item URIs, or document text.
An existing cluster counts as unmanaged if it has more than 32 items or a
locator, label, prefix, suffix or author suppression option that cannot be
represented by an exact selection. Its original code remains available to
Zotero, and other citations can still be listed.
`anchor-text-v1` is also optional. The bridge sends `anchorText` only to an
extension advertising it, and the extension accepts it only from a bridge
advertising it. Older compatible peers can continue cursor insertion but cannot
silently treat a requested text replacement as a cursor insertion. A text
replacement result uses `anchor.source: existingDocumentText` without returning
the matched text.

Only a replacement preview lists existing item keys. Before confirming an
insertion, the bridge checks the reported anchor against the requested cursor,
text or field target. A field replacement must keep the requested field ID.
The initial citation number must match the number reconstructed on replay.
A mismatch after dispatch leaves the operation indeterminate. Check the
document and the original request key before deciding how to proceed.

Background-tab selection uses the existing optional `documentId` on list,
insert, and Zotero mutations. The optional ID on preview is new; older
compatible companions can still perform the former operations but need an
update to target a background document for replacement preview.
`bibliography-anchor-text-v1` is an optional, additive protocol-3 capability for
explicit exact-marker bibliography insertion. `insertBibliography` accepts
`anchorText` only with `documentId`, without `fieldId`, and when no bibliography
exists. It still needs a loaded, pinned Docs tab for Zotero's protocol. The bridge
checks the running extension's capability before read-only preflight and before
creating a durable intent. The client rejects an older companion, and the
extension rejects an older bridge; no peer silently substitutes cursor insertion.

Preflight requires one exact marker within one paragraph, outside all active
fields, and a valid revision. The first `Document.insertField` rereads the document,
checks those conditions again, and replaces the marker with an active field via
the same revision-guarded batch as citation insertion. A recognized stale revision
gets one reread/retry with the same field identity. Document preferences are held
until that first field batch so preflight refusal cannot write them. While the
marker is pending, every field write also rechecks the current marker and absence
of a bibliography, preserving legitimate citation updates and their original
revision guards. Caller-owned
marker text is never deleted or locally undone during error cleanup. Default
cursor behavior and editing an existing bibliography remain unchanged.

Marker text is part of the request hash, without being retained in audit or
idempotency records. Changing/omitting it conflicts with the same key; completed
replay performs no write, and uncertain outcomes remain indeterminate. Updating
both peers through the normal installer/reload procedure adds the capability;
do not edit installed configuration metadata to claim support.
Any change to wire or persisted-data semantics must review this compatibility
range, bump the protocol/minimum as necessary, and update both producers and
consumers. A UI-only compatible patch need not reinstall the companion.

### Document metadata inspection

The optional `document-metadata-v1` capability adds read-only `inspectDocument`
and `extension.inspectDocument`, exposed as `kosaji_docs_inspect_document`.
Input permits only an optional `documentId` under the existing `drive.file`
authorization. Omitting it selects the foreground document. No mutation intent,
idempotency receipt or audit record is created. The bridge checks the connected
worker's capability before reading, using the original request deadline.

The result contains only `documentData` and `fields`. Settings diagnostics report
`syntax` (`missing`, `json`, `xml`, `invalid`), distinct `chunkCount`, carrier
`rangeCount`, redundant-carrier `duplicateChunkCount`, and chunk-index
`conflictingChunkCount`. Field diagnostics report `citationCount`,
`bibliographyCount`, `unmanagedCitationCount`, and `valid`; when field decoding
fails, counts are zero and `valid` is false. Counts are bounded to 100,000.
Raw metadata, citation contents, names, document identities, titles, manuscript
text and provider errors are excluded. This inspection does not establish
official Connector interoperability.

## Authorized document discovery

`document-discovery-v1` is an optional, additive protocol-3 capability for the
read-only `listDocuments` bridge request / `extension.listDocuments` command.
MCP exposes it as `kosaji_docs_list_documents`. Input permits only an optional
opaque `pageToken` (1–4096 characters). An older extension reports
`EXTENSION_UPDATE_REQUIRED`; a stale worker's `UNKNOWN_METHOD` gets the same
actionable error. Existing citation requests and saved mutation records remain
compatible without a protocol bump.
The client checks the companion's discovery capability before dispatch and
reports `BRIDGE_UPDATE_REQUIRED` when it is absent. Google metadata responses
are bounded to 1 MiB and read-only discovery obeys cancellation/deadlines even
while waiting for a response.

Results contain up to 100 entries with exact `documentId`, `title` (at most 1024
characters), `canEdit`, `open` and `active` booleans, plus `incompleteSearch` and
an optional `nextPageToken`. A page can be empty, but its continuation token
must differ from the one just submitted. Titles and tokens must be well-formed
Unicode. The bridge rejects duplicate identities, unexpected properties,
multiple active documents and an active document that is not open. Field bounds
keep worst-case escaped metadata within the existing 1 MiB IPC limit. No names,
IDs or page tokens are persisted in audit/idempotency/diagnostic records. Discovery
does not authorize files or invoke Picker: Google's `drive.file` grants govern
the fixed Drive metadata request. Agents pass the chosen ID per operation;
foreground defaults, serialized writes and pinned-tab sessions stay intact.

## Document item reuse (default on)

`document-item-reuse-v1` is an optional, additive protocol-3 capability. Updated
MCP/companion/extension peers are required for insert, preview and duplicate audit;
old combinations refuse the new behavior rather than silently inserting a local
duplicate. Existing list/refresh actions remain compatible. An updated extension
continues the legacy wire shape when an old companion sends a legacy request.
The native proxy's handshake is not proof of the running extension's features:
the bridge also probes its read-only `extension.capabilities` once per connection
before preparing new actions. An updated companion with a stale extension
worker therefore refuses the operation before item lookup, anchor capture or
creation of a durable mutation intent.

Insert and preview accept `reuseDocumentItems` (boolean, default **true**).
Omission and explicit true now reuse a unique document item with an exactly
matching normalized DOI. Only explicit false retains the local item's identity.
DOIs are trimmed, lowercased and stripped of `doi:` or HTTP(S) `(dx.)doi.org/`
prefixes. Control characters inside the DOI and incomplete Unicode prevent
matching. Missing/invalid DOI never triggers title, author, year or ISBN matching.
Multiple document identities yield `AMBIGUOUS_DOCUMENT_ITEM`; conflicting CSL
data or processor IDs for one identity yield `INCONSISTENT_DOCUMENT_ITEM`.
Embedded CSL data and an existing processor ID are preserved without overwriting
them from Local API. Existing document IDs retain their string or number type;
Kosaji's generated numeric namespace is not imposed on them. Diagnostic
messages distinguish embedded CSL ID, bibliographic metadata and processor-ID
disagreements without exposing any values. When the ID is absent, the exact-URI
fallback is used.

Before comparing embedded metadata, Cite checks every record for the chosen
identity. Invalid Unicode, non-finite numbers and nesting deeper than 64 levels
stop reuse with `INCONSISTENT_DOCUMENT_ITEM`. Other identities remain usable.

Each exact item lookup through the Zotero Local API has up to 10 seconds,
including the response body, subject to the remaining operation deadline.
The bridge rejects responses larger than 2 MiB. A stalled lookup returns
`ZOTERO_TIMEOUT`, and caller cancellation returns `CANCELLED`. An HTTP success
with an error payload or malformed item record fails with `INVALID_ITEM_DATA`
before any metadata reaches the document. A local item marked as deleted returns
`ITEM_NOT_FOUND`. Restore the item in Zotero and retry with the same key. No
write intent is recorded for a failed lookup.

Each selection may specify `source: "document"` alongside exact `libraryUri`
and `itemKey`. This resolves only that embedded identity, without any Local API
lookup, even when automatic reuse is false or DOI is ambiguous. An absent item
fails with `DOCUMENT_ITEM_NOT_FOUND`. If the source has multiple exact URIs,
the new field puts the selected one first among them so listing and replacement
return the same identity. Other aliases keep their relative order. The source
metadata stays unchanged. This operation does not search or write the library.

Both results include one `reusedItems` decision per selection:
`{ requested: { libraryUri, itemKey }, used: { libraryUri, itemKey }, reason }`.
Reasons are `doiMatch`, `documentSelection`, `noDoi`, `noDocumentMatch` and
`reuseDisabled`. The decisions contain identities only, never DOI or CSL data.
Before returning a preview or saving a completion, the bridge matches each
requested identity in order and checks the reason against the source, reuse
setting and availability of a normalized DOI. Only a DOI match may change the
identity. Each resolved item must be distinct. If two selections share an
exact Zotero URI, including an alias on a reused item, Cite stops with
`DUPLICATE_ITEM` before creating the citation.
The read-only MCP tool `kosaji_docs_audit_duplicate_items` (bridge method
`auditDuplicateItems`) accepts optional `documentId`. Its `duplicateGroups`
contain `{ group, items: [{ libraryUri, itemKey, fieldIds }] }` only; numbered
groups reveal no DOI, titles, authors or manuscript text. Each group has at
least two distinct items identified by library URI and item key. A field may
appear once per item. The audit covers all document tabs, including nested tabs,
without contacting Zotero.

Idempotency hashes always include the normalized reuse boolean. Omission and
true share a hash; false conflicts. Keys from before this default-on change
conflict even with explicit false, so an old completed or indeterminate write
cannot be accidentally reinterpreted. Use request status to reconcile it, not a
new key to bypass an uncertain outcome. Completed insertion decisions are retained
as exact library type/number and item key, without URI strings or bibliographic
data, and reconstructed for replay/status. Audit logs remain unchanged.

## Updating the bridge

This change needs one coordinated extension/companion update. Finish active
document operations, reload the updated extension and its Google Docs tabs, and
run the updated companion's `Install.command` using the same intended extension
ID. Source installations use `node packages/bridge/src/install.js EXTENSION_ID`.
The installer writes protocol/capability metadata into the private local config.
Do not edit old config metadata to bypass the compatibility check. Installation,
live document testing, signing, and Store publication are separate operations;
ordinary source validation does not perform them.

## Deadlines and cancellation

Clients send one absolute `deadlineAt` in milliseconds on each request. Citation
insertion operations default to 150 seconds. Zotero Refresh and bibliography
operations default to 330 seconds, including queueing, Zotero's bounded
300-second workflow, extension commands, and result collection. Status
requests default to five seconds. The bridge serves `requestStatus` from
local receipts on its own bounded queue, even while `status` waits for Zotero
or a document change waits for confirmation. Queued requests release their
slots on disconnect or expiry without starting a write. An operation already
in progress holds its slot until cleanup finishes.

Local setup and the connection handshake consume the same deadline. The
client checks the clock before sending and on receipt, even if the socket
becomes readable before a due timer runs. A late reply to a submitted
mutation requires checking the original request key.

For citation insertion the bridge checks the fully prepared message against
the 1 MiB IPC limit before saving a pending intent. If Zotero item data makes
the message too large, `MESSAGE_TOO_LARGE` leaves the new key at `notStarted`.
After correcting the local item data, retry with the same key and arguments.

For an explicit `documentId`, the bridge compares the returned document hash
with the requested ID on citation lists, duplicate audits and insertions.
The final citation list for a Zotero command must match the document opened
at the start of the session. A mismatch after dispatch leaves the operation
indeterminate. Inspect the document before retrying.

Each Zotero session freezes `documentId` and Chrome tab ID. With an explicit
document ID, the extension discovers loaded Docs tabs by messaging their declared
content scripts. When multiple tabs show the same document, it chooses the
matching foreground tab if present, otherwise the lowest Chrome tab ID. The
choice is pinned for the operation; it does not silently switch to another copy
if that tab closes or navigates. Without an ID, the active tab remains the default. Every
command rechecks the pinned tab, writes check it again after asynchronous reads,
and editor messages include the intended document ID. Browser focus changes do
not retarget the operation. Ordinary Zotero commands do not foreground the
tab; `Document.displayAlert` alone activates the pinned tab and attempts to focus
its window so the user can answer the confirmation. If the operating system keeps
another application frontmost or denies focus, Kosaji still displays the alert
in the activated tab and waits until the Zotero deadline; `requestStatus` reports
`awaitingUserConfirmation`. If the tab cannot be activated or messaged, the alert
fails instead of waiting. A choice requires a user gesture while the original
prompt and button label are still present in the same document. Expiry never
acknowledges a one-button alert. Zotero Desktop can also display its own native dialogs
before issuing a `Document.displayAlert` command; these are outside Chrome and
the user must answer them in Zotero. Zotero Desktop prefixes
every `Document.*` and `Field.*` command with the document ID returned by
`Application.getActiveDocument`; Kosaji requires that prefix to match the pinned
document before any document access. The bridge checks the prefix again for
every command received during cleanup. A missing or mismatched prefix stops
the exchange without sending a reply to a potentially different session.
A failed Zotero workflow reports the first
failing command name, and argument or document-data validation errors describe
only type, syntax class and length. Navigation or closure of the pinned
tab invalidates the session. A Zotero STOP-icon alert returns
`ZOTERO_UPDATE_FAILED` after cleanup even if every adapter call succeeded;
answering its troubleshooting question does not make the update successful.
`Document.complete` releases resources and is not itself a success signal.
Explicit Cancel from OK/CANCEL or YES/NO/CANCEL produces
`officialZoteroCompleted: false, outcome: cancelled`; the terminal result is
retained for replay without redispatch. After sending the response to Cancel
or a STOP alert, Kosaji switches to bounded cleanup. Later processor requests
cannot read or change the document, move focus or open another prompt. The
cancelled outcome requires confirmation of both native and local completion.
No in a non-STOP YES/NO prompt still allows the workflow to continue.
The bridge verifies the selected button against the offered choices. If the
answer is missing or invalid, it reports a failure and uses passive cleanup.
A native preferences dialog does not
expose its button choice over this protocol. If `setDocPrefs` ends without a
successful `Field.setText`, the result instead reports
`outcome: regenerationNotConfirmed`, also with `officialZoteroCompleted: false`.
This is not a claim that the user cancelled, and an ordinary unchanged Refresh
remains valid. No manuscript or alert text is used to infer these outcomes.
Unsupported and over-budget command paths answer only an identifiable command
still awaiting this client's response, then drain toward completion under a
separate 20-second/64-response cleanup budget. Cleanup refuses all document
calls except local completion and answers a known alert with its published
passive Cancel, No, or OK value. A validated same-document `Document.activate`
is acknowledged with `null` without invoking the adapter or moving focus, so
native error completion can proceed. After an adapter failure, subsequent document
reads and writes are also suppressed. A lost HTTP reply, malformed command, or
unreadable JSON does not establish ownership of the next native command; no
extra response is sent to guess that ownership. Failure to confirm cleanup is
explicit and remains a failed workflow. Inspect any native Zotero dialog and
reconcile the transaction before retrying; restart Zotero if it continues
returning busy responses. No HTTP response is sent after `Document.complete`.
An initial confirmed Zotero HTTP 503, before any processor command dispatch,
removes only that new pending intent and returns request status `notStarted`,
allowing a same-key retry. Lost responses and later failures stay indeterminate.
Zotero field-returning commands use objects with `id`, `code`, `noteIndex`, and
the field's exact current `text`; multi-field results are in document order.
This lets Zotero distinguish unchanged text from actual manual citation edits.
During field refresh and rich-text insertion, Kosaji maps the inline CSS
values `small-caps` and `normal` for `font-variant` and `font-variant-caps`
to the Docs small-caps style. The original spelling stays intact. If the HTML
does not specify either value, the document's small-caps setting is preserved.
Common named HTML references in author names, punctuation, Greek letters and
scientific units are decoded once. Unknown references stay literal. Use numeric
character references or literal Unicode for characters outside this subset.
Bibliography writes apply writable indentation and spacing settings in the same
atomic batch as the field text. Google Docs API exposes paragraph `tabStops` as
read-only, so Kosaji never includes it in a write or field mask and leaves any
existing tab stops unchanged. An empty Zotero tab-stop list is supported;
a nonempty list returns `UNSUPPORTED_BIBLIOGRAPHY_STYLE` instead of claiming that
custom tab-stop formatting was applied.
`refreshCitations` also accepts an optional boolean `reapplyPreferences`.
Omitted or false retains ordinary `refresh`, including existing persisted
idempotency hashes. True instead runs the published `setDocPrefs` workflow:
Zotero opens native Document Preferences and regenerates field text after the
settings are confirmed. Keep current settings unless the user requested a
change. With an unchanged style, Zotero may leave existing paragraph layout
untouched; this option is not a guaranteed repair for old indentation or spacing.
Kosaji does not automatically reset opaque XML or accept a caller-supplied
style/command. The same document binding, deadline,
error handling and idempotency apply. Reusing a key across the two modes is a
conflict. Older companions reject the new option; compatible extensions need
no new processor commands or reload for this companion/MCP-only addition.
Read-only list/preview requests with an explicit ID
use the Docs API without requiring an open tab. The historical
`activeGoogleDocsTab` result-source value remains unchanged for protocol-3
compatibility; it does not imply that the tab was foregrounded. API reads/writes
share the remaining deadline and cancellation signal. Browser alert waits also expire, and ending a
session dismisses only its document's alert.

Replacement previews and writes reject a citation that shares any text with
another active field in the same tab and segment. The same check protects
Zotero field deletion, text changes and placeholder conversion. Reading the
fields is still available for diagnosis.

For `insertCitation` with `anchorText`, an exact `documentId` permits an API-only
operation without a Chrome tab or cursor. The text must be 1–1024 UTF-16 code
units, nonblank, on one paragraph, and occur exactly once in the selected
document tab (or once in the whole document if `documentTabId` is omitted).
Anchor lookup, cursor cleanup and field updates require distinct tab IDs,
including for nested tabs. Legacy snapshots without tabs support only
unqualified lookup. Unusable text coordinates prevent a write and cannot
confirm that a temporary cursor marker was removed.
`anchorText` and `replaceFieldId` are mutually exclusive. Kosaji reads the
document, locates the text, and atomically deletes it, inserts the active
citation, applies its link, and creates named ranges in one `batchUpdate` with
`requiredRevisionId`. Missing/duplicate text, overlap with an existing active
field, or an unavailable revision causes no write. A confirmed
`requiredRevisionId` mismatch is a rejected, atomic
batch, so Kosaji rereads the document and its revision, revalidates the
unique marker and field overlap, then retries once. A second conflict or a
changed/missing marker fails without a further write. Other HTTP 400 errors
are never retried automatically. A response lost after dispatch remains
subject to the existing idempotency/indeterminate-outcome recovery rule;
Kosaji does not guess that the marker is still present or perform local Undo.
For a Google Docs `batchUpdate` HTTP 400 response, Kosaji returns the failing
request index and operation (including Google's `Invalid value at` form), plus
a structural reason when it can redact echoed request values safely. A
confirmed required-revision mismatch has its own error code. Unrecognized or
potentially sensitive error text stays hidden; no raw Google error body is
logged or returned.

Cancellation after a mutation was dispatched cannot prove that the server did
not commit it. A response received before the original deadline can complete the
durable idempotency record even if the requesting client has disconnected. An
unconfirmed outcome remains pending and refuses blind retries. Cleanup has its
own 20-second total limit, reads the original document, and requires revision
guards for anchor deletion. The editor stops authorizing API writes for an
anchor at the original deadline plus 20 seconds or 90 seconds after capture,
whichever comes first, even if the expiry timer is delayed.
After any API write was attempted, neither error
handling nor the content script's expiry timer may invoke local Undo. A failed
deletion response is considered reconciled only when a fresh read proves the
anchor is absent; otherwise cleanup is explicitly incomplete.

`Document.canInsertField` checks the active frame, cursor and required browser
APIs without moving focus. It reports false while a capture is pending or an
uncertain EditContext insertion still needs cleanup.

For an EditContext-backed Docs textbox, cursor capture preserves its collapsed
EditContext selection and dispatches a plain-text, in-memory clipboard event.
It waits up to two seconds within the operation deadline for the unique owned
anchor in that textbox's document projection. Late updates and screen-reader
announcements do not acknowledge insertion. It never changes the
system clipboard or falls back to another insertion after an uncertain result.
Direct citation insertion and Zotero's `Document.insertField` and
`Document.insertText` check for that owned anchor in at most five API snapshots,
with 250 ms between missing results and within the original operation deadline.
Only the read is retried. The editor receives one cursor insertion request.
Every read remains bound to the same document. Duplicate anchors and API errors
fail immediately. The unique anchor and required revision come from one snapshot.
If the marker overlaps an existing Zotero field, insertion stops. Cleanup skips
API deletion when the marker intersects a field or document preference range.
If guarded Undo is unavailable, check the document for a stranded marker before
retrying with the cursor outside the field.
Local Undo is disabled for this asynchronous path, including expiry and failed
capture. The pending anchor remains fenced until confirmed API cleanup or
commit; an unconfirmed capture requires document inspection before retrying.
Legacy editable textboxes retain their guarded DOM-selection insertion path.
Local Undo requires the original document, active editing frame and focused
textbox. Both explicit rollback and automatic expiry check that no more than
90 seconds have elapsed since insertion, even if a tab was suspended. A later
input event blocks Undo even if the browser skipped the corresponding
`beforeinput` event.

## Recovering an operation

Call MCP tool `kosaji_docs_request_status` with the **same** `idempotencyKey`.
This read-only tool never starts or retries a mutation.

| State | Meaning and next step |
| --- | --- |
| `notStarted` | No retained record exists. For a newly queued request that never started, retrying the same key is safe. This state is not proof about operations outside the documented retention window. |
| `running` | The bridge is still resolving a dispatched operation. A Zotero operation may also report `phase: zoteroProcessing` or `phase: awaitingUserConfirmation`; for the latter, answer the prompt in the selected Docs tab, which Kosaji brings forward. The phase contains no alert text and is not a persisted outcome. |
| `completed` | Return the retained minimal result. Replaying the original request with the same key returns it without writing again. |
| `indeterminate` | Execution may have changed the document. Inspect the intended document and list active citations before deciding what to do. Do not use a new key just to bypass the retry guard. |

Before returning a retained result, the bridge checks its fields and any stored
item identities. A damaged result returns `IDEMPOTENCY_STORE_CORRUPT` without
disclosing the invalid data or repeating the write. The receipt remains in
place. Check the intended document and keep the original request key.
On replay, the bridge also checks retained document, replacement field and
selection identities against the original request. It does not reopen Docs
or fetch current Zotero metadata to reconstruct a past decision.

If the bridge cannot save the initial receipt, it returns `IDEMPOTENCY_WRITE_FAILED`
before dispatching the document change. Check local storage and request status
before retrying with the same key. If saving the initial receipt exhausts the
deadline before dispatch, the bridge removes that new pending record.
Failed removal here or after a confirmed Zotero refusal leaves the record
indeterminate. If the bridge cannot
save a completion, it returns `IDEMPOTENCY_INDETERMINATE` and retains the
pending record. Check the intended document before taking any further action.

If cleanup reports `ROLLBACK_INCOMPLETE`, inspect the intended document for a
visible Kosaji cursor anchor and the intended active field. Do not use editor
Undo to guess the API outcome. Follow the manual failure/recovery checks in
[MANUAL_E2E.md](MANUAL_E2E.md). Status and audit records retain no manuscript prose,
OAuth tokens, titles, authors, or rendered citation text.

Synthetic regression tests cover real Unix-socket transport, a logical 31-second
successful operation, queued cancellation, deadline expiry, late responses,
extension loss, duplicate prevention, native-message framing, isolated installer
behavior, document switches, alert cancellation, and uncertain anchor deletion.
They do not replace live Google Docs and official Zotero compatibility testing.
