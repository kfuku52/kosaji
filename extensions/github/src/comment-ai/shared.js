(function initCommentAi(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KosajiGithubCommentAiProtocol = api;
})(globalThis, function () {
  "use strict";

  const HOST = "com.kosaji.github_comment_ai";
  const CHANNEL = "kosaji-github-comment-ai";
  const KEY = "kosajiGithubCommentAiProvider";
  const PERMISSION = { permissions: ["nativeMessaging"] };
  const NATIVE_ERRORS = Object.freeze([
    "invalid_request", "invalid_model", "invalid_output", "markdown_changed", "too_large", "cli_missing",
    "cli_failed", "model_unavailable", "not_authenticated", "cancelled", "timeout"
  ]);
  const PROVIDER_NAMES = Object.freeze({ codex: "Codex", claude: "Claude Code", copilot: "GitHub Copilot" });
  const PROVIDERS = Object.keys(PROVIDER_NAMES);
  const MODEL_KEYS = Object.freeze(Object.fromEntries(PROVIDERS.map(provider => [provider, `${KEY}:model:${provider}`])));
  const MAX_MODEL = 160;
  const MAX_TITLE = 256;
  const MAX_TEXT = 20000;
  const MAX_INSTRUCTIONS = 2000;
  const MAX_COMMENTS = 100;
  const MAX_BYTES = 192 * 1024;

  function issuePath(pathname) {
    return /^\/[^/]+\/[^/]+\/issues\/[1-9]\d*\/?$/.test(pathname) ? pathname.replace(/\/$/, "") : "";
  }

  function issueCreationPath(pathname) {
    return /^\/[^/]+\/[^/]+\/issues(?:\/new)?\/?$/.test(pathname) ? pathname.replace(/\/$/, "") : "";
  }

  function text(value, maximum, required = false) {
    // In Unicode mode valid surrogate pairs count as a single code point.
    return typeof value === "string" && value.length <= maximum &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u.test(value) && (!required || Boolean(value.trim()));
  }

  function validOutput(type, value) {
    return type === "title"
      ? text(value, MAX_TITLE, true) && !/[\r\n\t\u2028\u2029]/.test(value)
      : text(value, MAX_TEXT, true);
  }

  function hasOnly(value, fields) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).every(key => fields.includes(key)));
  }

  function validModel(value) {
    return typeof value === "string" && value.length <= MAX_MODEL &&
      (value === "" || /^[a-zA-Z0-9]/.test(value) && !/[^a-zA-Z0-9._:/@+~\[\]-]/.test(value));
  }

  function validateFields(request) {
    const base = ["version", "type", "provider"];
    const { type, provider } = request || {};
    if (request?.version !== 1 || !PROVIDERS.includes(provider)) return "invalid_request";
    if (type === "status") return hasOnly(request, base) ? "" : "invalid_request";
    if (!["polish", "draft", "title"].includes(type) ||
        !hasOnly(request, [...base, "instructions", "model", type === "draft" ? "issue" : "body"]) ||
        !text(request.instructions, MAX_INSTRUCTIONS)) return "invalid_request";
    if (Object.hasOwn(request, "model") && !validModel(request.model)) return "invalid_model";

    if (type !== "draft") return text(request.body, MAX_TEXT, true) ? "" : "too_large";
    const issue = request.issue;
    if (!hasOnly(issue, ["title", "body", "comments"]) || !Array.isArray(issue.comments)) return "invalid_request";
    if (!text(issue.title, 1000, true) || !text(issue.body, MAX_TEXT) || issue.comments.length > MAX_COMMENTS) {
      return "too_large";
    }

    // JSON UTF-8 encoding never takes fewer bytes than the raw UTF-16 units.
    // Reject visibly oversized histories before serializing or encoding them.
    let units = issue.title.length + issue.body.length + request.instructions.length;
    for (const comment of issue.comments) {
      if (!hasOnly(comment, ["author", "body"]) || !text(comment.author, 100) ||
          !text(comment.body, MAX_TEXT, true)) return "too_large";
      units += comment.author.length + comment.body.length;
      if (units > MAX_BYTES) return "too_large";
    }
    return "";
  }

  function validateFrame(request) {
    // Only a draft with a comment history can exceed the frame limit.
    if (request.type !== "draft") return "";
    const json = JSON.stringify(request);
    if (json.length > MAX_BYTES) return "too_large";
    // A UTF-16 code unit contributes at most three UTF-8 bytes.
    if (json.length * 3 <= MAX_BYTES) return "";
    return new TextEncoder().encode(json).length > MAX_BYTES ? "too_large" : "";
  }

  function validate(request) {
    return validateFields(request) || validateFrame(request);
  }

  // Keep the surrounding prose editable. Bare URLs leave trailing autolink
  // punctuation outside the protected span.
  const links = [
    /(?<image>!)?\[(?<label>(?:[^\[\]\n]|\[[^\[\]\n]*\])*)\](?:\((?<destination>(?:[^()\n]|\([^()\n]*\))*)\)|\[[^\[\]\n]*\])?/,
    /<(?<autolink>https?:\/\/[^\s<>]+)>/,
    /(?<bareUrl>https?\\?:\/\/[^\s<>'"`\])]*[^\s<>'"`\])?!.,:*_~])/
  ];
  const wholeLink = new RegExp("^(?:" + links.map(pattern => pattern.source).join("|") + ")$", "i");
  const markdownPatterns = [
    /^(?: {0,3}>[ \t]?)* {0,3}(?<backtickFence>`{3,})[^\n]*(?:\n|$)[\s\S]*?(?:^(?: {0,3}>[ \t]?)* {0,3}\k<backtickFence>`*[ \t]*(?=\n|$)|(?![\s\S]))/,
    /^(?: {0,3}>[ \t]?)* {0,3}(?<tildeFence>~{3,})[^\n]*(?:\n|$)[\s\S]*?(?:^(?: {0,3}>[ \t]?)* {0,3}\k<tildeFence>~*[ \t]*(?=\n|$)|(?![\s\S]))/,
    /^(?: {0,3}>[ \t]?)*(?: {4}|\t)[^\n]+/,
    /^ {0,3}\[[^\[\]\n]+\]:[^\n]+/,
    /(?<!`)(?<ticks>`+)(?!`)[\s\S]*?(?<!`)\k<ticks>(?!`)/,
    ...links,
    /［要確認[^］\n]*］/,
    /(?<![\w@])@[a-z\d-]+(?:\/[a-z\d-]+)?/
  ];
  const common = markdownPatterns.map(pattern => pattern.source).join("|");
  const localRefs = new RegExp(common + "|" + /(?<![\w#])#\d+\b/.source, "gim");
  const repositoryRefs = new RegExp(common + "|" + /(?<![\w#])(?:[\w.-]+\/[\w.-]+)?#\d+\b/.source, "gim");
  // Avoid retrying the owner/repo prefix at every dash in a long separator.
  const repositorySuffix = /\/[\w.-]+#\d/;

  function directUrl(match) {
    const { autolink, bareUrl } = match.groups;
    return autolink ?? bareUrl?.replace(/^(https?)\\:/i, "$1:");
  }

  function sameLinkDestination(original, proposal) {
    const url = directUrl(original);
    if (!url) return false;
    const { image, destination } = proposal.groups;
    const linkedUrl = image ? undefined : destination?.replace(/^<([^<>]+)>$/, "$1");
    return url === (directUrl(proposal) ?? linkedUrl);
  }

  function plainLinkLabel({ image, label, destination }) {
    return destination && !image && label.trim() && !/[\[\]［］`@#<>\\]|https?:\/\//i.test(label);
  }

  function restoreProtectedMarkdown(original, proposal, { translation = false } = {}) {
    const protectedMarkdown = repositorySuffix.test(original) || repositorySuffix.test(proposal) ? repositoryRefs : localRefs;
    // Compare plain strings first. Only parse the parts of links that changed.
    const sourceSpans = original.match(protectedMarkdown) || [];
    const proposedSpans = proposal.match(protectedMarkdown) || [];
    if (sourceSpans.length !== proposedSpans.length) return null;
    let restoreUrls = false;
    for (let i = 0; i < sourceSpans.length; i++) {
      if (sourceSpans[i] === proposedSpans[i]) continue;
      const previous = wholeLink.exec(sourceSpans[i]);
      const match = wholeLink.exec(proposedSpans[i]);
      if (!previous || !match) return null;
      if (translation && plainLinkLabel(previous.groups) && plainLinkLabel(match.groups) &&
          previous.groups.destination === match.groups.destination) {
        sourceSpans[i] = proposedSpans[i];
      } else if (sameLinkDestination(previous, match)) {
        restoreUrls = true;
      } else return null;
    }
    if (!restoreUrls) return proposal;
    let index = 0;
    const restored = proposal.replace(protectedMarkdown, () => sourceSpans[index++]);

    // Restoring a bare URL must not let adjacent prose become part of it.
    const spans = restored.match(protectedMarkdown) || [];
    return sourceSpans.length === spans.length && sourceSpans.every((span, index) => span === spans[index]) ? restored : null;
  }

  return Object.freeze({ HOST, CHANNEL, KEY, PERMISSION, NATIVE_ERRORS, PROVIDERS: Object.freeze(PROVIDERS), PROVIDER_NAMES, MODEL_KEYS,
    MAX_MODEL, MAX_BYTES, MAX_TEXT, MAX_TITLE, MAX_INSTRUCTIONS, MAX_COMMENTS, issuePath, issueCreationPath, text, validModel, validOutput,
    validateFields, validateFrame, validate, restoreProtectedMarkdown });
});
