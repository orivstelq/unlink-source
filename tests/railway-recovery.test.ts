import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,rm,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {parseRecoveryPlan,preflightRecovery,recoveryCost,requireCloudAuthorization,verifyRecoveryPeer,target,type ProviderSnapshot} from '../scripts/railway-recovery-policy';
import {RecoveryJournal,MockRailwayRecovery,RailwayRecoveryController} from '../scripts/railway-recovery-controller';
const file='ops/railway-qualification/recovery.json';
const plan=async()=>parseRecoveryPlan(JSON.parse(await readFile(file,'utf8')));
async function fixture(){return {...await plan(),imageProvenanceApproved:true,workerImage:'ghcr.io/example/fixture@sha256:'+'1'.repeat(64),externalDestination:'https://backup.example.invalid',custodyApproval:'review-'+'1'.repeat(16)};}
const snapshot=():ProviderSnapshot=>({...target,plan:'trial',servicesAvailable:3,volumesAvailable:2,maxVolumeGb:.5,outboundHttps:true,periodSpentUsd:0,pendingUsd:0,subscriptionRemainingUsd:0,otherMonthlyCommitmentsUsd:0,spendingControlsVerified:true,individualMfaOperator:true,credentialsReady:true,emptyEnvironment:true,observedAtMs:Date.now()});
async function setup(){const p=await fixture(),j=await RecoveryJournal.create(p,'012345abcdef'),api=new MockRailwayRecovery(snapshot());return {p,j,api,c:new RailwayRecoveryController(p,j,api)};}
test('saved plan defaults NO_GO and cannot authorize live provider writes',async()=>{
 const p=await plan();assert.equal(preflightRecovery(p,snapshot()).status,'NO_GO');assert.throws(()=>requireCloudAuthorization(),/CLOUD_EXECUTION_DISABLED/);
 for(const mutation of [{projectId:'unknown'},{environmentId:'production'},{environmentName:'production'},{executionAuthorization:'approved'},{databaseImage:p.databaseImage.replace(/.$/,'0')},{durationHours:25},{unknown:true}])assert.throws(()=>parseRecoveryPlan({...p,...mutation}));
 const out=spawnSync(process.execPath,['--import','tsx','scripts/railway-recovery-runner.ts','execute'],{encoding:'utf8',env:{...process.env,RAILWAY_TOKEN:'synthetic-private-token',RAILWAY_RECOVERY_APPROVED:'true'}});assert.equal(out.status,1);assert.match(out.stderr,/DISABLED/);assert.ok(!out.stderr.includes('synthetic-private-token'));
});
test('actual provider capacity/billing unknowns cannot become a technical pass',async()=>{
 const p=await fixture();assert.equal(preflightRecovery(p,snapshot()).status,'TECHNICAL_PREFLIGHT_ONLY');
 for(const change of [{environmentName:'production'},{projectId:null},{environmentId:'other'},{plan:'free'},{plan:'unknown'},{plan:'invented'},{volumesAvailable:1},{servicesAvailable:2},{maxVolumeGb:.25},{servicesAvailable:Infinity},{servicesAvailable:NaN},{outboundHttps:null},{periodSpentUsd:null},{periodSpentUsd:30},{otherMonthlyCommitmentsUsd:49},{pendingUsd:-1},{spendingControlsVerified:false},{emptyEnvironment:false},{credentialsReady:false},{individualMfaOperator:false},{observedAtMs:0},{observedAtMs:Date.now()+60000}])assert.equal(preflightRecovery(p,{...snapshot(),...change} as ProviderSnapshot).status,'NO_GO',JSON.stringify(change));
 assert.ok(recoveryCost(p).meteredUsd<4);assert.equal(recoveryCost(p).invoiceGuarantee,false);
});
test('private peer policy rejects wrong CA, hostname, fingerprint, resumption and plaintext',()=>{
 const cert={fingerprint:'synthetic-leaf',issuer:'synthetic-ca',serial:'01',expires:'synthetic',san:'DNS:source.railway.internal'};
 const live={fingerprint:cert.fingerprint,encrypted:true,authorized:true,reused:false,hostname:'source.railway.internal',caFingerprint:'synthetic-ca'};
 verifyRecoveryPeer(cert,live,live.hostname,'synthetic-ca');
 for(const change of [{caFingerprint:'wrong-ca'},{hostname:'other.railway.internal'},{fingerprint:'other'},{authorized:false},{reused:true},{encrypted:false}])assert.throws(()=>verifyRecoveryPeer(cert,{...live,...change},live.hostname,'synthetic-ca'));
 assert.throws(()=>verifyRecoveryPeer(cert,live,'public.example','synthetic-ca'));
});
test('journaled successful MOCK run destroys backup worker before fresh restore worker; duplicate is inert',async()=>{
 const {p,j,api,c}=await setup();try{
  await c.run();assert.equal(j.state.phase,'complete');assert.equal(api.sourceUnavailable,true);assert.equal(j.state.artifacts.length,3);
  assert.ok(api.writes.includes('delete:mock-3'));assert.ok(api.writes.includes('create:create-restore-worker'));assert.ok(api.writes.indexOf('delete:mock-3')<api.writes.indexOf('create:create-restore-worker'));
  const writes=api.writes.length;await c.run();assert.equal(api.writes.length,writes);
  const reopened=await RecoveryJournal.open(j.directory,p);assert.equal(reopened.state.phase,'complete');
  assert.equal((await c.cleanup()).status,'PASS');assert.equal(api.resources.size,0);assert.equal(api.artifacts.size,0);
 }finally{await rm(j.directory,{recursive:true,force:true});}
});
for(const [stage,value]of [['startup','backup-and-upload'],['interrupted restore','retrieve-and-restore'],['validation','validate']] as const)test('MOCK '+stage+' failure is quarantined, stoppable and exclusively cleaned',async()=>{
 const {p,j,api,c}=await setup();try{api.failWorker=value;await assert.rejects(c.run(),/STOPPED/);assert.equal(j.state.phase,'stopped');assert.ok(j.state.owned.length>0);
 const again=new RailwayRecoveryController(p,await RecoveryJournal.open(j.directory,p),api);const writes=api.writes.length;await assert.rejects(again.run());assert.equal(api.writes.length,writes);assert.equal((await again.cleanup()).status,'PASS');assert.equal(api.resources.size,0);
 }finally{await rm(j.directory,{recursive:true,force:true});}
});
test('partial provisioning is cleaned but ambiguous create response is never blindly retried/adopted',async()=>{
 for(const lost of [false,true]){const {p,j,api,c}=await setup();try{
  if(lost)api.loseCreateResponse=true;else api.failCreateAt=2;
  await assert.rejects(c.run());const count=api.writes.length;const reopened=new RailwayRecoveryController(p,await RecoveryJournal.open(j.directory,p),api);await assert.rejects(reopened.run());assert.equal(api.writes.length,count);
  const cleanup=await reopened.cleanup();if(lost){assert.equal(cleanup.status,'BLOCKED');assert.equal(api.resources.size,1);}else{assert.equal(cleanup.status,'BLOCKED');assert.equal(api.resources.size,0);}
 }finally{await rm(j.directory,{recursive:true,force:true});}}
});
test('interrupted MOCK cleanup resumes only acknowledged IDs; never deletes injected unowned resources',async()=>{
 const {p,j,api,c}=await setup();try{await c.run();api.failDeleteOnce=true;assert.equal((await c.cleanup()).status,'BLOCKED');
 const again=new RailwayRecoveryController(p,await RecoveryJournal.open(j.directory,p),api);assert.equal((await again.cleanup()).status,'PASS');assert.equal(api.resources.size,0);
 const rogue={id:'mock-rogue',kind:'volume' as const,role:'preexisting',operation:'other-run:create',projectId:p.projectId,environmentId:p.environmentId,image:null};api.resources.set(rogue.id,rogue);assert.equal((await again.cleanup()).status,'BLOCKED');assert.ok(api.resources.has(rogue.id));assert.ok(!api.writes.includes('delete:mock-rogue'));
 }finally{await rm(j.directory,{recursive:true,force:true});}
});
test('preexisting resources, expired deadline and substituted image fail closed',async()=>{
 for(const mode of ['preexisting','expired','image'] as const){const {j,api,c}=await setup();try{
  if(mode==='preexisting')api.resources.set('existing',{id:'existing',kind:'volume',role:'old',operation:'none',projectId:c.plan.projectId,environmentId:c.plan.environmentId,image:null});
  if(mode==='expired')j.state.deadline=0;if(mode==='image')api.substituteImage=true;
  await assert.rejects(c.run());assert.ok(api.writes.length===(mode==='image'?1:0));
 }finally{await rm(j.directory,{recursive:true,force:true});}}
});
test('journal corruption is detected instead of silently restarting provisioning',async()=>{
 const {p,j}=await setup();try{j.state.phase='running';await j.save();const path=join(j.directory,'000001.json');const text=await readFile(path,'utf8');await writeFile(path,text.replace('new','stopped'));await assert.rejects(RecoveryJournal.open(j.directory,p));}finally{await rm(j.directory,{recursive:true,force:true});}
});
test('concurrent duplicate controller cannot replay an in-flight provisioning intent',async()=>{
 const {p,j,api,c}=await setup();let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>{entered=r;}),finish=new Promise<void>(r=>{release=r;});
 const original=api.create.bind(api);let first=true;api.create=async(...args)=>{if(first){first=false;entered();await finish;}return original(...args);};
 const running=c.run();
 try{await started;const second=new RailwayRecoveryController(p,await RecoveryJournal.open(j.directory,p),api);await assert.rejects(second.run(),/Ambiguous/);release();await running;assert.equal(api.writes.filter(s=>s==='create:source').length,1);assert.equal((await c.cleanup()).status,'PASS');}
 finally{release();await running.catch(()=>{});await rm(j.directory,{recursive:true,force:true});}
});
test('budget change during a run stops further mocked provisioning but permits owned cleanup',async()=>{
 const {j,api,c}=await setup();const original=api.create.bind(api);api.create=async(...args)=>{const r=await original(...args);api.snapshot.periodSpentUsd=35;return r;};
 try{await assert.rejects(c.run());assert.equal(api.writes.filter(s=>s.startsWith('create:')).length,1);await c.cleanup();assert.equal(api.resources.size,0);}finally{await rm(j.directory,{recursive:true,force:true});}
});
test('unacknowledged artifacts in the task prefix block cleanup without erasing unknown objects',async()=>{
 const {j,api,c}=await setup();try{await c.run();const unknown=j.state.run+'/unknown.enc';api.artifacts.add(unknown);assert.equal((await c.cleanup()).status,'BLOCKED');assert.ok(api.artifacts.has(unknown));}finally{await rm(j.directory,{recursive:true,force:true});}
});
test('plan mutation after controller construction cannot substitute an unreviewed image',async()=>{
 const {p,j,api,c}=await setup();try{p.databaseImage=p.databaseImage.replace(/.$/,'0');await assert.rejects(c.run());assert.equal(api.writes.length,0);}finally{await c.cleanup();await rm(j.directory,{recursive:true,force:true});}
});
test('failed service cleanup preserves every volume and recovery artifact until services are gone',async()=>{
 const {j,api,c}=await setup();try{await c.run();api.failDeleteOnce=true;
  assert.equal((await c.cleanup()).status,'BLOCKED');
  assert.equal(api.inventory().filter(r=>r.kind==='volume').length,2);
  assert.equal(api.artifacts.size,3);
  assert.equal((await c.cleanup()).status,'PASS');assert.equal(api.resources.size,0);
 }finally{await rm(j.directory,{recursive:true,force:true});}
});
test('source outage is journaled before the worker side effect starts',async()=>{
 const {p,j,api,c}=await setup();const original=api.worker.bind(api);let observed=false;
 api.worker=async stage=>{if(stage==='source-unavailable'){
  const disk=await RecoveryJournal.open(j.directory,p);
  assert.equal(disk.state.operations[j.state.run+':source-unavailable']?.status,'intent');observed=true;
 }return original(stage);};
 try{await c.run();assert.equal(observed,true);}finally{await c.cleanup();await rm(j.directory,{recursive:true,force:true});}
});
test('malformed final journal receipt cannot authorize cleanup writes',async()=>{
 const {p,j,api,c}=await setup();try{await c.run();
  // The last snapshot has no later hash to detect this semantic corruption.
  const {readdir}=await import('node:fs/promises');const last=(await readdir(j.directory)).filter(n=>/^\d{6}\.json$/.test(n)).sort().at(-1)!;
  const path=join(j.directory,last),entry=JSON.parse(await readFile(path,'utf8'));entry.state.operations={};await writeFile(path,JSON.stringify(entry));
  const writes=api.writes.length;
  await assert.rejects(async()=>{const reopened=await RecoveryJournal.open(j.directory,p);await new RailwayRecoveryController(p,reopened,api).cleanup();});
  assert.equal(api.writes.length,writes);
 }finally{await c.cleanup();await rm(j.directory,{recursive:true,force:true});}
});
test('provider response with unexpected resource kind is quarantined rather than acknowledged',async()=>{
 const {j,api,c}=await setup();const original=api.create.bind(api);api.create=async(...args)=>{const r=await original(...args);if(r.role==='source')r.kind='volume';return r;};
 try{await assert.rejects(c.run());assert.equal(j.state.owned.length,0);assert.equal((await c.cleanup()).status,'BLOCKED');assert.equal(api.resources.size,1);}
 finally{await rm(j.directory,{recursive:true,force:true});}
});
