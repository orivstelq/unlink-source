/** Executable local controller. There is intentionally NO live Railway transport. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdtemp,open,readdir,realpath,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {publishPrivateArtifact} from './backup-archive';
import {actionNames,parseRecoveryPlan,planHash,preflightRecovery,recoveryActionPlan,target,type RecoveryPlan,type ProviderSnapshot,type RecoveryAction} from './railway-recovery-policy';
export type Resource={id:string;kind:'service'|'volume';role:string;operation:string;projectId:string;environmentId:string;image:string|null};
export type JournalState={version:1;run:string;planHash:string;deadline:number;phase:'new'|'running'|'stopped'|'complete'|'cleaned';completed:RecoveryAction[];operations:Record<string,{status:'intent'|'complete';resourceId?:string}>;owned:Resource[];deleted:string[];artifacts:string[];failure:string|null};
function resourceSpecs(plan:RecoveryPlan):Record<string,{kind:Resource['kind'];role:string;image:string|null}>{return {
 'create-source':{kind:'service',role:'source',image:plan.databaseImage},
 'create-source-volume':{kind:'volume',role:'create-source-volume',image:null},
 'create-backup-worker':{kind:'service',role:'create-backup-worker',image:plan.workerImage},
 'create-restore':{kind:'service',role:'restore',image:plan.databaseImage},
 'create-restore-volume':{kind:'volume',role:'create-restore-volume',image:null},
 'create-restore-worker':{kind:'service',role:'create-restore-worker',image:plan.workerImage}
};}
/** Semantic checks complement the hash chain, whose final snapshot has no successor hash.
 * This is not authentication against an operator able to rewrite the whole journal. */
