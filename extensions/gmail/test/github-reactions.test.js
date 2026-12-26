"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { once } = require("node:events");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const api = require("../src/github-reactions/shared.js");
const host = require("../prototype/ai-reply/native-host.cjs");
const { manage, findGh } = require("../prototype/ai-reply/github-reactions.cjs");
const { install } = require("../prototype/ai-reply/install-host.cjs");
const account = { id: 42, login: "reviewer" };
const target = { owner: "org", repo: "repo", kind: "pull", number: "9", comment: "8000000001" };
const request = { id: "request-1", version: 1, type: "github_reactions", action: "add", account, target, content: "+1" };
const comment = { id: 8000000001, html_url: api.link(target), issue_url: "https://api.github.com/repos/org/repo/issues/9" };
const route = "/repos/org/repo/issues/comments/8000000001";
const signal = new AbortController().signal;

test("reaction protocol accepts only fixed fields, supported content and canonical coordinates", () => {
  for (const content of Object.keys(api.EMOJI)) assert.equal(api.validate({ ...request, content }).content, content);
  assert.equal(api.target({ ...target, repo: "Example.git" }).repo, "example.git");
  for (const invalid of [
    { action: "delete" }, { version: 2 }, { type: "other" }, { id: "" }, { extra: "private" }, { content: "constructor" },
    { account: { id: 0, login: "a" } }, { account: { ...account, login: "a/other" } },
    ...[{ owner: ".." }, { repo: "../people" }, { repo: "." }, { repo: ".." }, { kind: "pulls" }, { number: "09" },
      { comment: "0" }, { comment: "72?add" }, { comment: 8000000001 }, { token: "x" }].map(fields => ({ target: { ...target, ...fields } }))
  ]) assert.throws(() => api.validate({ ...request, ...invalid }), /invalid_request/);
  assert.throws(() => api.settings({ ...api.settings(), auto: 1 }));
  assert.throws(() => api.settings({ ...api.settings(), account }));
  assert.throws(() => api.response("list", { protocol: 1, mine: [], counts: {} }));
  assert.throws(() => api.response("list", { protocol: 0 }));
  assert.equal(api.errorKey("not a message"), "github_unavailable");
});

function github(items = [], options = {}) {
  const calls = [];
  let checks = 0;
  const call = async (url, projection, method = "GET", content) => {
    calls.push({ url, method, content });
    if (url === "/user") return ++checks === options.switchAt ? { ...account, id: 41 } : account;
    if (url === route) return { ...comment, ...options.comment };
    if (method === "POST") return { userId: account.id, content, id: 55, ...options.added };
    if (method === "DELETE") return;
    assert.match(url, /reactions\?per_page=100&page=\d+$/);
    const index = (Number(url.split("page=").at(-1)) - 1) * 100;
    return items.slice(index, index + 100);
  };
  return { calls, run: (extra = {}) => manage({ ...request, ...extra }, {}, signal, call) };
}

test("only a verified zero total skips pagination, without dropping the account recheck or using a supplied reaction ID", async () => {
  const zero = { comment: { total: 0 } };
  const empty = github([], zero);
  assert.deepEqual(await empty.run({ action: "list" }), await github().run({ action: "list" }));
  assert.deepEqual(empty.calls.map(c => c.url), ["/user", route]);
  const add = github([], zero);
  assert.deepEqual(await add.run(), await github().run());
  assert.deepEqual(add.calls.map(c => c.url), ["/user", route, "/user", route + "/reactions"]);
  const switched = github([], { ...zero, switchAt: 2 });
  await assert.rejects(switched.run(), /mismatch/);
  assert.ok(switched.calls.every(c => c.method === "GET"));
  const existing = [{ id: 91, userId: 42, content: "+1" }];
  for (const total of [1, null, "0", undefined]) {
    const original = github(existing, { comment: { total } });
    assert.deepEqual((await original.run()).mine, ["+1"]);
    assert.ok(original.calls.every(c => c.method === "GET"));
  }
  const remove = github(existing, zero);
  await remove.run({ action: "remove" });
  assert.equal(remove.calls.at(-1).url, route + "/reactions/91");
});

test("paginated reaction reads count everyone, remove only the signed-in user's ID and never toggle on retry", async () => {
  const others = Array.from({ length: 100 }, (_, i) => ({ id: 100 + i, content: "+1", userId: 200 + i }));
  const own = [{ id: 26, userId: 42, content: "+1" }, { id: 27, userId: 42, content: "eyes" }];
  const gh = github([...others, ...own]);
  const result = api.response("list", await gh.run({ action: "list" }));
  assert.deepEqual(result.mine, ["+1", "eyes"]);
  assert.equal(result.counts["+1"], 101);
  assert.ok(gh.calls.some(c => c.url.endsWith("page=2")));
  assert.deepEqual((await gh.run()).mine, result.mine);
  assert.ok(gh.calls.every(c => c.method === "GET"));
  const removed = await gh.run({ action: "remove" });
  assert.deepEqual(removed.mine, ["eyes"]);
  assert.equal(removed.counts["+1"], 100);
  assert.deepEqual(gh.calls.at(-1), { url: route + "/reactions/26", method: "DELETE", content: undefined });
  const absent = github(others);
  await absent.run({ action: "remove" });
  assert.ok(absent.calls.every(c => c.method === "GET"));
  const added = await absent.run();
  assert.equal(added.counts["+1"], 101);
  assert.deepEqual(added.mine, ["+1"]);
  assert.deepEqual(absent.calls.at(-1), { url: route + "/reactions", method: "POST", content: "+1" });
});

