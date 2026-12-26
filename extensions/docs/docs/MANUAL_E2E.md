# Optional interoperability checks

Use a disposable profile, a test Google account, a temporary document and synthetic Zotero records. Keep an untouched copy. Run only after verifying the deployed Picker origin, OAuth client and requested permissions. Never use an unpublished manuscript or send live data in a report.

1. Confirm the extension and installed companion agree on version and protocol. Check the extension ID in the native host registration.
2. Decline a Picker request and check that no document is selected. Select only the test document and confirm that switching tabs cannot redirect a pending edit.
   Move the test document to a second Chrome window. Select it again from the first window and verify that its existing tab comes forward without opening a duplicate.
3. Insert a citation for a known test item and refresh the bibliography. Reopen the document and inspect the active field using the official Zotero integration. Verify the keys and displayed text. Avoid simultaneous writes.
4. Test cancellation, companion restart, an intervening edit and a missing item on separate copies. Check the resulting text and operation status before retrying.
5. Disconnect the test account, uninstall the helper and remove the temporary profile. Record outcomes without document content, identifiers, tokens or personal paths.
