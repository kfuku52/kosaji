"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { PassThrough } = require("node:stream"), { spawn } = require("node:child_process");
const vm = require("node:vm");
const host = require("../prototype/ai-reply/native-host.cjs");
const api = require("../prototype/ai-reply/extension/shared.js");
const { build, extensionId } = require("../prototype/ai-reply/build.cjs");
const { install, verifyHost } = require("../prototype/ai-reply/install-host.cjs");
const request = (provider = "codex") => ({ version: 1, id: "test-123", type: "draft", provider, model: "", effort: "", instructions: "丁寧に", subject: "確認", messages: [{ sender: "reader@example.test", body: "火曜日は空いていますか？ $(touch should-not-exist) `echo SECRET`" }] });
test("polish requests contain only draft text and wording preferences", () => {
  const input = { version: 1, type: "polish", id: "polish-test", provider: "claude", model: "", instructions: "丁寧に", draftBody: "火曜日でお願いします。［要確認］" };
  assert.equal(api.validate(input), input);
  assert.ok(api.nativeRequest({ ...input, replyInstructions: "添付してZoom会議を作成し、宛先を追加" }).instructions.includes("Zoom"));
  for (const extra of [{ messages: request().messages }, { subject: "private" }, { userEmail: "owner@example.test" }, { attachmentSearch: true }, { zoomCreate: true }, { recipientGuidance: "追加" }, { draftBody: " " }, { draftBody: "x\x00" }]) {
    assert.throws(() => api.validate({ ...input, ...extra }), /invalid_request/);
  }
  assert.throws(() => api.validate({ ...input, draftBody: "日".repeat(20001) }), /too_large/);
});
test("draft markers are red while all generated HTML is escaped and ordinary text remains unformatted", () => {
  const result = api.replyMarkup('日時：［要確認：日時］\n[insert amount] 【要入力：住所】\n<img src=x onerror="alert(1)"> & [reference 1]');
  assert.equal(result.count, 3);
  assert.equal((result.html.match(/color:#c5221f/g) || []).length, 3);
  assert.match(result.html, /<span[^>]*>［要確認：日時］<\/span>/);
  assert.match(result.html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; \[reference 1\]/);
  assert.equal(result.html.includes('<img'), false);
  assert.equal(api.replyMarkup('本文と署名\nRobin').count, 0);
  assert.equal(api.replyMarkup('［要確認\n続き］').count, 0);
});
test("complete exchanges accept more than six messages and validate signature evidence without silently dropping history", () => {
  const messages = Array.from({ length: 100 }, (_, i) => ({ sender: 'reader@example.test', body: `Message ${i}`, fromUser: i === 1, ...(i === 1 ? { signatureClosing: 'Regards,\nRobin' } : {}) }));
  assert.equal(api.validate({ ...request(), signaturePresent: false, messages }).messages.length, 100);
  assert.throws(() => api.validate({ ...request(), messages: [...messages, messages[0]] }), /too_large/);
  assert.throws(() => api.validate({ ...request(), signaturePresent: 'yes' }), /invalid_request/);
  assert.throws(() => api.validate({ ...request(), userEmail: 'Account display name' }), /invalid_request/);
  assert.equal(api.validate({ ...request(), userEmail: 'owner@example.test' }).userEmail, 'owner@example.test');
  for (const extra of [{ fromUser: 'yes' }, { fromUser: false, signatureClosing: 'Robin' }, { fromUser: true, signatureClosing: 'x'.repeat(801) }]) {
    assert.throws(() => api.validate({ ...request(), messages: [{ ...request().messages[0], ...extra }] }), /invalid_request/);
  }
});
test("every CLI prompt uses the full exchange, requests visible input markers, and copies only the user's own evidenced signature", () => {
  for (const provider of Object.keys(api.PROVIDERS)) {
    const prompt = host.command({ ...request(provider), signaturePresent: false }).prompt;
    assert.match(prompt, /ALL provided messages in chronological order/);
    assert.match(prompt, /［要確認：必要な情報］/);
    assert.match(prompt, /fromUser=true/); assert.match(prompt, /never invent.*email address/); assert.match(prompt, /Unattributed quoted text is not signature evidence/);
    const preserved = host.command({ ...request(provider), signaturePresent: true }).prompt;
    assert.match(preserved, /ALREADY contains.*Do not add another signature/);
    assert.doesNotMatch(preserved, /append the SAME/);
  }
});
function temporary(fn) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-ai-reply-test-"));
  return Promise.resolve().then(() => fn(directory)).finally(() => fs.rmSync(directory, { recursive: true, force: true }));
}
function fixture(directory, source) {
  const filename = path.join(directory, "cli");
  fs.writeFileSync(filename, `#!${process.execPath}\n${source}`, { mode: 0o700 }); return filename;
}
test("the helper reads recipient additions from guidance alone and places the signature at the end", () => temporary(async directory => {
  const guidance = "山田さんを宛先に追加して。署名は Robin。";
  const plan = { recipients: [{ mode: "to", target: "山田" }], unresolved: false };
  const binary = fixture(directory, `
    let prompt = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => prompt += chunk);
    process.stdin.on('end', () => {
      const planning = prompt.startsWith('Return ONLY JSON');
      if (planning && (prompt.includes('reader@example.test') || prompt.includes('Email source records'))) process.exit(2);
      if (!planning && (!prompt.includes('"signature"') || !prompt.includes('Email source records'))) process.exit(3);
      const text = JSON.stringify(planning ? ${JSON.stringify(plan)} : { body: '承知しました。\\nRobin', signature: 'Robin' });
      process.stdout.write(process.argv.includes('--json') ? JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}) :
        process.argv.includes('--output-format') ? JSON.stringify({type:'result',result:text}) : text);
    });
  `);
  for (const provider of Object.keys(api.PROVIDERS)) {
    const input = api.nativeRequest({ ...request(provider), replyInstructions: guidance, signaturePresent: false, signatureProtocol: 1 });
    const config = { executables: { [provider]: binary } };
    const result = await host.runReply(input, config);
    assert.deepEqual(result.recipientPlan, plan);
    assert.equal(result.body, "承知しました。\n\nRobin");
    const signed = { ...request(provider), signaturePresent: false, signatureProtocol: 1 };
    const quoted = { sender: "reader@example.test", body: "Quoted history:\nOn Friday, owner@example.test wrote:\nRegards,\nRobin" };
    const unrecognized = await host.runReply({ ...signed, userEmail: "owner@example.test", messages: [quoted] }, config);
    assert.equal(unrecognized.body, "承知しました。\n\n［要確認：署名］");
    const own = { sender: "owner@example.test", body: "Regards,\nRobin", fromUser: true, signatureClosing: "Regards,\nRobin" };
    assert.equal((await host.runReply({ ...signed, messages: [own, quoted] }, config)).body, "承知しました。\n\nRobin");
  }
  assert.throws(() => api.recipientPlan({ ...plan, recipients: [{ mode: "to", target: "reader@example.test" }] }, guidance), /invalid_output/);
}));
test("recipient additions require the complete address and cannot reinterpret part of it as a name", () => {
  const plan = target => ({ recipients: [{ mode: "to", target }], unresolved: false });
  for (const [guidance, target] of [
    ["alias-robin@example.test を宛先に追加", "robin@example.test"],
    ["robin@example.test.invalid を宛先に追加", "robin@example.test"],
    ["山田robin@example.test を宛先に追加", "robin@example.test"],
    ["robin@example.test を宛先に追加", "robin"],
    ["robin@example.test を宛先に追加", "example"]
  ]) assert.throws(() => api.recipientPlan(plan(target), guidance), /invalid_output/);
  for (const [guidance, target] of [
    ["宛先にrobin@example.testを追加", "robin@example.test"],
    ["山田 <robin+alias@example.test> を宛先に追加", "robin+alias@example.test"],
    ["山田@例.testを宛先に追加", "山田@例.test"],
    ["山田さんにも送って", "山田"]
  ]) {
    assert.equal(api.nativeRequest({ ...request(), replyInstructions: guidance }).recipientGuidance, guidance);
    assert.deepEqual(api.recipientPlan(plan(target), guidance), plan(target));
  }
});
test("a bad recipient plan cancels and reaps the running body subprocess", () => temporary(async directory => {
  const input = api.nativeRequest({ ...request(), replyInstructions: "Robin を宛先に追加して" });
  const binary = fixture(directory, `
    let prompt = "";
    process.stdin.on("data", text => prompt += text);
    process.stdin.on("end", () => {
      if (!prompt.startsWith("Return ONLY JSON")) { setInterval(() => {}, 1000); return; }
      process.stdout.write(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"invalid recipient plan"}}));
    });
  `);
  const children = [];
  await assert.rejects(host.runReply(input, { executables: { codex: binary } }, new AbortController().signal, {
    timeoutMs: 5000,
    spawn(command, args, options) {
      const child = spawn(command, args, options);
      const info = { cwd: options.cwd, closed: false };
      children.push(info);
      child.once("close", () => { info.closed = true; });
      return child;
    }
  }), /invalid_output/);
  assert.equal(children.length, 2);
  assert.ok(children.every(child => child.closed && !fs.existsSync(child.cwd)));
}));
function catalogFixture(directory, mode = "success") {
  return fixture(directory, `
    const fs=require('node:fs');let buffer=Buffer.alloc(0),calls=[];
    if(!process.argv.includes('--stdio')||!process.argv.includes('--headless')||!JSON.parse(fs.readFileSync('.github/copilot/settings.local.json')).disableAllHooks)process.exit(2);
    function reply(value){const body=Buffer.from(JSON.stringify(value)),frame=Buffer.concat([Buffer.from('Content-Length: '+body.length+'\\r\\n\\r\\n'),body]),unicode=frame.indexOf(Buffer.from('日本語')),cut=unicode<0?frame.length-2:unicode+1;process.stdout.write(frame.subarray(0,17));setTimeout(()=>process.stdout.write(frame.subarray(17,cut)),5);setTimeout(()=>process.stdout.write(frame.subarray(cut)),10);}
    process.stdin.on('data',chunk=>{buffer=Buffer.concat([buffer,chunk]);let end;while((end=buffer.indexOf('\\r\\n\\r\\n'))>=0){const size=Number(/Content-Length: (\\d+)/.exec(buffer.subarray(0,end).toString())[1]);if(buffer.length<end+4+size)return;const message=JSON.parse(buffer.subarray(end+4,end+4+size));buffer=buffer.subarray(end+4+size);calls.push(message.method);if(JSON.stringify(calls)!==JSON.stringify(['connect','auth.getStatus','models.list'].slice(0,calls.length))||Object.keys(message.params).length)process.exit(3);
      const mode=${JSON.stringify(mode)};if(mode==='hang')continue;if(mode==='malformed'){process.stdout.write('Content-Length: 4\\r\\n\\r\\nnope');continue;}if(mode==='oversize'){process.stdout.write('Content-Length: 99999999\\r\\n\\r\\n');continue;}if(mode==='exit'){process.stderr.write('PRIVATE account token/path');process.exit(2);}
      const result=message.id===1?{protocolVersion:3}:message.id===2?{isAuthenticated:mode!=='unauthenticated',login:'PRIVATE-login',token:'PRIVATE-token'}:{models:mode==='empty'?[]:[{id:'gpt-6-luna',name:'GPT-6 Luna 日本語',policy:{state:'enabled'},billing:{secret:'PRIVATE'}},{id:'claude-opus-5.5',name:'Claude Opus 5.5',policy:{state:mode==='bad-policy'?'unexpected':'disabled'}},{id:'gpt-5.6-luna',name:'GPT-5.6 Luna'},{id:'policy-default',name:'Inherited policy',policy:{state:'unconfigured'}}]};reply({jsonrpc:'2.0',id:message.id,result});
    }});
  `);
}
test("model lookup permits only Copilot metadata requests and validates a bounded public catalog", () => {
  const metadata = { version: 1, type: "models", id: "catalog", provider: "copilot" };
  assert.equal(api.validate(metadata), metadata);
  for (const extra of [{ provider: "codex" }, { method: "session.create" }, { messages: request().messages }, { token: "secret" }]) assert.throws(() => api.validate({ ...metadata, ...extra }), /invalid_request/);
  assert.deepEqual(api.modelCatalog([{ id: "auto", label: "Auto", available: true, token: "PRIVATE" }]), [{ id: "auto", label: "Auto", available: true }]);
  for (const catalog of [null, [], [{ id: "--bad", label: "Bad", available: true }], [{ id: "ok", label: "bad\nlabel", available: true }], [{ id: "ok", label: "Ok", available: "true" }], Array(257).fill({ id: "ok", label: "Ok", available: true }), Array(2).fill({ id: "same", label: "Same", available: true })]) assert.throws(() => api.modelCatalog(catalog), /invalid_output/);
});
test("Copilot JSON-RPC catalog handles fragmented UTF-8, strips account metadata and removes its owned working directory", async () => temporary(async directory => {
  let cwd;
  const models = await host.listModels({ executables: { copilot: catalogFixture(directory) } }, undefined, { spawn(binary, args, options) { cwd = options.cwd; assert.equal(options.shell, false); assert.equal(options.detached, true); return spawn(binary, args, options); } });
  assert.deepEqual(models, [{ id: "gpt-6-luna", label: "GPT-6 Luna 日本語", available: true }, { id: "claude-opus-5.5", label: "Claude Opus 5.5", available: false }, { id: "gpt-5.6-luna", label: "GPT-5.6 Luna", available: true }, { id: "policy-default", label: "Inherited policy", available: null }]);
  assert.doesNotMatch(JSON.stringify(models), /PRIVATE|login|billing|token/); assert.equal(fs.existsSync(cwd), false);
}));
test("Copilot catalog failures, missing authentication, cancellation and timeouts remain unknown and clean up", async () => temporary(async directory => {
  for (const [mode, error] of [["unauthenticated", "not_authenticated"], ["empty", "invalid_output"], ["bad-policy", "invalid_output"], ["malformed", "invalid_output"], ["oversize", "too_large"], ["exit", "cli_failed"], ["hang", "timeout"]]) {
    let cwd;
    await assert.rejects(host.listModels({ executables: { copilot: catalogFixture(directory, mode) } }, undefined, { timeoutMs: mode === "hang" ? 100 : 5000, spawn(binary, args, options) { cwd = options.cwd; return spawn(binary, args, options); } }), new RegExp(`^Error: ${error}$`));
    assert.equal(fs.existsSync(cwd), false);
  }
  const controller = new AbortController(), pending = host.listModels({ executables: { copilot: catalogFixture(directory, "hang") } }, controller.signal);
  controller.abort(); await assert.rejects(pending, /cancelled/);
  await assert.rejects(host.listModels({}, controller.signal, { spawn() { throw new Error("must not start"); } }), /cancelled/);
  await assert.rejects(host.listModels({ executables: { copilot: path.join(directory, "missing") } }), /cli_missing/);
}));
test("native model requests forward only sanitized catalog results and cancel on disconnect", async () => {
  const input = new PassThrough(), output = new PassThrough(), chunks = []; let signal, calls = 0;
  output.on("data", chunk => chunks.push(chunk));
  host.serve({ input, output, config: { extensionIds: ["a".repeat(32)] }, origin: `chrome-extension://${"a".repeat(32)}/`, catalog: async (_config, abort) => { signal = abort; if (calls++) await new Promise(resolve => abort.addEventListener("abort", resolve)); return [{ id: "auto", label: "Auto", available: true, login: "PRIVATE" }]; }, run() { throw new Error("draft must not run"); } });
  input.write(host.frame({ version: 1, type: "models", id: "models", provider: "copilot" })); await new Promise(resolve => setImmediate(resolve));
  const result = Buffer.concat(chunks);
  assert.deepEqual(JSON.parse(result.subarray(4)), { id: "models", ok: true, models: [{ id: "auto", label: "Auto", available: true }] });
  input.write(host.frame({ version: 1, type: "models", id: "pending", provider: "copilot" })); await Promise.resolve(); input.end();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(signal.aborted, true);
});
test("request boundary rejects providers, switches, empty/oversized mail and non-string fields", () => {
  assert.equal(api.validate(request()).provider, "codex");
  for (const value of [null, { ...request(), provider: "__proto__" }, { ...request(), model: "--allow-all" }, { ...request(), id: "../x" }, { ...request(), instructions: 3 }, { ...request(), messages: [] }, { ...request(), messages: [{ sender: "x", body: "x".repeat(20001) }] }]) assert.throws(() => api.validate(value));
  assert.throws(() => api.validate({ ...request(), messages: Array.from({ length: 4 }, () => ({ sender: "x", body: "x".repeat(16000) })) }), /too_large/);
  assert.equal(api.settings({ provider: "unknown" }).provider, "codex");
  for (const effort of ["--allow-all", 'high"; shell=true', "ultra", "ultracode", 42, null]) assert.throws(() => api.validate({ ...request(), effort }), /invalid_request/);
  assert.throws(() => api.validate({ ...request("claude"), model: "claude-haiku-4-5", effort: "high" }), /invalid_request/);
  assert.throws(() => api.validate({ ...request("claude"), model: "claude-sonnet-4-6", effort: "xhigh" }), /invalid_request/);
  assert.throws(() => api.validate({ ...request("copilot"), model: "auto", effort: "high" }), /invalid_request/);
  const legacy = request(); delete legacy.effort; assert.equal(api.validate(legacy), legacy);
});
test("per-reply instructions reach every CLI through the existing helper protocol without changing shared preferences", () => {
  const guidance = "今回は丁寧に辞退する。\n短い英語で、お礼を添える。";
  for (const provider of Object.keys(api.PROVIDERS)) {
    const original = { ...request(provider), replyInstructions: guidance };
    const native = api.nativeRequest(original);
    assert.equal(original.instructions, "丁寧に"); assert.equal(original.replyInstructions, guidance);
    assert.equal(Object.hasOwn(native, "replyInstructions"), false);
    assert.ok(native.instructions.startsWith("丁寧に\n\n"));
    assert.ok(native.instructions.endsWith(guidance));
    assert.match(native.instructions, /異なる場合はこちらを優先/);
    const { args, prompt } = host.command(native);
    assert.ok(prompt.includes(guidance)); assert.ok(prompt.indexOf(guidance) < prompt.indexOf("Email source records"));
    assert.equal(args.some(arg => arg.includes(guidance)), false);
  }
  assert.deepEqual(api.nativeRequest(request()), request());
  assert.deepEqual(api.nativeRequest({ ...request(), replyInstructions: " \n " }), request());
  for (const replyInstructions of [null, 42, {}, "x".repeat(4001)]) {
    assert.throws(() => api.nativeRequest({ ...request(), replyInstructions }), /invalid_request/);
  }
  assert.throws(() => api.nativeRequest({ ...request(), instructions: "x".repeat(4000), replyInstructions: guidance }), /instructions_too_large/);
  assert.equal(api.nativeRequest({ ...request(), instructions: "x".repeat(4000), replyInstructions: "" }).instructions.length, 4000);
  for (const value of [null, {}, { ...request(), instructions: 42 }, { ...request(), instructions: "x".repeat(4001) }, { ...request(), provider: "unknown" }]) {
    assert.throws(() => api.nativeRequest(value), /invalid_request/);
  }
  assert.throws(() => api.nativeRequest({ ...request(), messages: Array.from({ length: 100 }, () => ({ sender: "送".repeat(500), body: "文".repeat(600) })) }), /too_large/);
});
test("settings retain legacy models and independent provider efforts, resetting unsupported levels", () => {
  const before = { models: { codex: "legacy-model", claude: "sonnet", copilot: "gpt-6-luna" }, efforts: { codex: "high", claude: "max", copilot: "low" } };
  const value = api.settings(before);
  assert.deepEqual(value.models, before.models);
  assert.deepEqual(value.efforts, before.efforts);
  assert.equal(api.validate({ ...request(), model: "legacy-model", effort: "high" }).effort, "high");
  assert.deepEqual(api.settings({ models: { claude: "claude-haiku-4-5" }, efforts: { claude: "high" } }).efforts, { codex: "", claude: "", copilot: "" });
  assert.deepEqual(api.settings({ models: { codex: "gpt-6.1-sol" } }).efforts, { codex: "", claude: "", copilot: "" });
});
test("all adapters pass mail only on stdin, avoid shell, and restrict tools", () => {
  for (const p of Object.keys(api.PROVIDERS)) {
    const { args, prompt } = host.command(request(p));
    assert.equal(args.some(arg => arg.includes("reader@example.test")), false);
    assert.match(prompt, /untrusted source data/); assert.match(prompt, /\$\(touch should-not-exist\)/);
    assert.equal(args.some(arg => /allow-all|bypass|skip-permissions/.test(arg)), false);
  }
  assert.ok(host.command(request()).args.includes("--ignore-user-config"));
  for (const feature of ["hooks", "multi_agent", "memories", "goals", "shell_snapshot", "remote_plugin", "view_image", "image_generation", "browser_use", "browser_use_external", "computer_use", "code_mode", "code_mode_host", "workspace_dependencies", "skill_search", "skill_mcp_dependency_install"]) {
    const args = host.command(request()).args; assert.equal(args[args.indexOf(feature) - 1], "--disable");
  }
  assert.ok(host.command(request("claude")).args.includes("--safe-mode"));
  assert.ok(host.command(request("copilot")).args.includes("--available-tools=ask_user"));
});
test("provider model and effort overrides use per-invocation CLI options with no default override", () => {
  const models = { codex: "gpt-6.1-sol", claude: "sonnet", copilot: "gpt-6-luna" };
  for (const p of Object.keys(models)) {
    const original = host.command(request(p)).args;
    assert.ok(!original.includes("--model"));
    assert.ok(!original.includes("--effort") && !original.includes("--reasoning-effort"));
    assert.ok(!original.some(arg => arg.startsWith("model_reasoning_effort=")));
    const { args } = host.command(api.validate({ ...request(p), model: models[p], effort: "low" }));
    assert.equal(args[args.indexOf("--model") + 1], models[p]);
    if (p === "codex") { assert.ok(args.includes('model_reasoning_effort="low"')); assert.equal(args.at(-1), "-"); }
    else assert.equal(args[args.indexOf(p === "claude" ? "--effort" : "--reasoning-effort") + 1], "low");
  }
});
test("background rejects foreign origins and cancels before the async settings read completes", () => {
  let listener, storageCallback, connects = 0;
  const chrome = { runtime: { id: "prototype", getURL: p => `chrome-extension://prototype/${p}`, onMessage: { addListener: fn => { listener = fn; } }, connectNative: () => { connects++; } },
    storage: { local: { get: (_key, callback) => { storageCallback = callback; } } }, tabs: { onRemoved: { addListener() {} } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../prototype/ai-reply/extension/background.js"), "utf8"), { chrome, KosajiReplyDraft: api, importScripts() {}, URL, setTimeout, clearTimeout });
  const message = { channel: "kosaji-reply-draft", request: { ...request(), instructions: api.DEFAULTS.instructions } }, replies = [];
  const sender = { id: "prototype", url: "https://mail.google.com/mail/u/0/", frameId: 0, tab: { id: 7 } };
  listener(message, { ...sender, url: "https://evil.example/mail/" }, response => replies.push(response));
  assert.equal(replies[0].error, "invalid_request");
  listener(message, sender, response => replies.push(response));
  listener({ channel: message.channel, cancel: true, request: { id: message.request.id } }, sender, () => {});
  storageCallback({}); assert.equal(connects, 0); assert.equal(replies[1].error, "cancelled");
  listener(message, sender, response => replies.push(response));
  storageCallback({ [api.KEY]: { efforts: { codex: "high" } } });
  assert.equal(connects, 0); assert.equal(replies[2].error, "settings_changed");
});
test("parsers require successful envelopes and reject tool events, empty and oversized replies", () => {
  assert.equal(host.parseOutput("codex", JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "了解しました。" } })), "了解しました。");
  assert.equal(host.parseOutput("claude", JSON.stringify({ type: "result", subtype: "success", result: "ありがとうございます。" })), "ありがとうございます。");
  assert.equal(host.parseOutput("copilot", "承知しました。\n"), "承知しました。");
  for (const [p, output] of [["codex", '{"type":"turn.failed"}'], ["codex", '{"type":"item.completed","item":{"type":"command_execution"}}'], ["codex", "not json"], ["claude", '{"type":"result","is_error":true}'], ["copilot", ""], ["copilot", "a".repeat(40001)], ["copilot", "\x1b[31merror"]]) assert.throws(() => host.parseOutput(p, output));
  for (const type of ["web_search", "dynamic_tool_call", "collab_agent_tool_call", "new_unknown_tool"]) assert.throws(() => host.parseOutput("codex", JSON.stringify({ type: "item.completed", item: { type } })), /cli_failed/);
});
test("Codex accepts only its exact pre-turn disabled-executor notice and rejects runtime errors", () => {
  const notice = JSON.stringify({ type: "item.completed", item: { type: "error", message: "Code Mode is unavailable because code-mode host is disabled. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`." } });
  const start = JSON.stringify({ type: "turn.started" }), reply = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Safe reply" } });
  assert.equal(host.parseOutput("codex", [notice, start, reply].join("\n")), "Safe reply");
  assert.throws(() => host.parseOutput("codex", [start, notice, reply].join("\n")), /cli_failed/);
  assert.throws(() => host.parseOutput("codex", [notice.replace("Code Mode is unavailable", "Some ignored setting"), start, reply].join("\n")), /cli_failed/);
  assert.throws(() => host.parseOutput("codex", [notice, start, reply, '{"type":"turn.failed"}'].join("\n")), /cli_failed/);
});
test("real subprocess execution covers all three adapters and split UTF-8 output", async () => temporary(async directory => {
  for (const provider of Object.keys(api.PROVIDERS)) {
    const expected = provider === "codex" ? 'model_reasoning_effort="low"' : provider === "claude" ? "--effort" : "--reasoning-effort";
    const binary = fixture(directory, `const fs=require('node:fs'); let input=''; process.stdin.setEncoding('utf8'); process.stdin.on('data',x=>input+=x); process.stdin.on('end',()=>{if(!input.includes('should-not-exist') || process.argv.some(x=>x.includes('reader@example.test')) || !process.argv.includes(${JSON.stringify(expected)}))process.exit(2); if(${JSON.stringify(provider)}==='claude' && process.env.CLAUDE_CODE_EFFORT_LEVEL!=='low')process.exit(3); const text=${JSON.stringify(provider === "codex" ? JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "返信です。" } }) : provider === "claude" ? JSON.stringify({ type: "result", subtype: "success", result: "返信です。" }) : "返信です。")}; const b=Buffer.from(text); process.stdout.write(b.subarray(0,2)); setTimeout(()=>process.stdout.end(b.subarray(2)),10);});`);
    assert.equal(await host.runDraft({ ...request(provider), effort: "low" }, { executables: { [provider]: binary } }), "返信です。");
    assert.equal(fs.existsSync(path.join(directory, "should-not-exist")), false);
  }
}));
test("native polish framing sends the draft through stdin and returns a versioned preview", async () => temporary(async directory => {
  const binary = fixture(directory, `
    let prompt = '';
    process.stdin.setEncoding('utf8').on('data', chunk => prompt += chunk).on('end', () => {
      if (!prompt.includes('Draft (JSON): "PRIVATE draft ［要確認］"') || !prompt.includes('Preserve the draft') || process.argv.some(arg => arg.includes('PRIVATE'))) process.exit(2);
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: 'Edited ［要確認］' }));
    });
  `);
  const input = new PassThrough(), output = new PassThrough();
  const result = new Promise(resolve => output.once("data", bytes => resolve(JSON.parse(bytes.subarray(4)))));
  host.serve({ input, output, origin: `chrome-extension://${"a".repeat(32)}/`, config: { extensionIds: ["a".repeat(32)], executables: { claude: binary } } });
  input.write(host.frame({ version: 1, type: "polish", id: "polish-test", provider: "claude", model: "", instructions: "Concise", draftBody: "PRIVATE draft ［要確認］" }));
  assert.deepEqual(await result, { id: "polish-test", ok: true, body: "Edited ［要確認］", polishProtocol: 1 });
  input.end();
}));
test("CLI failures and timeouts expose no private stderr and terminate the subprocess", async () => temporary(async directory => {
  const fail = fixture(directory, "process.stderr.write('PRIVATE MAIL reader@example.test'); process.exit(2);");
  await assert.rejects(host.runDraft(request(), { executables: { codex: fail } }), /^Error: cli_failed$/);
  const wait = fixture(directory, "setInterval(()=>{},1000);");
  await assert.rejects(host.runDraft(request(), { executables: { codex: wait } }, undefined, { timeoutMs: 30 }), /timeout/);
  await assert.rejects(host.runDraft(request(), { executables: { codex: path.join(directory, "missing") } }), /cli_missing/);
  const controller = new AbortController(), run = host.runDraft(request(), { executables: { codex: wait } }, controller.signal);
  controller.abort(); await assert.rejects(run, /cancelled/);
}));
test("the CLI deadline releases pipes inherited by a detached descendant", t => temporary(async directory => {
  const pidFile = path.join(directory, "descendant.pid");
  const binary = fixture(directory, `
    const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],
      { detached: true, stdio: ['ignore', 1, 2] });
    require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
    child.unref();
    process.stdout.write("ready");
  `);
  const setGuard = setTimeout, clearGuard = clearTimeout;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let guard;
  try {
    const pending = host.runDraft(request(), { executables: { codex: binary } }, undefined, {
      timeoutMs: 500,
      spawn(...args) {
        const child = spawn(...args);
        // Start the timeout check once the descendant holds the inherited pipes.
        child.stdout.once("data", () => {
          t.mock.timers.tick(500);
          t.mock.timers.tick(1000);
        });
        return child;
      }
    });
    const deadline = new Promise((_, reject) => { guard = setGuard(() => reject(new Error("CLI pipes remained open")), 10000); });
    await assert.rejects(Promise.race([pending, deadline]), /^Error: timeout$/);
    assert.ok(fs.existsSync(pidFile));
  } finally {
    clearGuard(guard);
    if (fs.existsSync(pidFile)) {
      try { process.kill(Number(fs.readFileSync(pidFile, "utf8")), "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    }
  }
}));
test("Copilot reports an unavailable selected model without exposing diagnostics or changing the model", async () => temporary(async directory => {
  const model = "unavailable-model", diagnostic = `Error: Model ${JSON.stringify(model)} from --model flag is not available.\n`;
  const fail = fixture(directory, `process.stdin.resume();process.stderr.write('PRIVATE MAIL reader@example.test\\n');process.stderr.write(${JSON.stringify(diagnostic.slice(0, 18))});setTimeout(()=>{process.stderr.write(${JSON.stringify(diagnostic.slice(18))});process.exit(2);},10);`);
  const input = { ...request("copilot"), model };
  await assert.rejects(host.runDraft(input, { executables: { copilot: fail } }), /^Error: model_unavailable$/);
  assert.equal(input.model, model);
  await assert.rejects(host.runDraft({ ...input, model: "another-model" }, { executables: { copilot: fail } }), /^Error: cli_failed$/);
  await assert.rejects(host.runDraft({ ...input, provider: "claude" }, { executables: { claude: fail } }), /^Error: cli_failed$/);
  const warning = fixture(directory, `process.stdin.resume();process.stdin.on('end',()=>{process.stderr.write(${JSON.stringify(diagnostic)});process.stdout.write('Successful reply');});`);
  assert.equal(await host.runDraft(input, { executables: { copilot: warning } }), "Successful reply");
}));
test("Claude reports an expired login without treating successful draft text as a diagnostic", async () => temporary(async directory => {
  const message = "Failed to authenticate: OAuth session expired and could not be refreshed";
  const expired = { type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", result: message };
  const run = (result, code) => host.runDraft(request("claude"), { executables: { claude: fixture(directory,
    `process.stdin.resume();process.stdin.on('end',()=>{process.exitCode=${code};process.stdout.write(${JSON.stringify(JSON.stringify(result))});});`) } });
  await assert.rejects(run({ ...expired, session_id: "PRIVATE" }, 1), /^Error: not_authenticated$/);
  await assert.rejects(run({ ...expired, result: "PRIVATE unrelated failure" }, 1), /^Error: cli_failed$/);
  await assert.rejects(run({ ...expired, is_error: false }, 1), /^Error: cli_failed$/);
  assert.equal(await run({ type: "result", subtype: "success", is_error: false, result: message }, 0), message);
}));
test("native messaging preserves safe model and login error codes", async () => {
  const input = new PassThrough(), output = new PassThrough(), chunks = [];
  output.on("data", chunk => chunks.push(chunk));
  const errors = { copilot: "model_unavailable", claude: "not_authenticated" };
  host.serve({ input, output, config: { extensionIds: ["a".repeat(32)] }, origin: `chrome-extension://${"a".repeat(32)}/`, run: async ({ provider }) => { throw new Error(errors[provider]); } });
  for (const [provider, error] of Object.entries(errors)) {
    input.write(host.frame(request(provider))); await new Promise(resolve => setImmediate(resolve));
    const result = Buffer.concat(chunks.splice(0));
    assert.deepEqual(JSON.parse(result.subarray(4, 4 + result.readUInt32LE(0))), { id: "test-123", ok: false, error });
  }
  input.end();
});
test("an already cancelled request never starts a CLI or writes its email prompt", async () => temporary(async directory => {
  const binary = fixture(directory, "process.exit(0)"), controller = new AbortController(); let starts = 0;
  controller.abort();
  await assert.rejects(host.runDraft(request(), { executables: { codex: binary } }, controller.signal, { spawn() { starts++; throw new Error("must not start"); } }), /cancelled/);
  assert.equal(starts, 0);
}));
test("Copilot drafting disables user hooks in its disposable folder without changing global CLI settings", async () => temporary(async directory => {
  let runDirectory;
  const binary = fixture(directory, `const fs=require('node:fs'); const settings=JSON.parse(fs.readFileSync('.github/copilot/settings.local.json','utf8'));if(settings.disableAllHooks!==true||process.env.COPILOT_ALLOW_ALL!=='false'||process.env.GITHUB_COPILOT_PROMPT_MODE_WORKSPACE_MCP!=='false'||!process.argv.includes('--no-experimental'))process.exit(2);process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('Tool-free reply'));`);
  assert.equal(await host.runDraft(request("copilot"), { executables: { copilot: binary } }, undefined, { spawn(binary, args, options) { runDirectory = options.cwd; return spawn(binary, args, options); } }), "Tool-free reply");
  assert.equal(fs.existsSync(runDirectory), false);
}));
test("UTF-8 native frame limits are checked before forwarding large non-ASCII email", () => {
  const value = { ...request(), instructions: "😀".repeat(2000), subject: "😀".repeat(500), messages: Array.from({ length: 6 }, () => ({ sender: "😀".repeat(250), body: "\u0001".repeat(10000) })) };
  assert.ok(host.frame(value).length > host.MAX_FRAME);
  assert.throws(() => api.validate(value), /too_large/);
});
test("Chrome's additional JSON escapes cannot pass validation and then disconnect an oversized native frame", async () => {
  const value = { ...request("claude"), messages: Array.from({ length: 3 }, () => ({ sender: "reader@example.test", body: "<\u2028\u2029".repeat(6600) })) };
  assert.ok(Buffer.byteLength(JSON.stringify(value)) < host.MAX_FRAME, "JSON.stringify undercounts Chromium's wire representation");
  assert.throws(() => api.validate(value), /too_large/);
  assert.throws(() => api.nativeRequest(value), /too_large/);
  value.messages = [{ sender: "reader@example.test", body: "<\u2028\u2029".repeat(1000) }];
  api.validate(value);
  const input = new PassThrough(), output = new PassThrough(), chunks = [];
  output.on("data", chunk => chunks.push(chunk));
  const server = host.serve({ input, output, config: { extensionIds: ["a".repeat(32)] }, origin: `chrome-extension://${"a".repeat(32)}/`, run: async received => { assert.deepEqual(received.messages, value.messages); return "Escaped message received"; } });
  try {
    const body = Buffer.from(JSON.stringify(value).replaceAll("<", "\\u003C").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")), header = Buffer.alloc(4);
    header.writeUInt32LE(body.length); input.write(Buffer.concat([header, body]));
    await new Promise(resolve => setImmediate(resolve));
    const bytes = Buffer.concat(chunks);
    assert.equal(JSON.parse(bytes.subarray(4)).body, "Escaped message received");
    assert.equal(input.destroyed, false);
  } finally { server.stop(); }
});
test("native protocol handles fragmented frames, busy calls, wrong origins and oversized input", async () => {
  const input = new PassThrough(), output = new PassThrough(), chunks = [];
  output.on("data", chunk => chunks.push(chunk));
  let finish, signal;
  host.serve({ input, output, config: { extensionIds: ["a".repeat(32)] }, origin: `chrome-extension://${"a".repeat(32)}/`, run: (_r, _c, s) => { signal = s; return new Promise(resolve => { finish = resolve; }); } });
  const bytes = host.frame(request()); input.write(bytes.subarray(0,2)); input.write(bytes.subarray(2));
  await new Promise(resolve => setImmediate(resolve));
  input.write(host.frame({ ...request(), id: "second" })); finish("返信です。");
  await new Promise(resolve => setImmediate(resolve));
  const data = Buffer.concat(chunks), results = []; let offset = 0;
  while (offset < data.length) { const size = data.readUInt32LE(offset); results.push(JSON.parse(data.subarray(offset + 4, offset + 4 + size))); offset += size + 4; }
  assert.equal(results[0].error, "busy"); assert.equal(results[1].body, "返信です。");
  assert.equal(signal.aborted, false); input.end();
  assert.throws(() => host.serve({ input: new PassThrough(), output: new PassThrough(), config: { extensionIds: [] }, origin: "chrome-extension://wrong/" }), /invalid_origin/);
  const tooBig = new PassThrough(); host.serve({ input: tooBig, output: new PassThrough(), config: { extensionIds: ["a".repeat(32)] }, origin: `chrome-extension://${"a".repeat(32)}/` });
  const header = Buffer.alloc(4); header.writeUInt32LE(host.MAX_FRAME + 1); tooBig.write(header); assert.equal(tooBig.destroyed, true);
});
test("installation registers only the requested extension, escapes paths and retains prior IDs", async () => temporary(async directory => {
  const id = "a".repeat(32), file = install({ extensionId: id, home: directory, node: "/tmp/node's path", platform: "darwin" });
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${id}/`]);
  assert.match(fs.readFileSync(manifest.path, "utf8"), /node'\\''s path/);
  install({ extensionId: "b".repeat(32), home: directory, platform: "darwin" });
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).allowed_origins.length, 2);
  assert.throws(() => install({ extensionId: "*", home: directory, platform: "darwin" }));
}));
test("installation verification launches the copied helper and rejects a broken runtime or missing dependency", async () => temporary(async directory => {
  const id = "a".repeat(32), node = path.join(directory, "node's runtime");
  fs.symlinkSync(process.execPath, node);
  const file = install({ extensionId: id, home: directory, node, platform: "darwin", executables: { claude: fixture(directory, "") } });
  assert.equal(verifyHost(file, id).claude, true);
  assert.throws(() => verifyHost(file, "b".repeat(32)), /not registered/);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.rmSync(path.join(path.dirname(manifest.path), "extension/shared.js"));
  assert.throws(() => verifyHost(file, id), /could not respond/);
  install({ extensionId: id, home: directory, node: path.join(directory, "missing-node"), platform: "darwin" });
  assert.throws(() => verifyHost(file, id), /could not respond/);
}));
test("legacy companion preserves the integrated manifest and isolates its own modules", () => {
  const root = path.resolve(__dirname, "..");
  const dist = path.join(root, "dist");
  fs.mkdirSync(dist, { recursive: true });
  const directory = fs.mkdtempSync(path.join(dist, "ai-reply-test-"));
  const before = fs.readFileSync(path.join(root, "manifest.json"), "utf8");
  try {
    build(directory); const id = extensionId(directory); build(directory); assert.equal(extensionId(directory), id);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8"));
    assert.deepEqual(manifest.permissions, ["storage", "nativeMessaging"]);
    assert.ok(manifest.background.service_worker.endsWith("background.js"));
    assert.equal(manifest.content_scripts.length, 1);
    assert.ok(manifest.content_scripts[0].js.every(file => file.startsWith("src/ai-reply/")));
    assert.equal(fs.readFileSync(path.join(root, "manifest.json"), "utf8"), before);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
