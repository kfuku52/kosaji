"use strict";
const fs = require("node:fs"), path = require("node:path");
const { generateKeyPairSync, createHash } = require("node:crypto");
const root = path.resolve(__dirname, "../..");
function build(destination = path.join(root, "dist/ai-reply-prototype")) {
  destination = path.resolve(destination);
  if (destination === root || !destination.startsWith(`${path.join(root, "dist")}${path.sep}`)) throw new Error("Build output must be a subdirectory of dist.");
  fs.mkdirSync(destination, { recursive: true });
  const previousManifest = path.join(destination, "manifest.json");
  const key = fs.existsSync(previousManifest) ? JSON.parse(fs.readFileSync(previousManifest, "utf8")).key : null;
  for (const name of ["src", "assets", "_locales", "LICENSE", "PRIVACY.md"]) fs.cpSync(path.join(root, name), path.join(destination, name), { recursive: true });
  fs.cpSync(path.join(__dirname, "extension"), path.join(destination, "src/ai-reply"), { recursive: true });
  fs.cpSync(path.join(root, "src/reply-draft/shared.js"), path.join(destination, "src/ai-reply/shared.js"));
  fs.cpSync(path.join(root, "src/reply-draft/attachments.js"), path.join(destination, "src/ai-reply/attachments.js"));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  manifest.key = key || generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
  manifest.name = "Kosaji Mail — Reply Draft Prototype";
  manifest.description = "Personal Mac prototype: draft replies with a local Codex, Claude Code or GitHub Copilot CLI.";
  manifest.permissions = ["storage", "nativeMessaging"];
  delete manifest.optional_permissions;
  // Only the existing local Kosaji installation may import these preferences.
  manifest.externally_connectable = { ids: [pathExtensionId(root)] };
  manifest.background = { service_worker: "src/ai-reply/background.js" };
  // Run alongside the regular extension. Its Copy Rules and safeguards keep
  // their existing settings and must not be initialized a second time.
  manifest.content_scripts = [{ matches: ["https://mail.google.com/mail/*"], js: ["src/ai-reply/shared.js", "src/ai-reply/content.js"], css: ["src/ai-reply/content.css"], run_at: "document_idle" }];
  manifest.action.default_popup = "src/ai-reply/popup.html";
  manifest.options_ui = { page: "src/ai-reply/options.html", open_in_tab: true };
  fs.writeFileSync(path.join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.appendFileSync(path.join(destination, "PRIVACY.md"), "\n## Personal Reply Draft prototype\n\nThis local prototype also uses nativeMessaging. Only after a user clicks Draft reply, it sends displayed email sender, subject and body text through a Mac helper and the selected CLI to that provider. Attachments are excluded. The helper does not save mail or generated drafts; CLI and provider data retention policies still apply. It inserts an unsent reply into Gmail and does not send mail. Reply preferences are saved in Chrome local storage. This variant is not a Chrome Web Store release.\n");
  return destination;
}
function extensionId(directory = path.join(root, "dist/ai-reply-prototype")) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8"));
  return createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32).replace(/[0-9a-f]/g, hex => String.fromCharCode(97 + parseInt(hex, 16)));
}
function pathExtensionId(directory = root) {
  return createHash("sha256").update(path.resolve(directory)).digest("hex").slice(0, 32).replace(/[0-9a-f]/g, hex => String.fromCharCode(97 + parseInt(hex, 16)));
}
module.exports = { build, extensionId, pathExtensionId };
if (require.main === module) { const directory = build(); process.stdout.write(`${directory}\nExtension ID: ${extensionId(directory)}\n`); }
