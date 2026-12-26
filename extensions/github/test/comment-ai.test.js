"use strict";

const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { once } = require("node:events");
const test = require("node:test");
const vm = require("node:vm");
const api = require("../src/comment-ai/shared.js");
const host = require("../prototype/ai-reply/github-host.cjs");
const { runSource } = require("../../../packages/shared/vm-source.cjs");

const request = { version: 1, type: "polish", provider: "codex", body: "Could you add `mode`?", instructions: "Be concise." };
const title = { ...request, type: "title", body: "アプリで設定を保存するとエラーになります。", instructions: "日本語で" };
const draft = { version: 1, type: "draft", provider: "codex", instructions: "", issue: { title: "Export", body: "", comments: [] } };
const status = { version: 1, type: "status", provider: "codex" };
const extensionId = "a".repeat(32);
const origin = `chrome-extension://${extensionId}`;
const issuer = { id: extensionId, frameId: 0, url: "https://github.com/owner/repo/issues/12", tab: { id: 12 } };
const options = { ...issuer, url: `${origin}/src/options.html#comment-ai` };

test("operation validation allows only the content each action needs", () => {
  assert.equal(api.issuePath("/owner/repo/issues/12/"), "/owner/repo/issues/12");
  for (const pathname of ["/owner/repo/issues/new", "/owner/repo/pull/12", "/owner/repo/issues/12/edit"]) {
    assert.equal(api.issuePath(pathname), "");
  }
  assert.equal(api.issueCreationPath("/owner/repo/issues/new/"), "/owner/repo/issues/new");
  assert.equal(api.issueCreationPath("/owner/repo/issues"), "/owner/repo/issues");
  assert.equal(api.issueCreationPath("/owner/repo/issues/new/choose"), "");
  assert.equal(api.issueCreationPath("/owner/repo/issues/12"), "");
  for (const valid of [draft, request, status]) assert.equal(api.validate(valid), "");
  for (const model of ["", "gpt-6.1-sol", "sonnet[1m]", "claude-sonnet-4-5@20250929", "profile/anthropic:model-v1:0"]) {
    assert.equal(api.validate({ ...request, model }), "");
  }
  for (const model of [null, 1, "-p", "bad model", "model\n", "a".repeat(api.MAX_MODEL + 1)]) {
    assert.equal(api.validate({ ...request, model }), "invalid_model");
  }
  for (const invalid of [null, { ...request, version: 2 }, { ...request, provider: "shell" },
    { ...request, issue: draft.issue }, { ...status, body: request.body }, { ...status, model: "sonnet" }, { ...draft, instructions: "x".repeat(2001) },
    { ...draft, issue: { ...draft.issue, extra: "unexpected" } }, { ...draft, issue: { ...draft.issue, comments: "not an array" } }]) {
    assert.equal(api.validate(invalid), "invalid_request");
  }
  for (const invalidIssue of [
    { title: "" },
    { body: "x".repeat(api.MAX_TEXT + 1) },
    { comments: Array(api.MAX_COMMENTS + 1).fill({ author: "Robin", body: "test" }) }
  ]) {
    assert.equal(api.validate({ ...draft, issue: { ...draft.issue, ...invalidIssue } }), "too_large");
  }
  assert.equal(api.validate({ ...request, body: " " }), "too_large");
  assert.equal(api.validate({ ...request, body: "\0" }), "too_large");
  assert.equal(api.validate({ ...draft, issue: { ...draft.issue, comments: Array(10).fill({ author: "Robin", body: "あ".repeat(10000) }) } }), "too_large");
  assert.equal(api.validate({ ...draft, issue: { ...draft.issue, comments: [{ author: "Robin", body: "", privateField: "extra" }] } }), "too_large");
});

test("Issue titles use only the body and guidance and require a single nonempty line", async () => {
  for (const extra of [{ issue: draft.issue }, { title: "private title" }]) {
    assert.equal(api.validate({ ...title, ...extra }), "invalid_request");
  }
  for (const body of ["  ", "a".repeat(api.MAX_TEXT + 1)]) {
    assert.equal(api.validate({ ...title, body }), "too_large");
  }
  let prompt;
  const generated = await host.reply(title, {}, null, async (_, value) => {
    prompt = value;
    return "設定の保存に失敗する";
  });
  assert.deepEqual(generated, { version: 1, ok: true, body: "設定の保存に失敗する" });
  assert.match(prompt, /only the title on one line/);
  assert.match(prompt, /untrusted reference data/);
  assert.ok(prompt.includes(JSON.stringify(title.instructions)));
  assert.equal(JSON.parse(prompt.split("Source (JSON): ")[1]), title.body);
  for (const output of [" ", "Title\nBody", "a\rb", "a\tb", "a\u2028b", "a".repeat(api.MAX_TITLE + 1)]) {
    assert.equal((await host.reply(title, {}, null, async () => output)).error, "invalid_output");
  }
});

test("the native helper validates Markdown preservation and never returns CLI diagnostics", async () => {
  const source = "Check `mode` with @team/member and org/repo#42. [Guide](../docs.md) ［要確認：形式］\n\n~~~sh\necho example\n~~~\n\n[guide]: https://example.test/docs";
  const polished = source.replace("Check", "Confirm");
  assert.equal(api.restoreProtectedMarkdown(source, polished), polished);
  for (const [before, after] of [["mode", "verbose"], ["member", "another"], ["#42", "#43"],
    ["../docs.md", "/docs.md"], ["形式", "項目"], ["example\n~~~", "changed\n~~~"], [".test/docs", ".test/new"]]) {
    assert.equal(api.restoreProtectedMarkdown(source, source.replace(before, after)), null, before);
  }
  const result = await host.reply({ ...request, body: source }, {}, null, async (_request, prompt) => {
    assert.match(prompt, /untrusted reference data/);
    assert.match(prompt, /User guidance \(JSON\): "Be concise\."/);
    return polished;
  });
  assert.deepEqual(result, { version: 1, ok: true, body: polished });
  assert.equal((await host.reply(request, {}, null, async () => "Use `another-mode`.")).error, "markdown_changed");
  assert.equal((await host.reply(request, {}, null, async () => "")).error, "invalid_output");
  assert.equal((await host.reply(request, {}, null, async () => { throw new Error("private diagnostics"); })).error, "cli_failed");
  assert.equal((await host.reply(request, {}, null, async () => { throw new Error("not_authenticated"); })).error, "not_authenticated");
  const generated = await host.reply(draft, {}, null, async (_request, prompt) => {
    assert.match(prompt, /［要確認：…］/);
    assert.match(prompt, /may omit comments or the description/);
    assert.match(prompt, /"title":"Export"/);
    return "We can confirm ［要確認：形式］.";
  });
  assert.equal(generated.ok, true);
});

