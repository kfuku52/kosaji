# Optional interoperability checks

## Find in document

Run `node packages/shared/browser.cjs --install` and `npm --prefix extensions/docs run test:browser` from the repository root. This loads the content scripts in a temporary Chrome profile with a synthetic Docs interface. Network requests are intercepted locally.

For a local benchmark, run `npm --prefix extensions/docs run test:browser -- --benchmark` on both revisions. Each group measures 500 changes per run, with two warmups and seven timed runs. The fixture verifies each displayed result and counts searches sent to its Find field. The composition groups simulate a commit followed by an input event for the same text. The longer case adds 190,000 characters. These measurements include the synthetic matcher and exclude Google Docs and network latency.

For a live UI check, use a disposable test document in a temporary profile. Include four copies of `Supplementary Fig. 1`, varying the two spaces independently between U+0020 and U+00A0, plus a negative control `Supplementary FigX 1`. Search with ⌘F or Ctrl+F, first typing normal spaces and then pasting nonbreaking spaces. Check that each query finds four matches, Enter and Shift+Enter navigate them, and Esc closes the bar. Check that **More options** restores the original regex preference and that the document and replacement field remain unchanged.

## Reference sidebar

The same browser command opens the real side panel via the popup in two
temporary profiles, with English and Japanese catalogs. Synthetic Google and
Zotero responses exercise selection, numbering, navigation, citation links,
cluster details, reading, preview cancellation, checks and the Codex request.
The fixture rejects document writes. The Node round-trip test separately
exercises native framing and a temporary companion socket through a guarded
synthetic batch, refresh and MCP read. No native host is registered.

From `extensions/docs`, run `node scripts/benchmark-references.js 62082ff`
to compare the current source with the initial sidebar implementation.
Use only a trusted revision because the benchmark executes its modules.
It compares complete results for synthetic manuscripts with 1,800 and 10,000
body paragraphs, including ordinary and nonbreaking spaces, citation clusters,
ordered search results, edit requests and revision guards. It alternates
the two implementations after two warmups and reports seven samples and
their median. The six-document scenario simulates 12 ms per read.

Run `node scripts/test-reference-panel.js --benchmark` in the same directory
for Chrome timings with 1,000 authorized titles and a simulated 25 ms Find
response. For comparison, run the same script from a temporary export of
the earlier `extensions/docs` directory with the current
`test/browser/reference-worker.js` fixture. These timings exclude live
Google and Zotero services.

## AI sidebar performance

From `extensions/docs`, run `node scripts/benchmark-ai.js 5af7f1d`
to compare against the initial 0.1.9 AI sidebar. Use a trusted revision
because the benchmark runs code from that revision. It checks complete
previews, navigation targets, summary counts, MCP pages, quoted evidence
and change locations before timing. It alternates both implementations
for three warmups and nine measured rounds. The test uses synthetic
manuscripts with 360 and 6,000 paragraphs. A separate run simulates
16 local Zotero abstract reads at 12 ms per HTTP response.

Run `node scripts/test-reference-panel.js --benchmark-ai` to measure a
15-block citation review in temporary Chrome profiles with English and
Japanese catalogs. The fixture returns answers immediately. Each run
counts created elements and checks the initial 180 cards. The first
warmup also expands all 900 comparisons and reports a digest of the
rendered text. Compare the digests with the same locale on both versions.
Use the same benchmark script and `test/browser/reference-worker.js`
fixture in a temporary export of the older revision, retaining the
repository layout and `packages/shared`. The timings exclude real AI
generation, accounts, documents and network services.

## Live reference sidebar checks

For an optional live check on disposable data, put `Figs. 1–3`, `Fig. 10` and
`Supplementary Fig. 1` in a test document. Put the supplementary caption
in another document. Check the missing caption with the first document only,
then add the second and rescan. Verify that `Fig. 1` excludes the other two
labels in number mode. Verify snippets and jumps in both directions. Save the
ordered project and reload it. Confirm that removing the project leaves the
documents and grants intact.

Use two synthetic Zotero items in a shared cluster and repeat one in another
paragraph. Check that an intervening change invalidates a preview, replacing
with a cluster peer is refused and cancelling a preview makes no changes.
On another copy, replace the repeated item. Verify both field identities,
locators, other cluster members and regenerated bibliography with Zotero.
Check `sameParagraphAs` on that cluster and verify notes do not appear.

## Zotero

Use a disposable profile, a test Google account, a temporary document and synthetic Zotero records. Keep an untouched copy. Run only after verifying the deployed Picker origin, OAuth client and requested permissions. Never use an unpublished manuscript or send live data in a report.

1. Confirm the extension and installed companion agree on version and protocol. Check the extension ID in the native host registration.
2. Decline a Picker request and check that no document is selected. Select only the test document and confirm that switching tabs cannot redirect a pending edit.
   Move the test document to a second Chrome window. Select it again from the first window and verify that its existing tab comes forward without opening a duplicate.
3. Insert a citation for a known test item and refresh the bibliography. Reopen the document and inspect the active field using the official Zotero integration. Verify the keys and displayed text. Avoid simultaneous writes.
4. Test cancellation, companion restart, an intervening edit and a missing item on separate copies. Check the resulting text and operation status before retrying.
5. Disconnect the test account, uninstall the helper and remove the temporary profile. Record outcomes without document content, identifiers, tokens or personal paths.
