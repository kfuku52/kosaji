import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createReleaseChecksums, verifyReviewedArtifacts } from "../scripts/release-artifacts.js";

const version = "0.2.7";
const files = [
  "kosaji-cite-extension.zip",
  `kosaji-cite-companion-macos-arm64-${version}.zip`,
  `kosaji-cite-companion-macos-x64-${version}.zip`,
];

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "kosaji-release-review-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const name of files) writeFileSync(join(directory, name), `synthetic archive bytes: ${name}`);
  return directory;
}

test("the reviewed digest authorizes the exact complete archive set", async (t) => {
  const directory = fixture(t);
  const digest = await createReleaseChecksums(directory, version);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(await verifyReviewedArtifacts(directory, version, digest), digest);
  assert.equal(await createReleaseChecksums(directory, version), digest);
  const manifest = readFileSync(join(directory, "SHA256SUMS"), "utf8");
  assert.equal(manifest.trim().split("\n").length, 3);
  assert.doesNotMatch(manifest, /[\\/]/, "checksum records must use portable filenames only");
});

for (const file of files) {
  test(`publication rejects changed bytes in ${file}`, async (t) => {
    const directory = fixture(t);
    const digest = await createReleaseChecksums(directory, version);
    writeFileSync(join(directory, file), "different archive bytes after manual testing");
    await assert.rejects(verifyReviewedArtifacts(directory, version, digest), /differ from the manually reviewed checksums/);
  });
}

test("replacing the checksum manifest cannot reuse an earlier manual approval", async (t) => {
  const directory = fixture(t);
  const digest = await createReleaseChecksums(directory, version);
  writeFileSync(join(directory, files[0]), "rebuilt extension");
  await createReleaseChecksums(directory, version);
  await assert.rejects(verifyReviewedArtifacts(directory, version, digest), /differs from the manually reviewed artifact set/);
});

test("publication requires an explicit well-formed reviewed digest", async (t) => {
  const directory = fixture(t);
  await createReleaseChecksums(directory, version);
  for (const digest of [undefined, "", "approved", "x".repeat(64), "0".repeat(64)]) {
    await assert.rejects(verifyReviewedArtifacts(directory, version, digest));
  }
});

test("missing, unexpected, or stale architecture archives block publication", async (t) => {
  const directory = fixture(t);
  const digest = await createReleaseChecksums(directory, version);
  const current = join(directory, files[2]);
  const stale = join(directory, "kosaji-cite-companion-macos-x64-0.2.6.zip");
  renameSync(current, stale);
  await assert.rejects(verifyReviewedArtifacts(directory, version, digest), /unexpected files/);
  rmSync(stale);
  await assert.rejects(verifyReviewedArtifacts(directory, version, digest));
});

test("even a reviewed malformed manifest cannot add arbitrary checksum paths", async (t) => {
  const directory = fixture(t);
  const manifest = `${"0".repeat(64)}  ../unrelated-file\n`;
  writeFileSync(join(directory, "SHA256SUMS"), manifest);
  const digest = createHash("sha256").update(manifest).digest("hex");
  await assert.rejects(verifyReviewedArtifacts(directory, version, digest), /differ from the manually reviewed checksums/);
});

test("archive symlinks are rejected before checksum generation", async (t) => {
  const directory = fixture(t);
  rmSync(join(directory, files[0]));
  symlinkSync(files[1], join(directory, files[0]));
  await assert.rejects(createReleaseChecksums(directory, version), /regular files/);
});