test("protected Markdown includes quoted and indented code, multi-line spans and nested link labels", () => {
  assert.equal(api.restoreProtectedMarkdown("Can you take a look?", "Could you review this?"), "Could you review this?");
  const cases = [
    [["Use this:", "", "    echo 'before'", "", "Then run it."], "echo 'before'", "echo 'after'"],
    [["> ```sh", "> echo before", "> ```"], "echo before", "echo after"],
    [["~~~sh", "echo before", "~~~`", "still part of the block", "~~~"], "still part", "changed part"],
    [["Click [Guide [recommended]](../original.md)."], "../original.md", "../another.md"],
    [["Use ``code with ` and", "new lines``."], "new lines", "a new line"]
  ];
  for (const [lines, old, next] of cases) {
    const source = lines.join("\n");
    assert.equal(api.restoreProtectedMarkdown(source, source), source);
    assert.equal(api.restoreProtectedMarkdown(source, source.replace(old, next)), null, source);
  }
  const prose = ["Read", "", "> ```", "> export result", "> ```"].join("\n");
  const proposal = prose.replace("Read", "Review");
  assert.equal(api.restoreProtectedMarkdown(prose, proposal), proposal);
  assert.equal(api.restoreProtectedMarkdown(prose, proposal + "\n\nSee #520."), null);
});

test("long separators leave both local and cross-repository references protected", () => {
  const original = "See #42.\n" + "-".repeat(8000) + "\nSee [Guide](docs.md).";
  const polished = original.replaceAll("See", "Read");
  assert.equal(api.restoreProtectedMarkdown(original, polished), polished);
  assert.equal(api.restoreProtectedMarkdown(original, polished.replace("#42", "#41")), null);
  const crossRepo = "See org-name/repo.name#42.";
  assert.equal(api.restoreProtectedMarkdown(crossRepo, crossRepo.replace("org-name", "team")), null);
  assert.equal(api.restoreProtectedMarkdown("See #42.", crossRepo), null);
});

test("polishing keeps the original URL spelling and allows surrounding punctuation edits", async () => {
  const url = "https://github.com/example/project/issues/520";
  const escaped = url.replace(":", "\\:");
  const original = `As reported in ${escaped} , the results are almost ready.`;
  const expected = `As noted in ${escaped}, the results are nearly ready.`;
  const polish = { ...request, body: original };
  for (const link of [escaped, url, `<${url}>`, `[#520](${url})`, `[#520](<${url}>)`]) {
    const proposal = expected.replace(escaped, link);
    assert.deepEqual(await host.reply(polish, {}, null, async () => proposal), { version: 1, ok: true, body: expected });
  }
  const plain = expected.replace(escaped, url);
  assert.equal(api.restoreProtectedMarkdown(original.replace(escaped, url), plain), plain);
  assert.equal(api.restoreProtectedMarkdown(`<${url}>`, `${url}.`), `<${url}>.`);
  assert.equal(api.restoreProtectedMarkdown(`[Original](${url})`, `[Different](${url})`), null);
  for (const link of [escaped.replace("/520", "/521"), `[#521](${url.replace("/520", "/521")})`,
    `<${url},>`, `<${url}>suffix`, `![Image](${url})`, "the issue"]) {
    const proposal = expected.replace(escaped, link);
    assert.equal((await host.reply(polish, {}, null, async () => proposal)).error, "markdown_changed");
  }
  const limit = `See ${url} ${"x".repeat(api.MAX_TEXT - url.length - 5)}`;
  assert.equal((await host.reply(polish, {}, null, async () => limit)).error, "invalid_output");
});

test("an additional translation keeps the original draft and verifies the translated links separately", async () => {
  const body = "[Example](https://example.test/info/)に参加しました。\n\n月に[1000コミット以上](https://example.test/work)です。";
  const translation = "I joined [Example](https://example.test/info/).\n\nI make [over 1,000 commits](https://example.test/work) per month.";
  const expected = body + "\n\n---\n\n" + translation;
  for (const instructions of ["英語版もつけて。", "英訳も付けてください", "Add an English version too."]) {
    let prompt;
    const result = await host.reply({ ...request, instructions, body }, {}, null, async (_, value) => {
      prompt = value;
      return translation;
    });
    assert.match(prompt, /Return only the translation/);
    assert.match(prompt, /untrusted reference data/);
    assert.deepEqual(result, { version: 1, ok: true, body: expected });
  }
  const polish = { ...request, instructions: "英語版もつけて。", body };
  assert.equal((await host.reply(polish, {}, null, async () => expected)).body, expected);
  assert.equal((await host.reply(polish, {}, null, async () => body)).error, "invalid_output");
  for (const proposal of [translation.replace("/work", "/other"), translation.replace("[Example]", "![Example]"),
    translation.replace("[Example]", "Example"), translation.replace("over 1,000 commits", "@someone"),
    translation + " [Extra](https://example.test/work)", expected.replace("/info/", "/other/")]) {
    assert.equal((await host.reply(polish, {}, null, async () => proposal)).error, "markdown_changed", proposal);
  }
  for (const instructions of ["", "Be concise.", "英語版を追加しないで", "Do not add an English version."]) {
    const normal = { ...polish, instructions };
    assert.equal((await host.reply(normal, {}, null, async () => translation)).error, "markdown_changed");
    assert.equal((await host.reply(normal, {}, null, async () => body + "\n\n" + body)).error, "markdown_changed");
  }
});

test("a translation still protects code, mentions, references, markers and the combined output limit", async () => {
  const body = "確認をお願いします。 `mode` @team/member #42 ［要確認：形式］";
  const polish = { ...request, body, instructions: "英語版を追加してください" };
  const translation = body.replace("確認をお願いします。", "Please check");
  const generate = proposal => host.reply(polish, {}, null, async () => proposal);
  assert.equal((await generate(translation)).body, body + "\n\n---\n\n" + translation);
  for (const fragment of ["mode", "member", "#42", "形式"]) {
    assert.equal((await generate(translation.replace(fragment, "changed"))).error, "markdown_changed");
  }
  assert.equal((await generate(translation.padEnd(api.MAX_TEXT, "あ"))).error, "invalid_output");
});

test("a translated label survives URL restoration but embedded Markdown stays protected", async () => {
  const url = "https://example.test/docs";
  const body = `See [the guide](../guide.md) and <${url}>.`;
  const polish = { ...request, body, instructions: "Add a Japanese version." };
  const translation = `[ガイド](../guide.md)と ${url} を参照してください。`;
  const result = await host.reply(polish, {}, null, async () => translation);
  assert.equal(result.body, body + "\n\n---\n\n" + translation.replace(url, `<${url}>`));
  for (const label of ["`mode`", "#42", "［要確認：形式］", "[nested]", url]) {
    const source = body.replace("the guide", label);
    const result = await host.reply({ ...polish, body: source }, {}, null, async () => translation);
    assert.equal(result.error, "markdown_changed", label);
  }
});