function validateJournalState(s:JournalState,plan:RecoveryPlan){
 assert.ok(s&&typeof s==='object');assert.equal(s.version,1);assert.match(s.run,/^[a-f0-9]{12}$/);
 assert.equal(s.planHash,planHash(plan));assert.ok(Number.isFinite(s.deadline)&&s.deadline>0);
 assert.ok(['new','running','stopped','complete','cleaned'].includes(s.phase));
 assert.ok(s.failure===null||['OPERATION_FAILED_OR_AMBIGUOUS','CLEANUP_BLOCKED'].includes(s.failure));
 assert.ok(Array.isArray(s.completed)&&s.completed.length<actionNames.length);
 assert.deepEqual(s.completed,actionNames.slice(0,s.completed.length),'Nonsequential completed actions');
 assert.ok(Array.isArray(s.owned)&&s.owned.length<=6&&Array.isArray(s.deleted)&&Array.isArray(s.artifacts));
 assert.ok(s.operations&&typeof s.operations==='object'&&!Array.isArray(s.operations));
 const specs=resourceSpecs(plan),ids=new Set<string>(),operations=new Set<string>();
 for(const r of s.owned){
  assert.match(r.id,/^mock-[1-9][0-9]*$/);assert.ok(!ids.has(r.id)&&!operations.has(r.operation));ids.add(r.id);operations.add(r.operation);
  assert.equal(r.projectId,target.projectId);assert.equal(r.environmentId,target.environmentId);
  assert.ok(r.operation.startsWith(s.run+':'));const spec=specs[r.operation.slice(s.run.length+1)];assert.ok(spec);
  assert.equal(r.kind,spec.kind);assert.equal(r.role,spec.role);assert.equal(r.image,spec.image);
  assert.deepEqual(s.operations[r.operation],{status:'complete',resourceId:r.id},'Missing acknowledged create receipt');
 }
 assert.equal(new Set(s.deleted).size,s.deleted.length);
 for(const id of s.deleted){assert.ok(ids.has(id));assert.deepEqual(s.operations['delete:'+id],{status:'complete',resourceId:id});}
 assert.ok(Object.keys(s.operations).length<=24);
 for(const [key,op]of Object.entries(s.operations)){
  assert.ok(op&&['intent','complete'].includes(op.status));
  if(key.startsWith('delete:')){assert.ok(ids.has(key.slice(7)));assert.equal(op.resourceId,key.slice(7));}
  else{
   assert.ok(key.startsWith(s.run+':'));const action=key.slice(s.run.length+1);
   assert.ok(actionNames.includes(action as RecoveryAction)&&!['remove-backup-worker','cleanup'].includes(action));
   if(specs[action]&&op.status==='complete')assert.ok(s.owned.some(r=>r.operation===key&&r.id===op.resourceId));
   else assert.equal(op.resourceId,undefined);
  }
 }
 for(const action of s.completed){
  if(action==='remove-backup-worker'){const r=s.owned.find(r=>r.role==='create-backup-worker');assert.ok(r&&s.deleted.includes(r.id));}
  else assert.equal(s.operations[s.run+':'+action]?.status,'complete');
 }
 assert.ok(s.artifacts.length===0||s.artifacts.length===3);
 if(s.artifacts.length)assert.deepEqual(s.artifacts,['snapshot.enc','ledger.enc','manifest.enc'].map(n=>s.run+'/'+n));
}
export class RecoveryJournal{
 private sequence=0;private hash='';private constructor(readonly directory:string,public state:JournalState,private readonly plan:RecoveryPlan){}
 static async create(plan:RecoveryPlan,run:string,now=Date.now()){
  parseRecoveryPlan(plan);assert.match(run,/^[a-f0-9]{12}$/);
  const directory=await mkdtemp(resolve('.tmp/railway-recovery-run-'));
  const j=new RecoveryJournal(directory,{version:1,run,planHash:planHash(plan),deadline:now+plan.durationHours*3600e3,phase:'new',completed:[],operations:{},owned:[],deleted:[],artifacts:[],failure:null},structuredClone(plan));await j.save();return j;
 }
 static async open(directory:string,plan:RecoveryPlan){
  const path=await realpath(directory);assert.equal(path,resolve(directory));assert.match(path,new RegExp('^'+resolve('.tmp').replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'/railway-recovery-run-[a-zA-Z0-9]+$'));assert.equal((await stat(path)).mode&0o077,0);
  const names=(await readdir(path)).filter(n=>/^\d{6}\.json$/.test(n)).sort();assert.ok(names.length>0&&names.length<=200);let hash='',state:JournalState|undefined;
  for(let i=0;i<names.length;i++){
   assert.equal(names[i],String(i+1).padStart(6,'0')+'.json');const file=await open(join(path,names[i]),constants.O_RDONLY|constants.O_NOFOLLOW);let bytes:Buffer;
   try{const info=await file.stat();assert.ok(info.isFile()&&!(info.mode&0o077)&&info.size<1024*1024);bytes=await file.readFile();assert.ok(bytes.length<1024*1024);}finally{await file.close();}
   const entry=JSON.parse(bytes.toString());assert.equal(entry.previousHash,hash);state=entry.state;hash=createHash('sha256').update(bytes).digest('hex');
  }
  assert.ok(state);validateJournalState(state,parseRecoveryPlan(plan));
  const j=new RecoveryJournal(path,state,structuredClone(plan));j.sequence=names.length;j.hash=hash;return j;
 }
 validate(){validateJournalState(this.state,this.plan);}
 async save(){
  this.validate();
  const text=JSON.stringify({previousHash:this.hash,state:this.state});const file=join(this.directory,String(this.sequence+1).padStart(6,'0')+'.json');
  await publishPrivateArtifact(file,stage=>writeFile(stage,text));this.sequence++;this.hash=createHash('sha256').update(text).digest('hex');
 }
}
/** Mock response identities exist only in this in-memory boundary. Not Railway idempotency. */
export class MockRailwayRecovery{
 readonly boundary='MOCK_RAILWAY_NO_NETWORK';readonly resources=new Map<string,Resource>();readonly writes:string[]=[];readonly artifacts=new Set<string>();sourceUnavailable=false;private next=0;
 failCreateAt=0;substituteImage=false;loseCreateResponse=false;failDeleteOnce=false;failWorker:string|null=null;
 constructor(readonly snapshot:ProviderSnapshot){}
 inventory(){return [...this.resources.values()];}
 async create(kind:Resource['kind'],role:string,operation:string,image:string|null){
  this.writes.push('create:'+role);if(this.failCreateAt&&this.writes.filter(s=>s.startsWith('create:')).length===this.failCreateAt)throw Error('MOCK_CREATE_FAILURE');
  const r:Resource={id:'mock-'+(++this.next),kind,role,operation,...target,image:this.substituteImage?'unreviewed:latest':image};this.resources.set(r.id,r);
  if(this.loseCreateResponse){this.loseCreateResponse=false;throw Error('MOCK_LOST_RESPONSE');}return structuredClone(r);
 }
 async remove(resource:Resource){
  if(this.failDeleteOnce){this.failDeleteOnce=false;throw Error('MOCK_INTERRUPTED_CLEANUP');}
  this.writes.push('delete:'+resource.id);assert.deepEqual(this.resources.get(resource.id),resource,'Ownership receipt mismatch');this.resources.delete(resource.id);
 }
 async worker(stage:string){this.writes.push('worker:'+stage);if(this.failWorker===stage)throw Error('MOCK_WORKER_FAILURE');}
}
export class RailwayRecoveryController{
 constructor(readonly plan:RecoveryPlan,readonly journal:RecoveryJournal,readonly provider:MockRailwayRecovery){
  parseRecoveryPlan(plan);journal.validate();assert.ok(provider instanceof MockRailwayRecovery);assert.equal(provider.boundary,'MOCK_RAILWAY_NO_NETWORK');assert.equal(journal.state.planHash,planHash(plan));
 }
 private async intent(key:string,resourceId?:string){assert.ok(!this.journal.state.operations[key]);this.journal.state.operations[key]={status:'intent',...(resourceId?{resourceId}:{})};await this.journal.save();}
 private async create(action:RecoveryAction,kind:Resource['kind'],role:string,image:string|null){
  const key=this.journal.state.run+':'+action;await this.intent(key);const r=await this.provider.create(kind,role,key,image);
  assert.equal(r.projectId,target.projectId);assert.equal(r.environmentId,target.environmentId);assert.equal(r.operation,key);assert.equal(r.kind,kind);assert.equal(r.role,role);assert.equal(r.image,image);assert.ok(!this.journal.state.owned.some(x=>x.id===r.id));
  this.journal.state.owned.push(r);this.journal.state.operations[key]={status:'complete',resourceId:r.id};
 }
 private async remove(r:Resource){
  assert.ok(this.journal.state.owned.some(x=>x.id===r.id&&JSON.stringify(x)===JSON.stringify(r)),'Unowned resource deletion');assert.equal(r.projectId,target.projectId);assert.equal(r.environmentId,target.environmentId);assert.ok(r.operation.startsWith(this.journal.state.run+':'));const key='delete:'+r.id;
  if(this.journal.state.deleted.includes(r.id))return;
  if(!this.journal.state.operations[key])await this.intent(key,r.id);
  const present=this.provider.resources.get(r.id);
  if(present){assert.deepEqual(present,r,'Provider resource no longer matches receipt');await this.provider.remove(r);}
  this.journal.state.deleted.push(r.id);this.journal.state.operations[key]={status:'complete',resourceId:r.id};await this.journal.save();
 }
 async run(now=Date.now()){
  this.journal.validate();
  const s=this.journal.state;assert.equal(s.planHash,planHash(parseRecoveryPlan(this.plan)),'Plan changed after journal creation');if(s.phase==='complete'||s.phase==='cleaned')return;
  assert.ok(s.phase==='new'||s.phase==='running','Stopped run must be inspected/cleaned; never replay interrupted restore');
  assert.ok(!Object.entries(s.operations).some(([k,v])=>!k.startsWith('delete:')&&v.status==='intent'),'Ambiguous operation: do not retry or adopt resources by name');
  assert.ok(now<s.deadline,'Experiment deadline');
  assert.ok(this.provider.inventory().every(r=>s.owned.some(o=>o.id===r.id)),'Preexisting/unowned provider resources');
  const preflight=preflightRecovery(this.plan,this.provider.snapshot,now);assert.equal(preflight.status,'TECHNICAL_PREFLIGHT_ONLY','Mock technical preflight failed');
  // Durably publish the entire itemized plan before the first mocked write.
  if(s.phase==='new')await publishPrivateArtifact(join(this.journal.directory,'action-plan.json'),stage=>writeFile(stage,JSON.stringify(recoveryActionPlan(this.plan,s.run))));
  s.phase='running';await this.journal.save();
  try{
   for(const action of actionNames.filter(a=>a!=='cleanup')){
    if(s.completed.includes(action))continue;
    assert.equal(s.planHash,planHash(parseRecoveryPlan(this.plan)),'Plan changed during execution');
    assert.ok(Date.now()<s.deadline,'Experiment deadline');assert.equal(preflightRecovery(this.plan,this.provider.snapshot).status,'TECHNICAL_PREFLIGHT_ONLY','Budget or capacity changed');
    if(action==='create-source')await this.create(action,'service','source',this.plan.databaseImage);
    else if(action==='create-restore')await this.create(action,'service','restore',this.plan.databaseImage);
    else if(action==='create-source-volume'||action==='create-restore-volume')await this.create(action,'volume',action,null);
    else if(action==='create-backup-worker'||action==='create-restore-worker')await this.create(action,'service',action,this.plan.workerImage);
    else if(action==='remove-backup-worker')await this.remove(s.owned.find(r=>r.role==='create-backup-worker')!);
    else {
     const key=s.run+':'+action;await this.intent(key);if(action==='retrieve-and-restore')assert.equal(this.provider.sourceUnavailable,true);
     await this.provider.worker(action);if(action==='source-unavailable')this.provider.sourceUnavailable=true;if(action==='backup-and-upload'){s.artifacts=['snapshot.enc','ledger.enc','manifest.enc'].map(n=>s.run+'/'+n);for(const key of s.artifacts)this.provider.artifacts.add(key);}s.operations[key]={status:'complete'};
    }
    s.completed.push(action);await this.journal.save();
   }
   s.phase='complete';await this.journal.save();
  }catch{ s.phase='stopped';s.failure='OPERATION_FAILED_OR_AMBIGUOUS';await this.journal.save();throw Error('LOCAL_SIMULATION_STOPPED: inspect journal; no implicit provisioning retry');}
 }
 async cleanup(){
  this.journal.validate();
  const failures:string[]=[];for(const r of [...this.journal.state.owned].sort((a,b)=>Number(a.kind==='volume')-Number(b.kind==='volume'))){
   if(r.kind==='volume'&&this.provider.inventory().some(r=>r.kind==='service')){failures.push(r.id);continue;}
   try{await this.remove(r);}catch{failures.push(r.id);}
  }
  const unknown=this.provider.inventory().filter(r=>!this.journal.state.owned.some(o=>o.id===r.id));
  const ambiguous=Object.entries(this.journal.state.operations).some(([k,v])=>k.includes(':create-')&&v.status==='intent');
  const untrackedArtifacts=[...this.provider.artifacts].filter(k=>k.startsWith(this.journal.state.run+'/')&&!this.journal.state.artifacts.includes(k));
  if(failures.length||unknown.length||ambiguous||untrackedArtifacts.length){this.journal.state.phase='stopped';this.journal.state.failure='CLEANUP_BLOCKED';await this.journal.save();return {status:'BLOCKED',failures,unacknowledgedResources:unknown.length,untrackedArtifacts:untrackedArtifacts.length,ambiguous};}
  for(const key of this.journal.state.artifacts){assert.match(key,new RegExp('^'+this.journal.state.run+'/(snapshot|ledger|manifest)\\.enc$'));this.provider.artifacts.delete(key);}
  this.journal.state.artifacts=[];this.journal.state.phase='cleaned';await this.journal.save();return {status:'PASS',failures:[],unacknowledgedResources:0,ambiguous:false};
 }
}
