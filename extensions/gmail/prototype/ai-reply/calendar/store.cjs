"use strict";
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const hash = value => crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
function privateDirectory(directory) {
  if (!path.isAbsolute(directory) || path.normalize(directory) !== directory || directory === path.parse(directory).root) throw new Error("storage_failed");
  let current = path.parse(directory).root;
  for (const piece of directory.slice(current.length).split(path.sep)) {
    const parent = fs.statSync(current); current = path.join(current, piece);
    if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 });
    const entry = fs.lstatSync(current);
    if (entry.isSymbolicLink()) {
      if (entry.uid !== 0 || parent.uid !== 0 || parent.mode & 0o022) throw new Error("storage_failed");
      current = fs.realpathSync(current);
    } else if (!entry.isDirectory()) throw new Error("storage_failed");
  }
  const last = fs.lstatSync(directory);
  if (!last.isDirectory() || last.uid !== process.getuid() || (last.mode & 0o777) !== 0o700) throw new Error("storage_failed");
}
function privateFile(file, create = true) {
  if (!fs.existsSync(file) && create) { const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600); fs.closeSync(fd); }
  if (!fs.existsSync(file)) return;
  const s = fs.lstatSync(file);
  if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || (s.mode & 0o777) !== 0o600) throw new Error("storage_failed");
}
const initial = () => ({ schema: 1, revision: 0, config: null, ai: { provider: "codex", model: "", effort: "" }, requests: {}, legacy: {}, migration: null, status: { running: false, lastAttempt: null, lastSweepAttempt: null, lastSuccess: null, error: null } });
class Store {
  constructor(root = path.join(os.homedir(), "Library/Application Support/Kosaji/CalendarRegistration")) { this.root = root; }
  open() {
    try {
      privateDirectory(this.root);
      for (const name of ["singleton.db", "state.db"]) for (const suffix of ["", "-journal", "-wal", "-shm"]) privateFile(path.join(this.root, name + suffix), !suffix);
      this.lease = new DatabaseSync(path.join(this.root, "singleton.db"));
      try { this.lease.exec("BEGIN EXCLUSIVE"); } catch { throw new Error("busy"); }
      this.db = new DatabaseSync(path.join(this.root, "state.db"));
      this.db.exec("CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)");
      if (!this.db.prepare("SELECT value FROM state WHERE id=1").get()) this.save(initial());
      const value = this.load(); value.status.running = false; this.save(value);
      return this;
    } catch (error) { this.close(); throw new Error(error.message === "busy" ? "busy" : "storage_failed"); }
  }
  load() {
    try {
      const value = JSON.parse(this.db.prepare("SELECT value FROM state WHERE id=1").get().value);
      if (value.schema !== 1 || !value.requests || !value.legacy || !value.status) throw new Error();
      return value;
    } catch { throw new Error("storage_failed"); }
  }
  save(value) {
    if (!this.lease) throw new Error("storage_failed");
    // Only constructed, minimized records reach this gateway. No API responses,
    // extracted text, prompts, URLs or authentication material belong here.
    const text = JSON.stringify(value);
    if (text.length > 8 * 1024 * 1024 || /https?:\/\//i.test(text)) throw new Error("storage_failed");
    try { this.db.prepare("INSERT INTO state(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value").run(text); }
    catch { throw new Error("storage_failed"); }
  }
  update(action) { const data = this.load(); action(data); this.save(data); return data; }
  close() { this.db?.close(); this.db = null; this.lease?.close(); this.lease = null; }
}
module.exports = { Store, hash, initial, privateDirectory, privateFile };