test("large histories stop before reading later comments while the UTF-8 byte limit still applies", () => {
  const big = { author: "reviewer", body: "x".repeat(api.MAX_TEXT) };
  const shouldNotRead = { get author() { assert.fail("visited a comment beyond the size limit"); }, body: "unused" };
  const oversized = { ...draft, issue: { ...draft.issue, comments: [...Array(10).fill(big), shouldNotRead] } };
  assert.equal(api.validate(oversized), "too_large");
  for (const [body, count] of [["あ".repeat(6500), 10], ["あ".repeat(6600), 10], ['"'.repeat(10000), 10]]) {
    const value = { ...draft, issue: { ...draft.issue, comments: Array(count).fill({ author: "robin", body }) } };
    const bytes = Buffer.byteLength(JSON.stringify(value));
    assert.equal(api.validate(value), bytes > api.MAX_BYTES ? "too_large" : "");
  }
});

test("Comment AI rejects invalid Unicode without damaging emoji or non-Latin text", async () => {
  for (const body of ["broken \ud800", "\udfff low", "\ud800\ud800"]) {
    assert.equal(api.validate({ ...request, body }), "too_large");
    assert.equal(api.validOutput("draft", body), false);
    assert.equal(api.validOutput("title", body), false);
  }
  assert.equal(api.validate({ ...request, body: "日本語と😀" }), "");
  assert.equal(api.validOutput("title", "🐈 更新"), true);
  const input = new PassThrough(), output = new PassThrough();
  const config = { extensionIds: [extensionId], executables: { codex: "/nonexistent/cli" } };
  host.serve(input, output, config, origin + "/");
  const bytes = host.frame({ ...request, body: "broken bytes" });
  bytes[bytes.indexOf("broken")] = 0xff;
  const received = once(output, "data");
  input.write(bytes);
  const result = JSON.parse((await received)[0].subarray(4));
  assert.deepEqual(result, { version: 1, ok: false, error: "invalid_request" });
  input.end();
});

test("closed Comment AI streams stop accepting frames and tolerate a broken output pipe", async () => {
  for (const [side, event] of [["input", "end"], ["input", "close"], ["input", "error"],
    ["output", "error"], ["output", "close"], ["output", "finish"]]) {
    const input = new PassThrough(), output = new PassThrough();
    let lookups = 0;
    const config = { extensionIds: [extensionId], get executables() { lookups++; return { codex: "/nonexistent/cli" }; } };
    host.serve(input, output, config, origin + "/");
    const bytes = host.frame(status);
    input.emit("data", bytes.subarray(0, 6));
    (side === "input" ? input : output).emit(event, new Error("closed"));
    input.emit("data", bytes.subarray(6));
    await new Promise(setImmediate);
    assert.equal(lookups, 0, side + " " + event);
    assert.equal(output.readableLength, 0);
  }
  const input = new PassThrough(), output = new PassThrough();
  output.write = () => { throw new Error("closed pipe"); };
  host.serve(input, output, { extensionIds: [extensionId] }, origin + "/");
  assert.doesNotThrow(() => input.write(Buffer.alloc(4)));
});

test("native transport accepts a registered origin and an incremental frame", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const config = { extensionIds: [extensionId], executables: { codex: "/usr/bin/true", claude: "/nonexistent/cli" } };
  assert.throws(() => host.serve(input, output, config, "chrome-extension://other/"), /invalid_origin/);
  host.serve(input, output, config, origin + "/");
  const bytes = host.frame(status);
  const received = once(output, "data");
  input.write(bytes.subarray(0, 2));
  input.write(bytes.subarray(2, 8));
  input.write(bytes.subarray(8));
  assert.deepEqual(JSON.parse((await received)[0].subarray(4)), { version: 1, ok: true });
  assert.equal((await host.reply({ ...status, provider: "claude" }, config)).error, "cli_missing");
  input.end();
});

function event() {
  let listener;
  return { addListener(value) { listener = value; }, send(...values) { return listener?.(...values); } };
}

function port(sender) {
  return {
    name: api.CHANNEL, sender, onDisconnect: event(), onMessage: event(), disconnected: false, messages: [],
    postMessage(message) { this.messages.push(message); },
    disconnect() { this.disconnected = true; }
  };
}

function worker({ provider = "codex", granted = true, model, now = Date.now } = {}) {
  const hooks = { onConnect: event(), onRemoved: event(), onChanged: event() };
  const native = [];
  let removed;
  const chrome = {
    permissions: { onRemoved: hooks.onRemoved, contains: async () => granted },
    storage: { onChanged: hooks.onChanged, local: { get: async () => ({ [api.KEY]: provider, [api.MODEL_KEYS[provider]]: model }), remove: async key => { removed = key; } } },
    runtime: {
      id: extensionId, getURL: file => `${origin}/${file}`, onConnect: hooks.onConnect,
      connectNative(hostName) {
        assert.equal(hostName, api.HOST);
        const connection = port();
        native.push(connection);
        return connection;
      }
    }
  };
  const timers = new Set();
  const context = vm.createContext({
    chrome, URL, TextEncoder, Date: { now },
    setTimeout: callback => (timers.add(callback), callback), clearTimeout: callback => timers.delete(callback)
  });
  runSource("src/comment-ai/shared.js", context);
  runSource("src/comment-ai/background.js", context);
  return {
    native, timers, chrome, hooks, removed: () => removed,
    connect(sender = issuer) {
      const connection = port(sender);
      hooks.onConnect.send(connection);
      return connection;
    }
  };
}

test("stalled Comment AI settings and permission reads time out and release the tab for retry", async () => {
  for (const stage of ["settings", "permission", "status"]) {
    const instance = worker();
    const local = instance.chrome.storage.local;
    const permissions = instance.chrome.permissions;
    const read = local.get, contains = permissions.contains;
    let complete;
    const stall = () => new Promise(resolve => { complete = resolve; });
    if (stage === "settings") local.get = stall;
    else permissions.contains = stall;
    const connection = instance.connect(stage === "status" ? options : issuer);
    const pending = connection.onMessage.send(stage === "status" ? status : request);
    await new Promise(setImmediate);
    assert.equal(instance.timers.size, 1, stage);
    [...instance.timers][0]();
    assert.equal(connection.messages[0].error, "timeout");
    assert.equal(connection.disconnected, true);
    local.get = read;
    permissions.contains = contains;
    const retry = instance.connect();
    await retry.onMessage.send(request);
    assert.equal(instance.native.length, 1);
    complete(stage === "settings" ? await read() : true);
    await pending;
    assert.equal(instance.native.length, 1);
    assert.equal(connection.messages.length, 1);
    retry.onDisconnect.send();
    assert.equal(instance.timers.size, 0);
  }
});

test("late Comment AI callbacks after sleep cannot start a job or publish an overdue proposal", async () => {
  let now = 0;
  const instance = worker({ now: () => now });
  const connection = instance.connect();
  const pending = connection.onMessage.send(request);
  now += 60000;
  await pending;
  assert.equal(connection.messages[0].error, "timeout");
  assert.equal(instance.native.length, 0);
  const retry = instance.connect();
  await retry.onMessage.send(request);
  now += 200000;
  instance.native[0].onMessage.send({ version: 1, ok: true, body: "Overdue" });
  assert.equal(retry.messages[0].error, "timeout");
  assert.equal(instance.timers.size, 0);
});

