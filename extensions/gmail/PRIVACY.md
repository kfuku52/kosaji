# Privacy

Kosaji Mail processes Gmail interface state locally in the browser and stores settings with Chrome extension storage.

Kosaji uses this information only to provide its visible Gmail workflow features. It does not sell user data, use it for advertising or credit decisions, transfer it to data brokers, or make it available for human review.

## Data Stored

- Inbox Guard and Reply View preferences.
- Trusted and protected sender rules.
- Copy Rules enabled state and behavior preferences.
- Configured CC and BCC recipient addresses.
- Copy Rules recipient modes, including rules that target the current Gmail account as Self.
- Gmail account addresses explicitly configured as Copy Rule conditions.
- Reply Draft provider, model, reasoning effort and reply preferences, saved in Chrome local storage.
- Text entered in the per-message Reply Draft instructions field, saved in Chrome local storage when Gmail identifies the account and message. Clearing the field removes its saved text.
- GitHub Reactions preferences and the confirmed GitHub account login and numeric ID in Chrome local storage while enabled.
- Optional Calendar registration settings and minimized recovery receipts on the Mac; separate Google OAuth grants in Mac Keychain.
- The Calendar registration panel’s position and visibility are saved in Chrome local storage.

## Data Handling

Kosaji does not send message content, recipients, rule data, account information, or usage telemetry to the developer or any developer-operated service. It has no developer-operated server component. The extension does not make direct network requests; Reply Draft uses the selected CLI and AI provider as described below.

While Gmail is open, Kosaji temporarily observes the interface state needed for its features, including message-row movement, displayed sender and subject details used in confirmation prompts, the current Gmail account control, compose recipient fields, the reply-type menu and presence of an editable subject field, and the presence of trimmed reply content. The detected current Gmail account is used for local rule matching and is not saved unless the user explicitly enters it as a rule condition.

When **Verify copy rules before sending** is enabled and a required copy recipient is missing, Copy Rules temporarily compares the To addresses, unfinished To field text, subject and formatted draft body in tab memory. This lets it stop a pending send if the draft changes. Copy Rules does not save these values, sync them or send them to a helper. The separate Reply Draft feature can share message content with the selected AI provider as described below.

Chrome may sync extension settings between the user's signed-in Chrome browsers when `chrome.storage.sync` is available. That browser-managed synchronization is controlled by Chrome; the Kosaji developer does not receive the synchronized data.

Exporting Copy Rules creates a local JSON file through the browser. Importing reads only the local JSON file you select.

When the user chooses **Copy diagnostic information**, Kosaji creates a local support report containing the extension version, UI locale, enabled-module states, and aggregated runtime health from responsive Gmail tabs. The report excludes email addresses, message content, subjects, tab URLs, and rule values. It is shown in the settings page and copied only at the user's request; Kosaji never sends it automatically.

Kosaji's use of information obtained from Gmail and Chrome APIs complies with the Chrome Web Store User Data Policy, including its Limited Use requirements.

## Reply Draft

When the user presses **返信をドラフト**, Kosaji passes the selected message's
subject, displayed senders and bodies from the exchange through that message,
and reply preferences (including any instructions entered for that reply), through Chrome native messaging to the installed Mac
helper. The helper calls the selected Codex, Claude Code or GitHub Copilot CLI;
that CLI sends the context to its AI service using its existing authentication.
Per-reply instructions are saved locally under a hash of the account and message
identifiers so they can be restored after a Gmail redraw or reload. The saved
text is not synced or included in settings exports. If Kosaji cannot identify
the account or message, the instructions stay in the current field only.
Kosaji uses Gmail's native controls to open collapsed mail. It prioritizes
the selected message and the messages immediately before it. For long threads
it may omit older messages, hidden quotes or the ends of long bodies from the
AI input. The drafting status and the records sent to the AI indicate omissions.
The original emails stay intact. If a required message cannot be loaded,
drafting stops. Attachment contents are excluded from AI prompts. Kosaji reads
hidden quotes without clicking email content. The detected account marks the user's own messages and is included
as `userEmail` so the model can identify the user's explicitly attributed messages
in quoted history. Own-message unquoted closing excerpts provide signature evidence.
Existing Gmail signature content stays in the
editor and only its presence is reported to avoid duplicate signatures. The Kosaji
helper does not store or log email content or generated replies. CLI-local logs,
session history, account limits and provider retention policies still apply.

