import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { uninstall } from "../packages/bridge/src/uninstall.js";

function fixture({
  platform = "darwin",
  launchAgentExists = true,
  launchctlStatuses = [],
  keychainStatus = 0,
} = {}) {
  const homeDirectory = "/tmp/kosaji-docs-uninstall-test-home";
  const directory = join(
    homeDirectory,
    "Library",
    "Application Support",
    "Kosaji Cite",
  );
  const paths = {
    directory,
    launchAgent: join(homeDirectory, "Library", "LaunchAgents", "com.kosaji.docs.bridge.plist"),
  };
  const nativeHostManifest = join(
    homeDirectory,
    "Library",
    "Application Support",
    "Google",
    "Chrome",
    "NativeMessagingHosts",
    "com.kosaji.docs.bridge.json",
  );
  const existing = new Set([directory, nativeHostManifest]);
  if (launchAgentExists) existing.add(paths.launchAgent);
  const calls = [];
  const removed = [];
  let launchctlIndex = 0;

  return {
    calls,
    removed,
    run() {
      return uninstall({
        homeDirectory,
        paths,
        platform,
        getUid: () => 501,
        existsSync: (path) => existing.has(path),
        rmSync(path, options) {
          removed.push({ path, options });
          existing.delete(path);
        },
        spawnSync(command, args) {
          calls.push({ command, args });
          if (command === "/bin/launchctl") {
            const status = launchctlStatuses[launchctlIndex];
            launchctlIndex += 1;
            return { status };
          }
          assert.equal(command, "/usr/bin/security");
          return { status: keychainStatus };
        },
      });
    },
  };
}

test("refuses to remove files whenever bootout fails", () => {
  const subject = fixture({ launchctlStatuses: [0, 5] });
  assert.throws(
    () => subject.run(),
    /Could not stop the Kosaji LaunchAgent; no local files were removed/,
  );
  assert.deepEqual(subject.removed, []);
  assert.equal(subject.calls.some(({ command }) => command === "/usr/bin/security"), false);
});

test("allows an already-unloaded LaunchAgent without attempting bootout", () => {
  const subject = fixture({ launchctlStatuses: [113], keychainStatus: 44 });
  subject.run();
  assert.equal(subject.removed.length, 3);
  assert.deepEqual(
    subject.calls[0].args,
    ["print", "gui/501/com.kosaji.docs.bridge"],
  );
  assert.equal(
    subject.calls.some(({ args }) => args[0] === "bootout"),
    false,
  );
});

test("refuses deletion when launchctl still reports the service after successful bootout", () => {
  const subject = fixture({ launchctlStatuses: [0, 0, 0] });
  assert.throws(() => subject.run(), /LaunchAgent is still running/);
  assert.deepEqual(subject.removed, []);
});

test("deletes scoped files only after a loaded LaunchAgent stops", () => {
  const subject = fixture({ launchctlStatuses: [0, 0, 113] });
  subject.run();
  assert.deepEqual(
    subject.calls[1].args,
    [
      "bootout",
      "gui/501",
      "/tmp/kosaji-docs-uninstall-test-home/Library/LaunchAgents/com.kosaji.docs.bridge.plist",
    ],
  );
  assert.equal(subject.removed.length, 3);
});

test("stops a loaded service even when its LaunchAgent file is already absent", () => {
  const subject = fixture({
    launchAgentExists: false,
    launchctlStatuses: [0, 0, 113],
  });
  subject.run();
  assert.deepEqual(
    subject.calls.slice(0, 3).map(({ args }) => args),
    [
      ["print", "gui/501/com.kosaji.docs.bridge"],
      ["bootout", "gui/501/com.kosaji.docs.bridge"],
      ["print", "gui/501/com.kosaji.docs.bridge"],
    ],
  );
  assert.equal(subject.removed.length, 2);
});

test("refuses deletion when launchctl cannot determine service state", () => {
  const subject = fixture({ launchctlStatuses: [5] });
  assert.throws(() => subject.run(), /Could not determine the Kosaji LaunchAgent state/);
  assert.deepEqual(subject.removed, []);
});

test("non-macOS uninstall skips launchctl and removes only the scoped paths", () => {
  const subject = fixture({ platform: "linux" });
  subject.run();
  assert.equal(subject.calls.some(({ command }) => command === "/bin/launchctl"), false);
  assert.equal(subject.removed.length, 3);
});

test("rejects an unexpected runtime directory before invoking external commands", () => {
  const subject = fixture();
  assert.throws(
    () => uninstall({
      homeDirectory: "/tmp/kosaji-docs-uninstall-test-home",
      paths: {
        directory: "/tmp/not-kosaji",
        launchAgent: "/tmp/not-kosaji.plist",
      },
      spawnSync() {
        throw new Error("must not run");
      },
    }),
    /unexpected runtime directory/,
  );
  assert.deepEqual(subject.removed, []);
});
