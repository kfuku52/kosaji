# Calendar registration from Gmail labels

Calendar registration is an optional Mac helper feature. Add **Calendar** to a
Gmail conversation, including archived mail or from a phone. The helper reads the
latest thread and registers definite future occurrences. Only after every event
and the final labels have been reread and verified does it finish. It adds
**Calendared** and removes **Calendar** from the frozen request messages in the
same Gmail batch request. Other labels remain unchanged. **Calendared** means
verified completion, never merely read or expired. Held mail retains Calendar.

## Install and connect

1. Run the npm commands in this guide from the repository root with the
   [development runtime](../../../CONTRIBUTING.md). Keep the existing extension ID
   and run `npm --prefix extensions/gmail run reply-draft:install-host`. This updates
   the existing reply/attachment/Zoom helper and installs the Calendar LaunchAgent.
   Alternatively, extract the separately distributed Mac helper ZIP and run
   `node install.cjs EXTENSION_ID`. The extension ZIP alone cannot update it.
2. Reload Kosaji and Gmail. Open **Settings → 予定登録**. Set the source Gmail
   account, calendar owner's account, exact calendar ID, timezone and interval.
   These accounts may differ. Save with registration disabled. Defaults are
   Asia/Tokyo and 10 minutes; personal account IDs are local configuration.
3. In your Google Cloud project, enable Gmail API and
   Google Calendar API. Configure a Desktop OAuth client and its consent audience.
   Do not use a service account. Enter its Client ID/Secret in the connection form.
4. Connect the Gmail account and calendar owner separately. Each browser flow
   uses state and PKCE with a temporary `127.0.0.1` callback. Gmail requests
   `gmail.modify`; Calendar requests `calendar.events.owned` and
   `calendar.calendarlist.readonly`. Both use OpenID/email for stable identity.
   The second connection can reuse the same client's secret from Keychain.
   Tokens and the client secret never enter Chrome storage or helper journals.
   Initial authorization allows ten minutes for account selection and consent;
   an expired attempt can be restarted without clearing the other saved grant.
   Kosaji clears the secret field as soon as you start a connection. While
   the permission prompt or a helper operation is pending, you can refresh
   status and edit the form. Wait for completion before starting another operation.
   Existing attachment-search `gws` authentication remains separate and read-only.
5. Press **両アカウント・所有者権限を確認**. Gmail profile, both OAuth subjects,
   Calendar's primary account and exact target owner role must match. No test
   event is created. A grant revocation or insufficient scope requires reconnecting.
6. Run **書込みなしで確認**, inspect
   source links and hold reasons, then enable and save. Saving also copies the
   selected Reply Draft provider/model/effort to the Mac. Save again after changing
   those AI choices; reply-writing instructions are never copied to extraction.

If saved settings change while you edit, Kosaji keeps your entries visible
and pauses saving. Copy the values you want to keep, then choose **Discard
edits and reload**. This reads the saved Calendar registration settings
without reloading the rest of the page. **Refresh status** keeps your edits.
If you type during a reload or the helper cannot be reached, your edits stay
in the form. Review the saved settings before reapplying your changes.

If Chrome stops responding during a permission check or loses the helper's
reply, the controls become available again after a timeout. A late reply
cannot restart the action. Check **Refresh status** and the registration
records before retrying, since the Mac may have finished the operation.

The helper runs under the logged-in user through
`com.kosaji.calendar_registration`. It works with Gmail/Chrome closed while the
Mac is awake and online, and catches up after login or sleep. It does not wake
the Mac or run before user login/Keychain availability. Disable registration in
settings to stop scheduled API work; existing events and receipts remain.

Google's Testing consent mode can expire refresh tokens after seven days. Follow
the applicable Google consent/publishing requirements for ongoing use. Public
distribution of a shared OAuth client also requires its own scope and verification
review; publishing an extension ZIP does not supply a ready Google grant.

## Existing registration records

For an existing installation, keep the previous Gmail/Calendar schedule stopped.
With Kosaji disabled and connected, reconcile its registration records through
the Mac helper:

```sh
npm --prefix extensions/gmail run calendar:control -- migrate --legacy-repo /absolute/old/checkout --state /absolute/old/state.json
```

The importer uses the existing
`assistant_state.py` read gateway, checks the completed namespace-migration
receipt, takes nonblocking shared locks and requires no active run or unfinished
Calendar/label write. It also verifies that the old schedule is paused and the
consolidated maintenance scheduler excludes Gmail. It never claims, expires,
aborts, rewrites or relocates the old state.

Registered receipts retain their source IDs, event IDs and dates. Each is read
from the configured calendar; date-only legacy midnight events are recognized.
Matched events can be adopted. Missing, cancelled or changed events retain
suppression receipts, so affected threads are held rather than recreated.
Timed legacy receipts compare normalized instants, so equivalent RFC3339 offset
and UTC representations match while actual time or timezone changes remain held.
Unregistered/dismissed legacy candidates are excluded. All live reads must finish,
and a second source snapshot must still match, before the new journal is updated.
Known differences hold affected requests, without blocking unrelated requests.