test("overlapping pages or ambiguous reaction ownership cannot trigger a GitHub write", async () => {
  const own = { id: 23, userId: account.id, content: "+1" };
  const page = Array.from({ length: 100 }, (_, i) => ({ id: 100 + i, content: "eyes", userId: 200 + i }));
  for (const items of [
    [...page, page.at(-1)], [own, { ...own, id: 24 }], [own, { ...own, content: "eyes" }],
    [{ ...own, userId: String(account.id) }], [{ ...own, userId: 0 }],
    [{ ...own, userId: 11, id: null }], [{ ...own, content: ["+1"] }], [null]
  ]) {
    for (const action of ["list", "add", "remove"]) {
      const gh = github(items);
      await assert.rejects(gh.run({ action }), /unavailable/);
      assert.ok(gh.calls.every(c => c.method === "GET"));
    }
  }
});

test("a GitHub addition needs a valid new reaction ID before reporting success", async () => {
  for (const id of [null, "123", 0, 12, Number.MAX_SAFE_INTEGER + 1]) {
    const gh = github([{ id: 12, content: "eyes", userId: 50 }], { added: { id } });
    await assert.rejects(gh.run(), /unavailable/);
    assert.equal(gh.calls.filter(c => c.method === "POST").length, 1);
  }
});

test("wrong account before or during lookup, mismatched targets and malformed replies fail closed", async () => {
  for (const options of [{ switchAt: 1 }, { switchAt: 2 }, { comment: { id: 9 } },
    { comment: { id: [comment.id] } }, { comment: { id: String(comment.id) } },
    { comment: { html_url: "https://github.com/org/repo/issues/9" } }, { comment: { issue_url: comment.issue_url + "0" } }]) {
    const gh = github([], options);
    await assert.rejects(gh.run(), options.switchAt ? /mismatch/ : /target/);
    assert.ok(gh.calls.every(c => c.method === "GET"));
  }
  await assert.rejects(github([{ userId: 42, content: "+1", id: "../other" }]).run({ action: "remove" }), /unavailable/);
  await assert.rejects(github([], { added: { userId: 2 } }).run(), /unavailable/);
  assert.equal((await github([{ content: "future", userId: 42 }]).run()).mine.length, 1);
});

async function nativeFrame(value, config, githubManage) {
  const input = new PassThrough(), output = new PassThrough();
  const origin = "chrome-extension://" + config.extensionIds[0] + "/";
  const connection = host.serve({ origin, config, input, output, githubManage });
  const response = once(output, "data");
  input.write(host.frame(value));
  const [frame] = await response;
  connection.stop();
  return JSON.parse(frame.subarray(4).toString("utf8"));
}
test("native dispatch rejects forged fields and does not expose underlying CLI errors", async () => {
  const config = { extensionIds: ["a".repeat(32)] };
  const invalid = await nativeFrame({ ...request, reactionId: 26 }, config, () => assert.fail());
  assert.equal(invalid.error, "invalid_request");
  const failed = await nativeFrame(request, config, async () => { throw new Error("private message"); });
  assert.deepEqual(failed, { id: request.id, ok: false, error: "unavailable" });
  const missing = await nativeFrame(request, { ...config, executables: { gh: "/missing/fixture-gh" } });
  assert.equal(missing.error, "cli_missing");
});

test("installed native host uses only fixed gh API commands with a disposable CLI and home", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-gh-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const gh = path.join(home, "gh"), extensionId = "a".repeat(32);
  fs.writeFileSync(gh, `#!${process.execPath}
    const assert = require("node:assert/strict");
    const args = process.argv.slice(2);
    assert.deepEqual(args.slice(0,4), ["api","--hostname","github.com","--method"]);
    const [method, url] = args.slice(4);
    if(method === "POST") {
      assert.equal(url,"${route}/reactions");
      assert.deepEqual(args.slice(-2),["--raw-field","content=+1"]);
      process.stdout.write(JSON.stringify({id:55,userId:42,content:"+1"}));
    } else {
      assert.equal(method, "GET");
      const data = {"/user":${JSON.stringify(account)}, "${route}":${JSON.stringify(comment)}, "${route}/reactions?per_page=100&page=1":[]};
      process.stdout.write(JSON.stringify(data[url]));
    }
  `, { mode: 0o700 });
  assert.equal(findGh(null, home), gh);
  assert.equal(findGh("relative"), undefined);
  const file = install({ extensionId, home, platform: "darwin", executables: { gh } });
  const installed = path.dirname(JSON.parse(fs.readFileSync(file, "utf8")).path);
  const config = require(path.join(installed, "config.json"));
  const installedManage = require(path.join(installed, "github-reactions.cjs")).manage;
  const result = await nativeFrame(request, config, installedManage);
  assert.deepEqual(result.github.mine, ["+1"]);
  const status = { id: "check", version: 1, type: "github_reactions", action: "status" };
  assert.deepEqual((await nativeFrame(status, config)).github, { protocol: 1, account });
  for (const [err, expected] of [["HTTP 401", "auth"], ["HTTP 403", "access"], ["private", "unavailable"]]) {
    fs.writeFileSync(gh, `#!/bin/sh\necho "${err}" >&2\nexit 1\n`);
    assert.equal((await nativeFrame(status, config)).error, expected);
  }
});
