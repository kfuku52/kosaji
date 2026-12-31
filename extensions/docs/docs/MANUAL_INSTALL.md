# Kosaji Cite manual companion

Use the same version of the companion and the unpacked extension. Build both from the same source revision.

## Requirements

- macOS on Apple silicon or Intel, Chrome, and Zotero Desktop with its Local API enabled.
- The matching Kosaji Cite extension ZIP built with your Google project.
- An unmodified official Node.js LTS runtime, at least version 22.13.0, from
  [nodejs.org](https://nodejs.org/en/download). Choose macOS and the architecture
  of your Mac. The official macOS installer is the simplest installation route.
- Permission to install a per-user background companion on this Mac. Managed
  Macs may prohibit manual installation; ask the administrator instead of
  circumventing the policy.

Do not run a repackaged download or disable Gatekeeper, SIP, or other macOS
protections. This setup does not remove quarantine attributes, change system
security settings, download software, or run a network-fetched script. Stop if
macOS reports malware or tampering. Follow only the official Node.js installation
instructions for its runtime.

## Install

1. Install official Node.js. In Terminal, `node --version` should report at least
   `v22.13.0`. If another Node installation takes precedence, use the full path
   to the official Node binary in place of `node` in every command below.
2. Extract the extension ZIP. In `chrome://extensions`, enable Developer mode,
   choose **Load unpacked**, and select the folder containing `manifest.json`.
   Copy the extension ID shown there.
3. Extract this companion ZIP. In Terminal, type `cd `, drag the extracted
   **Kosaji Cite Manual Companion** folder into Terminal, then press Return.
4. Check the runtime without changing your installation:

   ```sh
   node Setup.mjs check
   ```

5. Replace `EXTENSION_ID` with the copied 32-letter ID and run:

   ```sh
   node Setup.mjs install EXTENSION_ID
   ```

   Do not use `sudo`. This verifies Node's official publisher signature and
   standalone system-library dependencies. It copies that runtime without
   re-signing it, installs Kosaji under your user Library, registers Native
   Messaging for exactly the supplied extension ID, and starts a per-user
   LaunchAgent. Its connection capability is stored in macOS Keychain.
6. Reload the extension. Open Zotero Desktop and a disposable Google Doc. Use
   **Create a Kosaji document** or **Choose an existing Google Doc** to grant
   access. Merely opening an arbitrary document does not authorize it.
7. Open the extension's **Setup and diagnostics** and confirm readiness before
   using citation operations. Check the test user list in your Google Cloud project.

## Connect an MCP client

Run this from the extracted companion folder:

```sh
node Setup.mjs mcp-config
```

Merge its JSON into your client's configuration without removing existing
servers. These generated absolute paths are private to your Mac; do not post
them in public support reports. This server uses **stdio**, not an HTTP URL.
Restart the MCP client, list its tools, and call `kosaji_docs_status` with `{}`.
Resolve compatibility, document-authorization, or Zotero errors before writing.

## AI sidebar

Open **AI** in the Chrome reference sidebar. Preview the exact request before
sharing. Direct mode uses an already signed-in Codex, Claude Code or GitHub
Copilot CLI. Copy and paste works with a chat that returns the requested JSON.
Clients may send your manuscript and selected evidence to an external service.
Check the provider's settings and your right to share the material first.

For an MCP connection limited to sidebar requests and replies, choose one of
`node Setup.mjs ai-config codex`, `node Setup.mjs ai-config claude`,
`node Setup.mjs ai-config copilot` or `node Setup.mjs ai-config vscode`.
These commands print the server settings for the installed version without
editing client configuration. Merge the result into the client's user settings.
Restart it and check that `kosaji_docs_ai_request` and `kosaji_docs_ai_reply`
are available. These tools are also included in the full configuration above.

Choose **Chat via MCP** and create a ticket after preview. Paste the chat
instruction into your connected client. Keep the sidebar open and the ticket
private. It expires after 15 minutes and accepts one reply. Choosing a client
does not automatically connect to a specific open chat. Check the result in
the sidebar. Any suggested document change requires a separate confirmation.

## Update and uninstall

ZIP installations do not update automatically. Finish active operations, download
the new companion, verify the download's checksum, extract it, and repeat the
installation with the same intended extension ID. Regenerate MCP configuration
and restart the client: its path includes the installed companion version.
Keep a supported official Node.js LTS runtime updated and reinstall the companion
after updating Node, because the installed companion keeps its own runtime copy.

For removal, finish active operations and run from the extracted folder:

```sh
node Setup.mjs uninstall
```

This removes the companion's LaunchAgent, Native Messaging registration, local
audit/idempotency records, runtime copy, and Keychain capability. It does not
uninstall your separately installed Node.js, delete Google Docs, or change Zotero
items. Remove the Chrome extension and MCP configuration separately.

## Safe recovery

Never replace a failed active citation with plain text. If a document operation
times out or disconnects, check `kosaji_docs_request_status` using the same
idempotency key. An indeterminate result is not proof of failure; inspect the
intended document before retrying, and never use a new key to bypass duplicate
protection. Do not use editor Undo to guess whether a Google API write committed.

## 日本語の手順

AI 連携の準備と使い方は [AI サイドバーのガイド](AI_PANEL.ja.md) を参照してください。

このZIPはmacOS向けの手動導入版です。Kosajiの公証済みアプリではなく、
実行ファイルを含まないJavaScriptのパッケージです。Apple Developerの有料契約は不要です。

1. 公式サイト nodejs.org から、お使いのMac向けのNode.js LTS（22.13.0以上）を入れます。
2. 拡張機能ZIPを解凍し、chrome://extensions のデベロッパーモードから読み込み、IDを控えます。
3. companion ZIPを解凍します。ターミナルで `cd ` と入力し、解凍したフォルダーをドラッグしてReturnを押します。
4. `node Setup.mjs check` で確認し、`node Setup.mjs install EXTENSION_ID` のIDを控えた値に置き換えて実行します。sudoは不要です。
5. 拡張機能を再読み込みし、ZoteroのLocal APIを有効にします。Kosajiの画面から使い捨て文書を作成または選択して、接続状態を確認します。
6. MCP設定は `node Setup.mjs mcp-config` で生成します。更新後も設定の再生成とクライアントの再起動が必要です。

自動更新はありません。Macの保護機能を無効化したり、警告を機械的に回避したりしないでください。
アンインストールは処理完了後に `node Setup.mjs uninstall` を実行します。
文書やZoteroのデータ、別途インストールしたNode.jsは削除しません。

Read `Resources/PRIVACY.md` and `Resources/LICENSE` before use. Kosaji has no
telemetry. Never share manuscript content, Zotero library data, tokens, or private
configuration in support reports.
