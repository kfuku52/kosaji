"use strict";
const path = require("node:path"), { execFile } = require("node:child_process"), { hash } = require("./store.cjs"), p = require("./plan.cjs");
// The owning Python gateway validates the source. Shared locks observe, but
// never claim, expire, abort, rewrite or normalize another task's durable state.
const SNAPSHOT = `import sys,json,runpy,fcntl,os
from pathlib import Path
repo=Path(sys.argv[1]); source=Path(sys.argv[2])
gateway=repo/'.codex/skills/gmail-inbox-assistant/scripts/assistant_state.py'
sys.path.insert(0,str(gateway.parent))
namespace=runpy.run_path(str(gateway))
source=namespace['resolve_legacy_alias'](source)
receipt=source.parent.parent/'.migrations/gmail-inbox-assistant.json'
migration=json.loads(receipt.read_text())
if migration.get('phase')!='complete': raise ValueError('legacy_busy')
old=json.loads((repo/'scheduled-tasks/gmail-inbox-assistant/automations.json').read_text())
if old.get('task',{}).get('status')!='PAUSED': raise ValueError('legacy_busy')
schedule=runpy.run_path(str(repo/'kfauto/maintenance_schedule.py'))
if 'gmail-inbox-assistant' in schedule['FEATURES']: raise ValueError('legacy_busy')
handles=[]
try:
 for file in [receipt.with_suffix('.lock'),source.with_name(source.name+'.lock')]:
  fd=os.open(file,os.O_RDONLY|os.O_NOFOLLOW); handles.append(fd)
  fcntl.flock(fd,fcntl.LOCK_SH|fcntl.LOCK_NB)
 state=namespace['load_state'](source)
 if state['active_run'] is not None: raise ValueError('legacy_busy')
 records=state['calendar_suggestions']
 if any(r.get('registration_prepared_at') and r['status']=='pending' or r['status']=='registered' and r['gmail_label_status']=='pending' for r in records.values()): raise ValueError('legacy_busy')
 print(json.dumps({'schema':state['schema_version'],'records':{k:{f:r[f] for f in ['source_message_id','thread_id','kind','start','end','timezone','event_id','gmail_label_status']} for k,r in records.items() if r['status']=='registered'},'skipped':sum(r['status']!='registered' for r in records.values())}))
finally:
 for fd in reversed(handles): os.close(fd)
`;
function snapshot(repo, source, dependencies = {}) {
  return new Promise((resolve, reject) => {
    (dependencies.execFile || execFile)(dependencies.python || "/usr/bin/python3", ["-B", "-c", SNAPSHOT, repo, source], { cwd: path.dirname(repo), timeout: 30000, maxBuffer: 1024 * 1024, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } }, (error, stdout, stderr) => {
      if (error) { reject(new Error(String(stderr).includes("legacy_busy") || /BlockingIOError/.test(String(stderr)) ? "legacy_busy" : "migration_unavailable")); return; }
      try { const data = JSON.parse(stdout); p.assert(data.schema === 3 && data.records && typeof data.skipped === "number"); resolve(data); } catch { reject(new Error("migration_unavailable")); }
    });
  });
}
function legacyMatches(event, receipt) {
  const normalized = { ...receipt, start: receipt.start.length === 10 ? receipt.start : p.instant(receipt.start), end: receipt.end.length === 10 ? receipt.end : p.instant(receipt.end) };
  if (p.sameRange(event, normalized)) return true;
  if (receipt.start.length !== 10 || !event.start?.dateTime || !event.end?.dateTime) return false;
  const local = value => new Intl.DateTimeFormat("sv-SE", { timeZone: receipt.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(value));
  return local(event.start.dateTime) === `${receipt.start} 00:00:00` && local(event.end.dateTime) === `${receipt.end} 00:00:00`;
}
async function migrate(store, google, repo, source, dependencies = {}) {
  const before = await snapshot(repo, source, dependencies), config = store.load().config;
  p.assert(config && !config.enabled, "disabled"); await google.identity();
  const root = `/calendar/v3/calendars/${encodeURIComponent(config.calendarId)}/events`, imported = {};
  for (const [id, item] of Object.entries(before.records)) {
    p.assert(p.IDS.test(id) && p.IDS.test(item.source_message_id) && p.IDS.test(item.thread_id) && p.IDS.test(item.event_id), "migration_unavailable");
    let event;
    try { event = await google.call("GET", `${root}/${encodeURIComponent(item.event_id)}`); }
    catch (error) { if (![404, 410].includes(error.httpStatus)) throw error; }
    const disposition = !event ? "missing" : event.status === "cancelled" ? "cancelled" : legacyMatches(event, item) ? "matched" : "changed";
    imported[id] = { sourceId: item.source_message_id, threadId: item.thread_id, kind: item.kind, start: item.start, end: item.end, timezone: item.timezone, eventId: item.event_id, payloadHash: disposition === "matched" ? p.payloadHash(event) : null, verified: disposition === "matched", disposition };
  }
  const after = await snapshot(repo, source, dependencies);
  p.assert(hash(before) === hash(after), "legacy_busy");
  const verified = Object.values(imported).filter(item => item.verified).length;
  const migration = { complete: true, account: config.account, calendarId: config.calendarId, sourceHash: hash(before), checkedAt: Date.now(), registered: Object.keys(imported).length, verified, held: Object.keys(imported).length - verified, skipped: before.skipped };
  store.update(state => { state.legacy = { ...state.legacy, ...imported }; state.migration = migration; }); return migration;
}
module.exports = { snapshot, legacyMatches, migrate };