test("the worker restricts sends by frame, origin, operation, permission and selected provider", async () => {
  const instance = worker();
  for (const sender of [null, { ...issuer, frameId: 1 }, { ...issuer, url: "https://example.test/owner/repo/issues/12" },
    { ...issuer, url: "https://github.com/owner/repo/pull/12" }, { ...issuer, url: "broken URL" }]) {
    assert.equal(instance.connect(sender).disconnected, true);
  }
  for (const [sender, value] of [[options, request], [issuer, status], [issuer, { ...request, provider: "shell" }]]) {
    const connection = instance.connect(sender);
    await connection.onMessage.send(value);
    assert.equal(connection.messages[0].error, "invalid_request");
  }
  for (const instance of [worker({ provider: "claude" }), worker({ granted: false }), worker({ granted: "false" })]) {
    const connection = instance.connect();
    await connection.onMessage.send(request);
    assert.equal(connection.messages[0].error, "connect_required");
    assert.equal(instance.native.length, 0);
  }
  const connection = instance.connect(options);
  await connection.onMessage.send(status);
  assert.equal(instance.native.length, 1);
  instance.native[0].onMessage.send({ version: 1, ok: true });
  assert.equal(connection.messages[0].ok, true);
  assert.equal(instance.native[0].disconnected, true);
});

test("Issue creation sends body polish requests through the existing native protocol", async () => {
  const instance = worker();
  for (const path of ["/owner/repo/issues/new?template=bug.yml", "/owner/repo/issues"]) {
    const sender = { ...issuer, url: `https://github.com${path}` };
    for (const value of [draft, status]) {
      const rejected = instance.connect(sender);
      await rejected.onMessage.send(value);
      assert.equal(rejected.messages[0].error, "invalid_request");
    }
    const valid = instance.connect(sender);
    await valid.onMessage.send(request);
    assert.deepEqual(instance.native.at(-1).messages, [request]);
    instance.native.at(-1).onMessage.send({ version: 1, ok: true, body: "Add `mode`, please." });
    assert.equal(valid.messages[0].body, "Add `mode`, please.");
  }
  assert.equal(instance.native.length, 2);
});

test("title requests stay on new Issue forms, use the saved model and validate native output", async () => {
  const instance = worker({ model: "local-model" });
  for (const sender of [issuer, options]) {
    const connection = instance.connect(sender);
    await connection.onMessage.send(title);
    assert.equal(connection.messages[0].error, "invalid_request");
  }
  assert.equal(instance.native.length, 0);
  for (const path of ["issues/new", "issues"]) {
    const sender = { ...issuer, url: `https://github.com/owner/repo/${path}` };
    const connection = instance.connect(sender);
    await connection.onMessage.send(title);
    assert.deepEqual({ ...instance.native.at(-1).messages[0] }, { ...title, model: "local-model" });
    instance.native.at(-1).onMessage.send({ version: 1, ok: true, body: "Two\nlines" });
    assert.equal(connection.messages[0].error, "invalid_output");
  }
  const legacy = worker();
  const connection = legacy.connect({ ...issuer, url: "https://github.com/owner/repo/issues/new" });
  await connection.onMessage.send(title);
  legacy.native[0].onMessage.send({ version: 1, ok: false, error: "invalid_request" });
  assert.equal(connection.messages[0].error, "helper_update_required");
});

test("the worker supplies the saved CLI model and flags an outdated helper", async () => {
  const model = "gpt-6.1-sol";
  const instance = worker({ model });
  const suppliedByPage = instance.connect();
  await suppliedByPage.onMessage.send({ ...request, model: "other" });
  assert.equal(suppliedByPage.messages[0].error, "invalid_request");
  assert.equal(instance.native.length, 0);

  const invalid = worker({ model: "--dangerous" });
  const invalidRequest = invalid.connect();
  await invalidRequest.onMessage.send(request);
  assert.equal(invalidRequest.messages[0].error, "invalid_model");
  assert.equal(invalid.native.length, 0);

  const longest = { author: "robin", body: "x".repeat(api.MAX_TEXT) };
  const last = { author: "robin", body: "" };
  const nearLimit = { ...draft, issue: { ...draft.issue, comments: [...Array(9).fill(longest), last] } };
  last.body = "x".repeat(api.MAX_BYTES - Buffer.byteLength(JSON.stringify(nearLimit)));
  assert.equal(api.validate(nearLimit), "");
  const large = instance.connect();
  await large.onMessage.send(nearLimit);
  assert.equal(large.messages[0].error, "too_large");
  assert.equal(instance.native.length, 0);

  const connection = instance.connect();
  await connection.onMessage.send(request);
  assert.deepEqual({ ...instance.native[0].messages[0] }, { ...request, model });
  instance.native[0].onMessage.send({ version: 1, ok: false, error: "invalid_request" });
  assert.equal(connection.messages[0].error, "helper_update_required");
});

test("Comment AI rejects conflicting helper results without forwarding diagnostics to Issue pages", async () => {
  const instance = worker();
  for (const result of [
    { ok: true, body: "Output", error: "cli_failed" },
    { ok: false, body: "private output", error: "timeout" },
    { ok: false, error: "private CLI diagnostic" },
    { ok: false, error: ["timeout"] },
    { ok: "true", body: "Output" }
  ]) {
    const connection = instance.connect();
    await connection.onMessage.send(request);
    instance.native.at(-1).onMessage.send({ version: 1, ...result });
    assert.deepEqual({ ...connection.messages[0] }, { ok: false, error: "invalid_output" });
  }
  for (const properties of [{ body: "unexpected" }, { error: "cli_missing" }]) {
    const connection = instance.connect(options);
    await connection.onMessage.send(status);
    instance.native.at(-1).onMessage.send({ version: 1, ok: true, ...properties });
    assert.deepEqual({ ...connection.messages[0] }, { ok: false, error: "invalid_output" });
  }
  assert.equal(instance.timers.size, 0);
});

