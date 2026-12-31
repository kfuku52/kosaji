import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchExtension, waitFor } from "../../../packages/shared/extension-browser.cjs";
import { documentFixture, exampleLines, supplement } from "../test/fixtures/reference-documents.js";

const benchmark = process.argv.includes("--benchmark");
for (const locale of ["en", "ja"]) {
  const root = mkdtempSync(join(tmpdir(), "kosaji-panel-"));
  let browser;
  try {
    const src = join(root, "src");
    execFileSync(process.execPath, ["scripts/build-extension.js"], { env: { ...process.env,
      KOSAJI_DOCS_OAUTH_CLIENT_ID: "000000000000-development-only.apps.googleusercontent.com",
      KOSAJI_DOCS_EXTENSION_OUTPUT_DIR: src, KOSAJI_DOCS_EXTENSION_KEY: "", KOSAJI_DOCS_REQUIRE_STABLE_ID: "",
      KOSAJI_DOCS_REQUIRE_PRODUCTION_CONFIG: "", KOSAJI_DOCS_PICKER_URL: "https://picker.example.invalid/picker/",
    } });
    const manifest = JSON.parse(readFileSync(join(src, "manifest.json"), "utf8"));
    manifest.permissions = manifest.permissions.filter(p => p !== "identity" && p !== "nativeMessaging");
    assert.deepEqual(manifest.permissions, ["sidePanel"]);
    delete manifest.oauth2;
    delete manifest.options_ui;
    delete manifest.action;
    delete manifest.icons;
    manifest.host_permissions = [];
    manifest.side_panel.default_path = "src/" + manifest.side_panel.default_path;
    for (const item of manifest.content_scripts) {
      for (const key of ["css", "js"]) item[key] = item[key].map(file => "src/" + file);
    }
    for (const dir of ["assets", "_locales"]) cpSync(join(src, dir), join(root, dir), { recursive: true });
    // The shared test profile uses en-US. Exercise the second catalog with the
    // same locale and extension i18n APIs, without modifying the user's Chrome.
    if (locale === "ja") cpSync(join(root, "_locales/ja/messages.json"), join(root, "_locales/en/messages.json"));
    const messages = JSON.parse(readFileSync(join(root, "_locales/en/messages.json"), "utf8"));
    const t = name => messages["panel_" + name].message;
    manifest.background.service_worker = "src/start.js";
    const main = documentFixture(exampleLines);
    writeFileSync(join(src, "fixtures.js"), "export const main = " + JSON.stringify(main) +
      ", extra = " + JSON.stringify(supplement()) + ", fileCount = " + (benchmark ? 1000 : 2) + ";\n");
    cpSync("test/browser/reference-worker.js", join(src, "fixture.js"));
    cpSync("test/fixtures/ai-answers.js", join(src, "ai-answers.js"));
    writeFileSync(join(src, "start.js"), 'import "./fixture.js";\nimport "./background.js";\n');
    writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest));
    browser = await launchExtension(root);
    const url = manifest.content_scripts[0].matches[0].replace("*", main.documentId + "/edit?tab=t.0");
    const html = readFileSync("test/browser/find-spaces.html", "utf8") +
      '<a id="citation" href="https://www.zotero.org/google-docs/?BBBBBB" onclick="return false">Example</a><script>\n' +
      'quick.insertAdjacentHTML("afterend", "<span id=matches></span>");\n' +
      'let updates = 0; quick.addEventListener("input", () => setTimeout(() => {' +
      'updates++; byId("matches").textContent = "1 of 1"; }, 25));\n' +
      '</script>';
    const doc = await browser.page(url, { [url]: html });
    const popup = await browser.page(browser.extensionUrl + "/src/popup.html");
    await waitFor(() => popup.evaluate('document.getElementById("panel")?.disabled === false'), "sidebar launcher");
    await browser.cdp.send("Target.activateTarget", { targetId: doc.targetId });
    await popup.evaluate('document.getElementById("panel").click()');
    let panel;
    await waitFor(async () => {
      panel = (await browser.cdp.send("Target.getTargets")).targetInfos.find(
        target => target.url === browser.extensionUrl + "/" + manifest.side_panel.default_path);
      return panel;
    }, "Chrome side panel");
    const { sessionId } = await browser.cdp.send("Target.attachToTarget", { targetId: panel.targetId, flatten: true });
    const evaluate = expression => browser.cdp.evaluate(expression, sessionId);
    const send = (name, params) => browser.cdp.send(name, params, sessionId);
    const resize = width => send("Emulation.setDeviceMetricsOverride", { width, height: 820, deviceScaleFactor: 1, mobile: false });
    const ready = () => waitFor(() => evaluate('document.querySelector("main")?.getAttribute("aria-busy") === "false"'), "sidebar ready");
    const click = async selector => { await evaluate("document.querySelector(" + JSON.stringify(selector) + ").click()"); await ready(); };
    const measure = async (label, expression) => {
      const samples = [];
      for (let i = -2; i < 7; i++) {
        const elapsed = await evaluate(expression);
        if (i >= 0) samples.push(Number(elapsed.toFixed(2)));
      }
      console.log(label + " (" + locale + ")", JSON.stringify({ samples, medianMs: samples.toSorted((a, b) => a - b)[3] }));
    };
    const text = () => evaluate("document.body.innerText");
    const capture = async name => {
      if (process.env.PANEL_SCREENSHOTS) {
        await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
        const { data } = await send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(process.env.PANEL_SCREENSHOTS, name + (locale === "ja" ? "-ja" : "") + ".png"), Buffer.from(data, "base64"));
      }
      assert.ok(await evaluate("document.body.scrollWidth <= innerWidth"), name + " page fits");
      assert.ok(await evaluate('document.querySelector("main").scrollWidth <= innerWidth'), name + " list fits");
    };
    await resize(368);
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: locale === "ja" ? "light" : "dark" }] });
    await ready();
    assert.ok(await evaluate('chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }).then(contexts => contexts.length === 1)'));
    assert.equal(await evaluate('document.getElementById("figures").textContent'), t("figures"));
    await capture("references");
    assert.match(await text(), /Fig\. 1/);
    await click("#scope");
    if (benchmark) {
      await measure("Project name typing, 7 keys, 1000 Docs", '(() => {' +
        'const el = document.querySelector("main input[type=text]"), start = performance.now();' +
        'el.value = ""; for (const key of "Example") { el.value += key; el.dispatchEvent(new Event("input")); }' +
        'return performance.now() - start; })()');
      assert.equal(await evaluate('document.querySelectorAll("main input[type=checkbox]:checked").length'), 1);
    }
    await evaluate("document.querySelector('input[type=checkbox]:not(:checked)').click()");
    await capture("project");
    await click("main button.primary");
    assert.ok((await text()).includes("2 " + t("docs")));
    assert.ok(!(await text()).includes(t("missingCaption")));
    await capture("indexed");
    await evaluate('const box=document.getElementById("search");box.value="Fig. 1";box.dispatchEvent(new Event("input"))');
    assert.equal(await evaluate('document.querySelectorAll("button.entry").length'), 1);
    await click("button.entry");
    await capture("detail");
    await click("button.occurrence");
    assert.match(await doc.evaluate("quick.value"), /Figure.1/);
    assert.equal(await doc.evaluate("updates"), 1);
    if (benchmark) {
      await measure("Sidebar jump, 25 ms simulated Find", 'new Promise(resolve => {' +
          'const main = document.querySelector("main"), button = main.querySelector("button.occurrence");' +
          'const observer = new MutationObserver(() => {' +
          '  if (main.getAttribute("aria-busy") === "false") { observer.disconnect(); resolve(performance.now() - start); }' +
          '}); observer.observe(main, { attributes: true, attributeFilter: ["aria-busy"] });' +
          'const start = performance.now(); button.click(); })');
      assert.equal(await doc.evaluate("updates"), 10);
      assert.equal(await doc.evaluate('byId("matches").textContent'), "1 of 1");
    }
    await click("#literature");
    await click("button.entry");
    await capture("literature");
    await click("main .card > button");
    assert.match(await text(), /Text selection/);
    assert.match(await text(), /<b>Plain note<\/b>/);
    assert.equal(await evaluate('document.querySelector("main b")'), null);
    await capture("reading");
    // Trigger a trusted click in the actual content script, then open an edit
    // preview for that field and cancel it. The fixture rejects any write.
    const point = await doc.evaluate('(() => { const r = byId("citation").getBoundingClientRect(); return { x: r.x + 3, y: r.y + 3 }; })()');
    for (const type of ["mousePressed", "mouseReleased"]) {
      await browser.cdp.send("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point }, doc.sessionId);
    }
    await waitFor(() => evaluate('document.querySelector(".pager span")?.textContent === "2 / 2"'), "cluster from Docs");
    await capture("cluster");
    const byLabel = async key => {
      await evaluate('[...document.querySelectorAll("button")].find(e => e.textContent === ' + JSON.stringify(t(key)) + ').click()');
      await ready();
    };
    await byLabel("edit");
    assert.equal(await evaluate('document.querySelector("main label input").value'), "4");
    await evaluate('document.querySelector("main label input").value = "17"');
    await capture("editor");
    await byLabel("preview");
    assert.ok((await text()).includes(t("confirm")), await text());
    await capture("preview");
    await byLabel("cancel");
    await byLabel("verify_paragraph");
    assert.match(await evaluate('document.querySelector("textarea").value'), /"sameParagraphAs": "BBBBBB"/);
    await capture("paragraph");
    await resize(310);
    await click("#checks");
    assert.ok((await text()).includes(t("uncited")));
    await capture("checks");
    await click("#codex");
    assert.match(await evaluate('document.querySelector(".ai-legacy textarea").value'), /kosaji_docs_check_references/);
    await capture("codex");
    const fill = async (key, value) => evaluate("(() => { const input = [...document.querySelectorAll('[aria-label]')].find(" +
      "e => e.getAttribute('aria-label') === " + JSON.stringify(t("ai_" + key)) + "); input.value = " + JSON.stringify(value) +
      "; input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input')); })()");
    const aiModes = ["chat", "verify", "recommend", "figures", "review", "matrix", "response", "rewrite"];
    assert.equal(await evaluate("document.querySelectorAll('.ai-mode').length"), aiModes.length);
    for (const mode of aiModes) {
      await click("button[data-mode=" + mode + "]");
      if (mode === "chat") {
        await fill("question", "What do these figures show?");
        await byLabel("ai_detect");
        assert.match(await text(), /Claude Code, GitHub Copilot/);
      }
      if (mode === "recommend") {
        await fill("catalog", "pubmed");
        await fill("keywords", "example");
        await byLabel("ai_find");
        await click('label.entry input[type="checkbox"]');
      }
      if (mode === "rewrite") await fill("paste", "Early work (Lee et al., 2022) identified a pattern in Fig. 1a–c.");
      if (mode === "response") await fill("comments", "1. Please clarify.\n\n2. Explain a limitation.");
      await byLabel("ai_preview");
      assert.ok((await text()).includes(t("ai_outgoing")), await text());
      assert.doesNotMatch(await text(), /Fixture response/);
      await click("main button.primary");
      await waitFor(() => evaluate("!!document.querySelector('.ai-results')"), "AI fixture " + mode);
      assert.ok((await text()).includes("Fixture response <b>" + mode + "</b>"));
      assert.equal(await evaluate("document.querySelector('.ai-results b')"), null);
      if (mode === "verify") assert.ok((await text()).includes(t("ai_uncertain")));
      if (mode === "recommend") assert.ok((await text()).includes(t("ai_find_doi")));
      if (mode === "matrix" || mode === "response") assert.ok((await text()).includes(t("ai_export")));
      await capture("ai-" + mode);
      if (mode === "rewrite") {
        await byLabel("ai_check_edit");
        assert.ok((await text()).includes(t("ai_apply")), await text());
        assert.match(await text(), /Revised Early work/);
        await capture("ai-edit-preview");
        await byLabel("cancel");
      }
      await byLabel("ai_new");
    }
    await click("button[data-mode=chat]");
    await fill("question", "Check the sample.");
    await fill("transport", "mcp");
    await fill("client", "claude");
    await byLabel("ai_preview");
    await click("main button.primary");
    await waitFor(() => evaluate("document.querySelector('main textarea[readonly]:last-child') !== null && " +
      "[...document.querySelectorAll('main textarea')].some(e => e.value.includes('example-ticket'))"), "MCP one-time ticket");
    await byLabel("cancel");
    assert.deepEqual(browser.fixtureErrors, []);
    console.log("Chrome side panel, projects, navigation, reading, preview and review passed (" + locale + ").");
  } finally {
    await browser?.close();
    rmSync(root, { recursive: true, force: true });
  }
}