## Processing and recovery

The exact paginated query is
`in:anywhere label:Calendar -label:Calendared -in:spam -in:trash`.
Full relevant threads are reread, drafts excluded, and HTML link targets retained.
All original messages' unquoted active text is passed chronologically to AI once;
repeated quoted history is excluded from its input. Full bodies still participate
in source fingerprints. Decoded MIME is bounded to 2 MiB per thread, individual
bodies to 60,000 characters and AI input to the existing native transport limit.
If a thread has conflicting message IDs, damaged text data, invalid UTF-8 or a
byte count that disagrees with Gmail, Kosaji holds the request. Check the
original conversation and retry after Gmail can return a complete copy.
The bounded AI extraction returns the complete occurrence set with source evidence.
Claude Code uses its JSON Schema structured-output channel; presentation text is
not parsed as a plan. Other CLI providers must return a complete JSON plan.
The application validates every plan's source, evidence, dates and URLs regardless
of the provider's format enforcement.
If the provider adds unexpected fields or returns incomplete event details,
Kosaji holds the whole plan before writing to Calendar. A timed event without
a stated duration must have an explicit JSON `null` end to use the default.
The code validates date ranges, IANA zones, grounded URLs/evidence and at most
20 future occurrences. Oversized mail is held, never silently truncated.

Ambiguous dates, quoted/superseded candidates, same-event changes/cancellations
and past-only requests are held. Definite multi-date schedules are processed as
a set. Unrelated overlapping appointments do not prevent registration. Date-only
deadlines/actions use native all-day dates with exclusive ends and transparent
availability; timed meetings use explicit offsets/zones. Missing meeting duration
defaults to 60 minutes and is marked as inferred. Events are private, use calendar
default reminders, have no added attendees or new Meet conference, and preserve
current participation/information URLs in their descriptions.

Exact title/time/location alone cannot establish source identity for adoption.
An existing event also needs a matching current source URL, Kosaji occurrence
properties, or a previously verified source receipt. Otherwise the request is
held as a likely duplicate for manual review; descriptions are never backfilled.

Kosaji checks the full calendar list for ownership and verifies any expanded
default reminders against that calendar. If Calendar returns conflicting
versions of the same event during duplicate checks, registration pauses.
Review the event before retrying. If the insert already succeeded, Kosaji
checks the saved event ID again before applying the **Calendared** label.

A protected local SQLite journal records the full prepared set before creation.
Each occurrence's event ID is fixed before its POST. A process-lifetime SQLite
lock serializes workers and releases on crashes. A protected Unix-domain socket
connects the native host to the independent LaunchAgent; no listening TCP service
is retained. The extension allows 15 seconds for its background permission and
settings checks before contacting the helper. This limit starts after any
interactive Chrome permission prompt. The helper's reply deadline covers the
socket connection and the full response, including partial reads.

Closing Chrome or reaching a reply deadline cannot cancel an operation the
LaunchAgent has already accepted. If the panel reports a timeout, refresh the
status and check the conversation's registration records before retrying.

Every created or adopted event is reread, then all events are reread again before
labeling, with at most four independent final reads in flight. Every read group
settles before an error is reported, and any error prevents label changes.
Only the exact frozen request IDs are sent to Gmail's
[batchModify API](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/batchModify),
adding Calendared and removing Calendar together. A final full-thread reread
verifies every target's labels and unchanged content; later messages are never
swept into completion. A changed thread or revoked request label stops unfinished
registration. Verified receipts permit label-only recovery when Calendared is
present after Calendar was removed, including partial or unknown batch outcomes.
Missing both labels does not authorize their restoration.
After a lost create response, recovery reads the same event ID;
it never generates a replacement ID. After label failure, verified events are
reused and AI is skipped when only labeling remains. Changed/deleted events,
different reconstructed plans and multiple matches remain held. No automatic
event update/delete or description repair is performed.

Reapplying Calendar without Calendared re-verifies the saved events before
restoring completion and removing Calendar; it does not discard receipts or
generate another event. Removing only Calendared without a new Calendar request
does not enqueue completed mail. Completed receipts
also protect later labeled replies from recreating deleted or modified events.
Before each new insertion, the start/date is checked again against the current
clock. Label-stage failures retain their exact cause alongside the pending-label
state. Source holds wait for changed mail or manual retry; transient CLI/network
errors remain eligible for scheduled retry. API pagination and journal growth
are bounded; reaching 5,000 request records blocks new records while allowing
existing requests to recover. Keep receipts when investigating this limit.
Upgrading from the earlier label-retention policy rechecks Kosaji's own completed
receipts once, removes their Calendar labels only after verification, and marks
that cleanup complete. It does not sweep unrelated historical Calendared mail.
Stored-receipt previews also revalidate existing events before reporting success.

