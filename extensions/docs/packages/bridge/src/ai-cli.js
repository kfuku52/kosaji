// No shell or user-supplied executable, flags, environment or working directory.
// Each provider uses its existing login. Only the previewed prompt goes on stdin.
import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AI_RESULT_BYTES, aiClients } from "../../core/src/ai-review.js";
import { KosajiError, invariant } from "../../core/src/errors.js";

const commands = {
  codex: ["exec", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check", "--sandbox", "read-only",
    "--web-search", "disabled", "--no-read-memories", "--no-subagents", "--color", "never",
    ...["shell_tool", "apps", "plugins", "hooks", "computer_use", "browser_use", "view_image", "goals",
      "image_generation", "external_agent_memory_import"].flatMap(name => ["--disable", name]), "-"],
  claude: ["--print", "--output-format", "text", "--restricted", "--tools", "", "--strict-mcp-config",
    "--no-chrome", "--no-session-persistence", "--disable-slash-commands", "--permission-mode", "dontAsk"],
  // Limit the tool list to user interaction, then turn that tool off too.
  copilot: ["--silent", "--stream", "off", "--output-format", "text", "--no-color",
    "--disable-builtin-mcps", "--no-custom-instructions", "--no-auto-update", "--log-level", "none",
    "--available-tools=ask_user", "--no-ask-user", "--no-remote-export", "--no-bash-env"],
};

export function findCLI(client, home = homedir()) {
  invariant(aiClients.includes(client), "INVALID_AI_REQUEST", "Select a supported AI client.");
  const paths = [join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  if (client === "codex") paths.push("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS",
    "/Applications/Codex.app/Contents/Resources");
  for (const directory of paths) {
    const file = join(directory, client);
    try {
      const info = statSync(file);
      if (!info.isFile() || (info.mode & 0o002) || (info.uid !== 0 && info.uid !== process.getuid())) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch { /* Not installed here. */ }
  }
}

export async function runCLI(client, prompt, signal, { locate = findCLI, start = spawn } = {}) {
  const executable = locate(client);
  invariant(executable && aiClients.includes(client), "AI_CLI_MISSING", "Install the selected CLI or use MCP.");
  invariant(!signal.aborted, "CANCELLED", "The review was cancelled.");
  const cwd = mkdtempSync(join(tmpdir(), "kosaji-review-"));
  const failed = () => new KosajiError("AI_CLI_FAILED", "Check the selected CLI version, login and account access.");
  try {
    return await new Promise((resolve, reject) => {
      const env = {
        HOME: homedir(), TMPDIR: cwd, LANG: "en_US.UTF-8", NO_COLOR: "1",
        PATH: [dirname(process.execPath), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
      };
      const child = start(executable, commands[client], {
        cwd, env, shell: false, stdio: ["pipe", "pipe", "ignore"], signal, killSignal: "SIGKILL",
      });
      const chunks = [];
      let length = 0;
      child.once("error", () => reject(failed()));
      child.stdin.on("error", () => { child.kill("SIGKILL"); reject(failed()); });
      child.stdout.on("data", chunk => {
        length += chunk.length;
        if (length > AI_RESULT_BYTES) {
          child.kill("SIGKILL");
          reject(new KosajiError("AI_TOO_LARGE", "The AI response was too large."));
        } else chunks.push(chunk);
      });
      child.once("close", code => {
        if (code !== 0 || signal.aborted) return reject(failed());
        try { resolve(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
        catch { reject(failed()); }
      });
      child.stdin.end(prompt);
    });
  } catch (error) {
    if (error instanceof KosajiError) throw error;
    throw failed();
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}
