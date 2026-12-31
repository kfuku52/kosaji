# Provenance

This document records the specifications, dependency reviews and interoperability evidence for Kosaji Cite.

## Clean-room statement

Kosaji Cite was independently implemented. Zotero's AGPL Google Docs, Apps Script, Connector, integration-test, and implementation source was not copied, adapted, translated, vendored, or inspected for implementation details.

The October 23, 2026 field-text performance fixtures were independently authored
from Kosaji's existing document model. They exercise synthetic UTF-16 text,
tabs, tables, headers, footnotes and nonmonotonic ranges without real documents,
library contents, third-party fixtures or additional dependencies. Native-frame
fixtures independently construct JSON payloads and byte splits using the existing
Kosaji transport model; they incorporate no external code or fixture.

## Specifications

| Source | Use | License or status | Accessed |
| --- | --- | --- | --- |
| [Zotero HTTP Citing Protocol](https://www.zotero.org/support/dev/client_coding/http_integration_protocol) | Transaction endpoints, word-processor command semantics, explicit `setDocPrefs` settings confirmation, plain-text field unlinking and placeholder conversion | Published interoperability documentation | 2026-10-01 |
| Zotero Local API and Web API v3 documentation | Exact item-key resolution and CSL-JSON retrieval | Published API documentation | 2026-07-29 |
| Zotero Google Docs user documentation | Official edit, refresh, bibliography, persistence, and style-change behavior | Published user documentation | 2026-07-29 |
| Google Docs API reference and named-range documentation | `documents.get`, `batchUpdate`, links, named ranges, tabs, and revision guards | Published API documentation | 2026-07-29 |
| [Google Docs batchUpdate reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate) and [request reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request) | Atomic grouped writes, `requiredRevisionId`, and paragraph-boundary deletion constraints for exact-text replacement | Published API documentation | 2026-09-29 |
| [Google Docs TextStyle and BaselineOffset reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#baselineoffset) | Valid `baselineOffset` values (`NONE`, `SUPERSCRIPT`, `SUBSCRIPT`) for citation insertion and rich-text style resets | Published API documentation | 2026-09-29 |
| [Google Docs TextStyle, OptionalColor and RgbColor reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#TextStyle) | Override link color/underline defaults; detach inherited links before setting a field URL to prevent changes to overlapping neighboring links; preserve text properties when removing links | Published API documentation; no implementation or example code copied | 2026-10-01 |
| [Google Docs InsertTextRequest and UpdateTextStyleRequest reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request#InsertTextRequest) | Reject characters Docs strips before computing UTF-16 ranges; explicitly preserve/reset style inheritance through field masks | Published API documentation; independent synthetic fixtures | 2026-10-01 |
| [WHATWG HTML preprocessing and character references](https://html.spec.whatwg.org/multipage/parsing.html#preprocessing-the-input-stream) and [HTML syntax](https://html.spec.whatwg.org/multipage/syntax.html) | Handle CR/CRLF, uppercase hexadecimal character references and slash-terminated void elements in the bounded rich-text adapter | Published standard; no parser implementation copied | 2026-10-01 |
| [Zotero LibreOffice wire protocol bibliography parameters](https://www.zotero.org/support/dev/client_coding/libreoffice_plugin_wire_protocol#document_setbibliographystyle) and [Google Docs ParagraphStyle reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#ParagraphStyle) | Convert relative first-line plus body indentation in twips into the complete Docs first-line indentation in points | Published interoperability and API documentation | 2026-09-30 |
| [MDN whitespace processing guide](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Text/Whitespace) | Distinguish HTML block-formatting whitespace from visible inline spaces when parsing bounded rich text | Published browser documentation; no example code copied | 2026-09-30 |
| [Published The Plant Cell citation style](https://www.zotero.org/styles/the-plant-cell) and [CSL bibliography spacing specification](https://docs.citationstyles.org/en/stable/specification.html#bibliography-specific-options) | Check hanging indentation and default single-line/one-extra-line entry spacing for the private manual layout correction | Public CSL data (CC BY-SA 3.0) and specification; no style, code or fixture incorporated into the product | 2026-09-30 |
| Google Docs authorization scope documentation | `drive.file` authorization boundary | Published API documentation | 2026-07-29 |
| Google Drive API scope guide, Google Picker web guide, and Google Cloud API-key restriction guide | Explicit per-file authorization, Picker OAuth token, developer key, project number, Docs view, `setAppId`, normal HTTPS web-origin requirements, and origin-level HTTP-referrer restrictions for cross-origin browser requests | Published API documentation | 2026-07-30 |
| [Google Picker web guide](https://developers.google.com/workspace/drive/picker/guides/web-picker) and [feature sample](https://developers.google.com/workspace/drive/picker/guides/web-picker-sample) | Current requirement to allow `https://docs.google.com/*` for the browser API key as well as the app origin; Picker uses a Google-hosted iframe | Published API documentation | 2026-09-29 |
| Google Apps Script Document service reference | Bound current-document feasibility harness, ranges, named ranges, links, and superscript text alignment | Published API documentation | 2026-07-29 |
| Chrome Manifest V3, Identity API, and Native Messaging documentation | Extension boundaries, `launchWebAuthFlow` callback handling, native host framing, allowed origins, and message limits | Published platform documentation | 2026-07-30 |
| [Chrome Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs) | Tab enumeration without broad `tabs` permission, content-script messaging to loaded background tabs, and discarded-tab behavior | Published platform documentation | 2026-09-29 |
| Chrome Web Store Manifest V3 requirements | Sandboxed remote-code boundary and review disclosure requirements | Published platform policy | 2026-07-30 |
| Model Context Protocol 2026-07-28 and 2025-11-25 specifications | Stdio framing, request metadata, compatibility handshake, and tool messages | Published protocol specification | 2026-07-29 |
| Citation Style Language documentation | CSL-JSON item data and citation locator concepts | Published specification documentation | 2026-07-29 |
| [CSL citation input schema](https://github.com/citation-style-language/schema/blob/master/schemas/input/csl-citation.json) and [CSL data input schema](https://github.com/citation-style-language/schema/blob/master/schemas/input/csl-data.json) | Preserve existing document-owned string or number processor IDs separately from Kosaji's generated numeric namespace; distinguish top-level CSL ID disagreement from bibliographic metadata disagreement without returning values | Published schemas (MIT); no schema file, implementation, example or fixture incorporated | 2026-09-30 |
| [CSL variable specification](https://docs.citationstyles.org/en/stable/specification.html#appendix-iv-variables) and [Google Docs TabProperties reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#TabProperties) | DOI-only document item reuse and sibling-indexed tab traversal; no source code or example fixture copied | Published specification/API documentation | 2026-09-30 |

## Multi-document selection and discovery

On 2026-10-02, multi-document selection and discovery were implemented from
the published [Picker MULTISELECT_ENABLED specification](https://developers.google.com/workspace/drive/picker/reference/picker.feature.multiselect_enabled),
[Picker setMaxItems reference](https://developers.google.com/workspace/drive/picker/reference/picker.pickerbuilder.setmaxitems),
[Drive files.list reference](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list)
and [drive.file scope guide](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).
Only the documented APIs were used; no sample or third-party implementation was
copied. Synthetic fixtures model multiple selected IDs, authorization-scoped
metadata pages, unloaded/background tabs, pagination and malformed callbacks.
These tests do not establish live grant persistence or real Picker behavior.

## Reference sidebar

The reference panel uses the [Chrome Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel),
the existing Docs tab and field model and the [Zotero Local API](https://www.zotero.org/support/dev/web_api/v3/local_api)
with [Web API item and child records](https://www.zotero.org/support/dev/web_api/v3/basics).
Identification of Cross Reference links uses observations of document-visible
fragment prefixes. Caption and label detection are independent heuristics.
The benchmark, linked document, note, annotation, project, sidebar and native round-trip
fixtures were written from scratch with synthetic identities and content.
No third-party extension implementation or source manuscript is included.

## AI sidebar

The protocol, local evidence ranking, structured response validation, guarded
paragraph edits and synthetic provider fixtures were written for Kosaji Cite.
No provider SDK, model weights or third-party implementation is bundled.
Direct adapters use fixed arguments based on locally installed CLI help and
the [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference)
and [Copilot CLI reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference).
MCP configuration follows the local Codex CLI, [Claude MCP](https://code.claude.com/docs/en/mcp),
[Copilot MCP](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)
and [VS Code MCP](https://code.visualstudio.com/docs/agent-customization/mcp-servers) formats.

Local reading uses [Zotero full text](https://www.zotero.org/support/dev/web_api/v3/fulltext_content)
and the [PDF page link format](https://forums.zotero.org/discussion/86980/quickly-create-a-open-pdf-link).
External catalog lookups follow [Crossref REST](https://www.crossref.org/documentation/retrieve-metadata/rest-api/),
[OpenAlex](https://help.openalex.org/api/) and [NCBI E-utilities](https://www.ncbi.nlm.nih.gov/books/NBK25500/).
The paragraph edit planner uses the [Docs text editing guide](https://developers.google.com/workspace/docs/api/how-tos/move-text)
and [request schema](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request).
Tests use local synthetic records, replies and temporary profiles. They do
not establish live service availability or scientific accuracy.

## Dependencies

There are no npm runtime dependencies. Node.js 22-or-newer built-in modules and
browser/platform APIs are used. TypeScript 7.1.2 is a development-only dependency
for strict JavaScript boundary checks. On 2026-12-27 we checked the npm metadata,
tarball integrity and distributed license for TypeScript and all 21 locked
optional compiler packages, including Android ARM64. All 22 license texts matched
the compiler's Apache-2.0 license. The compiler and its platform packages are excluded
from extension and companion archives. `npm ci --ignore-scripts` installs only
the locked tools. The license check allows exactly this reviewed version and
platform package set; new dependencies and GPL-family licenses still fail.
Sources: [TypeScript](https://www.typescriptlang.org/) and the
[official compiler license](https://github.com/microsoft/typescript-go/blob/main/LICENSE).

The macOS companion archive bundles a portable official Node.js executable so users do not need Homebrew or a separate Node installation. Packaging rejects launchers with non-system dynamic-library dependencies, labels the archive with its CPU architecture, and copies the matching upstream Node.js license to `Resources/THIRD_PARTY_NOTICES/Node.js-LICENSE`. The runtime and license default to the Node.js distribution used to run packaging; `KOSAJI_DOCS_NODE_RUNTIME` and `KOSAJI_DOCS_NODE_LICENSE` may select another matching distribution.

The automated license check rejects all other package dependencies until each
dependency receives an explicit license review and provenance entry.

## Compatibility observations

On 2026-10-13, Kosaji-owned source review found that ordinary citation insertion
recreated existing preference chunks and parsed/reserialized opaque JSON. The
repair preserves the stored JSON/XML bytes and avoids additional carriers.
Replacement carrier preservation and value-free inspection are independently
implemented from the published [Google Docs named-range schema](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#NamedRanges)
and [named-range request schema](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request#CreateNamedRangeRequest),
accessed on this date. All metadata and carrier fixtures are originally authored
synthetic data. No Zotero implementation, installed source, fixtures or internal
flag semantics were inspected or incorporated. These defects have not been
established as the cause of a runtime official Connector edit failure on a
disposable document; complete native interoperability qualification remains open.

Document item reuse on 2026-09-30 is independently designed from the user's
default-on plan and published CSL-JSON/DOI and exact Zotero URI data contracts.
It matches normalized DOI only, preserves document-owned embedded CSL and
processor IDs, and refuses ambiguity/inconsistency. The synthetic DOI values,
library numbers, identities and titles in its tests are authored by Kosaji;
none are from a manuscript, actual library, Zotero implementation or test suite.
The duplicate audit and reuse decisions expose exact identities only; DOI and
bibliographic data are not returned, logged or durably recorded. A live-copy
interoperability check is recorded separately after execution; automated tests
alone do not establish native Zotero interoperability.
The updated companion was also connected to a still-running older extension
worker on this date. Its native proxy advertised new capabilities, but the actual
worker rejected the read-only feature probe. Kosaji correctly reported
`EXTENSION_UPDATE_REQUIRED` before an insertion or durable mutation intent.
No manuscript write was made during that older-worker check.

After the human reloaded the extension on 2026-09-30, the read-only duplicate
audit succeeded on the user-authorized disposable manuscript copy. It returned
one numbered group containing two exact identities across three fields, with
73 managed citations, one bibliography and three unmanaged citations. The local
duplicate's automatic preview correctly returned `AMBIGUOUS_DOCUMENT_ITEM`.
The explicit document-owned selection returned `INCONSISTENT_DOCUMENT_ITEM`:
the same exact embedded identity had conflicting CSL data or processor IDs.
The combined safety error does not establish which of those two properties
differed. An independent preview of the other, retained local cluster item
succeeded with `noDoi` and its unchanged identity.

An ordinary Kosaji Refresh of that copy completed through unmodified Zotero
in approximately seven seconds, without an observed settings or confirmation
dialog. Citation and bibliography counts remained 73 and one. It did not resolve
the embedded inconsistency: the subsequent explicit preview was still refused,
and visual inspection still showed the two bibliography entries with distinct
author-year suffixes. No replacement was dispatched; the replacement and
post-replacement Refresh keys remained `notStarted`. The original manuscript
was not written. At that stage, successful replacement, post-replacement
processor-ID interoperability and duplicate removal remained blocked by the
inconsistent embedded identity; the check did not waive the refusal or clear
acceptance.

After the user authorized repair of that copy, a privacy-safe diagnostic
identified the difference as top-level embedded CSL item IDs only; bibliographic
metadata and processor IDs agreed. Each of the two existing fields was opened
with the official Connector and accepted without changing the selected item.
After both saves, the embedded-data disagreement was no longer reported.
The next refusal exposed a separate Kosaji validation defect: it imposed its
generated numeric namespace on an existing document-owned processor ID.
The published CSL input schema allows string or number IDs. Kosaji now preserves
those existing values and types while retaining full embedded-data consistency
and cross-item collision checks; local numeric generation is unchanged.
The new regression fixtures are independently authored synthetic IDs, not values
extracted from the copy. Automated checks passed with 259 tests and full validation.

After the human reloaded the corrected extension, preview succeeded. The first
replacement request was refused while the editor still had the old disconnected
content script. Its `DOCUMENT_TAB_NOT_FOUND` branch precedes document access or
writing, but its durable intent conservatively remained `indeterminate`.
Source inspection plus a fresh identity-only audit/list confirmed the unchanged
target identity, unchanged counts and still-present duplicate before any retry.
No uncertain request was replayed and no retained intent was edited or removed.
After reloading the copy's editor, a separate replacement succeeded, preserving
the unrelated local cluster item. Same-key replay and request status returned
identical retained reuse decisions without another document write.

The post-replacement ordinary Kosaji Refresh completed through unmodified
Zotero in approximately 15 seconds without an observed settings/confirmation
dialog, establishing interoperability of the reused document-owned processor ID.
A subsequent audit returned zero duplicate groups, with 73 managed citations,
one bibliography and three unmanaged citations. Original local-item previews
with omitted/true reuse both returned `doiMatch` to the document-owned identity;
explicit false returned `reuseDisabled` with the original local identity.
After editor reload, visual inspection showed one corresponding bibliography
entry and all three citations without duplicate-driven author-year suffixes.
The original manuscript was not written. The document-reuse copy acceptance is
passed; unrelated manual and release gates are not implied to pass.

The 2026-09-30 audit regressions and repairs use independent synthetic documents
with overlapping body/header/footer/footnote offsets, indexed parent/child tabs,
nested CSS resets, repeated explicit breaks and trimmed UTF-16 styling ranges.
No real manuscript data is incorporated. The published HTTP Citing Protocol
defines Cancel as zero for OK/CANCEL and YES/NO/CANCEL, and requires an error
response or completion to release transactions. Error-only bounded cleanup and
initial-503 retry tests use injected HTTP, never a deliberately stranded real
Zotero transaction. A black-box native preferences Cancel with an empty in-memory
synthetic document emitted preferences storage and resource completion without
any field-text regeneration. Because its button is not exposed over HTTP, this
path reports regeneration as unconfirmed rather than guessing cancellation.
Bibliography style commands are applied independently as well as with subsequent
text writes; synthetic tests cover the after-text and style-only ordering without
claiming that real Zotero necessarily uses those orderings.

The 2026-08-31 document-switch, deadline, disconnection, native-frame, installation,
and response-loss fixtures are synthetic Kosaji-owned test data. They use
isolated temporary directories, local Unix sockets, and injected Google/Zotero
interfaces; no third-party implementation source or user document was used.

The 2026-09-29 background-tab, duplicate-tab selection, focus-switch, and navigation
fixtures are also synthetic Kosaji-owned data. They do not establish that a
real background Google Docs editor accepts cursor insertion; that remains a
disposable-document manual gate.

On 2026-10-13, a read-only inspection of the live Chrome 155 Google Docs editor
in a disposable test document found a noneditable iframe `BODY` as the active
element while the existing collapsed selection remained inside its unique editable
`DIV[contenteditable="true"][role="textbox"]`. The old adapter focused `BODY`
and `execCommand("insertText")` failed before its Docs API field write. The
independent adapter now selects that unique editable textbox when the active
element is not editable, preserves the exact existing selection through focus,
and refuses missing or ambiguous textboxes or an out-of-editor selection.
Kosaji-authored fixtures cover those states and rejected-anchor recovery;
they do not establish successful live insertion with the rebuilt adapter.

Further read-only observation of the rebuilt cursor adapter in that disposable
Chrome 155 document found the real editable textbox focused, its selection
inside the textbox, and both page/frame focus true, while
`queryCommandEnabled("insertText")` was false and `execCommand` still refused
insertion. The cause is therefore not established as a browser-focus problem.
The explicit bibliography marker path independently reuses Kosaji's successful
exact-text citation field batch and the published Zotero citing protocol. New
synthetic fixtures cover marker uniqueness, existing fields, revision races,
capability refusal, request hashes and uncertain outcomes. The rebuilt private
explicit-marker path subsequently passed official bibliography insertion,
completed replay, Refresh and reload with both synthetic fixture items, as
recorded in the original compatibility notes. This does not clear the separate
production-package release gates or establish successful cursor insertion.

The 2026-09-29 exact-text replacement fixtures are synthetic Kosaji-owned
single-paragraph markers. They exercise unique/missing/duplicate matches and
revision-guarded batch construction; they do not claim live Connector validation.

On 2026-09-29, the real hosted Picker loaded file rows into Chrome's accessibility
tree but rendered a mostly blank dialog. Chrome DevTools reported that the hosted
page's `style-src 'self'` blocked inline CSS while Picker opened. This is a
Kosaji-owned browser compatibility observation; permitting inline styles on the
static Picker page restores Google-injected dialog styling without broadening its
script, connection, or frame directives.

The [Google Picker Action reference](https://developers.google.com/workspace/drive/picker/reference/picker.action)
documents `CANCEL`, `PICKED`, and `ERROR`, but no readiness callback. Kosaji
therefore offers an optional recovery control after the dialog opens instead of
forcibly timing out a user who is still choosing. Chrome's
[Identity API reference](https://developer.chrome.com/docs/extensions/reference/api/identity)
says `getAuthToken` handles cached-token expiration; Kosaji obtains the current
token again before its post-selection Docs access check.

Chrome's [runtime API reference](https://developer.chrome.com/docs/extensions/reference/api/runtime/)
specifies that `Port.onDisconnect` may set `runtime.lastError`, and Chrome logs an
unchecked-error warning if the callback does not read it. Kosaji reads the
error while clearing connection state and scheduling its existing retry; a
transient host exit alone does not establish a persistent bridge failure.

Google's [documents.get reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get)
states that `includeTabsContent=true` populates `Document.tabs` instead of the
legacy top-level content fields. Its [field-mask guide](https://developers.google.com/workspace/docs/api/how-tos/field-masks)
recommends requesting only needed fields for large documents. Kosaji's read
mask now requests the document ID, revision and tab-scoped content, retaining full
child-tab data to avoid dropping nested citations. The original HTTP 400 response
body was not available, so whether the old mixed mask alone caused that specific
failure remains unverified until a live read of the same document succeeds.

Kosaji checks each document read against the requested ID. It also checks the
updated document ID in the [batchUpdate response](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate)
before confirming a write. A missing or conflicting ID leaves the outcome
unconfirmed. Check the document before retrying. Synthetic tests verify that
Kosaji does not replay the update in this case.

The [Zotero HTTP Citing Protocol](https://www.zotero.org/support/dev/client_coding/http_integration_protocol)
requires `Document.getFields` to return every field ID and code in document order.
Kosaji therefore preserves opaque citation codes for Zotero even when it cannot
extract an exact user/group item URI for its own list or replacement actions.
Synthetic Kosaji-owned fixtures cover user-reported local-library URIs, absent
URIs, and a later exact URI in the same array; no real manuscript identifiers or
Zotero implementation source were used. The original manuscript remains an
unverified live compatibility case.

On 2026-09-29, a black-box run against unmodified Zotero Desktop 9.0.6 used
Kosaji's own citing client with an in-memory document adapter that logged only
command names and argument types and lengths. `Document.getDocumentData` arrived
as `[documentID]` and `Document.getFields` as `[documentID, fieldType]`, where
`documentID` equals the value returned by `Application.getActiveDocument`; the
published parameter tables list these commands without the leading identifier.
A live Refresh of a disposable copy of a user manuscript had failed with
`alert icon is invalid`; after Kosaji removed the leading identifier, the
`Document.displayAlert` arguments validated. Kosaji therefore requires and
removes the leading document ID on every `Document.*` and `Field.*` command and
rejects a mismatch before any document access. That `Field.*` commands carry the
field ID immediately after the document ID is covered by synthetic tests and
awaits confirmation by a completed live Refresh. While diagnosing the failure,
the agent also inspected Zotero Desktop's installed application code; no code,
fixture, or algorithm was copied or adapted, and the implemented behavior rests
on the black-box observations above.

On 2026-09-30, a live Refresh of the same disposable test copy displayed
Zotero's generic update-error prompt and then emitted `Document.complete`, with
no Kosaji adapter exception. A separate in-memory synthetic document reproduced
the STOP-icon (`0`), YES/NO (`2`) alert followed by cleanup. The published HTTP
Citing Protocol defines those numeric values and documents `Document.complete`
as resource release, not a success indication. Kosaji now reports
`ZOTERO_UPDATE_FAILED` for a STOP alert after performing cleanup, without matching,
logging, or returning alert text. Zotero's local error-report preview was read
without submitting it; it showed an undefined raw field code.

An in-memory adapter with a Kosaji-authored embedded CSL fixture confirmed that
Zotero Desktop 9.0.6 consumes `Document.getFields` as an array of objects with
`id`, `code`, `noteIndex`, and `text`, not the parallel arrays in the published
parameter table. With `text` omitted, the same unchanged synthetic citation
triggered a manual-edit caution; with its exact existing text included, Refresh
issued `Field.setText`, `Field.setCode`, and `Document.setDocumentData` and
completed without an alert. A separate synthetic bibliography command accepted
a single field object from `Document.insertField` and addressed its exact ID in
subsequent field commands. No real document or library was accessed by these
adapters. The cursor and placeholder-conversion producers now use the same field
representation; their non-null live interoperability remains a manual gate.
The document-data validator also preserves bounded Zotero `<data>` XML strings
as opaque preferences alongside previously supported JSON objects; synthetic
tests cover preservation through reading, insertion, and preference writes.

A later live Refresh on 2026-09-30 advanced through citation writes, then Google
Docs rejected the bibliography's atomic batch at `updateParagraphStyle`. Kosaji
had included `tabStops` in both the paragraph style and field mask, even for an
empty list. Google's [ParagraphStyle reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#ParagraphStyle)
marks `tabStops` as read-only. Kosaji now sends only writable indentation,
line-spacing, and paragraph-spacing properties. Empty Zotero tab-stop lists are
not sent; nonempty lists fail explicitly with `UNSUPPORTED_BIBLIOGRAPHY_STYLE`
instead of silently dropping requested formatting. Existing document tab stops
are left unchanged. Synthetic regressions cover the exact request shape, the
atomic text-plus-style batch, and the unsupported nonempty-list boundary.
The original failed batch was not treated as a successful Refresh; live
completion after the correction remains a manual gate.

The subsequent live Refresh reached the existing 300-second Zotero deadline;
the document still listed the same active-field counts afterward. Three read-only
list calls took 1.42–1.77 seconds each, including bridge overhead. Source review
showed that unchanged field codes were still being deleted and recreated after
each text update. Kosaji now skips `Field.setCode` only when the persisted code
is byte-for-byte identical, retaining the post-write snapshot for the next field.
Different codes still perform their actual revision-guarded write and invalidate
the snapshot. No deadline, field-text write, or failure condition was relaxed.

`scripts/benchmark-google-docs-refresh.js` uses Kosaji-authored synthetic fields,
an in-memory adapter and fixed simulated API latency, with a warmup and three
measured runs. On Node 22.13.0, `node scripts/benchmark-google-docs-refresh.js 73 10`
reduced document reads/writes from 146/146 to 74/73 (292 to 147 API calls).
Median synthetic elapsed time was 4.079 seconds before and 2.125 seconds after;
every run produced the same final-state digest covering exact field IDs, codes,
ranges, text and controlled rich-text styling. This is an offline comparison,
not a measured live before/after speedup or a completed release qualification.

After rebuilding source commit `696a986`, a fresh live Refresh of the authorized
disposable manuscript copy completed successfully in 261.374 seconds, including
native preferences and an in-tab slow-update confirmation. Automatic updates
remained enabled. The persisted request status was completed, and replaying the
same idempotency key returned the saved result without a second update. Reloading
the document preserved 73 managed citations, one bibliography and three unmanaged
citations. No document identifiers or manuscript/library contents are recorded.
This is a completed private unpacked-extension run, not a comparable performance
measurement or production-ID release qualification.

Visual inspection then exposed excess blank paragraphs and first-line outdents
in the bibliography. Kosaji-authored pretty-printed nested-block fixtures
reproduce the whitespace issue without manuscript data. The parser now discards
ASCII whitespace-only tokens adjacent to supported block tags while retaining
inline spaces, explicit breaks, nonbreaking spaces and literal text newlines.
The published wire protocol defines the first-line indent relative to the body
indent; the Docs request now adds both before converting units. Synthetic tests
cover positive and hanging indents, exact UTF-16 style offsets and the atomic
text-plus-paragraph-style batch. These synthetic checks alone did not establish
correct live layout; the subsequent private-document checks are recorded below.

In subsequent live checks, ordinary Refresh and Add/Edit Bibliography completed
without correcting an existing first-line outdent. Native Docs indentation
options confirmed the old -0.5-inch first-line setting. The published HTTP
citing protocol documents `setDocPrefs` separately from `refresh`. Kosaji now
offers explicit `reapplyPreferences: true` on Refresh to invoke that native
settings-confirmation workflow, without rewriting opaque document data or
changing the default command. The preferences mode has its own command-derived
idempotency hash, retains the existing document/deadline guards, and does not
accept arbitrary commands or style payloads. Kosaji-authored synthetic tests
cover mode selection, malformed flags, replay, mode conflicts and MCP discovery.
The installed companion completed this opt-in workflow in 157.594 seconds;
persisted completion and an idempotent replay without another dialog were
verified. Rich-text authors/body formatting was restored, but the unchanged
style retained the old paragraph indentation and double spacing. The option is
therefore documented as field-text regeneration, not guaranteed paragraph repair.

The authorized test copy's bibliography alone was then selected in the Docs
editor, with both section headings excluded, and its existing layout was
corrected: left-aligned first lines at the text margin, half-inch hanging body
indentation, single line spacing and 12-point space after entries. Published CSL
data and spacing defaults informed this manual correction; Zotero implementation
source was not inspected. A subsequent ordinary Kosaji Refresh completed in
6.523 seconds. Page reload preserved the corrected layout and bold/italic spans,
and field counts remained 73 managed citations, one bibliography and three
unmanaged citations. This verifies the private document's corrected state and
preservation path, not automatic migration of old layout or production-ID release
qualification. The direct Drive connector read was unavailable; no connector
write was attempted. No manuscript text, document IDs or library metadata were
added to this repository.

On 2026-07-29, a disposable Google Doc and disposable Zotero item were used with unmodified Zotero Desktop 9.0.6 and the official Zotero Connector.

Observed document-level facts:

- the rendered citation was linked to a Zotero Google Docs URL carrying a six-character field identifier;
- field data was stored in numbered `Z_F` named ranges;
- document preferences were stored in numbered `Z_D` named ranges;
- complete named-range names were bounded to 255 UTF-16 code units;
- the reconstructed field payload used the public `ITEM CSL_CITATION` data shape with item URI and embedded CSL-JSON;
- citation item processor IDs in official output were numeric and distinct from the durable Zotero item URI;
- the document payload recorded style, field type, note type, Zotero version, and data version.

The sanitized fixture at `test/fixtures/official-observation.sanitized.json` was created specifically for Kosaji from that disposable document. It contains no document ID, Google identity, Zotero account ID, real library data, OAuth token, clipboard token, private URL, or copied Zotero source.

Independent compatibility runs then created equivalent link and named-range
structures through the documented Google Docs API and Apps Script Document service.
Page reload preserved the structure. The exact deterministic nine-digit processor
ID derived by Kosaji passed official Refresh and Add/Edit Citation, participated in
an official bibliography, reflected a temporary metadata change, and survived a
Nature → APA 7 → Nature style round trip.

An earlier repeated-run result was discarded after obsolete test named ranges were
found to be a confounder. The final run first removed obsolete disposable-test
ranges, recreated the exact Kosaji field, and restored both the Zotero item and
Google Doc to their original disposable-test state. No conclusion about an
unbounded or ten-digit processor-ID space is drawn from the discarded run.

## Free manual companion distribution

The source-only packager, explicit setup command, and synthetic installation
tests were independently authored on 2026-09-08. They use Node.js built-in APIs
and the existing Kosaji installer; no third-party code or dependency was added.
The user supplies official Node.js separately. Apple documents
[Developer ID](https://developer.apple.com/developer-id/) and
[Gatekeeper behavior](https://support.apple.com/en-us/102445); Node.js publishes
its [macOS downloads](https://nodejs.org/en/download) and
[release checksums](https://nodejs.org/download/release/latest-v22.x/SHASUMS256.txt).
These sources were consulted on 2026-09-08. The separately downloaded official
Node.js 22.23.2 arm64 archive matched its published SHA-256, and its embedded
Apple-rooted Developer ID signature reported the Node.js Foundation team
`HX7739G8FX`. The setup verifies that publisher requirement and standalone system
dependencies before copying the runtime unchanged. It does not re-sign a binary,
download software, strip quarantine, or alter operating-system security policy.

## Bridge lifecycle regression fixtures

The bridge lifecycle tests use independently authored loopback socket peers and
synthetic messages, with credential access replaced in memory. Installer checks
execute only the early argument guard without filesystem or credential APIs.
They do not use Zotero source, real documents, identities, or credentials.

Citation insertion callers allow 150 seconds by default. Zotero Refresh and
bibliography callers allow 330 seconds, covering the 300-second citing
processor budget plus normal setup and result collection. Transport loss after submission
cannot prove whether an external write committed, so it returns
`OPERATION_OUTCOME_UNKNOWN`, not an ordinary timeout failure. The caller must
retry with the same idempotency key and arguments. Disconnected requests still
waiting in the daemon queue are skipped; already-running operations retain their
transaction cleanup and idempotency protection. This is not a claim that an
in-flight Google Docs request can be cancelled or rolled back on socket loss.

## September 2026 boundary regressions

- Google Docs InsertTextRequest documentation (https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request#inserttextrequest)
  establishes neighboring-style inheritance. The field/rich-text builders reset
  only their owned style properties before applying original synthetic HTML runs.
- Socket ownership and crash-recovery tests use temporary local paths and original
  Kosaji fixtures. The narrow Node crypto type declaration was written directly
  for the documented `timingSafeEqual` Uint8Array signature; no dependency was added.
- A synthetic 100-citation command sequence checks bounded protocol capacity. It
  does not derive from Zotero source or qualify the packaged-product manual gate.

## Feasibility CLI rendering regression

The superscript/default-rendering CLI fixtures were independently authored on
2026-09-22 using synthetic CSL-JSON and exact-key identities. They execute the
Kosaji generator and decode its own named ranges to compare visible styling
and embedded citation metadata. No Zotero code, real library records or document
contents were used; no dependency or new external compatibility claim was added.

## October 2026 cursor and native recovery regressions

On 2026-10-13, Kosaji consulted the published
[EditContext specification](https://w3c.github.io/edit-context/), MDN's
[ClipboardEvent constructor](https://developer.mozilla.org/en-US/docs/Web/API/ClipboardEvent/ClipboardEvent),
and [DataTransfer constructor](https://developer.mozilla.org/en-US/docs/Web/API/DataTransfer/DataTransfer).
Read-only inspection of a disposable Google Doc in Chrome 155 found an
EditContext-backed textbox whose DOM is a document projection, with a distinct
EditContext buffer and cursor. The legacy insertText command was rejected.
Original synthetic text dispatched through an in-memory plain-text clipboard
event appeared asynchronously in the textbox's actual document projection.
Its lingering screen-reader announcement was separately distinguished from
document content. The diagnostic text was removed and its absence in the
document projection was verified. No Google Docs implementation was inspected
or copied. Independently authored fixtures exercise bounded acknowledgement,
selection preservation, pending-anchor fencing and disabled asynchronous Undo.

Kosaji also reviewed only the published Zotero
[HTTP Citing Protocol](https://www.zotero.org/support/dev/client_coding/http_integration_protocol)
transaction, error, alert-button and completion contracts. No Zotero
implementation or third-party fixture was inspected or incorporated.
Kosaji-authored native-response and local-socket fixtures cover failed or
expired STOP dialogs, passive Cancel/No/OK cleanup, suppression of later
document calls after an adapter failure, 20-second/64-response bounds, late
callbacks, and ambiguous dispatch/HTTP/JSON replies. Cleanup answers only a
known command still awaiting this client's response; it never posts after
completion or guesses ownership after response loss. Unconfirmed cleanup is
explicit, initial confirmed 503 remains notStarted, and uncertain writes remain
indeterminate. These fixtures alone do not qualify a production package or
establish recovery in a real Zotero session.

An original, read-only synthetic document adapter against Zotero 9.0.6 exposed a
further completion command: after a known STOP alert received its documented OK
integer, Zotero requested a final same-document `Document.activate`. Returning a
second error there prevented completion. Recovery now validates that command's
empty or same-document arguments and acknowledges it with the published `null`
result without a document call or focus change. The original timeout, foreign
document rejection and unknown-response ownership rules remain intact. With the
correction, the real native STOP deadline test reached `Document.complete`, and
the next native transaction completed its error handling without restarting
Zotero. These synthetic native transactions made no Docs or library writes.

Live cursor capture also exposed a browser-to-Docs-API synchronization race: the
owned anchor appeared in the textbox before the first API snapshot, and a later
API snapshot allowed guarded cleanup. Cursor writes now use bounded read-only
checks for the unique owned anchor and preserve the snapshot's required revision.
No write, cursor recapture or uncertain-outcome replay is retried by those checks.

## October 2026 local JSON line-channel performance fixtures

The line-channel benchmark and fragmentation, UTF-8 size-boundary, surrogate,
listener-failure and synchronous-reentrancy regression fixtures were authored
independently by Kosaji on 2026-10-23. They use synthetic local JSON messages
and fake sockets only, without third-party code, user content, credentials,
Google Docs or Zotero access. They preserve the existing 1 MiB per-line limit
and failure behavior and make no live interoperability claim.

## October 2026 citation-item reuse performance fixtures

The experimental DOI normalization matrix and citation-item reuse fixtures were
authored independently by Kosaji on 2026-10-23. They use synthetic bibliographic
metadata and item identifiers, without an actual document, library, credentials,
third-party implementation or copied dataset. They compare exact output against
a selected local Git revision and measure local CPU and wall time only. These
experiments were rejected after compatibility and mixed-input performance review;
no citation-item reuse implementation change was retained.
