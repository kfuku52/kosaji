// Offline synthetic Zoom responses and in-memory storage; no account or network.
'use strict';
const print = value => process.stdout.write(String(value) + "\n");
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), { performance } = require('node:perf_hooks');
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const root = path.resolve(__dirname, '..');
const baselineRef = process.argv[2] || 'HEAD';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kosaji-zoom-plan-benchmark-'));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
const archive = execFileSync('git', ['archive', '--format=tar', baselineRef, 'src/reply-draft/shared.js', 'prototype/ai-reply'], { cwd: root });
fs.writeFileSync(path.join(scratch, 'baseline.tar'), archive);
execFileSync('tar', ['-xf', path.join(scratch, 'baseline.tar'), '-C', scratch]);
const api = require(path.join(root, 'src/reply-draft/shared.js'));
const modules = [{ name: 'baseline', zoom: require(path.join(scratch, 'prototype/ai-reply/zoom.cjs')) }, { name: 'candidate', zoom: require(path.join(root, 'prototype/ai-reply/zoom.cjs')) }];
const time = Date.parse('2030-10-18T03:00:00Z');
const plan = { topic: 'Fixture meeting', type: 2, start_time: '2030-10-23T15:00:00+09:00', duration: 30, timezone: 'Asia/Tokyo' };
const meeting = { ...api.zoomPlan(plan), id: '12345678901', join_url: 'https://example.zoom.us/j/12345678901?pwd=fixture' };
const request = messages => api.nativeRequest({ version: 1, type: 'draft', id: 'fixture', provider: 'copilot', model: '', effort: '', instructions: 'Create Zoom meeting and reply with link', zoomContext: 'a'.repeat(64), timezone: plan.timezone, userEmail: 'owner@example.test', subject: 'Fixture', messages: Array.from({ length: messages }, () => ({ sender: 'reader@example.test', body: 'Fixture source. '.repeat(messages === 100 ? 37 : 64) })) });
function fixture(records, current = meeting) {
  let data = { records: Object.fromEntries(Array.from({ length: records }, (_, i) => ['prior-' + i, { created: time, requests: ['old-' + i], plan: api.zoomPlan(plan), meeting }])), credentials: { accessToken: 'fixture', expires: time + 3600000, user: { id: 'fixture-host', email: 'host@example.test' } } };
  const calls = [], saves = [];
  return { calls, saves, store: { load: () => structuredClone(data), save: value => { data = structuredClone(value); saves.push(structuredClone(value)); }, locked: async action => action() }, now: () => time, fetch: async (url, args) => { const body = args.body && JSON.parse(args.body); if (body) { assert.match(body.password, /[A-Z]/); assert.match(body.password, /[a-z]/); assert.match(body.password, /[0-9]/); assert.match(body.password, /[!@#]/); body.password = 'randomized'; } calls.push({ url, method: args.method, body }); return Response.json(url.endsWith('/users/me') ? data.credentials.user : current); } };
}
async function batch(mod, input, records, count) {
  for (let i = 0; i < count; i++) {
    const dep = fixture(records);
    for (let j = 0; j < 4; j++) assert.deepEqual(await mod.zoom.prepare(input, async () => JSON.stringify({ requested: true, meeting: plan }), null, dep), { meeting });
    assert.equal(dep.calls.filter(x => x.method === 'POST').length, 1);
    assert.equal(dep.calls.length, 8); // fresh profile+meeting checks on all 3 retries
  }
}
function median(values) { return [...values].sort((a,b) => a-b)[Math.floor(values.length/2)]; }
async function main() {
  const results = [];
  for (const [messages, records, count] of [[1, 0, 30], [30, 20, 20], [100, 499, 3]]) {
    const input = request(messages), samples = { baseline: [], candidate: [] }, cpuSamples = { baseline: [], candidate: [] };
    for (let trial = 0; trial < 9; trial++) {
      for (const mod of trial % 2 ? [...modules].reverse() : modules) {
        const cpuStart = process.cpuUsage(), start = performance.now(); await batch(mod, input, records, count); const ms = performance.now() - start, cpu = process.cpuUsage(cpuStart);
        if (trial >= 2) { samples[mod.name].push(ms); cpuSamples[mod.name].push((cpu.user + cpu.system) / 1000); }
      }
    }
    const before = median(samples.baseline), after = median(samples.candidate);
    results.push({ messages, records, count, operations: count * 4, baselineMs: +before.toFixed(2), candidateMs: +after.toFixed(2), improvementPct: +((1 - after / before) * 100).toFixed(1), baselineCpuMs: median(cpuSamples.baseline), candidateCpuMs: median(cpuSamples.candidate), samples, cpuSamples });
    // Cross-implementation output, save-state, API-order, POST shape equivalence.
    const dependencies = [];
    for (const mod of modules) { const dep = fixture(records); for (let i = 0; i < 4; i++) await mod.zoom.prepare(input, async () => JSON.stringify({ requested: true, meeting: plan }), null, dep); dependencies.push(dep); }
    assert.deepEqual(dependencies[1].calls, dependencies[0].calls); assert.deepEqual(dependencies[1].saves, dependencies[0].saves);
  }
  // Every normalized meeting field continues to reject server-side changes.
  for (const changed of [{ topic: 'changed' }, { type: 3 }, { start_time: '2030-10-24T15:00:00+09:00' }, { duration: 45 }, { timezone: 'UTC' }]) {
    for (const mod of modules) {
      const dep = fixture(0, { ...meeting, ...changed });
      await assert.rejects(mod.zoom.prepare(request(1), async () => JSON.stringify({ requested: true, meeting: plan }), null, dep), /zoom_creation_uncertain/);
      const retries = fixture(0); await mod.zoom.prepare(request(1), async () => JSON.stringify({ requested: true, meeting: plan }), null, retries);
      retries.fetch = async url => Response.json(url.endsWith('/users/me') ? { id: 'fixture-host', email: 'host@example.test' } : { ...meeting, ...changed });
      await assert.rejects(mod.zoom.prepare(request(1), async () => assert.fail('retry cannot plan'), null, retries), /zoom_meeting_changed/);
    }
  }
  const intlCounts = {};
  const DateTimeFormat = Intl.DateTimeFormat; let intlCalls = 0;
  try {
    Intl.DateTimeFormat = function (...args) { intlCalls++; return new DateTimeFormat(...args); };
    for (const mod of modules) { intlCalls = 0; await batch(mod, request(1), 0, 1); intlCounts[mod.name] = intlCalls; }
  } finally { Intl.DateTimeFormat = DateTimeFormat; }
  print(JSON.stringify({ baselineRef, intlCounts, node: process.version, platform: process.platform + '-' + process.arch, warmups: 2, trials: 7, results, equivalentOutputsAndApiCalls: true, changedPlanRejections: true }, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