Kosaji inserts the generated reply into an unsent Gmail draft when the original
reply is still open and eligible for insertion. Details needing user input are
marked in red with inline formatting that remains in the saved draft. Kosaji
never sends it automatically. Ordinary reply generation can continue after the
user switches messages in the same Gmail tab. The tab holds recent results and
the source details needed to show them only on the original account and message.
Closing or reloading the tab clears these results. The user can copy the result
into the original reply. Editing the original reply or its instructions stops
generation. Attachment or Zoom requests stop when the user switches messages.
The optional `nativeMessaging` permission is requested from an explicit Mac-helper
connection or Calendar action in the Kosaji settings page. The helper accepts only
explicitly registered extension IDs. Kosaji does not read or copy CLI credentials.

When the user chooses **返信を推敲**, the selected CLI sends the authored draft
text and wording preferences to its AI service. This request excludes the
thread history, hidden editor content, Gmail signature and quoted blocks,
subject, recipients and attachment data. Kosaji holds the original and revised
text in the Gmail tab so the user can compare them and decide whether to apply
the revision. Closing or reloading the tab clears the preview.

When reply preferences explicitly request an attachment from another email, the
helper asks the selected AI to plan a specific Gmail search. Through a separately
authenticated local Google Workspace CLI (`gws`), it verifies the Gmail account
matches the account shown in Chrome, searches messages, and reads attachment
metadata and selected file bytes. Candidate subjects, senders, dates, filenames,
types and sizes are sent to the selected AI to identify the requested files.
Attachment contents are not sent to the AI. The AI compares candidate metadata
and may refine its search once before choosing the most relevant files. If it
still cannot identify the requested document, the user can clarify the reply
preferences or select candidates in Gmail before the next attempt.
For a manual selection, Kosaji checks that the displayed choices and original
message still match and compares each returned file's identifier, name, type
and size with the selected candidates before uploading.

The attachment adapter invokes only Gmail profile, message-list, message-get and
attachment-get API methods. It does not use Gmail API send, draft-write,
modify or delete methods. The optional connection requests `gmail.readonly`;
Google account credentials remain managed by `gws`. Searches are limited to
30 messages and 40 attachment candidates per search, with at most one refined
search. A truncated result set can still be selected by the AI when the visible
metadata supports the requested match. Up to five files totaling 20 MB are transferred in bounded native
messages and uploaded through the current Gmail compose interface. Filenames
and file data stay in memory, are not saved by Kosaji, and are released when
the operation/page ends. Gmail and CLI/provider retention policies still apply.
The application verifies file checksums and Gmail upload completion before
inserting a reply that may refer to the files as attached. It checks all
upload receipts again after focusing the reply editor. If an attachment was
removed, replaced or is still uploading, insertion stops. Existing draft
attachments are preserved, and same-name files are not added twice.

When the user explicitly asks to create a Zoom link, the selected AI extracts a
meeting topic and, for a scheduled meeting, its future start, timezone and
duration from the reply preferences and conversation. Missing or ambiguous
schedule fields stop creation and ask the user to clarify. A request for a link
without a schedule creates a meeting with no fixed time. Requests inside source
emails alone do not authorize creation.

The local Mac helper connects directly to Zoom with public-client OAuth, S256
PKCE and a temporary numeric-loopback callback. It requests only
`meeting:write:meeting`, `meeting:read:meeting` and `user:read:user`. It can read
the connected user, create a meeting for that user, and check a previously
created meeting. It does not send invitations, add attendees, read recordings or
chat, or delete/update meetings. Zoom receives the meeting topic, schedule and
security settings, not email bodies or recipients. Waiting room is enabled,
join-before-host is disabled and a random passcode is generated; account policy
can impose additional requirements. Personal meeting IDs are not used.

Only the verified participant join URL and meeting facts return to the selected
AI to include in the reply, including a participant passcode when the link does
not embed it. Host start URLs and OAuth tokens
are discarded from that output. Zoom credentials and duplicate-prevention
records stay encrypted on the Mac using an AES-GCM key in macOS Keychain.
Records contain a one-way operation hash, time and meeting facts; source email
bodies and recipient lists are not stored. Completed records become eligible
for removal after 90 days when creating another meeting; unresolved create
outcomes remain blocked to prevent duplicate POSTs. Up to 500 records are kept.
Removing the local Zoom connection deletes its credentials while retaining these
records; meetings and Zoom's OAuth grant are unchanged. Revoke the grant in Zoom
Marketplace's Added Apps. Kosaji does not send mail automatically.

