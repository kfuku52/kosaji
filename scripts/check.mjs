import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const read = name => readFileSync(name, "utf8");
const json = name => JSON.parse(read(name));
const license = read("LICENSE");
assert.match(license, /MIT License/);

for (const [dir, title] of Object.entries({ gmail: "Mail", github: "Repo", calendar: "Calendar", docs: "Cite" })) {
  const base = "extensions/" + dir;
  if (!existsSync(".git") && !existsSync(base)) continue; // Single-product source archive
  const runtime = dir === "docs" ? join(base, "packages/extension") : base;
  const pkg = json(join(base, "package.json"));
  const lock = json(join(base, "package-lock.json"));
  const manifest = json(join(runtime, ["calendar", "docs"].includes(dir) ? "manifest.template.json" : "manifest.json"));
  assert.equal(pkg.name, "kosaji-" + title.toLowerCase());
  assert.equal(pkg.license, "MIT");
  assert.equal(read(join(base, "LICENSE")), license);
  assert.equal(pkg.version, manifest.version);
  assert.equal(pkg.version, lock.packages[""].version);
  assert.equal(pkg.name, lock.name);
  assert.equal(manifest.key, undefined);
  assert.equal(manifest.update_url, undefined);
  for (const locale of readdirSync(join(runtime, "_locales"))) {
    const messages = json(join(runtime, "_locales", locale, "messages.json"));
    assert.equal(messages.extension_name.message, "Kosaji " + title, dir + "/" + locale);
    for (const key of Object.keys(messages)) assert.doesNotMatch(key, /^(?:popup_)?support_(?:button|description|heading)$/);
  }
  for (const [size, path] of Object.entries(manifest.icons)) {
    const icon = readFileSync(join(runtime, path));
    assert.equal(icon.readUInt32BE(16), Number(size));
    assert.equal(icon.readUInt32BE(20), Number(size));
  }
}
// These copies must work in a standalone unpacked extension and native helper.
for (const path of ["src/storage-change-guard.js", "prototype/ai-reply/native/text-cli.cjs"]) {
  if (!existsSync("extensions/github") || !existsSync("extensions/gmail")) break;
  assert.equal(read("extensions/github/" + path), read("extensions/gmail/" + path), path);
}
console.log("Verified product names, metadata, licenses, runtime copies, localizations and icons.");
