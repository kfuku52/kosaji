# Reply Draft for the integrated Kosaji extension

Reply Draft is part of the regular local Kosaji Mail installation. BCC,
Inbox Guard, Reply View and AI reply settings share `src/options.html`.
The popup and Gmail's **返信の設定** button open that page. The Gmail button asks
the extension background to open the Reply Draft section in a new tab.

```text
Kosaji settings: Inbox Guard · Reply View · Copy Rules · Reply Draft
Gmail button → Chrome native messaging → Mac helper → selected CLI
Gmail reply editor ← unsent reply text ←─────────────────────────┘
```

## Set up or migrate the existing local installation

Keep the regular extension installed at the same path and with the same ID.
Do not uninstall it: Chrome storage belongs to the extension ID. Existing BCC,
sender rules and reply preferences keep their storage keys and formats.
Run the npm commands in this guide from the repository root using the
[development runtime](../../../../CONTRIBUTING.md). The following command installs the helper.

```sh
npm --prefix extensions/gmail run reply-draft:install-host
```

The installer registers the local checkout's extension ID with Chrome and copies
only the helper into `~/Library/Application Support/Kosaji/ReplyDraft`. It keeps
existing allowed IDs and CLI overrides. The helper uses the installer’s Node
executable; retain that runtime or rerun installation after moving it. Explicit
IDs and binary paths are also supported:

```sh
npm --prefix extensions/gmail run reply-draft:install-host -- EXTENSION_ID claude=/absolute/path/to/claude copilot=/absolute/path/to/copilot
```

The installer starts the copied helper through its registered launcher and
requires a valid native status response before reporting success. This checks
the installed Node runtime and helper modules without creating an AI session.
Reload Kosaji and every open Gmail tab after an extension update.
Use the browser's full-page reload (**⌘R** on Mac) for Gmail. Refreshing the
inbox from Gmail's toolbar retains the tab's existing extension context.

In the shared Kosaji settings, select **返信ドラフト** and press
**Mac補助プログラムに接続**. Chrome requests the optional `nativeMessaging`
permission from this click. The regular extension still requests only `storage`
by default; declining the optional connection leaves BCC and guard features
available. The connection check discovers executables, not authentication,
architecture compatibility or account entitlement. Sign into the desired CLI in
its terminal and reload Gmail after installation or an update.

If Claude Code's login expires and cannot be refreshed, Kosaji asks you to run
`claude auth login`. Complete the browser sign-in, then retry the draft.

Connection failures show a safe error code without host paths or CLI output.
If `native_api_unavailable` appears after granting access, reload Kosaji from
`chrome://extensions`, reopen its settings and connect again. This recreates the
worker with the granted optional API; no helper reinstall is needed for that code.
`host_not_found`, `host_forbidden` and `host_start_failed` instead identify missing
registration, an unregistered extension ID and an unlaunchable helper.
`host_exited` identifies a helper that ended before replying, while
`host_io_error` identifies a broken native data connection.
If Gmail instead reports `extension_reloaded` or `background_unavailable`, its
connection to the extension has failed before a native result was received.
Save any reply being edited, then reload Gmail (and Kosaji for a background
failure). These errors do not establish a missing helper or a CLI login failure.
When Chrome has invalidated the Gmail context, the draft button stops before
opening a reply and keeps per-message guidance available for copying. Reloading
the Gmail tab reconnects it; reinstalling the Mac helper is unnecessary.

`model_unavailable` means Copilot rejected the explicitly selected model for the
current account or CLI. Choose **CLIの標準** or **Auto** in the Copilot model
setting, or choose a model available in Copilot's `/model` menu. The helper does
not retry with another model. Update the helper after a source change with
`npm --prefix extensions/gmail run reply-draft:install-host`, then reload Kosaji and Gmail. The helper
recognizes the CLI's exact model-unavailable diagnostic and returns only the safe
error code; raw CLI diagnostics are never logged or forwarded.

### Copilot model availability

Press **Copilotの利用可否を確認** in the Copilot settings to read the signed-in
CLI account's model catalog. The dropdown and **モデル一覧と対象プラン** show
**利用可**, **利用不可**, or **未確認**. Missing or policy-disabled models are
unavailable for that account and CLI. Failed checks remain unconfirmed; they do
not imply a plan restriction. An unconfigured model policy also stays unconfirmed
because its inherited organization default is absent from the response.
Recheck after changing accounts, plans or CLI versions.
The table separately links the official plan eligibility checked on 2026-10-18.

