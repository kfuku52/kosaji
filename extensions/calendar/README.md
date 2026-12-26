# Kosaji Calendar

Connect a Google Calendar account using a Chrome extension OAuth client you control. The extension requests read-only event access. Check calendar selection, meeting links and timing before enabling automatic opening.

Follow the [Google setup guide](../../docs/google-setup.md), then [load the build](INSTALL.md) from `dist/extension`. A default `npm run build` without OAuth credentials produces a test build that cannot sign in.

Use **Disconnect** in settings to stop background access and clear local calendar data, meeting alarms and notifications. If reconnecting fails, background access stays off until you successfully connect again.

[Privacy](PRIVACY.md)
