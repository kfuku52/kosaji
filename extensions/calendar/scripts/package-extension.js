#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const builtExtension = path.join(root, "dist", "extension");
const ignoredNames = new Set([".DS_Store"]);
const productionScope = "https://www.googleapis.com/auth/calendar.events.readonly";
const minimumZipEpochSeconds = 315532800;

function archiveName(version) {
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/u.test(String(version))) {
    throw new Error("Manifest version is not a valid Chrome extension version.");
  }
  return `kosaji-calendar-${version}.zip`;
}

function collectFiles(directory, relative = "") {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => (
    a.name.localeCompare(b.name)
  ))) {
    if (ignoredNames.has(entry.name)) {
      continue;
    }
    const nextRelative = path.join(relative, entry.name);
    const fullPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to package symbolic link: ${nextRelative}`);
    }
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath, nextRelative));
    } else if (entry.isFile()) {
      files.push(nextRelative);
    } else {
      throw new Error(`Refusing to package unsupported file: ${nextRelative}`);
    }
  }
  return files;
}

function assertProductionManifest(manifest) {
  const clientId = manifest
    && manifest.oauth2
    && typeof manifest.oauth2.client_id === "string"
    ? manifest.oauth2.client_id
    : "";
  const scopes = manifest && manifest.oauth2 && Array.isArray(manifest.oauth2.scopes)
    ? manifest.oauth2.scopes
    : [];
  if (!clientId || clientId.includes("development-only")) {
    throw new Error("Refusing to package a development OAuth client ID.");
  }
  if (typeof manifest.key !== "string" || !manifest.key) {
    throw new Error("Refusing to package without the stable extension public key.");
  }
  if (scopes.length !== 1 || scopes[0] !== productionScope) {
    throw new Error("Refusing to package an unexpected Google OAuth scope.");
  }
}

function assertArchiveAvailable(archive) {
  if (fs.existsSync(archive)) {
    throw new Error(
      `Release archive already exists: ${path.basename(archive)}. Bump the extension version instead of overwriting it.`
    );
  }
}

function releaseEpochSeconds(projectRoot = root, environment = process.env) {
  if (environment.SOURCE_DATE_EPOCH !== undefined) {
    const configured = Number(environment.SOURCE_DATE_EPOCH);
    if (!Number.isInteger(configured) || configured < minimumZipEpochSeconds) {
      throw new Error("SOURCE_DATE_EPOCH must be an integer at or after 1980-01-01.");
    }
    return configured;
  }
  const result = spawnSync("git", ["log", "-1", "--format=%ct"], {
    cwd: projectRoot,
    encoding: "utf8"
  });
  const committed = Number(String(result.stdout || "").trim());
  return result.status === 0
    && Number.isInteger(committed)
    && committed >= minimumZipEpochSeconds
    ? committed
    : minimumZipEpochSeconds;
}

function copyFilesToStaging(source, stagingRoot, files, epochSeconds) {
  const timestamp = new Date(epochSeconds * 1000);
  for (const relativePath of files) {
    const destination = path.join(stagingRoot, relativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(source, relativePath), destination);
    fs.utimesSync(destination, timestamp, timestamp);
  }
}

function createArchive(options = {}) {
  const source = options.source || builtExtension;
  const destinationRoot = options.destinationRoot || path.join(root, "dist");
  const manifestPath = path.join(source, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error("Build the extension before packaging.");
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assertProductionManifest(manifest);

  const archive = path.join(destinationRoot, archiveName(manifest.version));
  assertArchiveAvailable(archive);
  const files = collectFiles(source);
  const epochSeconds = options.epochSeconds === undefined
    ? releaseEpochSeconds(options.projectRoot || root, options.environment || process.env)
    : Number(options.epochSeconds);
  if (!Number.isInteger(epochSeconds) || epochSeconds < minimumZipEpochSeconds) {
    throw new Error("Package epoch must be an integer at or after 1980-01-01.");
  }
  const partialArchive = path.join(
    destinationRoot,
    `.${path.basename(archive, ".zip")}.partial-${process.pid}.zip`
  );
  fs.mkdirSync(destinationRoot, { recursive: true });
  const stagingRoot = fs.mkdtempSync(path.join(destinationRoot, ".kosaji-package-"));

  try {
    copyFilesToStaging(source, stagingRoot, files, epochSeconds);
    const result = spawnSync("zip", ["-X", "-q", partialArchive, ...files], {
      cwd: stagingRoot,
      encoding: "utf8",
      env: { ...process.env, TZ: "UTC" }
    });
    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      throw new Error(result.stderr.trim() || "zip failed without an error message.");
    }
    const verification = spawnSync("unzip", ["-tqq", partialArchive], {
      encoding: "utf8"
    });
    if (verification.error) {
      throw verification.error;
    }
    if (verification.status !== 0) {
      throw new Error(
        verification.stderr.trim() || "ZIP integrity verification failed."
      );
    }
    fs.renameSync(partialArchive, archive);
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    if (fs.existsSync(partialArchive)) {
      fs.rmSync(partialArchive, { force: true });
    }
  }

  return archive;
}

function main() {
  const archive = createArchive();
  process.stdout.write(`${path.relative(root, archive)}\n`);
}

if (require.main === module) {
  main();
}

module.exports = {
  archiveName,
  assertArchiveAvailable,
  assertProductionManifest,
  collectFiles,
  copyFilesToStaging,
  createArchive,
  releaseEpochSeconds
};
