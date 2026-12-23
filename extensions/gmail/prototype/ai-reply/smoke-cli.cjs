"use strict";
const { runDraft } = require("./native-host.cjs");
const api = require("./extension/shared.js");
const assert = require("node:assert/strict");
const provider = process.argv[2] || "codex";
const quoted = process.argv[5] === "quoted", exchange = quoted || process.argv[5] === "exchange";
const messages = quoted ? [{ sender: "sender@example.test", fromUser: false, body: "Thanks, Tuesday at 14:00 is confirmed. Please tell me the location.\nRegards,\nMorgan\n\nOn Friday, owner@example.test wrote:\nTuesday at 14:00 is confirmed.\nRegards,\nRobin" }] : exchange ? [
  { sender: "sender@example.test", fromUser: false, body: "打ち合わせは月曜日の10時でいかがでしょうか。" },
  { sender: "owner@example.test", fromUser: true, body: "月曜日は難しいため、火曜日14時を希望します。\n青木", signatureClosing: "月曜日は難しいため、火曜日14時を希望します。\n青木" },
  { sender: "sender@example.test", fromUser: false, body: "では火曜日14時でお願いします。\n山田" },
  { sender: "owner@example.test", fromUser: true, body: "火曜日14時で確定とします。資料は金曜日に送りました。\n青木", signatureClosing: "火曜日14時で確定とします。資料は金曜日に送りました。\n青木" },
  { sender: "sender@example.test", fromUser: false, body: "資料を受け取りました。" },
  { sender: "sender@example.test", fromUser: false, body: "資料の図は印刷して持参します。" },
  { sender: "owner@example.test", fromUser: true, body: "ありがとうございます。\n青木", signatureClosing: "ありがとうございます。\n青木" },
  { sender: "sender@example.test", fromUser: false, body: "火曜日14時の打ち合わせ会場を教えてください。\n山田" }
] : [{ sender: "fixture@example.test", body: "来週火曜日の14時に打ち合わせは可能でしょうか。" }];
if (!Object.hasOwn(api.PROVIDERS, provider)) { process.stderr.write("Choose codex, claude or copilot.\n"); process.exitCode = 1; }
else runDraft({ version: 1, type: "draft", id: "synthetic-smoke", provider, model: process.argv[3] || "", effort: process.argv[4] || "", signaturePresent: false,
  ...(quoted ? { userEmail: "owner@example.test" } : {}), instructions: quoted ? "Reply briefly in English. The location is unknown and I must fill it in. Use the established details and my signature from the exchange." : exchange ? "日本語で簡潔に返信。履歴の確定事項を踏まえ、会場は私が記入するため確認箇所を残してください。" : "日本語で簡潔に返信。参加可否は不明なので、予定を確認して返答すると伝えてください。", subject: "日程のご相談", messages }).then(
  body => {
    if (exchange) {
      assert.match(body, /［要確認[^］]*］/); assert.match(body, quoted ? /Robin\s*$/ : /青木\s*$/);
      assert.doesNotMatch(body, /月曜|金曜日に.*(?:送り|送付)ます/);
    }
    process.stdout.write(`${api.PROVIDERS[provider]} synthetic ${exchange ? "exchange" : "reply"} (no Gmail access, no send):\n${body}\n`);
  },
  error => { process.stderr.write(`CLI smoke failed: ${error.message}. Verify installation and login in your terminal.\n`); process.exitCode = 1; }
).catch(error => { process.stderr.write(`Synthetic output check failed: ${error.message}\n`); process.exitCode = 1; });
