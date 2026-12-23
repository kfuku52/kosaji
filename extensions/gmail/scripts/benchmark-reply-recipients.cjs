"use strict";
// Offline latency benchmark. Real subprocesses use fixed delays and synthetic mail.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { performance } = require("node:perf_hooks");

const root = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const api = require(path.join(root, "src/reply-draft/shared.js"));
const host = require(path.join(root, "prototype/ai-reply/native-host.cjs"));
const delays = { recipients: 700, body: 1300 };
const warmups = 2;
const trials = 7;

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-recipient-benchmark-"));
  const binary = path.join(directory, "fixture-cli");
  const plan = { recipients: [{ mode: "to", target: "田中" }], unresolved: false };
  const draft = { body: "火曜日で承知しました。", signature: "青木" };
  fs.writeFileSync(binary, `#!${process.execPath}
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", text => prompt += text);
process.stdin.on("end", () => {
  const recipients = prompt.startsWith("Return ONLY JSON");
  if (recipients && prompt.includes("Email source records")) process.exit(1);
  const text = recipients ? ${JSON.stringify(JSON.stringify(plan))} : ${JSON.stringify(JSON.stringify(draft))};
  setTimeout(() => process.stdout.write(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } })),
    recipients ? ${delays.recipients} : ${delays.body});
});
`, { mode: 0o700 });
  try {
    const cases = [];
    for (const withRecipient of [false, true]) {
      const request = api.nativeRequest({
        version: 1, type: "draft", id: "fixture", provider: "codex", model: "",
        instructions: "簡潔に返信。署名は青木。",
        replyInstructions: withRecipient ? "田中さんを宛先に追加して。" : "火曜日で了承してください。",
        signaturePresent: false, signatureProtocol: 1, subject: "日程",
        messages: Array.from({ length: 30 }, () => ({ sender: "reader@example.test", body: "火曜日は空いていますか？".repeat(40) }))
      });
      const samples = [];
      for (let iteration = 0; iteration < warmups + trials; iteration++) {
        const spans = [];
        const start = performance.now();
        const result = await host.runReply(request, { executables: { codex: binary } }, undefined, {
          spawn(command, args, options) {
            const childStart = performance.now();
            const name = withRecipient && spans.length === 0 ? "recipients" : "body";
            const span = { name, startMs: childStart - start };
            spans.push(span);
            const child = spawn(command, args, options);
            child.once("close", () => { span.durationMs = performance.now() - childStart; });
            return child;
          }
        });
        const elapsedMs = performance.now() - start;
        assert.equal(result.body, `${draft.body}\n\n${draft.signature}`);
        assert.deepEqual(result.recipientPlan, withRecipient ? plan : undefined);
        assert.equal(spans.length, withRecipient ? 2 : 1);
        if (iteration >= warmups) samples.push({ elapsedMs, spans });
      }
      samples.sort((a, b) => a.elapsedMs - b.elapsedMs);
      cases.push({ withRecipient, messages: request.messages.length, samples });
    }
    process.stdout.write(JSON.stringify({ node: process.version, platform: `${process.platform}-${process.arch}`, delays, warmups, trials, cases }, null, 2) + "\n");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
