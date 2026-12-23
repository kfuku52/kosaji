// Offline synthetic popup; compare serialized UI and formatter construction.
"use strict";
const print = value => process.stdout.write(String(value) + "\n");
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..'), baselineRef = process.argv[2] || 'HEAD';
const Settings = require('../src/settings.js');
const baseline = execFileSync('git', ['show', `${baselineRef}:./src/popup.js`], { cwd: root, encoding: 'utf8' });
const candidate = fs.readFileSync(path.join(root, 'src/popup.js'), 'utf8');
print(JSON.stringify({baselineRef,node:process.version,arch:process.arch,cpu:os.cpus()[0].model}));
let now = Date.parse('2026-10-23T01:00:00Z');
let locale = 'en-US';
let zone = 'Asia/Tokyo';
const clock = class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; }};
function harness(source) {
  const nodes = new Map();
  function element(tag='div') { return { tag, hidden:false, disabled:false, textContent:'', dataset:{}, children:[], addEventListener(){}, replaceChildren(){ this.children=[]; }, append(...children){ this.children.push(...children); } }; }
  let constructorCount=0;
  const state = { Date: clock, Intl: { DateTimeFormat: function(unused, options) { constructorCount++; return new Intl.DateTimeFormat(locale, {...options, timeZone:zone}); } }, setInterval:()=>1, clearInterval(){}, setTimeout:()=>1, clearTimeout(){}, KosajiCalendarSettings:Settings,
    document:{getElementById(id){if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);},createElement:element,querySelectorAll:()=>[]}, chrome:{runtime:{}} };
  vm.runInNewContext(source.replace('  load();', '  globalThis.renderForBench = render;'),state);
  return { render:state.renderForBench, count:()=>constructorCount, reset(){constructorCount=0}, snapshot:()=>JSON.stringify([...nodes]) };
}
function data(n) {
 const events=Array.from({length:n},(_,i)=>{const start=now+(i+1)*3600000; return {id:String(i),title:'Meeting '+i,start:new Date(start).toISOString(),end:new Date(start+1800000).toISOString(),startMs:start,meetingUrl:'https://zoom.us/j/123456789',provider:'zoom',flags:['overlap','tentative'],autoOpenEligible:true}});
 return {ok:true,connected:true,settings:Settings.DEFAULT_SETTINGS,paused:false,lastSyncAt:new Date(now-60000).toISOString(),deck:{events,eventCount:n,totalMinutes:n*30,freeBlocks:[],alerts:events,alertCount:n*2,nextEvent:events[0]}};
}
const b=harness(baseline), c=harness(candidate);
let cases=0;
for(const l of ['en-US','ja-JP']) for(const z of ['Asia/Tokyo','America/New_York','Europe/Berlin']) for(const d of ['2026-10-23T01:00:00Z','2026-03-08T06:30:00Z','2026-11-01T05:30:00Z','2026-10-23T23:50:00Z','2026-10-24T00:10:00Z']) for(const n of [0,1,6]) {
 locale=l;zone=z;now=Date.parse(d);const value=data(n);b.render(value);c.render(value);assert.equal(c.snapshot(),b.snapshot());cases++;
}
print(JSON.stringify({equivalentCases:cases,includes:'locale/timezone changes between renders; DST spring/fall; local day changes; empty/1/6 events + 2 alerts each'}));
locale='ja-JP';zone='Asia/Tokyo';now=Date.parse('2026-10-23T01:00:00Z');
function sample(h,value,iters){ const cpuStart=process.cpuUsage(), start=performance.now();for(let i=0;i<iters;i++)h.render(value);const ms=(performance.now()-start)/iters, cpu=process.cpuUsage(cpuStart);h.lastCpuMs=(cpu.user+cpu.system)/1000/iters;return ms; }
function median(values){return [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]}
for(const n of [1,6]) {
 const value=data(n);
 b.reset();c.reset();b.render(value);c.render(value);const calls={baseline:b.count(),candidate:c.count()};
 sample(b,value,30);sample(c,value,30);
 const before=[],after=[],cpuBefore=[],cpuAfter=[];
 for (let repeat = 0; repeat < 9; repeat++) {
   for (const name of repeat % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
     const h = name === 'baseline' ? b : c;
     const wall = sample(h, value, 100);
     (name === 'baseline' ? before : after).push(wall);
     (name === 'baseline' ? cpuBefore : cpuAfter).push(h.lastCpuMs);
   }
 }
 const coldBefore = [], coldAfter = [], coldCpuBefore = [], coldCpuAfter = [];
 for (let repeat = 0; repeat < 21; repeat++) {
   for (const name of repeat % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
     const h = harness(name === 'baseline' ? baseline : candidate);
     const wall = sample(h, value, 1);
     (name === 'baseline' ? coldBefore : coldAfter).push(wall);
     (name === 'baseline' ? coldCpuBefore : coldCpuAfter).push(h.lastCpuMs);
   }
 }
 const result={events:n,alerts:n*2,constructorsPerRender:calls,updateCpuMs:{baseline:median(cpuBefore),candidate:median(cpuAfter)},firstRenderCpuMs:{baseline:median(coldCpuBefore),candidate:median(coldCpuAfter)},updateMs:{baseline:median(before),candidate:median(after),beforeRange:[Math.min(...before),Math.max(...before)],afterRange:[Math.min(...after),Math.max(...after)]},firstRenderMs:{baseline:median(coldBefore),candidate:median(coldAfter)}};
 result.updateReductionPct=100*(1-result.updateMs.candidate/result.updateMs.baseline);result.firstRenderReductionPct=100*(1-result.firstRenderMs.candidate/result.firstRenderMs.baseline);
 print(JSON.stringify(result));
}
