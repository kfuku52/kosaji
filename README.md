![Kosaji — A spoonful of productivity](docs/assets/kosaji-header.png)

# Kosaji

[![Validate](https://github.com/kfuku52/kosaji/actions/workflows/validate.yml/badge.svg?branch=main)](https://github.com/kfuku52/kosaji/actions/workflows/validate.yml)

[日本語](README.ja.md) · [Privacy](PRIVACY.md) · [Development](CONTRIBUTING.md) · [Security](SECURITY.md)

Each Kosaji extension for Chrome works on its own. Install only the ones you need.

| Extension | What it does | Setup |
| --- | --- | --- |
| <img src="extensions/gmail/assets/icon-32.png" width="20" alt=""> [Kosaji Mail](extensions/gmail/) | Check recipients, manage copy rules and control how Gmail displays replies. | [Gmail](extensions/gmail/README.md) |
| <img src="extensions/github/assets/icon-32.png" width="20" alt=""> [Kosaji Repo](extensions/github/) | Load hidden GitHub conversations, reuse replies and preserve attachment names. | [GitHub](extensions/github/README.md) |
| <img src="extensions/calendar/assets/icon-32.png" width="20" alt=""> [Kosaji Calendar](extensions/calendar/) | See upcoming events, spot conflicts and open meeting links at a chosen time. | [Calendar and OAuth](extensions/calendar/README.md) |
| <img src="extensions/docs/packages/extension/assets/icon-32.png" width="20" alt=""> [Kosaji Cite](extensions/docs/) | Work with Zotero citations and bibliographies in Google Docs. | [Docs and macOS companion](extensions/docs/README.md) |

## Try an extension

1. Get the source and keep it in a permanent directory. For Mail or Repo, use the corresponding folder under `extensions/`. For Calendar or Cite, configure your own Google project and build the extension first. The [Google setup guide](docs/google-setup.md) covers both.
2. In `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the directory containing the product’s `manifest.json`. Use a separate profile for testing.
3. Open the extension’s settings. Optional integrations can share data with a Google account, an installed CLI or an external provider. Review the product’s privacy notes before enabling them.

Updates are manual. Keep the same directory and extension ID, reload the extension, and refresh open tabs. Check helper versions separately. Removing an extension or changing its ID can make local settings inaccessible. Never enable two copies against the same account or document.

## Support and license

Use GitHub Issues for reproducible bugs and feature requests. Contributions are welcome by pull request. Maintenance is best effort. Do not post sensitive information. Use the [security policy](SECURITY.md) for vulnerabilities.

Kosaji is an independent project. Product names and marks belong to their respective owners. Code and original artwork are available under the [MIT License](LICENSE). See [Cite’s provenance notes](extensions/docs/docs/PROVENANCE.md) for interoperability and dependency details.
