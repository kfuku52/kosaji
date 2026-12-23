const print = value => process.stdout.write(String(value) + "\n");
// Synthetic sender rules only; no mailbox or stored settings access.
const assert=require('node:assert/strict');const {performance}=require('node:perf_hooks');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..'), baselineRef = process.argv[2] || 'HEAD';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kosaji-sender-rules-benchmark-'));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
const archive = execFileSync('git', ['archive', '--format=tar', baselineRef, 'src/guard-core.js', 'src/guard-defaults.js'], { cwd: root });
fs.writeFileSync(path.join(scratch, 'baseline.tar'), archive);
execFileSync('tar', ['-xf', path.join(scratch, 'baseline.tar'), '-C', scratch]);
const a = require(path.join(scratch, 'src/guard-core.js')), b = require('../src/guard-core.js');
let sink=0;const rows=[];
const median=xs=>xs.toSorted((a,b)=>a-b)[Math.floor(xs.length/2)];
for(const count of [1,20,1000]) for(const hit of ['none','trusted-last','protected-first']) {
 const rules=Array.from({length:count},(_,i)=>`n${i}@invalid.example`);
 const options=a.mergeOptions({senderRulesEnabled:true,protectedSenders:rules,trustedSenders:rules.map(x=>x.replace('invalid','other'))});
 const sender=hit==='none'?'Person <Person@Example.com>':hit==='trusted-last'?`n${count-1}@other.example`:'n0@invalid.example';
 assert.deepEqual(a.classifySender(sender,options),b.classifySender(sender,options));
 const iterations=hit==='protected-first'?10000:Math.max(20,Math.floor(6000/count));
 for(let k=0;k<2;k++)for(const api of [a,b])for(let i=0;i<iterations/5;i++)sink+=api.classifySender(sender,options).isTrusted;
 const times=[[],[]],cpuTimes=[[],[]];for(let sample=0;sample<7;sample++)for(const index of sample%2?[1,0]:[0,1]) {const startCpu=process.cpuUsage();const start=performance.now();for(let i=0;i<iterations;i++)sink+=[a,b][index].classifySender(sender,options).isProtected;times[index].push((performance.now()-start)*1000/iterations);const usage=process.cpuUsage(startCpu);cpuTimes[index].push((usage.user+usage.system)/iterations);}
 const before=median(times[0]),after=median(times[1]);rows.push({count,hit,iterations,beforeUs:before,afterUs:after,speedup:before/after,deltaPct:(after/before-1)*100,beforeCpuUs:median(cpuTimes[0]),afterCpuUs:median(cpuTimes[1]),cpuDeltaPct:(median(cpuTimes[1])/median(cpuTimes[0])-1)*100,beforeCpuRange:[Math.min(...cpuTimes[0]),Math.max(...cpuTimes[0])],afterCpuRange:[Math.min(...cpuTimes[1]),Math.max(...cpuTimes[1])],beforeRange:[Math.min(...times[0]),Math.max(...times[0])],afterRange:[Math.min(...times[1]),Math.max(...times[1])]});
}
const values=['person@example.com','Boss <Boss@Example.com>','E\u0301x@EXAMPLE.COM','éx@example.com','利用者@例え.テスト','Пользователь@пример.рф','example.com','*.example.com','@example.com','person@sub.example.com','person@badexample.com','person@com','https://example.com/person@example.com','custom:person@example.com','Person <a@example.com> b@example.com','',null,undefined,42,{}, {toString(){throw Error('unreadable')}},'a'.repeat(128)+' <person@example.com>'];
let equal=0;for(const sender of values) for(const rule of values){assert.equal(a.senderMatchesRule(sender,rule),b.senderMatchesRule(sender,rule));equal++;}
for(let i=0;i<values.length;i++)for(let j=0;j<values.length;j++)for(const normalized of [false,true]){const raw={senderRulesEnabled:true,protectedSenders:[values[j],values[(j+1)%values.length]],trustedSenders:[values[(j+2)%values.length],'example.com']};const options=normalized?a.mergeOptions(raw):raw;assert.deepEqual(a.classifySender(values[i],options),b.classifySender(values[i],options));equal++;}
for(const value of ['a'.repeat(4096)+' <person@example.com>',' '.repeat(5000)+'tail@example.com']){assert.equal(a.senderMatchesRule(value,'tail@example.com'),b.senderMatchesRule(value,'tail@example.com'));equal++;}
print(JSON.stringify({baselineRef,environment:{node:process.version,platform:process.platform,arch:process.arch},equalChecks:equal,rows,sink},null,2));
