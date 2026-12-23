"use strict";
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), { spawnSync } = require("node:child_process");
const { privateFile } = require("./store.cjs");
const LABEL = "com.kosaji.calendar_registration";
const xml = value => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
function installService({ home = os.homedir(), node = process.execPath, platform = process.platform, activate = true, run = spawnSync } = {}) {
  if (platform !== "darwin" || !path.isAbsolute(node)) throw new Error("invalid_request");
  const directory = path.join(home, "Library/LaunchAgents"), file = path.join(directory, `${LABEL}.plist`);
  fs.mkdirSync(directory, { recursive: true });
  if (fs.lstatSync(directory).isSymbolicLink()) throw new Error("storage_failed");
  privateFile(file);
  const program = path.join(home, "Library/Application Support/Kosaji/ReplyDraft/calendar/service.cjs");
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${LABEL}</string><key>ProgramArguments</key><array><string>${xml(node)}</string><string>--disable-warning=ExperimentalWarning</string><string>${xml(program)}</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer><key>ProcessType</key><string>Background</string><key>StandardOutPath</key><string>/dev/null</string><key>StandardErrorPath</key><string>/dev/null</string></dict></plist>\n`, { mode: 0o600 });
  if (activate) {
    const domain = `gui/${process.getuid()}`;
    const stopped = run("/bin/launchctl", ["bootout", `${domain}/${LABEL}`], { stdio: "pipe" });
    // launchd can acknowledge bootout before it finishes removing the old job.
    // Only that known reload window permits a bounded retry of EIO (exit 5).
    // Never kill a new owner, ignore other failures, or report a failed load as OK.
    let loaded = false;
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; attempt < 20; attempt++) {
      const result = run("/bin/launchctl", ["bootstrap", domain, file], { stdio: "pipe" });
      if (result.status === 0) { loaded = true; break; }
      if (stopped.status !== 0 || result.status !== 5) break;
      Atomics.wait(wait, 0, 0, 100);
    }
    if (!loaded) throw new Error("helper_unavailable");
  }
  return file;
}
module.exports = { LABEL, installService };
