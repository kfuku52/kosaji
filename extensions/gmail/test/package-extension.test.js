const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { archiveName, collectReleaseFiles, packageExtension } = require("../scripts/package-extension.js");

const root = path.resolve(__dirname, "..");

test("the extension uses MIT and prevents accidental npm publication", () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const license = fs.readFileSync(path.join(root, "LICENSE"), "utf8");

  assert.equal(packageJson.private, true);
  assert.equal(packageJson.license, "MIT");
  assert.match(license, /MIT License/);
  assert.match(license, /Permission is hereby granted/);
});

test("release package uses a versioned archive name", () => {
  assert.equal(archiveName("1.2.3"), "kosaji-mail-1.2.3.zip");
  assert.throws(() => archiveName("release-candidate"), /valid Chrome extension version/);
});

test("release package excludes macOS metadata and refuses linked asset directories", () => {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-gmail-package-"));

  try {
    for (const entry of [
      "LICENSE",
      "PRIVACY.md",
      "manifest.json",
      "assets/icon-16.png",
      "assets/icon-32.png",
      "assets/icon-48.png",
      "assets/icon-128.png"
    ]) {
      const fullPath = path.join(projectRoot, entry);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, "fixture");
    }

    for (const directory of ["_locales", "src"]) {
      const fullPath = path.join(projectRoot, directory);
      fs.mkdirSync(fullPath, { recursive: true });
      fs.writeFileSync(path.join(fullPath, "fixture.txt"), "fixture");
      fs.writeFileSync(path.join(fullPath, ".DS_Store"), "private metadata");
    }

    const files = collectReleaseFiles(projectRoot);
    assert.equal(files.some((file) => path.basename(file) === ".DS_Store"), false);
    assert.ok(files.includes("_locales/fixture.txt"));
    assert.ok(files.includes("src/fixture.txt"));
    fs.renameSync(path.join(projectRoot, "assets"), path.join(projectRoot, "original-assets"));
    fs.symlinkSync("original-assets", path.join(projectRoot, "assets"));
    assert.throws(() => collectReleaseFiles(projectRoot), /symbolic links/);
  } finally {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test("release allowlist includes runtime files and excludes development files", () => {
  const files = collectReleaseFiles(root);
  const locales = [
    "de",
    "en",
    "es",
    "fr",
    "it",
    "ja",
    "ko",
    "nl",
    "pt_BR",
    "ru",
    "zh_CN",
    "zh_TW"
  ];

  assert.ok(files.includes("manifest.json"));
  assert.ok(files.includes("LICENSE"));
  assert.ok(files.includes("PRIVACY.md"));
  for (const locale of locales) {
    assert.ok(files.includes(`_locales/${locale}/messages.json`));
  }
  assert.ok(files.includes("src/i18n.js"));
  assert.ok(files.includes("src/guard-core.js"));
  assert.ok(files.includes("src/guard-defaults.js"));
  assert.ok(files.includes("src/sender-rules-storage.js"));
  assert.ok(files.includes("src/notifications.css"));
  assert.ok(files.includes("assets/icon-128.png"));
  assert.equal(files.some((file) => file.startsWith("test/")), false);
  assert.equal(files.some((file) => file.startsWith("scripts/")), false);
  assert.equal(files.some((file) => file.startsWith("docs/")), false);
  assert.equal(files.includes("assets/kosaji-mark.svg"), false);
});

test("release package is byte-for-byte reproducible for the same source", (t) => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-zip-"));
  t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
  const first = fs.readFileSync(packageExtension(dist));
  assert.deepEqual(fs.readFileSync(packageExtension(dist)), first);
});

test("public Markdown does not disclose local machine paths", () => {
  const markdownFiles = [
    path.join(root, "README.md"),
    path.join(root, "PRIVACY.md"),
    ...fs.readdirSync(path.join(root, "docs"))
      .filter((entry) => entry.endsWith(".md"))
      .map((entry) => path.join(root, "docs", entry))
  ];

  for (const file of markdownFiles) {
    const content = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(content, /\/Users\/|\/home\/[^/\s]+|[A-Za-z]:\\Users\\/i, path.relative(root, file));
  }
});
