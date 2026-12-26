# Privacy Policy for Kosaji Calendar

Last updated: December 26, 2026

Kosaji Calendar is a local-first Chrome extension that reads upcoming
Google Calendar events to show a compact day view, warn about meeting risks, and
open supported meeting links at a user-selected time.

## Data access

Kosaji requests read-only access to Google Calendar events. It uses this access
to read event times, response states, locations, conference links, descriptions,
and the minimum attendee state needed for its user-facing features. It does not
request or cache Calendar attachment links.

## Local storage

Settings may be stored in Chrome sync storage. A short-lived cache of normalized
upcoming events, scheduled alarms, skipped/opened meeting identifiers,
short-lived launch claims, and sanitized diagnostics is stored in Chrome local
storage.

Normalized events, scheduled launch records, launch claims, and opened/skipped
meeting identifiers are removed no later than 24 hours after the last successful
Calendar refresh. A simultaneous-meeting choice expires after at most two hours.
Sanitized diagnostic entries are retained for at most 30 days and are also
bounded to the latest 100 entries.

Diagnostics do not include event titles, attendee details, meeting URLs, or event
descriptions. They can be exported only through an explicit user action.
The exported JSON includes the extension version, connection and sync status,
launch settings, and recent sync, alarm and launch outcomes. Entries may include
timestamps, a hashed event identifier, counts, launch timing and an error code.
The export omits unrecognized fields and replaces unknown sync error messages
with a general failure notice. Review the file before sharing it.

## Data sharing

Kosaji does not operate a developer server, transmit calendar data to Kosaji,
sell data, use data for advertising, or include telemetry or remote code. Google
Calendar requests are sent directly from Chrome to Google APIs. Kosaji sends
the authorization token without cookies, bypasses the HTTP cache and does not
follow redirects on these requests.

Each schedule read uses the same authorization token for all pages. If Google
rejects it, Kosaji discards the partial list and starts again once with a fresh
token. It never sends the previous page token with the new authorization.

The optional setup links open Google Cloud Console in a new tab. They do
not include your extension ID or calendar data.

Opening a meeting link sends data to that meeting provider in the same way as
opening the link manually.

## Data removal

Disconnecting Google stops background access and clears local calendar state.
Kosaji cancels pending Calendar reads and retries. If a sign-in prompt is
already open, finish or dismiss it so Chrome can clear authorization. Kosaji
does not use that prompt's result to request more events.
The extension asks Chrome to clear cached authorization tokens, meeting alarms
and meeting notifications. If cleanup is interrupted, a local flag keeps the
retry option available in settings. Removing the extension removes its Chrome storage.

## Contact

For questions, use GitHub Issues. See the security policy in the repository for sensitive reports.
