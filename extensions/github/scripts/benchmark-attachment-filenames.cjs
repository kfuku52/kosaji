'use strict';
const print = value => process.stdout.write(String(value) + '\n');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const root = path.resolve(__dirname, '..');
const baselineRef = process.argv[2] || 'HEAD';
const baselineSource = execFileSync('git', ['show', `${baselineRef}:./src/attachment-core.js`], { cwd: root, encoding: 'utf8' });
function load(name) {
  const source = name === 'baseline' ? baselineSource : fs.readFileSync(path.join(root, 'src/attachment-core.js'), 'utf8');
  return new Function('globalThis', source + '; return globalThis.KosajiGithubAttachments;')({});
}
const apis = { baseline: load('baseline'), candidate: load('candidate') };
const corpus = {
  ascii: ['report.txt', 'Release_notes-2026_10_23.md', 'a'.repeat(220) + '.txt'],
  japanese: ['2026技術研究会_要旨_report.docx', '2026_資料.txt', '分析_中文_한국어.txt', '資料'.repeat(25) + '_report-v2.pdf'],
  emoji: ['नमूना_😀.txt', 'Release_📊_2026_final.xlsx', '😀'.repeat(40) + '_2026.pdf'],
  truncation: ['2026_' + '資'.repeat(300) + '_report.docx', '資料_' + 'a'.repeat(260) + '.txt', '😀'.repeat(120) + '_report.pdf'],
  maxOriginal: ['a'.repeat(4088) + '日.txt', '日'.repeat(1364) + '.txt', '😀'.repeat(1023) + '.txt', '日'.repeat(1400) + '.txt'],
  invalid: ['', '..', '\u2060.txt', 'report\u200B.txt', 'report.exe', 'invoice.txt', 'report\u202E.txt', 'report\u200D.txt']
};
function urlName(name) { return name.replace(/[^a-z0-9_.-]/gi, ''); }
function link(name) { return { textContent: name, href: 'https://github.com/user-attachments/files/31362785/' + encodeURIComponent(urlName(name) || '.txt') }; }
function normalize(value) { return JSON.parse(JSON.stringify(value)); }
for (const group of Object.values(corpus)) for (const name of group) {
  for (const fn of ['asciiAlphanumericStem', 'sanitizeFilename', 'truncateFilename', 'utf8ByteLength']) assert.deepEqual(normalize(apis.baseline[fn](name)), normalize(apis.candidate[fn](name)));
  for (const fn of ['downloadRequestForLink', 'filenameSuggestionForLink']) {
    const b = apis.baseline[fn](link(name));
    const c = apis.candidate[fn](link(name));
    assert.deepEqual(normalize(b), normalize(c));
    const nf = fn === 'downloadRequestForLink' ? 'normalizeDownloadMessage' : 'normalizeSuggestionMessage';
    assert.deepEqual(normalize(apis.baseline[nf](b)), normalize(apis.candidate[nf](c)));
  }
}
function random(seed) { return () => ((seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 2 ** 32); }
for (const seed of [0x523cbda2, 0x193e4157]) {
  const rand = random(seed);
  const chars = ['a', 'Z', '0', '-', '_', '.', '日', '😀', 'é', 'ſ', 'K', '\u200B', '\u200D', '\u2060', '\ud800', '\udc00', '\0', '/', '\\', ' ', 'ع', 'ि', '्'];
  for (let sample=0; sample<5000; sample++) {
    let value = '';
    const length = sample % 125 === 0 ? 4100 : Math.floor(rand()*350);
    for(let n=0;n<length;n++) value += chars[Math.floor(rand()*chars.length)];
    for (const fn of ['asciiAlphanumericStem', 'sanitizeFilename', 'truncateFilename', 'utf8ByteLength']) assert.deepEqual(normalize(apis.baseline[fn](value)), normalize(apis.candidate[fn](value)));
    const url = value.replace(/[^a-z0-9_.-]/gi, '') || '.txt';
    assert.equal(apis.baseline.filenamesPlausiblyMatch(value,url), apis.candidate.filenamesPlausiblyMatch(value,url));
    const target = { textContent: value, href: 'https://github.com/user-attachments/files/1/' + encodeURIComponent(url) };
    assert.deepEqual(normalize(apis.baseline.downloadRequestForLink(target)), normalize(apis.candidate.downloadRequestForLink(target)));
  }
}
print(JSON.stringify({ baselineRef, cpu: os.cpus()[0].model, equivalence: true, randomSeeds: [0x523cbda2, 0x193e4157], randomCases: 10000, node:process.version, arch:process.arch }));
const records=[];
let sink=0;
for (const [group, names] of Object.entries(corpus)) {
  const inputs=names.map(link);
  const iterations=Number(process.env.BENCH_ITERATIONS || 600);
  function work(api) {
    for (let n=0;n<iterations;n++) for (const input of inputs) {
      const req=api.downloadRequestForLink(input);
      if(req) { sink += req.filename.length; const msg = api.normalizeDownloadMessage(req); sink += msg ? msg.filename.length : 0; }
    }
  }
  for(let n=0;n<3;n++) for(const api of Object.values(apis)) work(api);
  for(let repeat=0;repeat<5;repeat++) for(const version of repeat%2 ? ['candidate','baseline'] : ['baseline','candidate']) {
    const cpuStart=process.cpuUsage(); const start=performance.now(); work(apis[version]);
    const wall=performance.now()-start; const cpu=process.cpuUsage(cpuStart);
    records.push({group, version,repeat,iterations, wall, cpu:(cpu.user+cpu.system)/1000});
  }
}
function median(vals) { return vals.sort((a,b)=>a-b)[Math.floor(vals.length/2)]; }
const summary=Object.keys(corpus).map(group=> {
 const item = {group};
 for(const version of Object.keys(apis)) for(const metric of ['wall','cpu']) item[version+'_'+metric]=median(records.filter(x=>x.group===group&&x.version===version).map(x=>x[metric]));
 item.wallImprovementPercent=(1-item.candidate_wall/item.baseline_wall)*100;
 item.cpuImprovementPercent=(1-item.candidate_cpu/item.baseline_cpu)*100;
 return item;
});
print(JSON.stringify({summary, sink, records}));
