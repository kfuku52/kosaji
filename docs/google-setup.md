# Connect your own Google project

Calendar and Cite use separate Chrome extension OAuth clients. Use projects and extension IDs you control. Keep credentials outside the repository. Development placeholders let you inspect the UI and run tests without Google access.

## Get a stable local ID

Run the appropriate build from the extension directory with an empty environment for the product variables.

| Directory | Command | Build folder |
| --- | --- | --- |
| `extensions/calendar` | `npm run build` | `dist/extension` |
| `extensions/docs` | `npm run build:extension` | `dist/extension` |

Load the build unpacked in a test profile. Keep the absolute directory fixed and copy the 32-letter ID shown by Chrome. Configure an OAuth audience and test users in your Google Cloud project, then create a Chrome extension OAuth client registered to this ID. Use the client ID, never a client secret. Reload after building and compare the displayed ID again.

## Calendar

Enable Google Calendar API and configure the `calendar.events.readonly` scope. Set `KOSAJI_CALENDAR_OAUTH_CLIENT_ID` in the build environment, run `npm run build`, then reload. For a portable build also supply `KOSAJI_CALENDAR_EXTENSION_KEY` (base64 public key only) and its matching `KOSAJI_CALENDAR_EXTENSION_ID`. Register the resulting ID in OAuth before use. Production packaging checks the pair.

## Cite

Enable Google Docs, Drive and Picker APIs in the same project. Request only `drive.file`. Prepare a dedicated HTTPS origin that you control. The Picker receives a short-lived OAuth token. Anyone controlling its JavaScript can access that token. Never use an unknown host, analytics scripts or a shared deployment with untrusted publishers.

1. Create a browser API key restricted to the Google Picker API and your exact HTTPS site referrer. The browser key is visible to visitors. Set `KOSAJI_DOCS_HOSTED_PICKER_API_KEY`, `KOSAJI_DOCS_PROJECT_NUMBER` (numeric project number), `KOSAJI_DOCS_EXTENSION_ID` and `KOSAJI_DOCS_REQUIRE_HOSTED_PICKER_CONFIG=1`.
2. Run `npm run build:picker-site` and `npm run check:picker-deploy`. Serve only `dist/picker-site` with the headers in `firebase.json`, including no-store, strict-origin and the supplied CSP. For Firebase Hosting, use your own CLI login and specify your own project explicitly. The callback is restricted to `https://EXTENSION_ID.chromiumapp.org/picker`. There is no shared default deployment.
3. Set `KOSAJI_DOCS_OAUTH_CLIENT_ID` and `KOSAJI_DOCS_PICKER_URL` (exactly `https://your-host.example/picker/` with your own host). Run `npm run build:extension`. If using a stable manifest key, also set `KOSAJI_DOCS_EXTENSION_KEY` to its base64 public value and supply the matching ID. Never pass a signing key.
4. Verify the deployed page, permissions, redirect ID, account and extension build before connecting. Follow the [companion setup](../extensions/docs/docs/MANUAL_INSTALL.md). Restrict tests to disposable documents.

The optional Mail integrations use different credentials. Follow the [Mail guide](../extensions/gmail/README.md). A desktop OAuth client and a Chrome extension OAuth client are not interchangeable.
