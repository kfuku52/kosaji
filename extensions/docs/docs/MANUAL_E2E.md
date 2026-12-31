# Optional interoperability checks

## Find in document

Run `node packages/shared/browser.cjs --install` and `npm --prefix extensions/docs run test:browser` from the repository root. This loads the content scripts in a temporary Chrome profile with a synthetic Docs interface. Network requests are intercepted locally.

For a local benchmark, run `npm --prefix extensions/docs run test:browser -- --benchmark` on both revisions. Each group measures 500 changes per run, with two warmups and seven timed runs. The fixture verifies each displayed result and counts searches sent to its Find field. The composition groups simulate a commit followed by an input event for the same text. The longer case adds 190,000 characters. These measurements include the synthetic matcher and exclude Google Docs and network latency.

For a live UI check, use a disposable test document in a temporary profile. Include four copies of `Supplementary Fig. 1`, varying the two spaces independently between U+0020 and U+00A0, plus a negative control `Supplementary FigX 1`. Search with ⌘F or Ctrl+F, first typing normal spaces and then pasting nonbreaking spaces. Check that each query finds four matches, Enter and Shift+Enter navigate them, and Esc closes the bar. Check that **More options** restores the original regex preference and that the document and replacement field remain unchanged.

## Zotero

Use a disposable profile, a test Google account, a temporary document and synthetic Zotero records. Keep an untouched copy. Run only after verifying the deployed Picker origin, OAuth client and requested permissions. Never use an unpublished manuscript or send live data in a report.

1. Confirm the extension and installed companion agree on version and protocol. Check the extension ID in the native host registration.
2. Decline a Picker request and check that no document is selected. Select only the test document and confirm that switching tabs cannot redirect a pending edit.
   Move the test document to a second Chrome window. Select it again from the first window and verify that its existing tab comes forward without opening a duplicate.
3. Insert a citation for a known test item and refresh the bibliography. Reopen the document and inspect the active field using the official Zotero integration. Verify the keys and displayed text. Avoid simultaneous writes.
4. Test cancellation, companion restart, an intervening edit and a missing item on separate copies. Check the resulting text and operation status before retrying.
5. Disconnect the test account, uninstall the helper and remove the temporary profile. Record outcomes without document content, identifiers, tokens or personal paths.