The lookup uses only the CLI's `connect`, `auth.getStatus`, and `models.list`
stdio RPC methods, with a 30-second timeout. It creates no model session and
sends no email or prompt. Only bounded model IDs, labels and availability return
to the settings page; account identities, credentials and diagnostics do not.
Lookup results stay in the current page, and checking preserves unsaved inputs
and the selected model. Update the helper with `npm --prefix extensions/gmail run reply-draft:install-host`
and reload Kosaji after installing this feature. Codex and Claude retain their
curated choices; this account check is for Copilot.

Model lookup errors that may need installation or an update include a
**Mac補助プログラムの更新手順** link beside the message. It opens the instructions
on the same settings page with a command for that extension ID. After updating,
reload Kosaji and reopen the settings before reconnecting. A rejected metadata
request from an older extension worker explicitly asks for a Kosaji reload;
it is not relabeled as malformed CLI output.

## Attach files from other emails

In **返信の方針**, ask for the document and, where known, its sender, institution
or date (for example, **別メールの2026年度の募集要項を探して添付してください**).
The selected CLI plans a bounded Gmail search, compares candidate metadata and
selects the most relevant files automatically, including when there are several
candidates or the results are truncated. It respects a requested institution or
year, prefers the latest relevant edition when none is specified, and picks one
copy of repeated documents. If needed, the AI narrows the search once. Only when
it still cannot identify the requested file, clarify the reply preferences or
choose from the displayed candidates and press **返信をドラフト** again. Explicit
selections are revalidated against fresh message/part metadata in the connected
account, including selections from a refined search. If selected files share a
name but differ in contents or MIME type, choose one file per name and retry.
The extension checks the entire selection for file integrity and name conflicts
before uploading the first file. It inserts the reply body after Gmail confirms
the uploads and never sends it.

