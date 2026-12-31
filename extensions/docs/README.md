# Kosaji Cite

Find figure and table references across Google Docs and maintain active Zotero citations. Start with a disposable copy, keep backups, and check the bibliography before using a changed document. Indexing uses Google authorization and a trusted Picker deployment. Local Zotero actions and MCP tools use the macOS companion.

1. [Configure Google and build](../../docs/google-setup.md). Load `dist/extension` and record the extension ID.
2. Run `npm run package:companion:manual:build` from this directory on a clean checkout. Extract the ZIP under `artifacts/`. The manual companion contains source and relies on your installed Node.js runtime.
3. Follow [manual installation and removal](docs/MANUAL_INSTALL.md). Match the extension and companion versions. Check readiness before attempting any document operation.

## Finding citations

Use **⌘F** (Mac) or **Ctrl+F** in Google Docs and type or paste a phrase such as `Supplementary Fig. 1`. Once the query contains a space, Kosaji uses Docs' regular expression search to match either a regular space or a nonbreaking space at each position. Punctuation stays literal. This is still a substring search, so `Fig. 1` also finds `Fig. 10`.

Press **Enter** for the next match, **Shift+Enter** for the previous match or **Esc** to close. **⋮** returns to Docs' Find and replace dialog with its original regular expression setting. Opening Find and replace directly bypasses the feature.

This works in the current Docs editor with the **More options** button and regular expression controls. It needs no Picker selection, companion or Zotero connection. If Docs changes its controls or they are unavailable, use native Find and replace.

## Reference sidebar

Open the Kosaji Cite popup in your Google Doc and choose **Open reference sidebar**. Select an existing document through **Add from Drive** if access is missing. The index is a snapshot. Use the circular arrow in the header to reload after edits. See the [Japanese guide](docs/REFERENCE_PANEL.ja.md) for an example with a manuscript and its supplements.

| In the sidebar | What you can do |
| --- | --- |
| Document name → Manage | Select up to 32 authorized Google Docs, order them for first-use checks, then scan or save the project. Put the main text first. Include separate legends, supplements and table documents. Removing a project leaves the files and Google access intact. |
| Figures & tables | **By number** distinguishes `Fig. 1` from `Fig. 10` and `Supplementary Fig. 1`, including `Fig. 1a`, `Figs. 1–3` and `Figures 1 and 2`. Use **Plain text** for literal substrings with either kind of space. Select a row for its captions and highlighted mentions. Click an excerpt or use Previous / Next to move there in Docs. |
| Zotero | Filter cited works by title, author, year or DOI. Click a visible Zotero field link in Docs to follow it in the sidebar. Expand a group, open Zotero or the DOI, or load local abstracts, PDFs, notes and highlights. Search My Library for additional items. |
| Checks | Review unused or missing captions, duplicate or mismatched targets, first-use order, malformed ranges, possible manual references, inconsistent style, suspect Zotero fields, duplicate DOIs and missing bibliographic data. Select a category to narrow the list. |
| AI | Ask a question, verify citations, rank literature candidates, compare captions, edit English, simulate peer review, build a literature matrix or draft reviewer replies. Jump to the original sources. The previous Codex prompts remain available under **Classic Codex prompts**. |

**AI connection.** Use **AI → Preview request** to inspect the scope and exact text before sharing. Choose Codex (default), Claude Code or GitHub Copilot. A signed-in CLI can return results directly through the macOS companion. Alternatively, use the [ticket-only MCP connection](docs/MANUAL_INSTALL.md#ai-sidebar) or copy a request and paste the JSON answer. The [Japanese AI guide](docs/AI_PANEL.ja.md) covers all eight tasks. External catalog searches send the keywords to the service you choose. AI requests can include confidential material. Check [data handling](PRIVACY.md#optional-ai-and-literature-searches) before sending.

**English edits.** Select text inside one paragraph. Paste it if the Docs canvas hides the selection. Review the diff before requesting a guarded edit. Citations and links are locked. A reply never applies an edit or inserts a citation. Text-only edits skip Zotero regeneration. Review suggestions against primary sources before publication.

**Editing.** Activate the target document. To cite again, place the cursor outside existing fields. To edit a single occurrence, select it in the work’s list and change its item, locator, label, prefix, suffix or author suppression. To replace a work throughout that document, choose a different work. Preview the destination, scope, count and examples before applying. A confirmation expires after two minutes and can be used once. A successful edit starts a document-wide Zotero refresh. If an edit or refresh is unconfirmed, inspect the document and use Zotero’s Refresh before considering another edit. Never repeat a write just to refresh its display.

**Limits.** The navigator recognizes common English labels and supported Cross Reference link patterns. It infers plain captions from position, formatting and punctuation. Checks are suggestions. A matching number cannot prove that the intended image exists or a custom link is correct. A pasted citation with no metadata is only flagged when a bracketed rendering matches an existing active citation. Plain-text search shows up to 500 results. Docs sometimes hides links in its canvas or ignores the Find shortcut. In those cases use the Zotero list, or open Find manually and paste the offered excerpt. Abstract-based reviews need human verification against the full article.

## Setup and citation operations

Open **Setup and diagnostics** to check the companion and Google authorization. The Picker row confirms only that a URL is configured. Setup opens in its own tab. To check access to a specific document, open the Kosaji Cite popup in that document’s tab.

Use **Check again** in the popup or setup page to refresh the status without prompting for consent, opening Picker or creating a document.

**Copy diagnostic information** displays a local report. If you switch tabs or focus another control while the report is being prepared, Kosaji skips the clipboard write even if you return before it finishes. Use **Select report** and press Command+C to copy it manually. If Chrome does not confirm a copy within ten seconds, check the clipboard before retrying. A failed report request clears the previous output.

Place the cursor outside existing Zotero citations and bibliographies before inserting a new field. If Kosaji reports incomplete cleanup, check for a temporary `⟦FD-…⟧` marker in the intended document and remove only that marker before retrying.

In a Zotero dialog, Escape chooses **Cancel** or **No** when available. **Cancel** stops further changes in the current Zotero operation. Check the document for changes already made. **No** can let the operation continue. If the only button is **OK**, select it to acknowledge the message. Escape dismisses that dialog without confirming it.

Setup checks have a 20-second time limit. If Chrome loses the reply, the popup and setup page let you retry after 25 seconds. When you check access to the active document, the verification period starts after Google consent. Keep the intended document active until verification finishes. A failed check alone does not mean that Google access was revoked.

If Google rejects the current authorization, grant access again. If the setup page reports that the Docs API is disabled, enable it in the project that issued your OAuth client ID. An **unverified** document in diagnostics means Kosaji could not confirm access. Open the intended document and check access again.

Setup shows the outcome of document creation or selection separately from the next readiness check. If you lose the connection after choosing **Create a Kosaji document**, check Google Drive for a new document named **Kosaji Cite** before trying again. If creation was confirmed but the tab did not appear, open the document from Drive. Overlapping creation requests from the popup and setup page share a single operation. Kosaji never retries creation automatically.

When selecting several documents in Picker, Kosaji checks access to the entire selection first. If Chrome cannot confirm a tab opened as requested, Kosaji stops opening tabs. Check which documents are already open and open any missing ones from Google Drive.

[Privacy](PRIVACY.md) · [Architecture](docs/ARCHITECTURE.md) · [Protocol](docs/BRIDGE_PROTOCOL.md) · [Provenance](docs/PROVENANCE.md)
