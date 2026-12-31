# Kosaji Cite

Create and maintain active Zotero citations in Google Docs. Start with a disposable copy, keep backups, and check the bibliography before using a changed document. The extension needs a Google OAuth client, a trusted Picker deployment, Zotero and a local macOS bridge.

1. [Configure Google and build](../../docs/google-setup.md). Load `dist/extension` and record the extension ID.
2. Run `npm run package:companion:manual:build` from this directory on a clean checkout. Extract the ZIP under `artifacts/`. The manual companion contains source and relies on your installed Node.js runtime.
3. Follow [manual installation and removal](docs/MANUAL_INSTALL.md). Match the extension and companion versions. Check readiness before attempting any document operation.

## Finding citations

Use **⌘F** (Mac) or **Ctrl+F** in Google Docs and type or paste a phrase such as `Supplementary Fig. 1`. Once the query contains a space, Kosaji uses Docs' regular expression search to match either a regular space or a nonbreaking space at each position. Punctuation stays literal. This is still a substring search, so `Fig. 1` also finds `Fig. 10`.

Press **Enter** for the next match, **Shift+Enter** for the previous match or **Esc** to close. **⋮** returns to Docs' Find and replace dialog with its original regular expression setting. Opening Find and replace directly bypasses the feature.

This works in the current Docs editor with the **More options** button and regular expression controls. It needs no Picker selection, companion or Zotero connection. If Docs changes its controls or they are unavailable, use native Find and replace.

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
