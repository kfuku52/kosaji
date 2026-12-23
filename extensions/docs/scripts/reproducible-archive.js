import { lstatSync, readdirSync, utimesSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";

const ZIP_MINIMUM_EPOCH = 315_532_800;

export function reproducibleTimestamp(repositoryRoot) {
  const configured = process.env.SOURCE_DATE_EPOCH;
  let epoch;
  if (configured !== undefined) {
    if (!/^\d+$/.test(configured)) {
      throw new Error("SOURCE_DATE_EPOCH must be a non-negative integer.");
    }
    epoch = Number(configured);
  } else {
    const git = spawnSync("/usr/bin/git", ["log", "-1", "--format=%ct"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    });
    epoch = git.status === 0 ? Number(git.stdout.trim()) : ZIP_MINIMUM_EPOCH;
  }
  if (!Number.isSafeInteger(epoch) || epoch < 0) {
    throw new Error("Could not determine a safe archive timestamp.");
  }
  return new Date(Math.max(ZIP_MINIMUM_EPOCH, Math.floor(epoch / 2) * 2) * 1000);
}

export function listArchiveFiles(root) {
  const absoluteRoot = resolve(root);
  const files = [];
  visit(absoluteRoot);
  return files.sort();

  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      const metadata = lstatSync(absolute);
      if (metadata.isSymbolicLink()) {
        throw new Error(`Archive inputs must not contain symbolic links: ${archivePath(absolute)}`);
      }
      if (metadata.isDirectory()) {
        visit(absolute);
      } else if (metadata.isFile()) {
        files.push(archivePath(absolute));
      } else {
        throw new Error(`Archive inputs must contain regular files only: ${archivePath(absolute)}`);
      }
    }
  }

  function archivePath(absolute) {
    return relative(absoluteRoot, absolute).split(sep).join("/");
  }
}

export function normalizeTreeTimestamps(root, timestamp) {
  const absoluteRoot = resolve(root);
  visit(absoluteRoot);

  function visit(absolute) {
    const metadata = lstatSync(absolute);
    if (metadata.isSymbolicLink()) {
      throw new Error(`Archive inputs must not contain symbolic links: ${absolute}`);
    }
    if (metadata.isDirectory()) {
      for (const entry of readdirSync(absolute)) visit(join(absolute, entry));
    } else if (!metadata.isFile()) {
      throw new Error(`Archive inputs must contain regular files only: ${absolute}`);
    }
    utimesSync(absolute, timestamp, timestamp);
  }
}