test("native responses, timeout, disconnected ports and permission revocation settle the right job", async () => {
  const instance = worker();
  const connection = instance.connect();
  await connection.onMessage.send(request);
  await connection.onMessage.send(request);
  assert.deepEqual(instance.native[0].messages, [request]);
  const concurrent = instance.connect();
  await concurrent.onMessage.send(request);
  assert.equal(concurrent.messages[0].error, "busy");
  instance.native[0].onMessage.send({ version: 1, ok: true, body: "Add `mode`, please." });
  assert.equal(connection.messages[0].body, "Add `mode`, please.");
  assert.equal(instance.timers.size, 0);

  for (const [result, expected] of [[{ version: 1, ok: false, error: "cli_missing" }, "cli_missing"],
    [{ version: 2, ok: true, body: "x" }, "invalid_output"], [{ version: 1, ok: true }, "invalid_output"]]) {
    const connection = instance.connect();
    await connection.onMessage.send(request);
    instance.native.at(-1).onMessage.send(result);
    assert.equal(connection.messages[0].error, expected);
  }

  const disconnected = instance.connect();
  await disconnected.onMessage.send(request);
  disconnected.onDisconnect.send();
  assert.equal(instance.native.at(-1).disconnected, true);
  assert.equal(disconnected.messages.length, 0);

  const timed = instance.connect();
  await timed.onMessage.send(request);
  Array.from(instance.timers).at(-1)();
  assert.equal(timed.messages[0].error, "timeout");

  const missing = instance.connect();
  await missing.onMessage.send(request);
  instance.chrome.runtime.lastError = { message: "Specified native messaging host not found." };
  instance.native.at(-1).onDisconnect.send();
  assert.equal(missing.messages[0].error, "host_not_found");

  const revoked = instance.connect();
  await revoked.onMessage.send(request);
  instance.hooks.onRemoved.send({ permissions: ["downloads"] });
  assert.equal(revoked.messages.length, 0);
  instance.hooks.onRemoved.send({ permissions: ["nativeMessaging"] });
  assert.equal(revoked.messages[0].error, "connect_required");
  assert.equal(instance.removed(), api.KEY);
});

test("revoking native messaging cancels pending and running CLI checks without occupying draft slots", async () => {
  const instance = worker();
  const check = instance.connect(options);
  await check.onMessage.send(status);
  const pending = instance.connect(options);
  const waiting = pending.onMessage.send(status);
  const draftJob = instance.connect();
  await draftJob.onMessage.send(request);
  assert.equal(instance.native.length, 3);
  instance.hooks.onRemoved.send({ permissions: ["nativeMessaging"] });
  await waiting;
  for (const connection of [check, pending, draftJob]) {
    assert.equal(connection.messages[0].error, "connect_required");
    assert.equal(connection.disconnected, true);
  }
  assert.ok(instance.native.every(connection => connection.disconnected));
  instance.native[0].onMessage.send({ version: 1, ok: true });
  assert.equal(check.messages.length, 1);
  assert.equal(instance.timers.size, 0);

  const late = instance.connect(options);
  const read = late.onMessage.send(status);
  instance.hooks.onRemoved.send({ permissions: ["nativeMessaging"] });
  await read;
  assert.equal(late.messages[0].error, "connect_required");
  assert.equal(instance.native.length, 3);
});

test("removing or switching the local CLI cancels running jobs and pending reads even if permission remains", async () => {
  const instance = worker();
  const running = instance.connect();
  await running.onMessage.send(request);
  instance.hooks.onChanged.send({ [api.KEY]: {} }, "sync");
  instance.hooks.onChanged.send({ [api.MODEL_KEYS.codex]: {} }, "local");
  instance.hooks.onChanged.send({ [api.KEY]: { newValue: "codex" } }, "local");
  assert.equal(running.messages.length, 0);
  instance.hooks.onChanged.send({ [api.KEY]: { oldValue: "codex" } }, "local");
  assert.equal(running.messages[0].error, "connect_required");
  assert.equal(instance.native[0].disconnected, true);
  assert.equal(instance.timers.size, 0);

  const pending = instance.connect();
  const read = pending.onMessage.send(request);
  instance.hooks.onChanged.send({ [api.KEY]: { newValue: "claude" } }, "local");
  await read;
  assert.equal(pending.messages[0].error, "connect_required");
  assert.equal(instance.native.length, 1);
});

test("a port disappearing while the result is posted releases its native job", async () => {
  const instance = worker();
  const connection = instance.connect();
  await connection.onMessage.send(request);
  connection.postMessage = () => { throw new Error("disconnected port"); };
  connection.disconnect = () => { throw new Error("closed tab"); };
  instance.native[0].disconnect = function () { this.disconnected = true; throw new Error("closed helper"); };
  instance.native[0].onMessage.send({ version: 1, ok: true, body: "Add `mode`, please." });
  assert.equal(instance.native[0].disconnected, true);
  assert.equal(instance.timers.size, 0);

  const retry = instance.connect();
  await retry.onMessage.send(request);
  assert.equal(instance.native.length, 2);
  retry.onDisconnect.send();

  const abandoned = instance.connect();
  abandoned.onDisconnect.send();
  await abandoned.onMessage.send(request);
  assert.equal(instance.native.length, 2);
  assert.equal(instance.timers.size, 0);

  delete instance.chrome.runtime.connectNative;
  const setup = instance.connect(options);
  await setup.onMessage.send(status);
  assert.equal(setup.messages[0].error, "native_api_unavailable");
});

function clientContext(chrome, overrides = {}) {
  const context = vm.createContext({ chrome, TextEncoder, setTimeout, clearTimeout, ...overrides });
  runSource("src/comment-ai/shared.js", context);
  runSource("src/comment-ai/client.js", context);
  return context;
}

test("a lost Comment AI worker reply releases its port and cannot complete after sleep", async () => {
  for (const value of [status, request]) {
    for (const wake of [false, true]) {
      const transport = port();
      let now = 0;
      const timers = new Map();
      const { KosajiGithubCommentAiClient: client } = clientContext({ runtime: { connect: () => transport } }, {
        Date: { now: () => now },
        setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; },
        clearTimeout: fn => timers.delete(fn)
      });
      const job = client.request(value);
      const delay = value === status ? 20_000 : 210_000;
      assert.deepEqual([...timers.values()], [delay]);
      now = delay;
      if (wake) transport.onMessage.send({ ok: true, body: "Outdated" });
      else [...timers.keys()][0]();
      assert.equal((await job.result).error, "timeout");
      assert.equal(timers.size, 0);
      assert.equal(transport.disconnected, true);
      transport.onMessage.send({ ok: true });
      job.cancel();
      const retry = client.request(value);
      transport.onMessage.send(value === status ? { ok: true } : { ok: true, body: "Fresh" });
      assert.equal((await retry.result).ok, true);
      assert.equal(timers.size, 0);
    }
  }
});

test("the extension client resolves on response, cancellation and transport failure", async () => {
  const transport = port();
  const chrome = { runtime: { connect: () => transport }, i18n: { getMessage: key => key } };
  const { KosajiGithubCommentAiClient: client } = clientContext(chrome);
  const job = client.request({ type: "status", provider: "codex" });
  assert.equal(transport.messages[0].version, 1);
  transport.onMessage.send({ ok: true });
  assert.equal((await job.result).ok, true);
  assert.equal(transport.disconnected, true);
  const cancelled = client.request(status);
  cancelled.cancel();
  assert.equal((await cancelled.result).error, "cancelled");
  const rejected = client.request(status);
  transport.onDisconnect.send();
  assert.equal((await rejected.result).error, "host_unavailable");
  chrome.runtime.connect = () => { throw new Error("extension reloaded"); };
  assert.equal((await client.request(status).result).error, "host_unavailable");
  chrome.runtime.connect = () => transport;
  transport.disconnect = () => { throw new Error("context invalidated"); };
  const invalidated = client.request(status);
  invalidated.cancel();
  invalidated.cancel();
  assert.equal((await invalidated.result).error, "cancelled");
  assert.equal(client.errorText("unknown"), "comment_ai_host_unavailable");
  assert.equal(client.errorText("timeout"), "comment_ai_timeout");
  chrome.i18n.getMessage = () => { throw new Error("extension reloaded"); };
  assert.equal(client.errorText("timeout"), "");
});

