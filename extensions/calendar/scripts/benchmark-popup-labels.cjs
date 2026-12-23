// Synthetic popup with native Chrome i18n/DOM. No account or Calendar access.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
// This optional benchmark uses the already prepared sibling's pinned browser.
const { launchExtension } = require("../../kosaji-repo/scripts/dev/extension-browser.cjs");
const baselineRef = process.argv[2] || "HEAD";
const baselineCommit = execFileSync("git", ["rev-parse", "--verify", `${baselineRef}^{commit}`], { cwd: root, encoding: "utf8" }).trim();

async function main() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-calendar-labels-native-"));
  let browser;
  try {
    for (const name of ["src", "assets", "_locales"]) fs.cpSync(path.join(root, name), path.join(fixture, name), { recursive: true });
    const html = fs.readFileSync(path.join(fixture, "src/popup.html"), "utf8");
    assert.equal(html.split('<script src="popup.js"></script>').length, 2);
    fs.writeFileSync(path.join(fixture, "src/popup.html"), html.replace('<script src="popup.js"></script>', ""));
    fs.writeFileSync(path.join(fixture, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Kosaji synthetic performance fixture", version: "0.0.1", default_locale: "en" }));
    browser = await launchExtension(fixture);
    const page = await browser.page(browser.extensionUrl + "/src/popup.html");
    const sources = [
      execFileSync("git", ["show", `${baselineCommit}:src/popup.js`], { cwd: root, encoding: "utf8" }),
      fs.readFileSync(path.join(root, "src/popup.js"), "utf8")
    ];
    for (let i = 0; i < sources.length; i += 1) {
      assert.equal(sources[i].split("  load();").length, 2);
      await page.evaluate(sources[i].replace("  load();", "  globalThis.renderForBench = render;") + `; globalThis.render${i} = globalThis.renderForBench;`);
    }
    // Stable time prevents a timer rollover from changing output between variants.
    await page.evaluate(`globalThis.Date = class extends Date { constructor(...args) { super(...(args.length ? args : [1792717200000])); } static now() { return 1792717200000; } };`);
    const results = [];
    for (const count of [0, 1, 6]) {
      results.push(await page.evaluate(`(() => {
        const count = ${count}, now = Date.now(), names = ["overlap", "tentative", "missing_link", "needs_action"];
        const events = Array.from({ length: count }, (_, i) => {
          const start = now + (i + 1) * 3600000;
          return { id: String(i), title: "Synthetic meeting " + i, start: new Date(start).toISOString(), end: new Date(start + 1800000).toISOString(), startMs: start, meetingUrl: "https://zoom.us/j/123456789", provider: "zoom", flags: [names[i % 4], names[(i + 1) % 4]], autoOpenEligible: true };
        });
        const value = { ok: true, connected: true, settings: KosajiCalendarSettings.DEFAULT_SETTINGS, paused: false, lastSyncAt: new Date(now - 60000).toISOString(), deck: { events, eventCount: count, totalMinutes: count * 30, freeBlocks: [], alerts: events, alertCount: count * 2, nextEvent: events[0] } };
        const native = chrome.i18n.getMessage.bind(chrome.i18n);
        let calls = 0;
        chrome.i18n.getMessage = (...args) => { calls += 1; return native(...args); };
        render0(value);
        const before = document.body.innerHTML, oldCalls = calls;
        calls = 0;
        render1(value);
        const after = document.body.innerHTML, newCalls = calls;
        chrome.i18n.getMessage = native;
        if (before !== after) throw Error("Different rendered HTML");
        // No recording or counting wrapper remains in the timed section.
        const fns = [render0, render1], samples = [[], []], cycles = 250;
        for (let i = 0; i < 20; i += 1) for (const fn of fns) fn(value);
        for (let sample = 0; sample < 9; sample += 1) for (const variant of sample % 2 ? [1, 0] : [0, 1]) {
          const start = performance.now();
          for (let i = 0; i < cycles; i += 1) fns[variant](value);
          samples[variant].push((performance.now() - start) / cycles);
        }
        const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
        return { count, oldCalls, newCalls, beforeMs: median(samples[0]), afterMs: median(samples[1]), samples };
      })()`));
    }
    assert.deepEqual(browser.fixtureErrors, []);
    process.stdout.write(JSON.stringify({ baselineRef, baselineCommit, node: process.version, cpu: os.cpus()[0].model, browser: await page.evaluate("navigator.userAgent"), warmupRenders: 20, samples: 9, rendersPerSample: 250, results }, null, 2) + "\n");
  } finally {
    await browser?.close();
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}
main().catch(error => { process.stderr.write(error.stack + "\n"); process.exitCode = 1; });
