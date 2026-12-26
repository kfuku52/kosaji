# Privacy

Kosaji Repo processes GitHub interface state locally in the browser and stores settings with Chrome extension storage.

Kosaji uses this information only to provide its visible GitHub workflow features. It does not sell user data, use it for advertising or credit decisions, transfer it to data brokers, or make it available for human review.

## Data Stored

- Whether Timeline Loader is enabled.
- Whether latest-comment auto-scroll is enabled.
- The selected delay, automatic item limit, and manual batch size for timeline loading.
- The order, button labels, and comment text of user-configured Quick Replies.
- The selected Comment AI CLI and each CLI’s model preference, saved in Chrome local storage.
- Whether optional Unicode attachment filename preservation is enabled. This setting is kept locally because it is tied to a browser permission.
- Opening the context menu on a matching attachment makes its URL and displayed filename available for **Save Link As** for one minute. The newest name for that URL can be used once, even if the service worker restarts. Direct clicks pass the name to Chrome with the download. Expired entries are ignored and removed on the next service-worker read or wake. Chrome also clears this in-memory session storage when the browser session ends.

## Data Handling

Kosaji does not send GitHub content, account information, repository details, browsing history, download metadata, or usage telemetry to the developer or any developer-operated service. It has no server component and makes no requests to a developer-operated service.

While GitHub is open, Kosaji observes the current page path, the main issue or pull request comment field, and GitHub's own timeline pagination controls. Clicking a Quick Reply changes only the local comment draft; Kosaji never clicks GitHub's submit button. When Timeline Loader is enabled, Kosaji clicks GitHub's pagination controls locally. GitHub then performs the same requests it would perform after a manual click.

Chrome may sync extension settings between the user's signed-in Chrome browsers when `chrome.storage.sync` is available. That browser-managed synchronization is controlled by Chrome; the Kosaji developer does not receive the synchronized data.

Attachment filename preservation is disabled by default. When the user enables it, Chrome asks for the optional downloads permission (`downloads`). Chrome then exposes download metadata from every website to the extension's download event. Kosaji checks only the original URL locally, immediately ignores anything other than an exact `https://github.com/user-attachments/files/...` URL with a pending filename from a user-activated GitHub link, and never reads downloaded file contents. Disabling the feature clears pending filename suggestions and asks Chrome to remove the optional permission. If access remains, the popup and settings show a **Remove download permission** button.

## Comment AI

Connecting the Mac helper from Comment AI settings requests Chrome’s optional `nativeMessaging` permission. The helper accepts messages from explicitly registered Kosaji Repo extension IDs and runs the user’s selected, locally signed-in Codex, Claude Code or GitHub Copilot CLI.

**Draft reply** sends the displayed Issue title, description, comment text and author names, and any guidance the user enters, to the selected AI service. **Polish comment** sends the current comment draft and any guidance. **Polish issue body** or **Suggest title** sends the text in the selected Issue body field and any guidance. The extension sends this data only when the user selects one of these actions. Attachments, GitHub credentials, and CLI credentials stay outside the request. Kosaji holds the submitted text and proposals in memory while the feature uses them. The CLI and service may process or retain the submitted text under their own terms.

The extension applies generated Markdown or a suggested title to the local draft. The user submits the comment or Issue using GitHub’s own controls. Disconnecting clears the saved provider and asks Chrome to revoke native messaging access. Settings show a warning if Chrome cannot confirm removal. The extension keeps the model preferences for each CLI.

## GitHub Access

The extension's page scripts run only on `https://github.com/*`. Timeline Loader and Quick Replies activate only on issue and pull request conversation paths. Comment AI supports the main comment field on Issue pages and the title and body fields in the new Issue form. Attachment filename preservation can activate on a GitHub page only for a visible-text `user-attachments/files` link whose name plausibly matches its URL. It does not request page access to any other website.

## Removal

Remove Kosaji from `chrome://extensions` to stop it from running. Remove the extension's stored data from Chrome if you also want to clear its settings.

## Contact

For questions, use GitHub Issues. See the security policy in the repository for sensitive reports.

Last updated: December 26, 2026.
