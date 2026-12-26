# Kosaji Calendar

Connect a Google Calendar account using a Chrome extension OAuth client you control. The extension requests read-only event access. Check calendar selection, meeting links and timing before enabling automatic opening.

Follow the [Google setup guide](../../docs/google-setup.md), then [load the build](INSTALL.md) from `dist/extension`. On a first build without an OAuth client ID, choose **View setup steps** in the popup. Settings shows the extension ID to register in Google Cloud and the build command. Reload the same extension in Chrome after rebuilding.

If `dist/extension` is already configured, building or validating without the client ID writes a test build to `dist/preview` and leaves the installed copy unchanged. To update the installed copy, supply `KOSAJI_CALENDAR_OAUTH_CLIENT_ID` again, along with the matching public key and extension ID if you use a stable key.

Use **Disconnect** in settings to stop background access and clear local calendar data, meeting alarms and notifications. If Chrome cannot finish cleanup, settings keep a reminder to choose **Disconnect** again. You can retry without signing in. If reconnecting fails, background access stays off until you successfully connect again.

If Calendar authorization expires, the popup and meeting chooser clear the displayed meeting details. Kosaji dismisses meeting choice notifications and blocks cached meetings from opening. A successful sync restores prompts for choices that are still available. To clear the local calendar data without reconnecting, choose **Disconnect** in settings.

Choosing **Disconnect** also stops pending meeting launches until you reconnect. Tabs that Chrome has already opened stay open.

**Pause today** and turning off **Meeting Launch** stop automatic openings even during the final calendar check. Use **Skip once** in the next meeting card or beside a later meeting in **Upcoming** to stop automatic opening for just that occurrence. After a skip or a launch, the popup shows **Won’t open automatically**. You can still join manually.

When **Pause today** ends at local midnight, Kosaji requests a fresh schedule for early meetings. Meetings that started during the pause stay skipped even if the late allowance extends past midnight.

**Open tentative meetings too** applies when the event itself is provisional or you responded tentatively. Kosaji keeps unanswered and declined invitations out of automatic launches. If Calendar omits attendees and your response is missing, review the event before joining manually.

If Chrome Sync returns an unreadable launch switch, pause date or timing value,
Kosaji turns off **Meeting Launch**. Review the times in settings before turning
it back on. You can still use **Join** for an individual meeting.

Meeting Guard skips the missing-link warning for Google Meet links and other HTTPS video links listed in the event’s conference details. Kosaji can only open supported Zoom links. For other services, join from Google Calendar.

For Zoom, use a direct HTTPS meeting link on `zoom.us` or `zoomgov.com` (including their subdomains) with the standard HTTPS port. Kosaji accepts `/j/ID`, `/s/ID`, `/my/name`, `/wc/join/ID` and `/wc/ID/join` with an optional trailing slash and meeting parameters. Links with embedded credentials or `.` or `..` path segments are skipped.

While the popup stays open, Today Deck follows background syncs, changes made in other windows, meeting ends and local date changes. Daily totals include finished events. Meeting Guard shows overlaps only for the remaining part of today. Use **Refresh** to check for schedule edits sooner.

If the popup stops receiving replies, it offers a retry after one minute, or 30 seconds for a cached schedule. A retry reads the schedule without repeating a meeting action. After an unconfirmed **Join**, check your tabs before joining again. Interactive Google sign-in stays open while you respond.

If Google returns an incomplete schedule or more than 20 pages, Kosaji keeps the last successful schedule until it expires. This includes timed events with a missing start, end or time zone offset. All-day and cancelled events stay out of the meeting list.

If Chrome stops responding while Kosaji updates meeting alarms, the popup keeps the last confirmed schedule and shows a warning. Choose **Refresh** to rebuild the alarms.

Kosaji retries temporary Calendar errors up to twice per page. If Google asks it to wait more than five seconds, Kosaji ends the current request and leaves the next attempt to a later refresh.

If the final Calendar check fails, Kosaji stops automatic opening for all scheduled meetings with that start time. Choose **Refresh** and use **Join** to open the meeting you want, or check Google Calendar directly.

Set **Minimum free block** to any whole number of minutes from 15 to 120. For example, choose 25 to count gaps long enough for a 25-minute work session. The popup stops counting a gap as soon as fewer than 25 minutes remain.

On busy days, use **Show more events** or **Show more alerts** to review six more meetings at a time. Each list expands independently using the current schedule.

When meetings start together, **Upcoming** and the meeting chooser show their end times so you can tell apart meetings with the same title. If a meeting title, link or end time changes while the popup is open, refresh the schedule and review the meeting before joining or skipping it. When a sync changes an open chooser’s list, choose **Review meetings** to see the new list for that start time. If the update arrives as you select **Skip all**, Kosaji reloads the choices and waits for you to review them before skipping anything.

The meeting chooser expires two hours after the prompt or the meeting start, whichever comes first. An expired chooser clears its meeting details. To join a meeting that is still in progress, use the Calendar popup.

If the chooser loses a reply, **Retry** reloads the same group without repeating **Open this meeting** or **Skip all**. Check your tabs before trying to open a meeting again. Kosaji stops a manual launch if it has not asked Chrome to open the tab within a minute.

When another tab starts opening a meeting from the same list, the chooser hides its actions. If the opening fails, the original choices return. If the meetings changed, review the updated list before selecting one.

If Chrome does not confirm whether it opened a meeting tab, Kosaji suppresses automatic retries for that meeting and other meetings starting at the same time. If **Join** finds an unfinished request, it also warns you and avoids opening a second tab. Check your open tabs before joining manually from the popup.

An open settings page follows connection changes and updates saved values from other tabs or devices. If you are editing a field, Kosaji keeps the form as you left it and shows a notice.

Saving settings updates only the fields you edited. Kosaji keeps your edits on screen and stops the save if another tab or device changed the same field or the combined changes would invalidate the working hours or launch timing. Copy any values you want to keep before choosing **Discard edits and reload**.

If the settings are saved but the meeting schedule fails to refresh, choose **Save settings** again to retry the refresh. You can also change a saved value back and save it immediately.

If Chrome does not confirm a write within eight seconds, Kosaji reads back the
stored data. While the result is uncertain, Kosaji stops changes to the same
data so a delayed write cannot undo a newer change. If the warning persists,
restart Chrome and check the saved settings and schedule before retrying.

If a settings save remains unconfirmed, your edits stay on screen.
Choosing **Save settings** again checks what was stored before retrying. To see
only the stored values, choose **Discard edits and reload**. Settings reads and
diagnostics exports allow a retry after 30 seconds without a response.

[Privacy](PRIVACY.md)
