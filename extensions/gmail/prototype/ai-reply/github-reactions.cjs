"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
const api = require("./extension/github-shared.js");
const validId = value => Number.isSafeInteger(value) && value > 0;

function findGh(override, search = process.env.PATH) {
  const candidates = override ? [override] : [
    ...String(search || "").split(path.delimiter).map(dir => path.join(dir, "gh")),
    path.join(os.homedir(), ".local/bin/gh"), "/opt/homebrew/bin/gh", "/usr/local/bin/gh"
  ];
  return candidates.find(file => {
    if (!path.isAbsolute(file)) return false;
    try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); }
    catch { return false; }
  });
}

// Only this adapter constructs routes and arguments. Keep authentication inside
// gh and project away comment text, mail addresses, headers and response URLs.
function client(config, signal) {
  const file = findGh(config.executables?.gh);
  if (!file) throw new Error("cli_missing");
  return async (route, projection, method = "GET", content) => {
    const args = ["api", "--hostname", "github.com", "--method", method, route];
    if (projection) args.push("--jq", projection);
    if (content) args.push("--raw-field", "content=" + content);
    try {
      const { stdout } = await run(file, args, {
        shell: false, signal, timeout: 12000, maxBuffer: 256 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_DEBUG: "" }
      });
      return method === "DELETE" ? null : JSON.parse(stdout);
    } catch (error) {
      if (error.killed || signal.aborted) throw new Error("timeout");
      if (/HTTP 401|gh auth login|GH_TOKEN/.test(error.stderr)) throw new Error("auth");
      if (/HTTP (403|404|422)/.test(error.stderr)) throw new Error("access");
      throw new Error("unavailable");
    }
  };
}

async function manage(request, config, signal, call = client(config, signal)) {
  // Compare immutable IDs as well as logins. Repeat immediately before a
  // mutation, including after any paginated reads.
  async function identity() {
    const account = await call("/user", "{id, login}");
    if (request.account && (account?.id !== request.account.id || account.login !== request.account.login)) throw new Error("mismatch");
    return account;
  }
  const viewer = await identity();
  if (request.action === "status") return { protocol: 1, account: viewer };

  const { target, content, action } = request;
  const repo = `/repos/${target.owner}/${target.repo}`;
  const route = `${repo}/issues/comments/${target.comment}`;
  const comment = await call(route, "{id, html_url, issue_url, total: .reactions.total_count}");
  if (!validId(comment?.id) || String(comment.id) !== target.comment || comment.html_url?.toLowerCase() !== api.link(target) ||
      comment.issue_url?.toLowerCase() !== `https://api.github.com${repo}/issues/${target.number}`) throw new Error("target");

  const counts = Object.fromEntries(Object.keys(api.EMOJI).map(k => [k, 0]));
  const mine = new Map();
  const seen = new Set();
  const projection = "{id, content, userId: .user.id}";
  // An explicit zero in the verified comment already answers the list query.
  // When absent (or for removal), always look up the current reaction IDs.
  const needsList = comment.total !== 0 || action === "remove";
  for (let page = 1; needsList; page++) {
    const items = await call(`${route}/reactions?per_page=100&page=${page}`, `map(${projection})`);
    if (!Array.isArray(items) || items.length > 100) throw new Error("unavailable");
    for (const item of items) {
      if (typeof item?.content !== "string") throw new Error("unavailable");
      if (!Object.hasOwn(counts, item.content)) continue;
      // A shifting page boundary can repeat a reaction. Never infer the
      // viewer's desired write from ambiguous counts or ownership.
      if (!validId(item.id) || !validId(item.userId) || seen.has(item.id)) throw new Error("unavailable");
      seen.add(item.id);
      counts[item.content]++;
      if (item.userId === viewer.id) {
        if (mine.has(item.content)) throw new Error("unavailable");
        mine.set(item.content, item.id);
      }
    }
    if (items.length < 100) break;
  }

  // Desired state, never a blind toggle. The UI cannot supply a reaction ID.
  if (action === "remove" && mine.has(content)) {
    await identity();
    await call(`${route}/reactions/${mine.get(content)}`, null, "DELETE");
    counts[content]--;
    mine.delete(content);
  } else if (action === "add" && !mine.has(content)) {
    await identity();
    const added = await call(route + "/reactions", projection, "POST", content);
    if (added?.content !== content || added.userId !== viewer.id
      || !validId(added.id) || seen.has(added.id)) throw new Error("unavailable");
    counts[content]++;
    mine.set(content, added.id);
  }
  return { protocol: 1, mine: [...mine.keys()], counts };
}
module.exports = { manage, findGh };
