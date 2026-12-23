// Offline timeline labels; compare the current checkout with a Git ref.
'use strict';
const print = value => process.stdout.write(String(value) + "\n");
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const baselineRef = process.argv[2] || 'HEAD';
const baselineSource = execFileSync('git', ['show', `${baselineRef}:./src/timeline-core.js`], { cwd: root, encoding: 'utf8' });
const names = ['baseline', 'candidate'];
const iterations = Number(process.env.ITERATIONS || 1000);
const repeats = Number(process.env.REPEATS || 5);
const groups = {
  ascii: ['44 remaining items', '1,234 hidden items', '9007199254740991 remaining items', 'Load more'],
  japanese: ['残り 80 件', '残り 1,234 件', '項目 900 件が非表示'],
  arabic: ['تبقى ٤٤ عنصرًا', 'تبقى ۱٬۲۳۴ عنصرًا', 'تبقى ٠ عناصر'],
  fullwidth: ['항목 ４４개 남음', '残り １，２３４ 件', '９\u202f０００ items'],
  supplementary: ['𐒡𐒢 remaining items', '𞥑𞥒𞥓 remaining items', '𝟏𝟐𝟑 remaining items'],
  mixed: ['１٬٢3 remaining items', '残り 𐒡٢３ 件', '44 éléments masqués'],
  invalid: ['Page ２ of ٣', 'Page 2 of 5', 'Ⅻ remaining items', '\ud800 remaining items', '9007199254740992 remaining items'],
  long_ascii: ['A'.repeat(512) + ' 1,234 remaining items', 'no count '.repeat(64)]
};
function load(name) {
  const filename = path.resolve(root, 'src/timeline-core.js');
  let source = name === 'baseline' ? baselineSource : fs.readFileSync(filename, 'utf8');
  source = source.replace('    parseRemainingItemCount,', '    normalizeDecimalDigits,\n    parseRemainingItemCount,');
  // Both variants run in the same JS realm, with separate extension globals.
  return new Function('globalThis', source + '; return globalThis.KosajiGithubTimeline;')({});
}
const apis = Object.fromEntries(names.map(n => [n, load(n)]));
const baseline = apis.baseline || load('baseline');
const zeros = baselineSource.match(/const decimalZeroCodePoints = \[([\s\S]*?)\];/)[1].match(/0x[0-9a-f]+/g).map(s => Number(s));
const equivalenceLabels = Object.values(groups).flat().concat(['', null, undefined, false, 0, 12, NaN, {}, -1, '\u0000 12\u007f', '44\u00a0items']);
const normalizationSamples = [];
for (const z of zeros) {
  for (let digit = 0; digit < 10; digit++) {
    const character = String.fromCodePoint(z + digit);
    normalizationSamples.push(character, `label ${character} 項目`, `${character}\u066c${character}`);
  }
  normalizationSamples.push(String.fromCodePoint(z - 1), String.fromCodePoint(z + 10));
}
let seed = 42;
function random(max) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; }
for (let i = 0; i < 2500; i++) {
  let label = '';
  for (let j = 0; j < 8; j++) label += String.fromCodePoint(random(0x110000));
  normalizationSamples.push(label, `${label}${String.fromCodePoint(zeros[random(zeros.length)] + random(10))}`);
}
for (const name of names) {
  const api = apis[name];
  for (const value of equivalenceLabels) assert.equal(api.parseRemainingItemCount(value), baseline.parseRemainingItemCount(value), `${name} parse ${String(value)}`);
  for (const label of normalizationSamples) {
    assert.equal(api.normalizeDecimalDigits(label), baseline.normalizeDecimalDigits(label), `${name} normalize ${JSON.stringify(label)}`);
    assert.equal(api.parseRemainingItemCount(label), baseline.parseRemainingItemCount(label), `${name} parse ${JSON.stringify(label)}`);
  }
}
if (process.argv.includes('--verify-only')) { print(JSON.stringify({ equivalent: { labels: equivalenceLabels.length + normalizationSamples.length, digitRanges: zeros.length }, variants: names })); process.exit(0); }
let sink = 0, lastCpuMs = 0;
function run(api, labels, count) {
  const cpuStart = process.cpuUsage();
  const start = performance.now();
  for (let i = 0; i < count; i++) for (const label of labels) sink += api.parseRemainingItemCount(label) || 0;
  const ms = performance.now() - start, cpu = process.cpuUsage(cpuStart);
  lastCpuMs = (cpu.user + cpu.system) / 1000;
  return ms;
}
for (const name of names) for (const labels of Object.values(groups)) run(apis[name], labels, 250);
const measurements = Object.fromEntries(Object.keys(groups).map(g => [g, Object.fromEntries(names.map(n => [n, []]))]));
const cpuMeasurements = Object.fromEntries(Object.keys(groups).map(g => [g, {baseline: [], candidate: []}]));
for (let r = 0; r < repeats; r++) {
  const ordered = r % 2 ? [...names].reverse() : names;
  for (const [group, labels] of Object.entries(groups)) for (const name of ordered) { measurements[group][name].push(run(apis[name], labels, iterations)); cpuMeasurements[group][name].push(lastCpuMs); }
}
function median(values) { const sorted = [...values].sort((a,b) => a-b); return sorted[Math.floor(sorted.length/2)]; }
const summary = Object.fromEntries(Object.entries(measurements).map(([g, variants]) => [g, Object.fromEntries(Object.entries(variants).map(([n, samples]) => [n, { medianMs: +median(samples).toFixed(3), minMs: +Math.min(...samples).toFixed(3), maxMs: +Math.max(...samples).toFixed(3), speedup: +(median(variants.baseline || measurements[g].baseline)/median(samples)).toFixed(2) }]))]));
print(JSON.stringify({ baselineRef, environment: { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0].model }, iterations, repeats, labels: groups, equivalent: { labels: equivalenceLabels.length + normalizationSamples.length, digitRanges: zeros.length }, measurements, cpuMeasurements, cpuMedianMs: Object.fromEntries(Object.entries(cpuMeasurements).map(([g,v]) => [g,{baseline:median(v.baseline),candidate:median(v.candidate)}])), summary, sink }, null, 2));
