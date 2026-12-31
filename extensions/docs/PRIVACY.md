# Privacy

Kosaji Cite processes Google Docs and Zotero data for citation actions, searches and optional AI reviews you initiate. There is no Kosaji document server, telemetry, advertising, or analytics.

## Scope and single purpose

Kosaji Cite helps you review scientific manuscripts, find and maintain citations, and check references in Google Docs. Kosaji Cite is not affiliated with or endorsed by Google, Zotero, or the Corporation for Digital Scholarship.

## Find in document

When you use quick Find on a supported Google Docs page, the content script reads the search field and displays Docs' match count. It passes an escaped search pattern to the same tab's Find controls to match both ordinary and nonbreaking spaces. This works even on documents you have not selected in Picker. Kosaji does not read the document body for search, save queries, send them to the companion or make network requests for this feature.

## Reference sidebar and projects

The `sidePanel` permission displays the reference navigator beside the current tab. Opening it reads the active authorized Google Doc. Loading a project or refreshing a scan reads the selected documents through the Docs API. The index of titles, paragraphs, headings, links, figure labels, citation data and embedded abstracts stays in extension memory. A jump sends a short excerpt to the corresponding Docs tab’s Find controls. Clicking a visible Zotero citation can pass its field and document IDs to the extension to select the matching entry. The content script does not receive the index or the local library.

Saving a project stores its name and ordered Google document IDs in the extension’s local browser storage. The name is the label you enter. Project storage excludes document titles retrieved from Drive, prose, queries, tokens, citation metadata and Zotero notes. Use **Manage** to remove a project. This neither deletes files nor revokes Google permissions. Each load still requires access to every selected file.

## Data used temporarily

The token and document content are used in memory for the requested operation and are not written to Kosaji audit or diagnostic records.

- The active or explicitly selected Google document ID and tab.
- Names and edit capabilities of authorized Google Docs, returned to the sidebar or a requesting agent for document selection.
- A short-lived cursor anchor and active-field metadata.
- Exact Zotero library and item keys and citation options.
- Citation metadata needed for the requested active field.
- A short-lived Google OAuth token managed by Chrome.

## Data stored locally

The macOS companion stores only operational records on the user's computer:

- operation type, time, result status, and a non-content audit ID;
- a one-way hash of the Google document ID;
- exact Zotero item keys used for the operation; and
- an idempotency-key hash used to prevent duplicate writes.

Audit and diagnostic records exclude manuscript prose, rendered citations, titles, authors, document URLs, OAuth tokens, Zotero library contents, and personal identities. The local bridge capability is kept in the macOS Keychain.

## Data flows and disclosure

Google Docs API, Google Drive metadata API and Google Picker requests go directly to Google under the user's authorization. For Docs and Drive API requests, the extension bypasses the browser's HTTP cache and refuses redirects.

The extension opens a static Picker page on an HTTPS origin selected at build time. The OAuth token, callback value, and random request state stay in the URL fragment, are not included in the page request, and are removed before Picker loads. The page has no analytics, telemetry, storage, or Kosaji data endpoint and returns only the selected document IDs directly to the extension.

Zotero requests go directly to Zotero Desktop on the same computer. The companion refuses HTTP redirects for item lookups and citing commands. Extension-to-companion traffic stays on the local computer through Chrome Native Messaging and a user-private local socket.

An explicit library search sends the query to local Zotero. A reading request can retrieve the item’s abstract, child notes, PDF attachment identifiers and annotations. The sidebar renders text and can open local Zotero links. It does not retrieve PDF bytes. Following a DOI opens `doi.org` and may take you to a publisher. Those services receive the selected DOI.

Copying a request or excerpt places it on the system clipboard. Classic Codex prompts contain selected document IDs and filters. For the existing three reference review tools, manuscript excerpts and section labels require `includeContext` and abstracts require `includeAbstracts`. These tools exclude Zotero notes, highlights, raw fields and the complete index. A client may send tool output to its own provider.

## Optional AI and literature searches

The **AI** tab prepares a local preview of the selected scope. An explicit selection request reads visible selected text in the active authorized Docs tab. The preview may include paragraphs, captions, headings, bibliographic metadata, user-entered instructions, previous answers and reviewer comments. Optional evidence can include embedded abstracts, excerpts from Zotero's local PDF text index, highlights and private notes. The index is queried locally. The extension never uploads PDF files. A preview uses local source labels in place of internal document IDs, library keys and positions. Text itself may identify authors, people or projects.

- **Direct via CLI** sends the approved prompt through the companion to the selected local Codex, Claude Code or GitHub Copilot executable. The client may transfer it to the corresponding provider. Kosaji uses standard input, a temporary working directory, a limited environment and fixed arguments. It does not ask for provider API keys or read provider credentials. Checking for installed clients tests for executable files locally.
- **Chat via MCP** creates a private, time-limited ticket. A connected client presenting it and the chosen client label can retrieve the approved sources and return one structured result. Keep the ticket private. The name is a routing label, not independent proof of client identity. The dedicated `--ai-only` server exposes only those two tools. A full MCP configuration exposes additional independent document operations.
- **Copy and paste** uses the system clipboard and the chat you choose. Matrix and response exports create CSV files that can include excerpts and reviewer correspondence. Protect those files and your clipboard.

The optional **Search** action sends a keyword query to local Zotero or, when selected, to PubMed (NCBI E-utilities), Crossref or OpenAlex. PubMed also receives the returned identifiers for a metadata lookup. External search is separate from sending a prompt to AI. Following a catalog or DOI link opens that website. Chosen candidates can be included in AI prompts.

The companion holds AI jobs in memory for up to 15 minutes. Cancellation, disconnection or collecting a result releases the job. Sidebar content lasts until a new request replaces it, a project is reloaded or the panel closes. Kosaji does not put prompts, reviewer text, answers or tickets into project storage or audit logs. The client, provider or destination service may retain requests, responses or logs under its own settings. Check its policies, costs and your permission to share before sending. Cancelling cannot recall material already received. A separate confirmation is required for any suggested document edit.

No manuscript text or Zotero library data is sent to Kosaji-operated infrastructure. Kosaji does not sell user data, use it for advertising or credit decisions, transfer it to data brokers, or make it available for routine human review.

## Google access and Limited Use

Kosaji requests the narrow `drive.file` scope. It can create a new document or access an existing Google Doc only after the user explicitly selects it through Google Picker. It does not request access to every Google Drive file.

Kosaji's use and transfer of information received from Google APIs adheres to the Google API Services User Data Policy and the Chrome Web Store User Data Policy, including their Limited Use requirements.

- [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)
- [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use/)

## Retention, control, and deletion

Operational records remain only on the user's computer. Audit records are rotated when the current log reaches 5 MiB, and only the current and immediately previous logs are retained. Completed idempotency records are removed after 30 days and limited to the 5,000 most recent entries. Pending records are retained because deleting an unresolved outcome could allow a duplicate document write.

Removing the Chrome extension stops browser access and clears its project storage. Running the companion's Uninstall command removes its Native Messaging registration, LaunchAgent, all local audit and idempotency records, socket, bundled runtime, and Keychain capability.

Removing Kosaji does not delete Google Docs or Zotero items created or selected by the user. Those remain under the user's Google and Zotero controls.

## Security and contact

Kosaji uses revision-guarded document writes, strict local message schemas, an authenticated local bridge, minimum platform permissions, and fail-closed citation behavior. No method of processing is risk-free. See the repository security policy for confidential reports.

For questions, use GitHub Issues. See the security policy in the repository for sensitive reports.

Last updated: December 31, 2026.