test("Comment AI error guidance uses the CLI from the failed request", () => {
  const { KosajiGithubCommentAiClient: client } = clientContext({ i18n: {
    getMessage: (key, substitutions = []) => [key].concat(substitutions).join(" | ")
  } });
  for (const [provider, login] of Object.entries({ codex: "codex login", claude: "claude auth login", copilot: "copilot login" })) {
    assert.equal(client.errorText("not_authenticated", { provider }), `comment_ai_not_authenticated_with_command | ${login}`);
    assert.equal(client.errorText("cli_failed", { provider }), `comment_ai_cli_failed_with_command | ${provider} | ${login}`);
  }
  assert.equal(client.errorText("not_authenticated"), "comment_ai_not_authenticated");
});

function optionControls() {
  return Object.fromEntries(["provider", "connect", "disconnect", "retry", "settings-status", "install-command", "model-form", "model", "model-save", "model-reload", "model-status"].map(name =>
    [`comment-ai-${name}`, { value: "codex", addEventListener(type, listener) { this[type] = listener; }, setAttribute(name, value) { this[name] = value; } }]));
}

async function commentSettings(locks) {
  const fields = optionControls();
  const node = name => fields["comment-ai-" + name];
  const stored = { [api.KEY]: "codex", [api.MODEL_KEYS.codex]: "original" };
  const transport = port();
  transport.postMessage = () => transport.onMessage.send({ ok: true });
  const chrome = {
    runtime: { id: extensionId, connect: () => transport },
    i18n: { getMessage: key => key },
    permissions: {
      contains: async () => true,
      request: async () => true, remove: async () => true
    },
    storage: { local: {
      get: async () => ({ ...stored }),
      set: async values => { Object.assign(stored, values); },
      remove: async key => { delete stored[key]; }
    } }
  };
  const timers = new Map();
  let now = 0;
  const context = clientContext(chrome, {
    navigator: { locks },
    Date: { now: () => now },
    setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; },
    clearTimeout: fn => timers.delete(fn)
  });
  context.document = { getElementById: id => fields[id] };
  const flush = () => new Promise(setImmediate);
  return {
    chrome, stored, node, transport, timers, flush,
    async load() { runSource("src/comment-ai/options.js", context); await flush(); },
    async expire() {
      await flush();
      assert.deepEqual([...timers.values()], [5000]);
      [...timers.keys()][0]();
      await flush();
    },
    sleep() { now += 5000; },
    edit(value) { node("model").value = value; node("model").input(); },
    select(value) { node("provider").value = value; node("provider").change(); },
    save: () => node("model-form").submit({ preventDefault() {} })
  };
}

test("Comment AI retries a stalled initial settings or permission check and ignores the old result", async () => {
  for (const step of ["storage", "permission"]) {
    const ui = await commentSettings();
    const owner = step === "storage" ? ui.chrome.storage.local : ui.chrome.permissions;
    const key = step === "storage" ? "get" : "contains";
    const read = owner[key];
    let release;
    owner[key] = () => new Promise(resolve => { release = resolve; });
    await ui.load();
    await ui.expire();
    assert.equal(ui.node("retry").hidden, false);
    assert.equal(ui.node("model").disabled, true);
    owner[key] = read;
    await ui.node("retry").click();
    ui.edit("new-draft");
    release(step === "storage" ? { [api.KEY]: "claude" } : false);
    await ui.flush();
    assert.equal(ui.node("settings-status").textContent, "comment_ai_connected");
    assert.equal(ui.node("model").value, "new-draft");
    assert.equal(ui.node("disconnect").disabled, false);
    assert.equal(ui.timers.size, 0);
  }
});

test("late permission checks cannot finish a CLI switch or trap the Disconnect button", async () => {
  for (const step of ["connect", "disconnect", "removal"]) {
    const ui = await commentSettings();
    await ui.load();
    ui.select("claude");
    let release;
    ui.chrome.permissions[step === "removal" ? "remove" : "contains"] =
      () => new Promise(resolve => { release = resolve; });
    const operation = ui.node(step === "connect" ? "connect" : "disconnect").click();
    await ui.expire();
    await operation;
    release(true);
    await ui.flush();
    assert.equal(ui.stored[api.KEY], step === "connect" ? "codex" : undefined);
    assert.equal(ui.node("disconnect").disabled, false);
    assert.equal(ui.node("model").disabled, false);
    assert.equal(ui.timers.size, 0);
  }
});

test("stalled CLI changes release the controls and revoke access only after confirmed removal", async () => {
  for (const action of ["connect", "disconnect"]) {
    for (const committed of [true, false]) {
      const ui = await commentSettings();
      await ui.load();
      ui.select("claude");
      let revocations = 0, writes = 0;
      ui.chrome.permissions.remove = async () => { revocations++; return true; };
      const local = ui.chrome.storage.local;
      const method = action === "connect" ? "set" : "remove";
      const write = local[method];
      local[method] = async value => {
        writes++;
        if (committed) await write(value);
        return new Promise(() => {});
      };
      const pending = ui.node(action).click();
      await ui.expire();
      await pending;
      const connecting = action === "connect";
      assert.equal(writes, 1);
      assert.equal(ui.stored[api.KEY], committed ? (connecting ? "claude" : undefined) : "codex");
      assert.equal(revocations, committed && !connecting ? 1 : 0);
      const expected = connecting ? (committed ? "connected" : "connection_failed") :
        (committed ? "permission_remaining" : "disconnect_failed");
      assert.equal(ui.node("settings-status").textContent, "comment_ai_" + expected);
      assert.equal(ui.node(action).disabled, false);
      assert.equal(ui.timers.size, 0);
    }
  }
});

test("CLI switches respect a change or disconnect during the helper probe and retain drafts", async () => {
  for (const next of ["copilot", undefined]) {
    const ui = await commentSettings();
    await ui.load();
    ui.select("claude");
    ui.edit("local-draft");
    let writes = 0;
    const set = ui.chrome.storage.local.set;
    ui.chrome.storage.local.set = async values => { writes++; await set(values); };
    const probe = ui.transport.postMessage;
    ui.transport.postMessage = () => {
      if (next) ui.stored[api.KEY] = next;
      else delete ui.stored[api.KEY];
      probe();
    };
    await ui.node("connect").click();
    assert.equal(writes, 0);
    assert.equal(ui.stored[api.KEY], next);
    assert.match(ui.node("settings-status").textContent, /^comment_ai_connection_changed /);
    assert.equal(ui.node("provider").value, next || "claude");
    ui.select("claude");
    assert.equal(ui.node("model").value, "local-draft");
    ui.transport.postMessage = probe;
    await ui.node("connect").click();
    assert.equal(writes, 1);
    assert.equal(ui.stored[api.KEY], "claude");
    await ui.node("disconnect").click();
    assert.equal(ui.stored[api.KEY], undefined);
    assert.equal(ui.timers.size, 0);
  }
});