Use **状態を確認** for running state, last attempt/success and per-request source
links/reasons. Opening the Gmail panel fetches status immediately. Completed
requests include their details in the first response even while another
registration is running; they do not wait for the next polling interval.
The Gmail panel shows records only for the conversation currently open, including
the reading pane. It uses Gmail's visible conversation-header ID, excludes quoted
message content, and clears the previous results when you switch mail, change
accounts or close the panel. Responses arriving for a previous view are ignored,
even if you switch back to the same conversation. A mail with no receipt shows
that explicitly; an unidentified/closed conversation never shows account-wide
history. The settings page retains the complete account-wide list. Thread
filtering precedes receipt/detail limits so an older conversation is still found.
The extension also checks the returned account and filters receipts and preview
results by thread before sending them to the Gmail tab.
**今すぐ処理・再試行** and **書込みなしで確認** in Gmail process only that
conversation, including unfinished label recovery. They cannot register or resume
another mail. **今すぐ処理・再試行** also makes the open conversation a registration
request: it adds **Calendar** only to its eligible messages without **Calendared**,
preserves other labels, and rereads the source and labels before extraction.
Already completed messages are not requested again. A lost label-write response
stops that attempt; retry rereads the labels before deciding whether to add them.
**書込みなしで確認** does not add labels; unlabeled mail explains why it was skipped.
Scheduled runs, settings-page actions and unscoped CLI commands retain label-based,
account-wide processing. Gmail actions get the selected conversation directly and
use its message-level labels. They can recover an existing receipt for that
conversation without scanning the account-wide queue. A scoped action or preview
does not postpone the next scheduled sweep. A skipped conversation does not
advance the success time.
Overlapping status responses are ordered; an older reply cannot erase newer
details, and polling cannot undo a completed manual operation's result. Failures
before a receipt is prepared also appear in the manual response.
Google requests have a 30-second deadline per attempt covering headers and body.
Transient reads and token refreshes may retry once. Uncertain event and label
writes recover through their existing receipt and reread checks. Initial Calendar
screening runs at most four independent reads at a time and settles each group
before continuing. Each insertion still uses fresh source and duplicate checks.
If the AI CLI fails to close its pipes after termination, the helper releases
them after one second so the next scheduled or manual run can proceed.
Completed requests also show each event's title, date/time, location
when present, and **カレンダーで開く** link in both Gmail and settings. All-day
ranges display the final included date. Details are read from the saved event IDs
and verified against their receipts, including registrations made before this
update; changed/deleted events and read failures show a separate detail error.
Titles and links stay in memory and are not added to the journal or Chrome storage.
Details cover the latest 20 completed events per response, with explicit omission
counts if that or the transport-size limit is reached. Detail reads have a shared
15-second deadline so a Google outage cannot hold up status indefinitely.
Identical in-flight reads share one verification; each later request reads Google
again. At most four event reads run concurrently across all displayed requests.
Successful OAuth access tokens are reused in memory until their refresh margin,
with separate deadlines for display reads and registration. Revoked tokens are
discarded. There is no saved or time-based cache of event details.
For a Kosaji-created all-day event, Google may return explicit notifications
equal to the calendar's defaults instead of `useDefault: true` (observed in the
live check). Verification accepts this representation only when every other
hashed field matches and a fresh owner-calendar read confirms the exact same
notification methods and minutes. It never rewrites the event or old receipt.
Different notifications, changed content and adopted events keep strict checks.
Google documents the relationship between defaults and overrides in its
[reminder guide](https://developers.google.com/workspace/calendar/api/concepts/reminders).
`npm --prefix extensions/gmail run calendar:control -- status`, `check`, `preview` and `run`
are the corresponding local commands. Preview is read-only against Google and
does not prepare registration receipts. It can run while scheduling is disabled.
Large manual-run/preview replies explicitly show the total and the first 100
results so they fit the native transport. Status shows the latest 200 saved
requests; processing records are not deleted to shorten a reply.

State stays in `~/Library/Application Support/Kosaji/CalendarRegistration`
(0700 directory, 0600 files). It contains identifiers, dates, fingerprints,
processing states and timestamps; no subjects, bodies, descriptions, joining URLs
or credentials. OAuth grants stay in separate Mac Keychain items. CLI prompts and
results travel through memory/stdin. Google API bodies stay in memory/HTTPS,
never command arguments or temporary payload files. CLI/provider retention rules
still apply; existing tool-disabled/nonpersistent CLI execution settings are used.

## Validation and distribution

`npm --prefix extensions/gmail run test:calendar` covers registration, adoption, partial-set failure,
lost responses, restart/label recovery, concurrent workers, source/account changes,
MIME links, hold policies, OAuth/PKCE, IPC and installer boundaries. Tests use
synthetic mail, mocked Google responses and private temporary state. The loaded
extension check is `npm --prefix extensions/gmail run test:calendar:browser`.
`npm run validate -- gmail` includes both test suites alongside reply, attachment
and Zoom regression checks. Live Google connections and Gmail compatibility
require separate checks.

`npm --prefix extensions/gmail run package:mac-helper` validates and produces a code-only, versioned helper
ZIP. Credentials, installed configuration, operational state and logs are excluded.
Install both the extension and helper updates, keeping the extension ID. Use the
existing release/version/privacy gates before distribution. Rolling back code must
retain the journal and Keychain items; never delete receipts to clear a failure.
