"use strict";
const fs = require("node:fs"), path = require("node:path"), { spawnSync } = require("node:child_process");
const { assertSafeReleaseFiles } = require("./check-package-safety.js");
const HELPER_FILES = [
  "LICENSE",
  "PRIVACY.md",
  "package.json",
  "prototype/ai-reply/calendar/engine.cjs",
  "prototype/ai-reply/calendar/gmail.cjs",
  "prototype/ai-reply/calendar/google.cjs",
  "prototype/ai-reply/calendar/install.cjs",
  "prototype/ai-reply/calendar/migration.cjs",
  "prototype/ai-reply/calendar/plan.cjs",
  "prototype/ai-reply/calendar/service.cjs",
  "prototype/ai-reply/calendar/store.cjs",
  "prototype/ai-reply/extension/attachments.js",
  "prototype/ai-reply/extension/calendar-shared.js",
  "prototype/ai-reply/extension/github-shared.js",
  "prototype/ai-reply/extension/shared.js",
  "prototype/ai-reply/github-reactions.cjs",
  "prototype/ai-reply/gmail-attachments.cjs",
  "prototype/ai-reply/install-host.cjs",
  "prototype/ai-reply/native-host.cjs",
  "prototype/ai-reply/native/text-cli.cjs",
  "prototype/ai-reply/zoom.cjs",
  "src/calendar-registration/shared.js",
  "src/github-reactions/shared.js",
  "src/reply-draft/attachments.js",
  "src/reply-draft/shared.js",
];
function packageHelper(root = path.resolve(__dirname, "..")) {
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid helper version");
  assertSafeReleaseFiles(root, HELPER_FILES);
  const dist = path.join(root, "dist");
  fs.mkdirSync(dist, { recursive: true });
  const output = path.join(dist, `kosaji-mail-mac-helper-${version}.zip`);
  const stage = fs.mkdtempSync(path.join(dist, ".kosaji-helper-"));
  const archive = path.join(stage, "helper.zip");
  try {
    for (const file of HELPER_FILES) { fs.mkdirSync(path.dirname(path.join(stage, file)), { recursive: true }); fs.copyFileSync(path.join(root, file), path.join(stage, file)); }
    fs.writeFileSync(path.join(stage, "install.cjs"), '"use strict";\nif(!/^[a-p]{32}$/.test(process.argv[2]||"")){process.stderr.write("Usage: node install.cjs EXTENSION_ID\\n");process.exit(1);}\nconst r=require("node:child_process").spawnSync(process.execPath,[require("node:path").join(__dirname,"prototype/ai-reply/install-host.cjs"),...process.argv.slice(2)],{stdio:"inherit"});process.exitCode=r.status??1;\n');
    fs.writeFileSync(path.join(stage, "README.txt"), `Kosaji Mail Mac helper ${version}\nRequires macOS and Node.js 22.13 or newer.\nUnzip, then run: node install.cjs EXTENSION_ID\nFind EXTENSION_ID in chrome://extensions. Keep the Node runtime in place.\nThis installs the native host and a user LaunchAgent. Registration starts disabled.\nConfigure both Google accounts and OAuth grants in Kosaji Settings > Calendar registration.\nSecrets stay in Mac Keychain; extension ZIP updates do not update this helper.\n`);
    const included = [...HELPER_FILES, "README.txt", "install.cjs"].sort();
    const timestamp = new Date("2020-01-01T00:00:00Z"); for (const file of included) fs.utimesSync(path.join(stage, file), timestamp, timestamp);
    const result = spawnSync("zip", ["-X", "-q", archive, ...included], {
      cwd: stage, encoding: "utf8", env: { ...process.env, TZ: "UTC" }
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error("Helper ZIP failed");
    const check = spawnSync("unzip", ["-tqq", archive]);
    if (check.status !== 0) throw new Error("Helper ZIP integrity check failed");
    fs.renameSync(archive, output);
    return output;
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
module.exports = { packageHelper, HELPER_FILES };
if (require.main === module) process.stdout.write(packageHelper() + "\n");