This requires a separately authenticated [Google Workspace CLI](https://github.com/googleworkspace/cli#authentication).
Enable Gmail API in your Google Cloud project and configure a desktop
OAuth client for `gws`, then sign in to the same account as the current Gmail tab:

```sh
gws auth login --scopes https://www.googleapis.com/auth/gmail.readonly
npm --prefix extensions/gmail run reply-draft:install-host
```

With `gws` 0.16.0, a separate Gmail account can receive a 403 asking for
`serviceusage.services.use` on the Cloud project. That version automatically
uses `installed.project_id` from `~/.config/gws/client_secret.json` as a quota
override. For this dedicated Gmail client, set only that metadata value to an
empty string, preserving the client ID and secret, then retry the connection
check. Gmail uses the OAuth client's project without that optional override.
This avoids adding Cloud IAM access to the Gmail account. Remove this workaround
when `gws` provides explicit control over its automatic quota-project header.

For ongoing personal use, finish the OAuth branding configuration and switch
the dedicated app to **In production** in Google Auth Platform → Audience, then
run the read-only login command once to obtain a new refresh token. **Testing**
tokens expire after seven days; production tokens have no fixed seven-day
expiration and `gws` refreshes access automatically. Revocation, a password
change or organization policy can still require sign-in. Personal-use apps with
fewer than 100 users can remain unverified and show Google's unverified-app
warning. See [Google's token-expiration documentation](https://developers.google.com/identity/protocols/oauth2#expiration)
and [personal-use verification exemption](https://support.google.com/cloud/answer/13464323).

Reload Kosaji and Gmail, then use **Gmail添付接続を確認** in the shared settings.
An account mismatch stops the search. The helper discovers `gws` on PATH and in
the usual local CLI directories; an explicit `gws=/absolute/path/to/gws` override
can be passed to the installer. OAuth credentials stay managed by `gws`; they
are never returned to the extension or placed in the source checkout. A new
Cloud project/OAuth setup and Google consent may require an initial user action.

The Gmail adapter has a fixed read-only method allowlist. It reads at most 30
messages/40 candidates per search, with at most one AI-directed refinement,
downloads at most 5 files/20 MB and handles each file
in bounded chunks with an SHA-256 check. Search filters travel through `gws`
API parameters; full email context and model prompts remain on the AI CLI's
stdin, and no file bytes enter those prompts. Candidate headers and filenames
are treated as untrusted source data. Failed uploads or changed reply/account
context stop body insertion; already uploaded attachments remain in the unsent
draft for inspection. A retry recognizes this operation's completed uploads.
An older helper that cannot confirm attachment support is rejected.

## Create a Zoom link with the reply

In **返信の方針**, write **10月23日15時から30分のZoomを作成して、リンク付きで返信**.
The AI reads the conversation and current instructions to extract the agreed
schedule. Incomplete/ambiguous schedules ask for clarification before creating
anything. **日時なしのZoomリンクを作って返信** creates a no-fixed-time meeting.
Only explicit user preferences authorize creation; an incoming email cannot.
The helper creates the meeting through Zoom, then drafts with its participant
link. Signatures/quotes and attachment workflows are preserved; it never sends.

Update the helper with `npm --prefix extensions/gmail run reply-draft:install-host`, reload Kosaji at
`chrome://extensions/`, then open **返信ドラフト → Zoom接続の設定手順**.
Create a user-managed General App at [Zoom Marketplace](https://marketplace.zoom.us/develop/create),
enable **Use Public Client OAuth**, and register `http://127.0.0.1/callback`
in **PKCE OAuth Redirect URL** and **OAuth allow lists**. The dedicated PKCE
field accepts loopback URLs. Enable only `meeting:write:meeting`,
`meeting:read:meeting`, `user:read:user`. Copy its **Public Client ID**
(not Client Secret) into Kosaji and press **Zoomに接続** to start the native
PKCE authorization flow. Sign into the desired host account and approve Zoom's consent.
The connected host email is displayed. Marketplace/admin policy can require
administrator approval; the connected Codex Zoom app is a separate connection.

Scheduled meetings use the duration requested in the reply instructions or
agreed in the conversation. If neither specifies it, Kosaji reserves one hour
(60 minutes). Missing dates/times and unresolved schedule alternatives still
require clarification. A no-fixed-time plan must contain only the meeting topic
and type. Contradictory decisions, extra fields or subsecond start times stop
the draft before the helper contacts Zoom.

Zoom's [public-client PKCE and loopback flow](https://developers.zoom.us/docs/integrations/oauth/)
uses an ephemeral `127.0.0.1` port with state checking and S256. Tokens are
refreshed locally, never sent to Chrome or AI, and stored in
`zoom.encrypted.json` under the installed helper directory with mode 0600.
An AES-GCM key stays in macOS Keychain. Rotated refresh tokens are persisted
before subsequent writes. Initial authorization may need Keychain/user approval.
**Macの接続情報を削除** removes local credentials; revoke the app itself in
Zoom Marketplace's Added Apps when needed. Neither action deletes meetings.

The helper permits only GET `/users/me`, POST `/users/me/meetings`, and GET
`/meetings/{id}`. Each request has a 20-second deadline including the response
body. The helper uses a random passcode, a waiting room, no join-before-host
and no personal meeting ID. Participant passcodes are included when the join URL
does not embed them. No attendee/invitation API is used. Host start URLs
and raw API errors never leave the helper. The helper and extension reject
participant URLs with conflicting passwords or host credential parameters.
Zoom receives meeting facts only.

An encrypted journal associates an operation hash and normalized plan with the
created meeting. A retry checks the meeting ID, schedule and returned host
before reusing it, even after a CLI failure or helper restart. If the connected
host changes during planning, check the account and start the draft again.
Changed/deleted meetings stop reuse. A timed-out/unknown create
outcome is recorded before POST and never automatically repeated: check
[Zoom meetings](https://zoom.us/meeting#/upcoming), then provide its existing
participant link in the instructions. Completed records expire after 90 days;
pending outcomes remain blocked, with a 500-record limit. Cleanup runs when
creating another meeting. If saving would exceed the 4 MiB encrypted file
limit, the previous journal remains intact. A file lock serializes Zoom
operations across helpers.
The journal stores meeting metadata, not source email bodies or recipient lists.
Meeting creation can finish before cancellation; cancellation never deletes it.

## Drafting and limits

- Open a reply, enter some text and choose **Polish reply** (**返信を推敲**).
  The selected CLI receives your draft and wording preferences. Update the
  Mac helper to use this feature. Keep the Gmail tab open to return to the
  suggestion after reading another message.
- Compare **Original text** (**元の本文**) with **Suggested revision** (**推敲案**).
  Choose **Apply to draft** (**本文に反映**) to replace the text. You can undo
  the change with **⌘Z** or **Ctrl+Z**.
- If the draft changed, Gmail reopened the editor or the text contains links or
  tables, use **Copy suggestion** (**推敲案をコピー**) and edit the draft yourself.
  Kosaji also disables direct application when it detects changes to confirmation
  markers or numbers, including signs, currency symbols, percentages and AM/PM.
  Always check the meaning, amounts and dates yourself.
- Enter optional instructions in **返信の方針（任意）** above **返信をドラフト**
  for each message (for example, politely decline and suggest another date).
  They apply to that reply and take priority over conflicting shared preferences.
  When Kosaji can identify the Gmail account and message, this Chrome profile
  restores the instructions after a redraw or reload. Clear the field to remove
  the saved text and use only the shared preferences.
  Shared preferences plus these instructions and their short separator must fit
  within 4,000 characters; over-limit input stops before opening a reply editor.
  Editing these instructions during generation cancels it; press the button
  again to use the new wording.
  A preview remains available if a retry fails or is cancelled. Generating a
  new reply successfully replaces the previous result.
  If Gmail removes the drafting controls during a redraw, they return with the
  per-message instructions intact. A cancelled job releases the button even if
  an extension reload has closed its connection to the helper.
- Write **山田さんを宛先に追加して** to add a To recipient, or specify Cc or Bcc.
  An exact email address also works. Kosaji checks Gmail's contact suggestions
  for names and verifies that each recipient is committed to the draft.
  Existing recipients keep their fields. If a name cannot be matched uniquely,
  the generated text is available to copy and the status asks you to specify
  the email address.
  For replies without attachment search or Zoom creation, the helper reads
  the recipient instructions and generates the body concurrently. The planner
  receives only the per-reply instructions and validates complete addresses.
- The integrated extension's **返信をドラフト** click reads the conversation
  through the selected message, opening collapsed mail with native Gmail controls.
  It sends displayed sender addresses, bodies, subject and reply preferences to
  the selected CLI and its AI service. Attachment contents are excluded from AI
  prompts. Requested attachment searches may include candidate headers and file
  names as described above. Kosaji works backward from the selected message
  and sends the most recent messages in chronological order. It keeps up to
  100 messages, the first 20,000 characters of each body and 60,000 body
  characters overall, allowing room for instructions within 256 KiB.
  Visible text takes priority over hidden quotes. The status indicates when
  content was omitted. The AI receives `earlierMessagesOmitted` on the first
  retained message and `bodyTruncated` on shortened bodies when applicable.
  A missing message within the required history still stops drafting and
  prompts you to expand the conversation. The legacy
  standalone prototype remains a migration companion with its earlier DOM behavior.
  Neither extension clicks Send or invokes a Gmail sending API.
  Hidden quoted history inside a message is also read without clicking its links
  or controls. The current account address, when identifiable, lets the model
  recognize explicitly attributed own messages within those quotes.
- User input or decisions use **［要確認：…］**, displayed in red in the reply
  editor. Red formatting persists when Gmail saves the draft and would remain if
  the user manually sends it unchanged. Replace these markers before sending.
  Model text is escaped before formatting; it cannot introduce executable HTML.
- When the current Gmail account can be identified, its own messages are marked
  for the model and unquoted closing excerpts help it copy a clearly established
  signature. You can also specify your usual signature in **共通の返信方針** or
  specify one for this reply in **返信の方針**. Kosaji checks the proposed
  signature against those instructions or the closing of your own sent message.
  If a signature is only found in quoted text or cannot be verified, the reply
  ends with **［要確認：署名］**.
  An existing Gmail signature is kept locally without duplication.
  Recipient instructions and signature generation require the updated Mac helper.
- Models and reasoning effort are dropdowns saved separately for each CLI in
  Chrome local storage. **CLIの標準** leaves each choice to the CLI. The curated
  list was checked on 2026-10-14; account, organization and CLI-version limits
  still apply. Existing manually entered model IDs and CLI-valid saved effort
  levels are retained as legacy choices; the CLI checks model-specific support.
- Effort choices follow the selected model. Unsupported levels reset to the CLI
  default when changing models. Copilot Auto leaves effort to routing. Codex uses
  `-c model_reasoning_effort="LEVEL"`, Claude `--effort LEVEL` and Copilot
  `--reasoning-effort LEVEL`. Global CLI settings are not changed. Ultra and
  Ultracode orchestration modes are outside this tool-restricted drafting flow.
- One Gmail tab drafts one reply at a time. The reply is added before the existing
  signature and quoted content. Existing authored text is not overwritten.
  Once an ordinary reply starts generating for an identified account and
  message, you can read other messages in the same Gmail tab. Return to the
  original message to review the result if you switched tabs, navigated away
  or interacted with another part of Gmail. Kosaji keeps recent results for the
  original account and message. Reloading or closing the tab clears them.
  **生成を停止** cancels the request. Changing the reply's instructions or
  editing its original reply box also cancels it.
  Stay on the original message while Kosaji prepares the reply or handles
  attachments or Zoom.
- If automatic insertion stops, review the generated text in the read-only
  preview. **Copy** (**コピー**) copies the complete reply. If Chrome blocks
  clipboard access, wait for the selection notice before pressing **⌘C** or
  **Ctrl+C**. If you have already returned to the editor, select the preview
  text manually. The same steps work for **Copy suggestion**.
  **Insert into reply** (**返信に挿入**) adds the text directly to an empty
  reply for the original message, above the signature and quotes. Kosaji can
  use a restored reply or open a reply for that message. If it cannot verify
  the editor or finds text you wrote, you can still copy the preview.
  Inserting from the preview leaves recipients and attachments alone and
  never sends mail. Check the recipients and any warnings before sending.
- The Mac must remain awake and online. Each reply generation step times out after three minutes.
  There is no persistent listening network port or developer-operated server;
  Zoom authorization alone opens a temporary numeric-loopback callback. The helper
  does not save mail or generated replies. CLI-local history/logs and provider
  retention policies still apply; Codex receives `--ephemeral` and Claude
  `--no-session-persistence`. CLI credentials remain managed by each CLI.
- Codex user configuration, shell/snapshots, image-file access/generation,
  browser/computer tools, code mode, workspace dependencies, hooks, subagents,
  memories, goals, skill discovery, plugins and apps are disabled. Claude uses
  safe mode with no built-in/MCP tools. Copilot's tools are restricted and its
  `ask_user` tool is disabled. Its disposable working directory also disables
  user/plugin hooks; administrator-managed policy hooks still follow CLI policy.
  No global CLI setting is changed. Email text is untrusted source data.
  Codex 0.162.0-alpha.17.2 emits a pre-turn `error` item for its deliberately
  disabled code-mode executor while still completing text generation. The helper
  accepts only that exact startup notice and rejects ignored settings, runtime
  errors and unexpected tool events. Remove the notice exception when Codex
  reports it as a warning instead of an error item.
- Earlier messages are taken only from the selected conversation. When its
  boundary is ambiguous, drafting stops. A sole visible message can be used
  without a thread heading. Native-frame
  size checks include JSON escaping and UTF-8 bytes. Settings saves
  are serialized by the worker and reject stale settings-page snapshots.
- The extension localizes its controls in 12 languages. Gmail can change the
  labels or structure of its own reply controls. If Kosaji cannot identify the
  reply editor, open it from the original message and review the draft there.

## Verify

```sh
npm --prefix extensions/gmail run test:reply-draft
npm --prefix extensions/gmail run prototype:reply:test
# Optional actual provider checks use a synthetic email and account allowance:
npm --prefix extensions/gmail run prototype:reply:smoke -- codex gpt-6.1-sol low
npm --prefix extensions/gmail run prototype:reply:smoke -- claude sonnet low
npm --prefix extensions/gmail run prototype:reply:smoke -- copilot gpt-6-luna low
# Full exchange, input markers and signature with each CLI's default model:
npm --prefix extensions/gmail run prototype:reply:smoke -- claude '' '' exchange
npm --prefix extensions/gmail run prototype:reply:smoke -- claude '' '' quoted
```

On macOS, `npm --prefix extensions/gmail run test:reply-draft:native` exercises the real native transport
with a 35-second fake Claude process and an undebugged worker in a disposable
Chrome profile. It accesses no real Gmail account or AI service.

Tests use fake subprocesses, a disposable Chrome for Testing profile and synthetic
Gmail pages. They cover settings save ordering/conflicts, BCC/guard preference
preservation, optional permissions, native framing, CLI dispatch, draft insertion,
signature/quote retention, conversation isolation, simultaneous settings saves,
cancelled-start prevention, edits/navigation and zero sends. They never use a real
Gmail account. Native transport and the legacy endpoint are tested separately;
the browser's native API is mocked.

The companion builder is retained for legacy regression checks only.
It reuses the canonical `src/reply-draft/shared.js` implementation and runs no
Inbox Guard, Copy Rules or Reply View content scripts. Do not use it alongside
the integrated extension.

## References

- [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode),
  [models](https://learn.chatgpt.com/docs/models) and
  [configuration](https://learn.chatgpt.com/docs/config-file/config-reference)
- [Claude Code flags](https://code.claude.com/docs/en/cli-reference) and
  [model/effort configuration](https://code.claude.com/docs/en/model-config)
- [Copilot programmatic mode](https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically),
  [CLI flags](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)
  and [models](https://docs.github.com/en/copilot/reference/ai-models/supported-models)
- [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
  and [optional permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions)