## GitHub Reactions

This feature is off by default. Checking the connection or enabling the feature
asks the installed Mac helper to identify the current GitHub CLI account on
GitHub.com. The same confirmed GitHub account applies across Gmail tabs in this
Chrome profile. Disabling and saving clears the account binding. GitHub CLI
manages its credentials independently.

When enabled, Kosaji checks the displayed sender and comment links in expanded
messages locally. Automatic loading is on by default. Opening a matching message
then asks the Mac helper to fetch reactions. If automatic loading is off, only a
refresh or reaction click initiates a comment lookup. The helper receives the
repository owner and name, issue or pull request number, comment ID, expected
GitHub identity, action and any selected reaction. It uses GitHub CLI to check
the account and comment, read reactions and apply explicit clicks to add or
remove the account’s own reaction. GitHub receives these API requests. People
with access to the comment can see the reaction and the associated GitHub login.

Kosaji does not forward message text, email addresses, notification tokens
or original email links for this feature. No AI service is involved. Counts and
selection state stay in tab memory. The helper keeps no reaction history.

## Calendar Registration

When the user enables Calendar registration and applies the Calendar label,
the Mac helper periodically searches that queue, including archived mail. It
reads the relevant thread, excluding drafts, and sends its context, current
joining/information URLs and extraction instructions to the selected AI CLI.
The AI extracts schedules; deterministic local code validates the complete set,
checks existing events, creates eligible events and verifies them before adding
Calendared and removing Calendar on the exact request messages, then rereading
their labels. Other labels remain unchanged. Ambiguous,
past-only, changed and cancelled requests remain held. No invitation, new Meet
conference, automatic event update/delete or automatic email sending is performed.

This feature connects Gmail and the calendar owner's Google account separately,
using desktop OAuth with PKCE and temporary numeric-loopback callbacks. It
requests Gmail modify scope, Calendar owned-event scope and calendar-list read
scope, plus OpenID/email identity. These OAuth scopes are broader than the
allowed operations; the helper restricts API methods in code. It checks both
expected identities and target ownership. Existing attachment grants are unchanged.
Client secrets and refresh tokens stay in separate Mac Keychain items; access
tokens stay in memory. The helper never logs credentials, mail bodies or URLs.

The user LaunchAgent continues with Gmail/Chrome closed while the Mac is logged
in, awake and online. Chrome communicates over Native Messaging and a private
local Unix socket. Identifiers, dates, hashes, statuses and timestamps are kept
in a private local SQLite journal for duplicate prevention and recovery; source
subjects/bodies, event descriptions and participation URLs are not saved there
or in Chrome storage. Google receives event details and labels. Descriptions
contain necessary purpose/participation details and current source URLs. CLI and
AI-provider retention policies still apply. Calendar settings can show source
links and safe hold/error reasons, without automatically sending support reports.

Optional reconciliation through the Mac helper reads existing registration receipts
and actual events without rewriting the source state. Cancelled, deleted and changed receipts
are retained to prevent recreation. Disabling registration or disconnecting
Google stops scheduled writes and keeps recovery records and existing events.

## Gmail Access

The extension runs only on `https://mail.google.com/mail/*`. It observes Gmail's local page structure to protect inbox actions, manage configured recipients in compose windows, open Gmail's native subject editor for replies, expand trimmed content in reply drafts, insert user-requested AI reply drafts, and identify GitHub comment notifications when enabled.

## Removal

Remove Kosaji from `chrome://extensions` to stop its browser features. Reset the module settings first if you also want to clear saved rules from Chrome extension storage. The separately installed Calendar LaunchAgent continues independently: disable Calendar registration or disconnect its Google grants before removing the extension, or stop the Kosaji Calendar LaunchAgent through macOS. Recovery receipts should be retained to prevent duplicate registrations.

## Contact

For questions, use GitHub Issues. See the security policy in the repository for sensitive reports.

Last updated: December 16, 2026.
