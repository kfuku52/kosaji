# Kosaji Cite

Create and maintain active Zotero citations in Google Docs. Start with a disposable copy, keep backups, and check the bibliography before using a changed document. The extension needs a Google OAuth client, a trusted Picker deployment, Zotero and a local macOS bridge.

1. [Configure Google and build](../../docs/google-setup.md). Load `dist/extension` and record the extension ID.
2. Run `npm run package:companion:manual:build` from this directory on a clean checkout. Extract the ZIP under `artifacts/`. The manual companion contains source and relies on your installed Node.js runtime.
3. Follow [manual installation and removal](docs/MANUAL_INSTALL.md). Match the extension and companion versions. Check readiness before attempting any document operation.

[Privacy](PRIVACY.md) · [Architecture](docs/ARCHITECTURE.md) · [Protocol](docs/BRIDGE_PROTOCOL.md) · [Provenance](docs/PROVENANCE.md)
