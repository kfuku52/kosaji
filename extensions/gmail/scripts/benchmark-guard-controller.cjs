// Synthetic Inbox Guard event workloads; no mailbox/profile/settings access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const baselineRef = process.argv[2] || 'HEAD';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kosaji-guard-controller-benchmark-'));
process.on('exit', () => fs.rmSync(scratch, {recursive:true,force:true}));
const archive = execFileSync('git', ['archive','--format=tar',baselineRef,'src/guard-core.js','src/guard-defaults.js'], {cwd:root});
fs.writeFileSync(path.join(scratch,'baseline.tar'), archive);
execFileSync('tar', ['-xf',path.join(scratch,'baseline.tar'),'-C',scratch]);
const apis=[require(path.join(scratch,'src/guard-core.js')),require(path.join(root,'src/guard-core.js'))];
const fixture=fs.readFileSync(path.join(root,'test/guard-core.test.js'),'utf8');
const fixtureSource=fixture.slice(fixture.indexOf('class FakeElement'),fixture.indexOf('test("recognizes'));
const makeFixture=new Function('guard',fixtureSource+'\nreturn {makeRow,makeTextOnlyRow,makeEvent,addArchiveControl};');
const helpers=apis.map(api=>makeFixture(api));
let sink=0,checks=0;
function setup(index, options, sender, action='delete', capture=false) {
  const events=[];let clock=1000;
  const controller=apis[index].createGuardController({options,now:()=>clock,
   onAllowed:capture?d=>events.push({type:'allowed',...d}):undefined,
   onBlocked:capture?d=>events.push({type:'blocked',reason:d.reason,actionType:d.actionType,senderClass:d.senderClass,reasons:d.reasons}):undefined,
   confirmDelete:capture?d=>(events.push({type:'confirm',...d}),true):undefined});
  const h=helpers[index],{row,deleteButton}=h.makeRow('benchmark',{sender,unread:true,starred:true,attachment:true});
  const button=action==='delete'?deleteButton:h.addArchiveControl(row);
  return {controller,row,events, run(pointer=true){clock+=100; if(pointer)sink+=controller.handleEvent(h.makeEvent('pointerdown',button)).blocked;const result=controller.handleEvent(h.makeEvent('click',button,{detail:pointer?1:0}));sink+=result.blocked;return result;}};
}
const senders=['x@ǰa.com','x@sub.ǰa.com','person@example.com','Boss <Boss@Example.com>','E\u0301x@EXAMPLE.COM','éx@example.com','利用者@例え.テスト','Пользователь@пример.рф','person@sub.example.com','person@badexample.com','person@com','https://example.com/person@example.com','custom:person@example.com','Person <a@example.com> b@example.com','',null,undefined,42,{},'a'.repeat(128)+' <person@example.com>'];
const rules=['J\u030ca.com','@J\u030ca.com','*.J\u030ca.com','boss@example.com','example.com','*.example.com','@example.com','E\u0301x@example.com','éx@example.com','利用者@例え.テスト','Пользователь@пример.рф','invalid','@','http://example.com','Person <a@example.com> b@example.com',null,42,{},'a'.repeat(5000)];
for(const sender of senders)for(let i=0;i<rules.length;i++)for(const action of ['delete','archive']) {
 const options={senderRulesEnabled:true,protectedSenders:[rules[i]],trustedSenders:[rules[(i+1)%rules.length],'example.com'],confirmListDeletes:true,confirmUnreadDeletes:true,confirmStarredImportantDeletes:true,confirmAttachmentDeletes:true};
 const instances=apis.map((_,j)=>setup(j,options,sender,action,true));
 const result=instances.map(x=>[x.run(true),x.run(false),x.events]);
 assert.deepEqual(result[0],result[1]);checks++;
}
// Caller writes after creation/getOptions must not alter controller-owned rules. setOptions replaces them.
for(const index of [0,1]) {
 const input={senderRulesEnabled:true,protectedSenders:['Boss <BOSS@Example.com>'],trustedSenders:['example.com'],confirmListDeletes:true};
 const x=setup(index,input,'boss@example.com','delete',true);
 input.protectedSenders.length=0;input.trustedSenders[0]='elsewhere.example';
 const exposed=x.controller.getOptions();exposed.protectedSenders.length=0;exposed.trustedSenders[0]='elsewhere.example';
 x.run();assert.equal(x.events.find(e=>e.type==='confirm').senderClass.isProtected,true);
 assert.equal(x.controller.getOptions().recentInsertionBlockMs,600);
 assert.equal(x.controller.getOptions().recentRemovalBlockMs,0);
 x.events.length=0;x.controller.setOptions({senderRulesEnabled:true,trustedSenders:['example.com'],confirmListDeletes:true});x.run();assert.equal(x.events.some(e=>e.type==='confirm'),false);
 x.controller.setOptions({senderRulesEnabled:true,protectedSenders:['boss@example.com'],trustedSenders:['example.com'],confirmListDeletes:true});x.run();assert.equal(x.events.find(e=>e.type==='confirm').senderClass.isProtected,true);checks+=5;
}
const median=xs=>xs.toSorted((a,b)=>a-b)[Math.floor(xs.length/2)];
const rows=[];
for(const pointer of [true,false])for(const count of [0,1,20,1000])for(const hit of count===0?['disabled']:['none','trusted-last','protected-first']) {
 const rules=Array.from({length:count},(_,i)=>`n${i}@invalid.example`);
 const options={senderRulesEnabled:count>0,protectedSenders:rules,trustedSenders:rules.map(x=>x.replace('invalid','other'))};
 const sender=hit==='trusted-last'?`n${count-1}@other.example`:hit==='protected-first'?'n0@invalid.example':'Person <Person@Example.com>';
 const instances=apis.map((_,index)=>setup(index,options,sender));
 const iterations=count===1000&&hit!=='protected-first'?30:1000;
 for(let warmup=0;warmup<2;warmup++)for(const x of instances)for(let k=0;k<Math.max(5,iterations/5);k++)x.run(pointer);
 const wall=[[],[]],cpu=[[],[]];
 for(let sample=0;sample<7;sample++)for(const index of sample%2?[1,0]:[0,1]){
  const cpuStart=process.cpuUsage(),start=performance.now();
  for(let i=0;i<iterations;i++)instances[index].run(pointer);
  wall[index].push((performance.now()-start)*1000/iterations);const u=process.cpuUsage(cpuStart);cpu[index].push((u.user+u.system)/iterations);
 }
 const before=median(wall[0]),after=median(wall[1]),beforeCpu=median(cpu[0]),afterCpu=median(cpu[1]);
 rows.push({input:pointer?'pointerdown+click':'keyboard-click',count,hit,iterations,beforeUs:before,afterUs:after,deltaPct:(after/before-1)*100,beforeCpuUs:beforeCpu,afterCpuUs:afterCpu,cpuDeltaPct:(afterCpu/beforeCpu-1)*100,beforeRange:[Math.min(...wall[0]),Math.max(...wall[0])],afterRange:[Math.min(...wall[1]),Math.max(...wall[1])]});
}
// Include the setup cost that moves work out of the event path.
const setupRows=[];
for(const count of [0,1,20,1000])for(const operation of ['create','setOptions']) {
 const options={senderRulesEnabled:count>0,protectedSenders:Array.from({length:count},(_,i)=>`n${i}@invalid.example`),trustedSenders:Array.from({length:count},(_,i)=>`n${i}@other.example`)};
 const controllers=apis.map(api=>api.createGuardController({options}));
 const iterations=count===1000?30:1000;
 const work=index=>{for(let i=0;i<iterations;i++){if(operation==='create')sink+=Boolean(apis[index].createGuardController({options}));else controllers[index].setOptions(options);}};
 const wall=[[],[]],cpu=[[],[]];
 for(let sample=-2;sample<7;sample++)for(const index of sample%2?[1,0]:[0,1]) {
  const startCpu=process.cpuUsage(),start=performance.now();work(index);const elapsed=(performance.now()-start)*1000/iterations,u=process.cpuUsage(startCpu);
  if(sample>=0){wall[index].push(elapsed);cpu[index].push((u.user+u.system)/iterations);}
 }
 setupRows.push({count,operation,iterations,beforeUs:median(wall[0]),afterUs:median(wall[1]),beforeCpuUs:median(cpu[0]),afterCpuUs:median(cpu[1]),wall,cpu});
}
process.stdout.write(JSON.stringify({baselineRef,environment:{node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0].model},warmupRounds:2,measurementRounds:7,checks,rows,setupRows,sink},null,2)+'\n');
