import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchExtension, waitFor } from "../../../packages/shared/extension-browser.cjs";

// Runs inside the intercepted fixture. Timings include its local matcher and
// DOM updates, with no browser automation round trips in the timed loop.
async function measureFind() {
  const query = bar().querySelector("input");
  const input = new Event("input", { bubbles: true });
  const commit = new Event("compositionend", { bubbles: true });
  const enter = new KeyboardEvent("keydown", { bubbles: true, key: "Enter" });
  const back = new KeyboardEvent("keydown", { bubbles: true, key: "Enter", shiftKey: true });
  let searches = 0;
  find.addEventListener("input", () => searches++);
  const iterations = 500;
  const summary = {};
  for (const task of ["typing", "navigation", "composition", "longComposition"]) {
    if (task === "longComposition") strings.push("Example paragraph. ".repeat(10000));
    const times = [];
    for (let run = 0; run < 9; run++) {
      query.value = strings[0];
      query.dispatchEvent(input);
      await Promise.resolve();
      searches = 0;
      const results = [];
      const start = performance.now();
      for (let i = 0; i < iterations; i++) {
        if (task === "navigation") {
          query.dispatchEvent(i % 2 ? back : enter);
        } else {
          query.value = i % 2 ? strings[3] : "a+b [2]";
          if (task === "composition" || task === "longComposition") query.dispatchEvent(commit);
          query.dispatchEvent(input);
        }
        await Promise.resolve();
        results.push(count());
      }
      const ms = performance.now() - start;
      const expected = task === "navigation" ? "2 of 4" : "1 of 2";
      if (results.some((value, i) => value !== (i % 2 ? "1 of 4" : expected))) {
        throw new Error("Unexpected matches during " + task);
      }
      if (run >= 2) times.push(ms);
    }
    times.sort((a, b) => a - b);
    summary[task] = { iterations, searches, medianMs: times[3], minMs: times[0], maxMs: times.at(-1) };
    if (task === "longComposition") strings.pop();
  }
  return summary;
}

// Stage the real content scripts alone. No OAuth or Native Messaging in this test.
const root = mkdtempSync(join(tmpdir(), "kosaji-find-"));
let browser;
try {
  const source = "packages/extension";
  const { manifest_version, name, version, default_locale, content_scripts } =
    JSON.parse(readFileSync(join(source, "manifest.template.json")));
  for (const entry of content_scripts) {
    for (const key of ["js", "css"]) entry[key] = entry[key].map(file => "src/" + file);
  }
  for (const dir of ["src", "assets", "_locales"]) cpSync(join(source, dir), join(root, dir), { recursive: true });
  writeFileSync(join(root, "manifest.json"), JSON.stringify({ manifest_version, name, version, default_locale, content_scripts }));
  browser = await launchExtension(root);
  const url = content_scripts[0].matches[0].replace("*", "synthetic-document/edit");
  const page = await browser.page(url, { [url]: readFileSync("test/browser/find-spaces.html", "utf8") });
  const { evaluate, sessionId } = page;
  const type = text => browser.cdp.send("Input.insertText", { text }, sessionId);
  async function key(key, modifiers = 0) {
    for (const type of ["keyDown", "keyUp"]) {
      await browser.cdp.send("Input.dispatchKeyEvent", {
        type, key, code: key, modifiers, windowsVirtualKeyCode: key === "Enter" ? 13 : 27,
      }, sessionId);
    }
  }

  for (const space of [" ", "\u00a0"]) {
    await evaluate("start()");
    await type("Supplementary");
    assert.equal(await evaluate("!bar() && quick === document.activeElement"), true);
    await type(space);
    await waitFor(() => evaluate("bar()?.querySelector('input') === document.activeElement"), "focus after first space");
    await type("Fig." + space + "1");
    await waitFor(() => evaluate("count() === '1 of 4'"), "all four space combinations");
    assert.equal(await evaluate("document.activeElement.value"), "Supplementary" + space + "Fig." + space + "1");
    assert.equal(await evaluate("byId('replaceAll').getClientRects().length"), 0);
    await key("Enter");
    await waitFor(() => evaluate("count() === '2 of 4'"), "next result");
    await key("Enter", 8);
    await waitFor(() => evaluate("count() === '1 of 4'"), "previous result");
    await evaluate("document.activeElement.select()");
    await type("a+b [2]");
    await waitFor(() => evaluate("count() === '1 of 2'"), "literal punctuation");
    await key("Escape");
    await waitFor(() => evaluate("!bar() && !regex.checked"), "cleanup after close");
  }
  await evaluate("start()");
  await type("a+b [2]");
  await waitFor(() => evaluate("count() === '1 of 2'"), "pasted query");
  if (process.argv.includes("--benchmark")) {
    console.log(JSON.stringify(await evaluate(`(${measureFind})()`)));
    await evaluate("document.activeElement.select()");
    await type("a+b [2]");
    await waitFor(() => evaluate("count() === '1 of 2'"), "restore pasted query");
  }
  await evaluate("bar().querySelector('[aria-label=\"More options\"]').click()");
  assert.equal(await evaluate("document.activeElement === find && !regex.checked && find.value === 'a+b [2]'"), true);
  assert.equal(await evaluate("byId('replaceAll').getClientRects().length"), 1);
  assert.equal(await evaluate("writes === 0 && byId('replacement').value === 'leave unchanged'"), true);
  assert.deepEqual(browser.fixtureErrors, []);
  console.log("Find bar and space matching passed in Chrome.");
} finally {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
}
