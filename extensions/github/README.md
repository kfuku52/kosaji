# Kosaji Repo

Load this directory as an unpacked extension, then refresh an issue or pull request on GitHub. In settings, select how many hidden timeline sections to load and whether to scroll to the latest comment. Configure quick replies independently.

Following a comment link on the same page keeps the automatic expansion limit and any manual batch in progress. If GitHub provides no remaining count, Kosaji estimates 50 items per automatic load. These loads still count toward the limit when the number appears later. Opening a different conversation starts a new count.

For **Expand from top** or **Expand from bottom**, enter a whole number from 1 to 5,000. GitHub may load a few extra items to finish a batch. The value you enter stays with that conversation in the current tab. **Expand all remaining** ignores the count.

Choose **Stop expanding** to stop a manual expansion. GitHub may still display the batch it already started loading. Turning on automatic expansion from another tab or device leaves this conversation stopped. Choose an expansion direction or **Expand all remaining** to continue.

Scroll with the mouse wheel, touch or keyboard while the timeline is loading to keep your reading position. Expansion continues without jumping to the latest comment or returning to the linked comment.

If GitHub's remaining count stops decreasing or its Load more control stays disabled for five seconds, Kosaji pauses expansion. The same applies if the count disappears or drops to zero while the control is still present after a load. Check the timeline and use the manual controls to retry when GitHub is ready.

If Chrome cannot load the timeline settings, Kosaji pauses automatic expansion and scrolling. You can still expand items manually. Reload the page to retry the settings check.

Finish composing text with your input method before choosing a Quick Reply. If GitHub restores a draft or moves the selection when the editor regains focus, Kosaji skips the insertion. Check the cursor position and choose the reply again.

Quick Replies and Comment AI follow the current editor as GitHub updates a page. If an input belongs to a different form or its form is temporarily missing, Kosaji waits for the editor to be ready before offering actions.

In settings, choose **Add reply** to focus the new button label. Kosaji waits for text composition to finish before saving. If a label or comment needs attention, **Save** takes you to the field and shows the reply number. Automatic checks leave the cursor where you are typing.

Removing every Quick Reply hides the toolbar as soon as the empty list reaches an open tab. An earlier settings read cannot restore the removed buttons. If Chrome fails to return the list, the toolbar retries once and keeps the last complete list while waiting.

Chrome Sync can deliver the Quick Replies list and its text separately. While the list is incomplete, settings stay read-only and open GitHub tabs keep the last complete list. Editing resumes automatically when all the replies arrive. If a read fails or the page stays read-only after syncing, choose **Retry loading settings**.

Before saving or resetting, Kosaji rechecks the synchronized settings and reply text. If another tab or device changed them, the page keeps your draft and stops the write. If Chrome does not acknowledge a save, Kosaji checks the stored replies before continuing. When the page reports a conflict or cannot confirm the save, you can still select and copy your reply text before reloading.

If Chrome stops responding while you change a switch in the popup, Kosaji reloads the saved switches. Check the current state before trying again. Choose **Retry loading settings** if Chrome cannot read them.

Filename preservation requires optional download access. If Chrome keeps that access after you switch the feature off, choose **Remove download permission** in the popup or under **Attachment Filenames** in settings. You can retry removal without turning the feature back on.

For **Save link as**, Kosaji remembers a matching Unicode filename for up to one minute. Opening the context menu on another copy of the same link replaces that suggestion. If the new label has no matching filename, Chrome chooses the name.

If Kosaji cannot confirm that a download started, check Chrome’s downloads before clicking the link again. A missing reply can mean Chrome has already started saving the file. Kosaji leaves the original link available and avoids a second download.

Changing download access in another tab updates **Attachment Filenames** without interrupting a Quick Reply edit. If Chrome cannot read the change, choose **Retry loading attachment settings**. You can still edit and save replies while that section is unavailable.

If Chrome does not confirm a filename setting change during **Reset defaults**, Kosaji stops before resetting synchronized settings. It also rechecks the local setting before removing download access. If another tab has turned the feature back on, Kosaji keeps access and stops the reset. Review the attachment switch and your drafts before choosing whether to reset again.

[Comment AI](docs/COMMENT_AI.md) requires a separate local native messaging helper and a CLI you configure. Review text before submitting it. [Privacy](PRIVACY.md)
