const print = value => process.stdout.write(String(value) + "\n");
// Offline, independently authored synthetic fixtures; no document or library access.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as candidate from '../packages/core/src/index.js';
// Baseline sources are read from Git into a disposable directory. No user data.
const root = resolve(import.meta.dirname, '..');
const baselineRef = process.argv[2] || 'HEAD';
const scratch = mkdtempSync(join(os.tmpdir(), 'kosaji-field-text-benchmark-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
const archive = execFileSync('git', ['archive', '--format=tar', baselineRef, 'packages/core/src'], { cwd: root });
writeFileSync(join(scratch, 'baseline.tar'), archive);
execFileSync('tar', ['-xf', join(scratch, 'baseline.tar'), '-C', scratch]);
writeFileSync(join(scratch, 'package.json'), JSON.stringify({ type: 'module' }));
const baseline = await import(pathToFileURL(join(scratch, 'packages/core/src/index.js')).href);
const times = (action, cycles) => { const cpuStart=process.cpuUsage(); const start=performance.now(); let value; for(let i=0;i<cycles;i++) value=action(); const ms=(performance.now()-start)/cycles, cpu=process.cpuUsage(cpuStart); return {ms,cpuMs:(cpu.user+cpu.system)/1000/cycles,value}; };
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
function fixture({tabCount=1, runCount=3000, fieldCount=73, tables=false}) {
 const tabs=[];
 for(let t=0;t<tabCount;t++) {
  const namedRanges={}; const paragraphs=[]; const textRuns=[]; let position=1;
  for(let r=0;r<runCount;r++) {
   const content=`run ${r} 🧪 α\n`;
   const run={startIndex:position,endIndex:position+content.length,textRun:{content}};
   textRuns.push(run); paragraphs.push({paragraph:{elements:[run]}}); position=run.endIndex;
  }
  for(let f=0;f<fieldCount;f++) {
   const r=Math.floor(f*runCount/fieldCount); const startIndex=textRuns[r].startIndex+1; const endIndex=textRuns[Math.min(r+1,runCount-1)].endIndex-1;
   const field=baseline.buildEmptyField(`T${t}${String(f).padStart(4,'0')}`);
   textRuns[r].textRun.textStyle = { link: { url: field.linkUrl }, bold: f % 2 === 0 };
   for(const [chunk,name] of field.fieldRangeNames.entries()) namedRanges[name]={namedRanges:[{name,namedRangeId:`${field.fieldId}-${chunk}`,ranges:[{startIndex,endIndex}]}]};
  }
  const content=tables?paragraphs.flatMap((p,i)=>i%40===0?[{table:{tableRows:[{tableCells:[{content:[p]}]}]}}]:i%41===0?[{tableOfContents:{content:[p]}}]:[p]):paragraphs;
  tabs.push({tabProperties:{tabId:`t.${t}`,index:t},documentTab:{namedRanges,body:{content},headers:{header:{content:[{paragraph:{elements:[{startIndex:1,endIndex:5,textRun:{content:'HEAD'}}]}}]}},footnotes:{note:{content:[{paragraph:{elements:[{startIndex:1,endIndex:5,textRun:{content:'NOTE'}}]}}]}}}});
 }
 // Put the last tab under the first tab to exercise nested topology.
 if(tabs.length>1) tabs[0].childTabs=[tabs.pop()];
 return {revisionId:'revision-0',tabs};
}
// Sample the beginning, middle and end of the document. A style lookup is
// part of an edit and runs against the current document, without a warm index.
function measureStyleLookups(document, fields, cycles) {
  const targets = [fields[0], fields[Math.floor(fields.length / 2)], fields.at(-1)];
  const read = api => targets.map(field => api.textStyleAt(document, field.range));
  const expected = read(baseline);
  assert.deepEqual(expected.map(style => style.link.url), targets.map(field => field.linkUrl));
  assert.deepEqual(read(candidate), expected);
  const variants = { baseline, candidate };
  const samples = { baseline: [], candidate: [] };
  const cpuSamples = { baseline: [], candidate: [] };
  for (let round = -2; round < 9; round++) {
    for (const name of round % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
      const result = times(() => read(variants[name]), cycles);
      if (round < 0) continue;
      samples[name].push(result.ms);
      cpuSamples[name].push(result.cpuMs);
    }
  }
  return {
    lookups: targets.length, cycles, samples, cpuSamples,
    medianMs: { baseline: median(samples.baseline), candidate: median(samples.candidate) },
    cpuMedianMs: { baseline: median(cpuSamples.baseline), candidate: median(cpuSamples.candidate) },
  };
}

const results=[];
for(const config of [{name:'realistic',runCount:3000,fieldCount:73,cycles:15},{name:'large',runCount:20000,fieldCount:1000,cycles:1},{name:'tabs_tables',tabCount:4,runCount:4000,fieldCount:200,tables:true,cycles:3}]) {
 const doc=fixture(config); const fields=baseline.listActiveFields(doc);
 assert.deepEqual(candidate.listActiveFields(doc),fields);
 const read=module=>fields.map(field=>module.fieldText(doc,field));
 assert.deepEqual(read(candidate),read(baseline));
 const samples={baseline:[],candidate:[]}, cpuSamples={baseline:[],candidate:[]};
 for(let warm=0;warm<2;warm++) {read(baseline);read(candidate);}
 for(let repeat=0;repeat<7;repeat++) for(const label of repeat%2?['candidate','baseline']:['baseline','candidate']) { const result=times(()=>read(label==='baseline'?baseline:candidate),config.cycles); samples[label].push(result.ms); cpuSamples[label].push(result.cpuMs); }
 const full={baseline:[],candidate:[]}, fullCpu={baseline:[],candidate:[]};
 for(let repeat=0;repeat<5;repeat++) for(const label of repeat%2?['candidate','baseline']:['baseline','candidate']) {
  const module=label==='baseline'?baseline:candidate; const fresh=structuredClone(doc);
  const result=times(()=>module.listActiveFields(fresh).map(field=>module.fieldText(fresh,field)),1); full[label].push(result.ms); fullCpu[label].push(result.cpuMs);
 }
 results.push({name:config.name,styleLookups:measureStyleLookups(doc,fields,config.cycles),fields:fields.length,runs:config.runCount*(config.tabCount??1),samples,cpuSamples,cpuMedianMs:{baseline:median(cpuSamples.baseline),candidate:median(cpuSamples.candidate)},coldCpuMedianMs:{baseline:median(fullCpu.baseline),candidate:median(fullCpu.candidate)},medianMs:{baseline:median(samples.baseline),candidate:median(samples.candidate)},fullReadColdMedianMs:{baseline:median(full.baseline),candidate:median(full.candidate)},outputDigest:createHash('sha256').update(JSON.stringify(read(baseline))).digest('hex')});
}
// Differential coverage: clipping, gaps, equal boundaries, overlap, out-of-order,
// body/header/footnote isolation, malformed query geometry, UTF-16 split points.
let comparisons=0; let seed=42; const random=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
for(let pass=0;pass<150;pass++) {
 const elements=[];
 for(let i=0;i<25;i++) {const start=pass%3===0?random(100):i*8;const end=pass%7===0?random(100):start+random(12)+1; elements.push({startIndex:start,endIndex:end,textRun:{content:'α🧪abc\n'}});}
 const document={body:{content:[{paragraph:{elements}}]}};
 for(let q=0;q<80;q++) {const range={startIndex:random(230)-10,endIndex:random(230)-10};assert.equal(candidate.fieldText(document,{range}),baseline.fieldText(document,{range}));comparisons++;}
 for(const range of [{},{startIndex:undefined,endIndex:40},{startIndex:40},{startIndex:NaN,endIndex:Infinity},{startIndex:0.5,endIndex:10.5}]) {assert.equal(candidate.fieldText(document,{range}),baseline.fieldText(document,{range}));comparisons++;}
}
const segmentDoc=fixture({tabCount:4,runCount:15,fieldCount:5,tables:true});
for(const tabId of [undefined,'t.0','t.1','t.2','t.3','missing']) for(const segmentId of [undefined,'header','note','missing']) for(const range of [{startIndex:1,endIndex:200},{startIndex:2,endIndex:4}]) {assert.equal(candidate.fieldText(segmentDoc,{range:{tabId,segmentId,...range}}),baseline.fieldText(segmentDoc,{range:{tabId,segmentId,...range}}));comparisons++;}
// Cached source objects are snapshots: both versions retain their first copied
// text after an in-place source edit. Fresh snapshot objects expose new text.
for(const module of [baseline,candidate]) {const document={revisionId:'a',body:{content:[{paragraph:{elements:[{startIndex:1,endIndex:4,textRun:{content:'old'}}]}}]}};const field={range:{startIndex:1,endIndex:4}};assert.equal(module.fieldText(document,field),'old');document.body.content[0].paragraph.elements[0].textRun.content='new';document.revisionId='b';assert.equal(module.fieldText(document,field),'old');assert.equal(module.fieldText(structuredClone(document),field),'new');}
print(JSON.stringify({baselineRef,node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0].model,results,differentialComparisons:comparisons,cacheSemantics:'Existing object-identity snapshot cache unchanged; in-place mutation remains stale in both versions.'},null,2));
