"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

const MAX_FRAME = 256 * 1024;
const CODEX_DISABLED_FEATURES = ["shell_tool", "shell_snapshot", "apps", "plugins", "remote_plugin", "hooks", "multi_agent", "memories", "goals", "view_image", "image_generation", "browser_use", "browser_use_external", "computer_use", "code_mode", "code_mode_host", "workspace_dependencies", "skill_search", "skill_mcp_dependency_install"];
function executable(provider, config = {}, environment = process.env) {
  const name = { codex: "codex", claude: "claude", copilot: "copilot", gws: "gws" }[provider];
  if (!name) return null;
  const override = config.executables?.[provider];
  const candidates = override ? [override] : [
    ...String(environment.PATH || "").split(path.delimiter).filter(Boolean).map(dir => path.join(dir, name)),
    path.join(os.homedir(), ".local/bin", name), path.join("/opt/homebrew/bin", name), path.join("/usr/local/bin", name),
    ...(provider === "codex" ? ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex", "/Applications/Codex.app/Contents/Resources/codex"] : [])
  ];
  return candidates.find(file => {
    if (!path.isAbsolute(file)) return false;
    try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
  }) || null;
}
function commandArguments(request) {
  const args = request.provider === "codex"
    ? ["exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--ignore-user-config", ...CODEX_DISABLED_FEATURES.flatMap(feature => ["--disable", feature]), "-c", 'web_search="disabled"', "--json"]
    : request.provider === "claude"
      ? ["-p", "--safe-mode", "--tools", "", "--disallowedTools", "mcp__*", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--no-session-persistence", "--no-chrome", "--permission-mode", "dontAsk", "--output-format", "json"]
      : ["-s", "--available-tools=ask_user", "--no-ask-user", "--disable-builtin-mcps", "--deny-tool=shell,write,read,url,memory", "--no-custom-instructions", "--no-auto-update", "--no-experimental", "--no-color", "--no-remote", "--no-remote-export"];
  if (request.model) args.push("--model", request.model);
  if (request.effort) {
    if (request.provider === "codex") args.push("-c", `model_reasoning_effort="${request.effort}"`);
    else args.push(request.provider === "claude" ? "--effort" : "--reasoning-effort", request.effort);
  }
  if (request.provider === "codex") args.push("-");
  return args;
}
function parseOutput(provider, output, structured = false) {
  let body, started = false;
  if (provider === "codex") {
    for (const line of output.split("\n").filter(line => line.trim())) {
      let event; try { event = JSON.parse(line); } catch { throw new Error("invalid_output"); }
      if (event.type === "turn.failed" || event.type === "error") throw new Error("cli_failed");
      // This CLI version labels its deliberately disabled executor as an error
      // before the turn starts, although text generation succeeds. Accept only
      // this exact fail-closed notice, never ignored settings or runtime errors.
      if (!started && event.type === "item.completed" && event.item?.type === "error" && event.item.message === "Code Mode is unavailable because code-mode host is disabled. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.") continue;
      if (event.type === "turn.started") started = true;
      if (event.type === "item.completed" && event.item?.type === "agent_message") body = event.item.text;
      if (event.item && !["agent_message", "reasoning"].includes(event.item.type)) throw new Error("cli_failed");
    }
  } else if (provider === "claude") {
    let result; try { result = JSON.parse(output); } catch { throw new Error("invalid_output"); }
    if (result.is_error || result.type !== "result" || result.subtype && result.subtype !== "success") throw new Error("cli_failed");
    if (structured && (!result.structured_output || typeof result.structured_output !== "object" || Array.isArray(result.structured_output))) throw new Error("invalid_output");
    body = structured ? JSON.stringify(result.structured_output) : result.result;
  } else body = output;
  if (typeof body !== "string" || !body.trim() || body.length > 40000 || /\x00|\x1b/.test(body)) throw new Error("invalid_output");
  return body.trim();
}
function cliExitError(request, output, diagnostics) {
  if (request.provider === "copilot" && request.model && diagnostics.split(/\r?\n/).includes(`Error: Model ${JSON.stringify(request.model)} from --model flag is not available.`)) return "model_unavailable";
  if (request.provider === "claude") {
    // Claude reports this authentication failure as a JSON result on stdout.
    // Match the error envelope and exact diagnostic, never text from a draft.
    try {
      const result = JSON.parse(output);
      if (result?.type === "result" && result.is_error === true && result.terminal_reason === "api_error" &&
          result.result === "Failed to authenticate: OAuth session expired and could not be refreshed") return "not_authenticated";
    } catch { /* An unrecognized diagnostic remains a generic failure. */ }
  }
  return "cli_failed";
}
function runText(request, prompt, config = {}, signal, dependencies = {}) {
  if (typeof prompt !== "string" || !prompt || Buffer.byteLength(prompt) > MAX_FRAME) return Promise.reject(new Error("too_large"));
  if (signal?.aborted) return Promise.reject(new Error("cancelled"));
  const binary = executable(request.provider, config);
  if (!binary) return Promise.reject(new Error("cli_missing"));
  const args = commandArguments(request);
  const structured = request.provider === "claude" && Boolean(dependencies.jsonSchema);
  if (structured) args.push("--json-schema", JSON.stringify(dependencies.jsonSchema));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-text-cli-"));
  if (request.provider === "copilot") {
    // Model tool restrictions do not disable user/plugin lifecycle hooks.
    // A per-directory override preserves the user's normal CLI configuration.
    try {
      const settingsDirectory = path.join(dir, ".github/copilot");
      fs.mkdirSync(settingsDirectory, { recursive: true });
      fs.writeFileSync(path.join(settingsDirectory, "settings.local.json"), JSON.stringify({ disableAllHooks: true }), { mode: 0o600 });
    } catch { fs.rmSync(dir, { recursive: true, force: true }); return Promise.reject(new Error("cli_failed")); }
  }
  return new Promise((resolve, reject) => {
    let child, timer, killTimer, output = "", diagnostics = "", size = 0, failure, finished = false;
    function signalGroup(signal) {
      if (child.pid) try { process.kill(-child.pid, signal); } catch { /* Process group already ended. */ }
    }
    function finish(code) {
      if (finished) return;
      finished = true;
      clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener("abort", cancel);
      if (failure) {
        signalGroup("SIGKILL");
        child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
        if (child.pid) child.unref();
      }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { failure ||= "cli_failed"; }
      if (failure || code !== 0) {
        reject(new Error(failure || cliExitError(request, output, diagnostics))); return;
      }
      try { resolve(parseOutput(request.provider, output, structured)); } catch (error) { reject(error); }
    }
    function stop(reason) {
      if (failure || finished) return;
      failure = reason;
      signalGroup("SIGTERM");
      // A descendant outside the process group can keep a pipe open after the
      // CLI exits. Release our pipes and settle even without a close event.
      killTimer = setTimeout(finish, 1000);
    }
    const cancel = () => stop("cancelled");
    try {
      child = (dependencies.spawn || spawn)(binary, args, {
        cwd: dir, shell: false, detached: true, stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, PATH: [path.dirname(process.execPath), path.dirname(binary), process.env.PATH].filter(Boolean).join(path.delimiter),
          NO_COLOR: "1", COPILOT_ALLOW_ALL: "false", GITHUB_COPILOT_PROMPT_MODE_REPO_HOOKS: "false", GITHUB_COPILOT_PROMPT_MODE_EXTENSIONS: "false", GITHUB_COPILOT_PROMPT_MODE_WORKSPACE_MCP: "false",
          ...(request.provider === "claude" && request.effort ? { CLAUDE_CODE_EFFORT_LEVEL: request.effort } : {}) }
      });
    } catch { fs.rmSync(dir, { recursive: true, force: true }); reject(new Error("cli_failed")); return; }
    timer = setTimeout(stop, dependencies.timeoutMs || 180000, "timeout");
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (failure) return;
      size += Buffer.byteLength(chunk);
      if (size > MAX_FRAME) stop("too_large"); else output += chunk;
    });
    // Keep only a bounded in-memory tail to recognize exact CLI errors. Never
    // log or return diagnostics: they may contain mail, credentials or paths.
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { diagnostics = (diagnostics + chunk).slice(-2048); });
    child.stdin.on("error", () => { /* The exit code reports a closed input pipe. */ });
    child.on("error", () => stop("cli_failed"));
    child.once("close", finish);
    child.stdin.end(signal?.aborted ? undefined : prompt);
  });
}

module.exports = { executable, commandArguments, parseOutput, runText };
