# Comment AI for GitHub Issues

1. On macOS, sign in to Codex, Claude Code or GitHub Copilot CLI before connecting it to Kosaji.
2. Open **Kosaji settings → Comment AI**. Replace `/path/to/kosaji/extensions/github` in the displayed command with the full path to your Kosaji Repo folder. Run the command in Terminal from any folder. Its final argument is the extension ID for the current Chrome installation.
3. Select your CLI in settings and click **Connect CLI**. Approve Chrome’s optional native messaging permission. A connection check confirms that the helper and CLI executable are available. The CLI verifies its login when you generate a comment.
4. Open an Issue on github.com. Choose **Draft reply** with an empty comment field, or **Polish comment** with a Markdown draft. Enter optional wording or reply guidance above the editor. Review the resulting comment before posting.
5. On a new Issue form, use **Polish issue body** in the Markdown editor’s Write mode. In a template with several text areas, focus the field you want to polish. Review the proposal and choose **Apply** to update that field.
6. Choose **Suggest title** to summarize the selected body field in a single line. If the title is empty, the suggestion fills it in. If a title already exists, review the suggestion and choose **Apply** to replace it. Editing either field while the request runs keeps your changes and leaves the suggestion available to copy. GitHub’s **Create** button stays under your control.

If the Issue toolbar cannot read your CLI setting, choose **Retry loading settings**. Your draft stays in the editor. A retry only reads the local setting. Choose a writing action to start a request.

Finish composing text with your input method in the editor and **Guidance** before starting a request. If a proposal exceeds the field’s character limit, Kosaji leaves the field unchanged. Choose **Copy** to edit the proposal elsewhere or ask for a shorter version in **Guidance**.

If you move to another control or tab while waiting for a reply or title, Kosaji shows a preview when the result arrives. Choose **Apply** when you are ready to insert it.

If GitHub replaces or hides the title field, Kosaji cancels any pending title suggestion. You can keep editing your guidance or review a proposal for the same Issue body. **Suggest title** returns when there is one editable title field.

If GitHub changes a field’s character limit, the preview stays open. **Apply** returns once the proposal fits and the original text is unchanged. You can still use **Copy** for longer proposals.

You can try different guidance while a proposal is open. If the new request fails or you choose **Cancel**, the previous proposal returns. If you edited the draft in the meantime, use **Copy** to keep the proposal. Closing the preview or switching CLIs clears it.

If Chrome denies clipboard access, Kosaji selects the proposal for manual copying with Command+C when focus and selection allow. If Chrome does not confirm the copy within ten seconds, you can check the clipboard and retry.

Choose **Close** or press Escape with focus inside the preview to dismiss it. Focus returns to the action that opened the preview or to **Guidance** if that action is unavailable.

To keep the original draft and add a translation, enter `英語版もつけて。`, `Add an English version`, or `Add a Japanese version` on its own in **Guidance**. Choose **Polish comment** or **Polish issue body**. The helper appends the translation below a divider in the preview. Plain link text can be translated. Link destinations, code, mentions, Issue references and confirmation markers must be preserved in order.

The command uses `npm --prefix` to locate the checkout’s `package.json`. For example, after replacing the folder path and extension ID:

```sh
npm --prefix "/path/to/kosaji/extensions/github" run comment-ai:install-host -- EXTENSION_ID
```

If npm reports `ENOENT` for a `package.json` in your home directory, use the full command above with your checkout’s path. If it reports a missing `package.json` under the specified path, check that the path points to the folder containing Kosaji Repo’s `package.json`.

If the helper cannot find a CLI, append an override such as `claude=/absolute/path/to/claude` to the install command. Run the same command after an update to the helper. If Chrome grants access but the native messaging API is still unavailable, reload Kosaji from `chrome://extensions` and connect again.

The connection message names the CLI used for Issues. Choosing a different CLI lets you edit its model without switching the connection. If another settings tab is still updating the same setting, wait for it to finish and try again. If Kosaji detects that another tab changed the connection, it shows the current setting and keeps your model drafts. Review the connection before trying again.

**Disconnect** clears the selected CLI and asks Chrome to revoke native messaging access once the extension confirms the CLI setting is gone. If Chrome does not acknowledge a change, the extension checks the saved setting before reporting the result. If removal is still unconfirmed, choose **Disconnect** again. Disconnecting or switching CLIs cancels pending requests in the extension. It cannot recall content already sent to an AI service. Saved model preferences are kept.

Drafting uses the visible Issue title, description, comments, and author names. It skips unloaded and collapsed comments and works while GitHub is loading the rest of the timeline. Polishing uses the current draft and guidance. Title suggestions send only the selected body and guidance. The current title stays in the editor. Content goes through the Mac helper and selected CLI to its AI service when you click an action. The [privacy policy](../PRIVACY.md) covers which data is handled and stored.

If GitHub briefly shows two Issues during navigation, **Draft reply** stops before sending content. Wait for the target Issue to finish opening and try again.

If a new comment arrives, older comments load or the visible Issue text changes during drafting, Kosaji leaves the editor untouched. Choose **Copy** to keep the proposal or **Draft reply** to use the latest conversation. Kosaji checks for changes locally and sends another request only when you ask.

The helper is installed separately from the extension with its own native messaging registration. Gmail and GitHub share the CLI runner and can use the same signed-in CLI accounts. Each product has its own connection and settings.

In Comment AI settings, select a CLI, enter a model ID or alias, and choose **Save model**. The setting applies to reply drafting, comment polishing, new Issue body polishing, and title suggestions for that CLI. The CLI chooses its default model when you save the field blank. If you installed the helper before model selection was added, run the displayed install command again to use a specified model.

If another tab changed the same CLI’s model, Kosaji keeps your entry and shows the saved model. Choose **Use saved model** to load the latest value or **Save model** again to replace it. Each CLI keeps its own unsaved entry while the settings page is open.

If Chrome does not confirm a model save, Kosaji checks the stored value before reporting success. Your entry stays in the form if the check fails. Choose **Save model** to retry. Kosaji checks for edits from other tabs again before writing.