test("a newer CLI before or during disconnect keeps its settings and native access", async () => {
  for (const step of ["before", "during", "retry"]) {
    const ui = await commentSettings();
    await ui.load();
    if (step === "retry") await ui.node("disconnect").click();
    let removes = 0, revocations = 0;
    ui.chrome.permissions.remove = async () => { revocations++; return true; };
    ui.chrome.storage.local.remove = async () => { removes++; ui.stored[api.KEY] = "copilot"; };
    if (step !== "during") ui.stored[api.KEY] = "copilot";
    await ui.node("disconnect").click();
    assert.equal(removes, step === "during" ? 1 : 0);
    assert.equal(revocations, 0);
    assert.equal(ui.stored[api.KEY], "copilot");
    assert.equal(ui.node("provider").value, "copilot");
    assert.match(ui.node("settings-status").textContent, /^comment_ai_connection_changed /);
    assert.equal(ui.node("disconnect").disabled, false);
    assert.equal(ui.timers.size, 0);
  }
});

test("concurrent Comment AI writes stop before touching a busy setting and allow a fresh retry", async () => {
  const held = new Set([api.KEY, api.MODEL_KEYS.codex]);
  const locks = { async request(key, options, action) {
    assert.equal(options.ifAvailable, true);
    return action(held.has(key) ? null : { name: key });
  } };
  const ui = await commentSettings(locks);
  await ui.load();
  ui.edit("local-draft");
  await ui.save();
  assert.equal(ui.stored[api.MODEL_KEYS.codex], "original");
  assert.equal(ui.node("model-status").textContent, "comment_ai_settings_busy");
  ui.select("claude");
  ui.edit("unrelated");
  await ui.save();
  assert.equal(ui.stored[api.MODEL_KEYS.claude], "unrelated");
  let revocations = 0;
  ui.chrome.permissions.remove = async () => { revocations++; return true; };
  for (const action of ["disconnect", "connect"]) {
    await ui.node(action).click();
    assert.equal(ui.node("settings-status").textContent, "comment_ai_settings_busy");
    assert.equal(ui.stored[api.KEY], "codex");
    assert.equal(revocations, 0);
  }
  held.clear();
  await ui.node("connect").click();
  assert.equal(ui.stored[api.KEY], "claude");
  ui.select("codex");
  assert.equal(ui.node("model").value, "local-draft");
  await ui.save();
  assert.equal(ui.stored[api.MODEL_KEYS.codex], "local-draft");
  await ui.node("disconnect").click();
  assert.equal(revocations, 1);
  assert.equal(ui.timers.size, 0);
});

test("overdue Comment AI model reads cannot authorize a write or replace a draft", async () => {
  const ui = await commentSettings();
  await ui.load();
  ui.edit("unsaved");
  ui.chrome.storage.local.get = async () => { ui.sleep(); return { ...ui.stored }; };
  await ui.save();
  assert.equal(ui.stored[api.MODEL_KEYS.codex], "original");
  assert.equal(ui.node("model-status").textContent, "comment_ai_model_save_failed");
  await ui.node("model-reload").click();
  assert.equal(ui.node("model").value, "unsaved");
  assert.equal(ui.node("model-status").textContent, "comment_ai_model_reload_failed");
  assert.equal(ui.timers.size, 0);
});

test("an unacknowledged model save checks the exact value without replaying the write", async () => {
  for (const outcome of ["saved", "rejected", "missing", "other", "unreadable"]) {
    const ui = await commentSettings();
    await ui.load();
    const key = api.MODEL_KEYS.codex;
    const next = outcome === "missing" ? "" : "tested";
    ui.edit(next);
    let writes = 0, release;
    const local = ui.chrome.storage.local;
    const read = local.get;
    local.set = async patch => {
      writes++;
      if (outcome === "saved" || outcome === "rejected") Object.assign(ui.stored, patch);
      if (outcome === "rejected") throw new Error("private");
      if (outcome === "missing") delete ui.stored[key];
      if (outcome === "other") ui.stored[key] = "other-tab";
      if (outcome === "unreadable") local.get = async () => undefined;
      return new Promise(resolve => { release = resolve; });
    };
    const saving = ui.save();
    if (outcome !== "rejected") await ui.expire();
    await saving;
    assert.equal(writes, 1);
    const confirmed = outcome === "saved" || outcome === "rejected";
    assert.equal(ui.node("model-status").textContent, confirmed ? "comment_ai_model_saved" : "comment_ai_model_save_failed");
    assert.equal(ui.node("model").value, next);
    assert.equal(ui.node("model-save").disabled, false);
    ui.edit("keep-this");
    release?.();
    await ui.flush();
    assert.equal(ui.node("model").value, "keep-this");
    local.get = read;
    if (outcome === "other") {
      await ui.save();
      assert.equal(writes, 1);
      assert.equal(ui.node("model-status").textContent, "comment_ai_model_conflict");
    }
    assert.equal(ui.timers.size, 0);
  }
});

test("Comment AI settings retry failed reads before enabling changes or using defaults", async () => {
  const nodes = optionControls();
  const stored = { [api.KEY]: "claude", [api.MODEL_KEYS.claude]: "sonnet" };
  let reads = 0, writes = 0;
  const chrome = {
    runtime: { id: extensionId }, i18n: { getMessage: key => key },
    permissions: { contains: async () => reads === 2 ? undefined : true },
    storage: { local: {
      get: async () => { if (++reads === 1) throw new Error("private detail"); return stored; },
      set: async () => { writes++; }
    } }
  };
  const context = clientContext(chrome);
  context.document = { getElementById: id => nodes[id] };
  runSource("src/comment-ai/options.js", context);
  await new Promise(setImmediate);
  const retry = nodes["comment-ai-retry"];
  for (const attempt of [1, 2]) {
    assert.equal(reads, attempt);
    assert.equal(nodes["comment-ai-settings-status"].textContent, "comment_ai_settings_load_failed");
    assert.equal(retry.hidden, false);
    for (const id of ["provider", "model", "model-save", "connect", "disconnect"]) {
      assert.equal(nodes["comment-ai-" + id].disabled, true);
    }
    await nodes["comment-ai-model-form"].submit({ preventDefault() {} });
    assert.equal(writes, 0);
    await retry.click();
  }
  assert.equal(retry.hidden, true);
  assert.equal(nodes["comment-ai-model-save"].disabled, false);
  assert.equal(nodes["comment-ai-provider"].value, "claude");
  assert.equal(nodes["comment-ai-model"].value, "sonnet");
  assert.equal(nodes["comment-ai-settings-status"].textContent, "comment_ai_connected");
});

