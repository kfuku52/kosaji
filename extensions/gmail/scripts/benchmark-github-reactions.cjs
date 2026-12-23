"use strict";
// Offline. Compare the same synthetic conversation and fixed API responses.
// No Gmail or GitHub account, installed native host or network is used.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { launchExtension } = require("../../../packages/shared/extension-browser.cjs");
const root = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const shared = require(path.join(root, "src/github-reactions/shared.js"));
const { manage } = require(path.join(root, "prototype/ai-reply/github-reactions.cjs"));
const median = times => Number(times.sort((a,b) => a - b)[Math.floor(times.length / 2)].toFixed(2));

async function helper() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-reactions-bench-"));
  try {
    const binary = path.join(temp, "fixture"), log = path.join(temp, "calls");
    // Include real subprocess launch and JSON filtering, without simulating network latency.
    fs.writeFileSync(binary, `#!/bin/sh
echo "$5" >> "${log}"
case "$6" in
  /user) data='{"id":42,"login":"fixture"}' ;;
  */comments/123) data='{"id":123,"html_url":"https://github.com/demo/tools/issues/1#issuecomment-123","issue_url":"https://api.github.com/repos/demo/tools/issues/1","reactions":{"total_count":0}}' ;;
  */reactions\\?*) data='[]' ;;
  */reactions) data='{"id":55,"content":"+1","user":{"id":42}}' ;;
  *) exit 1 ;;
esac
printf '%s' "$data" | jq -c "$8"
`, { mode: 0o700 });
    const results = [];
    for (const action of ["list", "add"]) {
      const times = [];
      const request = { action, account: { id: 42, login: "fixture" },
        target: { owner: "demo", repo: "tools", kind: "issues", number: "1", comment: "123" },
        ...(action === "add" ? { content: "+1" } : {}) };
      let calls;
      for (let i = 0; i < 11; i++) {
        fs.writeFileSync(log, "");
        const start = performance.now();
        const output = await manage(request, { executables: { gh: binary } }, new AbortController().signal);
        const elapsed = performance.now() - start;
        calls = fs.readFileSync(log, "utf8").trim().split("\n");
        assert.deepEqual(calls.filter(v => v !== "GET"), action === "add" ? ["POST"] : []);
        assert.deepEqual(output.mine, action === "add" ? ["+1"] : []);
        assert.deepEqual(output.counts, Object.fromEntries(Object.keys(shared.EMOJI).map(k => [k, Number(action === "add" && k === "+1")])));
        if (i >= 2) times.push(elapsed);
      }
      results.push({ action, reactions: 0, subprocesses: calls.length, medianMs: median(times) });
    }
    return results;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

// Replay coalesced mutation batches in Chrome. Flush only the scheduled scan,
// excluding the debounce delay so the timings measure work on the main thread.
async function dom() {
  const browser = await launchExtension(root);
  try {
    const url = "https://example.test/";
    const page = await browser.page(url, { [url]: "<!doctype html><body><aside></aside><main></main></body>" });
    const source = name => fs.readFileSync(path.join(root, "src/github-reactions", name + ".js"), "utf8");
    const result = await page.evaluate(`(async () => {
      const main = document.querySelector("main"), aside = document.querySelector("aside");
      for(let i = 1; i <= 20; i++){
        const url = "https://github.com/demo/tools/issues/1#issuecomment-" + i;
        main.insertAdjacentHTML("beforeend", '<div class="adn" data-message-id="'+i+'"><span class="gD" email="notifications@github.com">Author</span><div class="a3s"><a href="'+url+'">demo/tools#1</a>'+ '<a href="https://example.test/item">Detail</a>'.repeat(10) + '<a href="'+url+'">view it on GitHub</a></div></div>');
      }
      let changed, pending, parses=0;
      const URL = class extends window.URL { constructor(...args){ super(...args); parses++; } };
      const MutationObserver = class { constructor(callback){changed=callback} observe(){} disconnect(){} };
      const setTimeout = f => {pending=f; return 1;}, clearTimeout = () => {pending=null;};
      const chrome = {storage:{local:{get:async key => ({[key]:{enabled:true,account:{login:"fixture",id:42},auto:false,counts:false}})},onChanged:{addListener(){}}}};
      const KosajiI18n = { message:key=>key, getUiLocale:()=>"en" };
      ${source("shared")}
      ${source("content")}
      await Promise.resolve();
      pending();
      const times = [], link = main.querySelector(".a3s a"), modified = {type:"attributes",target:link,attributeName:"href"};
      const update = record => {pending=null;changed([record]);if(pending)pending();};
      const verify = n => {
        if(main.querySelectorAll(".kosaji-github-reactions").length!==n || main.querySelectorAll("button[aria-pressed]").length!==n*8) throw Error("incorrect controls");
      };
      verify(20);
      for(let i=0; i<11; i++){
        parses=0;
        const start=performance.now();
        for(let n=0;n<100;n++){
          aside.classList.toggle("active");
          update({type:"attributes",target:aside,attributeName:"class"});
        }
        link.href+="9"; update(modified); verify(19);
        link.href=link.href.slice(0,-1); update(modified); verify(20);
        if(i>=2) times.push(performance.now()-start);
      }
      return {times, parses};
    })()`);
    return { messages: 20, unrelatedBatches: 100, linkChanges: 2, urlParses: result.parses, medianMs: median(result.times) };
  } finally { await browser.close(); }
}
(async () => {
  process.stdout.write(JSON.stringify({ trials: 9, warmups: 2, helper: await helper(), chrome: await dom() }, null, 2) + "\n");
})().catch(error => { process.stderr.write(error.stack + "\n"); process.exitCode = 1; });
