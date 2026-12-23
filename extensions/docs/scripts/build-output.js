import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");

export function assertSafeOutputDirectory(directory) {
  const existing = existsSync(directory);
  const target = existing ? realpathSync(directory) : directory;
  const depth = relative(parse(target).root, target).split(sep).filter(Boolean).length;
  if (depth < 3 || target === homedir() || target === root || root.startsWith(target + sep)
      || target === join(root, "dist") || target.split(sep).includes(".git")) {
    throw new Error("Build output directory is too broad.");
  }
  if (!existing) return;
  const directories = [target];
  while (directories.length) {
    const directory = directories.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === ".git") throw new Error("Build output contains a Git repository.");
      if (entry.isDirectory()) directories.push(join(directory, entry.name));
    }
  }
  // Custom output paths can point into this checkout or another repository.
  for (let parent = target; parent !== dirname(parent); parent = dirname(parent)) {
    if (!existsSync(join(parent, ".git"))) continue;
    const tracked = spawnSync("git", ["-C", target, "ls-files", "--", "."], { encoding: "utf8" });
    if (tracked.status !== 0) throw new Error("Could not verify the build output directory with Git.");
    if (tracked.stdout) throw new Error("Build output contains Git-tracked files.");
    break;
  }
}