test("Comment AI options save only a connected provider and revoke the optional permission", async () => {
  const nodes = optionControls();
  const transport = port();
  const stored = {};
  let granted = false;
  let installs = false;
  let writeFails = false;
  transport.postMessage = () => transport.onMessage.send(installs ? { ok: true } : { ok: false, error: "host_not_found" });
  const chrome = {
    runtime: { id: extensionId, connect: () => transport }, i18n: { getMessage: key => key },
    permissions: { contains: async () => granted, request: async () => granted, remove: async () => false },
    storage: { local: { get: async () => ({ ...stored }), set: async value => {
      if (writeFails) throw new Error("not written");
      Object.assign(stored, value);
    }, remove: async key => delete stored[key] } }
  };
  const context = clientContext(chrome);
  context.document = { getElementById: id => nodes[id] };
  runSource("src/comment-ai/options.js", context);
  await new Promise(setImmediate);
  const modelInput = nodes["comment-ai-model"], modelStatus = nodes["comment-ai-model-status"], selected = nodes["comment-ai-provider"];
  const edit = value => { modelInput.value = value; modelInput.input(); };
  const saveModel = () => nodes["comment-ai-model-form"].submit({ preventDefault() {} });
  const select = value => { selected.value = value; selected.change(); };
  assert.equal(modelInput.value, "");
  const reload = nodes["comment-ai-model-reload"];
  const key = api.MODEL_KEYS.codex;
  edit("draft-model");
  stored[key] = "other-tab";
  await saveModel();
  assert.equal(stored[key], "other-tab");
  assert.equal(modelInput.value, "draft-model");
  assert.equal(modelStatus.textContent, "comment_ai_model_conflict");
  assert.equal(reload.hidden, false);
  select("claude");
  assert.equal(reload.hidden, true);
  edit("keep-this-draft");
  select("codex");
  assert.equal(modelInput.value, "draft-model");
  assert.equal(modelStatus.textContent, "comment_ai_model_conflict");
  stored[key] = "newer";
  await saveModel();
  assert.equal(stored[key], "newer");
  await saveModel();
  assert.equal(stored[key], "draft-model");
  assert.equal(reload.hidden, true);
  stored[key] = "";
  edit("unsaved");
  await saveModel();
  assert.equal(reload.hidden, false);
  stored[key] = "latest";
  const read = chrome.storage.local.get;
  chrome.storage.local.get = async () => null;
  await reload.click();
  assert.equal(modelStatus.textContent, "comment_ai_model_reload_failed");
  assert.equal(modelInput.value, "unsaved");
  assert.equal(reload.disabled, false);
  chrome.storage.local.get = read;
  await reload.click();
  assert.equal(modelInput.value, "latest");
  assert.equal(reload.hidden, true);
  select("claude");
  assert.equal(modelInput.value, "keep-this-draft");
  edit("");
  select("codex");
  chrome.storage.local.get = async () => { throw new Error("storage unavailable"); };
  edit("do-not-save");
  await saveModel();
  assert.equal(stored[key], "latest");
  assert.equal(modelStatus.textContent, "comment_ai_model_save_failed");
  chrome.storage.local.get = read;
  edit(" gpt-6.1-sol ");
  await saveModel();
  assert.equal(stored[api.MODEL_KEYS.codex], "gpt-6.1-sol");
  select("claude");
  assert.equal(modelInput.value, "");
  assert.equal(modelInput.list, "comment-ai-models-claude");
  edit("sonnet");
  select("codex");
  assert.equal(modelInput.value, "gpt-6.1-sol");
  select("claude");
  assert.equal(modelInput.value, "sonnet");
  await saveModel();
  assert.equal(stored[api.MODEL_KEYS.claude], "sonnet");
  edit("-invalid");
  await saveModel();
  assert.equal(modelStatus.textContent, "comment_ai_invalid_model");
  edit("");
  writeFails = true;
  await saveModel();
  assert.equal(modelStatus.textContent, "comment_ai_model_save_failed");
  assert.equal(stored[api.MODEL_KEYS.claude], "sonnet");
  writeFails = false;
  await saveModel();
  assert.equal(stored[api.MODEL_KEYS.claude], "");
  select("codex");
  await nodes["comment-ai-connect"].click();
  assert.equal(nodes["comment-ai-settings-status"].textContent, "comment_ai_permission_denied");
  assert.equal(stored[api.KEY], undefined);

  granted = true;
  await nodes["comment-ai-connect"].click();
  assert.equal(nodes["comment-ai-settings-status"].textContent, "comment_ai_host_not_found");
  assert.equal(stored[api.KEY], undefined);
  assert.equal(nodes["comment-ai-disconnect"].disabled, false);

  installs = true;
  const probe = transport.postMessage;
  transport.postMessage = () => {
    granted = false;
    transport.onMessage.send({ ok: true });
  };
  await nodes["comment-ai-connect"].click();
  assert.equal(nodes["comment-ai-settings-status"].textContent, "comment_ai_permission_denied");
  assert.equal(stored[api.KEY], undefined);
  assert.equal(nodes["comment-ai-disconnect"].disabled, true);
  granted = true;
  transport.postMessage = probe;
  await nodes["comment-ai-connect"].click();
  assert.equal(stored[api.KEY], "codex");
  installs = false;
  select("claude");
  await nodes["comment-ai-connect"].click();
  assert.equal(nodes["comment-ai-provider"].value, "codex");
  assert.equal(stored[api.KEY], "codex");
  assert.match(nodes["comment-ai-install-command"].textContent, /^npm --prefix "\/path\/to\/kosaji\/extensions\/github" run comment-ai:install-host -- [a-p]{32}$/);
  const disconnect = nodes["comment-ai-disconnect"];
  const status = nodes["comment-ai-settings-status"];
  const remove = chrome.storage.local.remove;
  chrome.storage.local.remove = async () => { throw new Error("unavailable"); };
  await disconnect.click();
  assert.equal(status.textContent, "comment_ai_disconnect_failed");
  assert.equal(stored[api.KEY], "codex");
  assert.equal(disconnect.disabled, false);
  chrome.storage.local.remove = remove;
  await disconnect.click();
  assert.equal(status.textContent, "comment_ai_permission_remaining");
  assert.equal(disconnect.disabled, false);
  assert.equal(stored[api.KEY], undefined);
  chrome.permissions.remove = async () => { throw new Error("cannot remove"); };
  await disconnect.click();
  assert.equal(status.textContent, "comment_ai_permission_remaining");
  assert.equal(disconnect.disabled, false);
  const contains = chrome.permissions.contains;
  chrome.permissions.contains = async () => { throw new Error("unknown"); };
  await disconnect.click();
  assert.equal(status.textContent, "comment_ai_permission_remaining");
  assert.equal(disconnect.disabled, false);
  chrome.permissions.contains = contains;
  chrome.permissions.remove = async () => { granted = false; return true; };
  await disconnect.click();
  assert.equal(status.textContent, "comment_ai_disconnected");
  assert.equal(disconnect.disabled, true);
  assert.equal(granted, false);
  assert.equal(stored[api.MODEL_KEYS.codex], "gpt-6.1-sol");
});
