const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const { archiveName, collectReleaseFiles, packageExtension, RELEASE_ENTRIES } = require("../scripts/package-extension.js");

test("release collection rejects linked directories and files before following their targets", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-package-links-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-package-outside-"));
  try {
    for (const entry of RELEASE_ENTRIES) {
      fs.cpSync(path.join(root, entry), path.join(project, entry), { recursive: true });
    }
    fs.writeFileSync(path.join(outside, "internal.txt"), "unrelated internal notes");
    const link = path.join(project, "src", "linked");
    for (const target of [outside, path.join(outside, "internal.txt"), path.join(project, "src")]) {
      fs.symlinkSync(target, link);
      assert.throws(() => collectReleaseFiles(project), /symbolic links are not allowed/);
      fs.unlinkSync(link);
    }
    fs.rmSync(path.join(project, "assets"), { recursive: true });
    fs.mkdirSync(path.join(outside, "assets"));
    for (const entry of RELEASE_ENTRIES.filter((entry) => entry.startsWith("assets/"))) {
      fs.copyFileSync(path.join(root, entry), path.join(outside, entry));
    }
    fs.symlinkSync(path.join(outside, "assets"), path.join(project, "assets"));
    assert.throws(() => collectReleaseFiles(project), /symbolic links are not allowed/);
    fs.unlinkSync(path.join(project, "assets"));
    fs.cpSync(path.join(root, "assets"), path.join(project, "assets"), { recursive: true });
    fs.rmSync(path.join(project, "_locales"), { recursive: true });
    fs.symlinkSync(outside, path.join(project, "_locales"));
    assert.throws(() => collectReleaseFiles(project), /symbolic links are not allowed/);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("archive names follow the Kosaji Repo release convention", () => {
  assert.equal(archiveName("0.1.0"), "kosaji-repo-0.1.0.zip");
  assert.throws(() => archiveName("v0.1.0"), /valid Chrome extension version/);
});

test("release package contains runtime files and excludes development files", () => {
  const files = collectReleaseFiles(root);

  assert.equal(files.includes("manifest.json"), true);
  assert.equal(files.includes("src/content.js"), true);
  assert.equal(files.includes("src/quick-replies-core.js"), true);
  assert.equal(files.includes("src/quick-replies.js"), true);
  assert.equal(files.includes("_locales/en/messages.json"), true);
  assert.equal(files.includes("PRIVACY.md"), true);
  assert.equal(files.some((file) => file.startsWith("test/")), false);
  assert.equal(files.some((file) => file.startsWith("scripts/")), false);
  assert.equal(files.some((file) => file.startsWith(".git/")), false);
  assert.equal(files.some((file) => path.basename(file) === ".DS_Store"), false);
});

test("release package is byte-for-byte reproducible for the same commit", (t) => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-zip-"));
  t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
  const first = fs.readFileSync(packageExtension(dist));
  assert.deepEqual(fs.readFileSync(packageExtension(dist)), first);
});
