# GitHub Reactions

## Connect on macOS

1. Install GitHub CLI (`gh`) and sign in to GitHub.com with
   `gh auth login --hostname github.com` if needed. The selected account needs
   access to the repository and permission to react to the comment.
2. Update both Kosaji Mail and the Mac helper. For a local checkout, run
   `npm --prefix extensions/gmail run reply-draft:install-host` from the repository root with the
   [development runtime](../../../CONTRIBUTING.md) on PATH. The installer also installs
   the Calendar service. Calendar registration remains off until configured.
   If Chrome cannot find GitHub CLI, run
   `npm --prefix extensions/gmail run reply-draft:install-host -- EXTENSION_ID gh=/absolute/path/to/gh`
   with the extension ID shown in Reply Draft settings and the absolute path
   printed by `command -v gh`.
3. Reload Kosaji in `chrome://extensions` and reload Gmail tabs. Open
   **Kosaji settings → GitHub Reactions → Check GitHub CLI connection**.
   Allow the optional Mac helper connection. Verify the displayed login.
4. Enable the buttons and save. One GitHub account applies to **all Gmail
   tabs in this Chrome profile**. You can leave Reply Draft disabled.
   To change GitHub accounts or reconnect after a login rename, disable and save,
   select the intended account in GitHub CLI,
   check the connection again, then enable and save.

If settings fail to load, choose **Retry loading settings**. When another
window has saved changes, review your edits before choosing **Discard edits
and reload**. This reloads only GitHub Reactions and leaves other sections alone.

## React to a comment

Open a GitHub.com issue or pull request conversation comment notification.
Kosaji checks the visible sender and looks for exactly one visible message
body belonging to that sender's notification. The repository link and footer
in that message must identify the same comment. Kosaji checks again when you click.
Quoted mail, ambiguous links, issue descriptions,
inline code review comments and Discussions are excluded.

A click adds the selected reaction on GitHub. Clicking a highlighted reaction
removes your own reaction. Reactions are visible to people who can view the
comment. No email is sent. **Open on GitHub** uses the clean comment permalink.
If Gmail moves or replaces individual buttons, Kosaji ignores clicks on the
altered bar and restores its controls without repeating the GitHub request.

Automatic loading fetches current selections when a matching message expands.
Turn it off to defer the lookup until you click a reaction or **↻**. Clicking
an unhighlighted button always requests an addition, even if you already reacted
elsewhere. Use **↻** to see changes made elsewhere or check an uncertain
result after a timeout. If the connection stops responding, Kosaji unlocks
the controls without repeating the action. The last selection stays visible
until you refresh. Counts are optional. Kosaji does not poll GitHub.

If GitHub returns overlapping pages or conflicting reaction IDs, Kosaji stops
before changing the comment. Refresh the reactions and review the result
before clicking again.
