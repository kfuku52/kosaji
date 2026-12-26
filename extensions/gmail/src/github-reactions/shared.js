(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KosajiGitHub = api;
})(globalThis, function () {
  "use strict";
  const KEY = "kosajiGitHubReactions";
  const CHANNEL = "kosaji-github-reactions";
  const EMOJI = Object.freeze({ "+1": "👍", "-1": "👎", laugh: "😄", hooray: "🎉", confused: "😕", heart: "❤️", rocket: "🚀", eyes: "👀" });
  const ERRORS = Object.freeze({
    cli_missing: "github_cli_missing", auth: "github_auth", mismatch: "github_mismatch",
    unavailable: "github_unavailable", access: "github_access", target: "github_target",
    helper: "reply_draft_error_host_unavailable", update: "reply_draft_error_helper_update_required",
    permission: "reply_draft_allow_the_mac_helper_connection", timeout: "reply_draft_the_connection_timed_out_try_again",
    conflict: "calendar_reason_settings_conflict", storage: "reply_draft_could_not_save_try_again"
  });
  function errorKey(error) {
    return Object.hasOwn(ERRORS, error) ? ERRORS[error] : ERRORS.unavailable;
  }
  function check(condition) {
    if (!condition) throw new Error("invalid_request");
  }
  function fields(value, keys) {
    check(value && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)));
  }
  function account(value) {
    fields(value, ["id", "login"]);
    check(Number.isSafeInteger(value.id) && value.id > 0 && typeof value.login === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(value.login));
    return { id: value.id, login: value.login };
  }
  function settings(value) {
    if (value === undefined) return { enabled: false, account: null, auto: true, counts: false };
    fields(value, ["enabled", "account", "auto", "counts"]);
    const { enabled, auto, counts } = value;
    check([enabled, auto, counts].every(v => typeof v === "boolean"));
    check(enabled || value.account === null);
    return { enabled, account: enabled ? account(value.account) : null, auto, counts };
  }
  function target(value) {
    fields(value, ["owner", "repo", "kind", "number", "comment"]);
    const { owner, repo, kind, number, comment } = value;
    check(typeof owner === "string" && /^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner));
    check(typeof repo === "string" && /^[a-z0-9_.-]{1,100}$/i.test(repo) && repo !== "." && repo !== "..");
    check((kind === "issues" || kind === "pull") &&
      [number, comment].every(n => typeof n === "string" && /^[1-9]\d{0,19}$/.test(n)));
    return { owner: owner.toLowerCase(), repo: repo.toLowerCase(), kind, number, comment };
  }
  function link({ owner, repo, kind, number, comment }) {
    return `https://github.com/${owner}/${repo}/${kind}/${number}#issuecomment-${comment}`;
  }
  function validate(value) {
    const { id, type, version, action } = value;
    check(type === "github_reactions" && version === 1 && typeof id === "string" && /^[\w-]{1,80}$/.test(id));
    const request = { id, type, version, action };
    if (action !== "status") {
      check(["list", "add", "remove"].includes(action));
      request.account = account(value.account);
      request.target = target(value.target);
      if (action !== "list") {
        check(typeof value.content === "string" && Object.hasOwn(EMOJI, value.content));
        request.content = value.content;
      }
    }
    fields(value, Object.keys(request));
    return request;
  }
  function response(action, result) {
    if (result?.protocol !== 1) throw new Error("update");
    if (action === "status") return { account: account(result.account) };
    const { mine, counts } = result;
    fields(counts, Object.keys(EMOJI));
    check(Object.values(counts).every(n => Number.isSafeInteger(n) && n >= 0));
    check(Array.isArray(mine) && mine.length <= 8 && new Set(mine).size === mine.length
      && mine.every(c => typeof c === "string" && Object.hasOwn(EMOJI, c) && counts[c] > 0));
    return { mine, counts };
  }
  return Object.freeze({ KEY, CHANNEL, EMOJI, ERRORS, errorKey, account, settings, target, link, validate, response });
});
