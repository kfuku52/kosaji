# Kosaji Cite companion

This guide is for the **self-contained binary package**. The separate free,
source-only manual ZIP has its own README and uses `node Setup.mjs` with an
official Node.js runtime installed by the user. Its distribution does not require
a Kosaji Developer ID certificate. Do not confuse the two package formats.

This guide is included as `README.md` beside `Install.command` in the companion
ZIP. It covers the packaged macOS installation; no source checkout, Homebrew, or
separate Node.js installation is needed.

Kosaji Cite is not affiliated with or endorsed by Google, Zotero, or the
Corporation for Digital Scholarship.

## Before installing

The AI sidebar can use a locally signed-in Codex, Claude Code or GitHub
Copilot CLI, the MCP server below, or manual prompt and JSON exchange. For
an MCP connection restricted to approved sidebar requests and replies, append
`--ai-only` after the server script in the argument array. This configuration
exposes only `kosaji_docs_ai_request` and `kosaji_docs_ai_reply`. Keep the
ticket private and the panel open. Inspect every source before authorizing
sharing with a client and its provider.

- Use the `arm64` companion on Apple silicon or the `x64` companion on an Intel
  Mac. The architecture and product version are in the ZIP filename.
- Install the Kosaji Cite Chrome extension and copy its ID from
  `chrome://extensions` with Developer mode enabled. Use the ID of the extension
  you intend to connect, not an ID copied from another product or a test machine.
- Install Zotero Desktop and enable its local API. Keep the official Zotero
  Connector available for interoperability checks.
- For a public release, use the Developer ID signed and notarized companion. If
  macOS rejects it, stop and contact support rather than disabling system
  security checks. An ad-hoc development build is not a qualified public release.

## Install

1. Extract the companion ZIP and open `Install.command` from the extracted folder.
2. Enter the Kosaji Cite Chrome extension ID when prompted.
3. Wait for the installation to finish, then reload the extension and open Docs
   tabs if they were already running.
4. Start Zotero Desktop. In the extension popup, use **Create a Kosaji document**
   or **Choose an existing Google Doc** to authorize a disposable document.
   Merely opening an arbitrary existing document does not grant access.
5. Open **Setup and diagnostics** in the extension and check companion,
   extension, document, and Zotero readiness before attempting a citation.

The installer registers Native Messaging for the supplied extension ID, installs
a private LaunchAgent, and starts the local bridge. The runtime, versioned
companion files, and configuration are under
`~/Library/Application Support/Kosaji Cite/`. The private capability is kept
in macOS Keychain. Do not edit the origin, protocol, or capability configuration
to bypass a readiness error.

## Connect an MCP client

The MCP server uses **stdio**. Configure the client to launch the installed Node
binary with the installed `packages/mcp/src/server.js` as its single argument.
There is no HTTP server URL to enter. The installed locations are:

| Setting | Location relative to your home directory |
| --- | --- |
| Command | `Library/Application Support/Kosaji Cite/bin/node` |
| Argument | `Library/Application Support/Kosaji Cite/companion/<installed-version>/packages/mcp/src/server.js` |

After installation, run the following in Terminal to print the actual absolute
paths from the installed configuration. It does not change configuration or read
the Keychain capability, Google tokens, documents, or Zotero items.

```sh
"$HOME/Library/Application Support/Kosaji Cite/bin/node" -e '
const fs = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");
const directory = join(homedir(), "Library", "Application Support", "Kosaji Cite");
const config = JSON.parse(fs.readFileSync(join(directory, "config.json"), "utf8"));
console.log(JSON.stringify({
  mcpServers: {
    "kosaji-docs": {
      command: config.nodePath,
      args: [join(config.companionPath, "packages", "mcp", "src", "server.js")]
    }
  }
}, null, 2));
'
```

Merge the generated entry into your client's MCP configuration without removing
its other servers. Clients with a different configuration format should use the
same `command` and `args` values. Keep the paths as separate JSON values; do not
add shell quotes inside them or replace the home path with `~` or `$HOME`, which
MCP clients may not expand. These generated local paths are for your private
configuration, not public support reports.

Restart the MCP client, list its available tools, and call `kosaji_docs_status`
with `{}`. It checks readiness without changing the document. Resolve reported
connection, authorization, compatibility, or Zotero problems before invoking
mutation tools. List tools to obtain the current input schemas; citation writes
need exact Zotero identities and a fresh idempotency key.

## Update and recover

Finish active document operations before updating. Run the new companion's
`Install.command` with the same intended extension ID, reload the extension and
Docs tabs, regenerate the MCP configuration above, and restart the MCP client.
The MCP argument includes the installed version, so keep it aligned with a
reinstalled companion.

Protocol 3 requires version 0.1.0 or a compatible later 0.1.x patch and all
required capabilities, including `zotero-long-deadline-v1` for longer Zotero
sessions and visible confirmations. Moving from a build without this capability
requires a coordinated extension/companion update. A compatible extension-only
patch does not require reinstalling an already compatible companion; trust the
readiness check rather than editing version metadata.

If a document operation times out or disconnects, call
`kosaji_docs_request_status` with the **same** `idempotencyKey`. For a running
operation, wait and check again. For an indeterminate result, inspect the intended
document and list active citations before deciding what to do. Never change the
key simply to bypass duplicate protection. If cleanup reports
`ROLLBACK_INCOMPLETE`, inspect the cursor anchor and active citation; do not guess
the API result by applying editor Undo.

## Uninstall

Finish active document operations, remove or disable this MCP entry in your
client, and open `Uninstall.command` from the extracted companion folder. It
removes the Native Messaging registration, LaunchAgent, bundled runtime and
installed companions, local audit/idempotency data, socket, and Keychain
capability. Remove the Chrome extension separately in `chrome://extensions` if
you no longer need it. Uninstalling the companion does not remove citations
already stored in a Google document.

## Privacy and support

The bundle includes `Resources/PRIVACY.md`, `Resources/LICENSE`, and the Node.js
license under `Resources/THIRD_PARTY_NOTICES/`. Citation listing reads document
content to extract active fields but does not return manuscript prose in the
tool response. Kosaji has no developer-operated document server or telemetry.

Report reproducible issues on GitHub. Review any diagnostic
report before sharing it; never send document contents, account identities,
tokens, or the installed private configuration file.
