/** Provider preparation only. Live transport accepts a closed catalog of READ queries. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parseRecoveryPlan,planHash,preflightRecovery,recoveryActionPlan,recoveryCost,target,type RecoveryPlan,type ProviderSnapshot} from './railway-recovery-policy';
import {rates} from './beta-cost-model';
import {MockRailwayRecovery,type Resource} from './railway-recovery-controller';

const documents={
 project:'query RecoveryProject($id:String!){project(id:$id){id name environments{edges{node{id name}} pageInfo{hasNextPage}} services{edges{node{id name}} pageInfo{hasNextPage}} volumes{edges{node{id name}} pageInfo{hasNextPage}}}}',
 service:'query RecoveryService($id:String!){service(id:$id){id name projectId}}',
 instance:'query RecoveryInstance($serviceId:String!,$environmentId:String!){serviceInstance(serviceId:$serviceId,environmentId:$environmentId){id serviceName region numReplicas latestDeployment{id status createdAt}}}',
 deployments:'query RecoveryDeployments($input:DeploymentListInput!,$first:Int){deployments(input:$input,first:$first){edges{node{id status createdAt}} pageInfo{hasNextPage}}}',
 domains:'query RecoveryDomains($projectId:String!,$environmentId:String!,$serviceId:String!){domains(projectId:$projectId,environmentId:$environmentId,serviceId:$serviceId){serviceDomains{id} customDomains{id}}}'
} as const;
type ReadOperation=keyof typeof documents;
type ReadRequest={operation:ReadOperation;variables:Record<string,unknown>};
export type RailwayReadTransport=(request:ReadRequest)=>Promise<unknown>;
export const railwayEndpoint='https://backboard.railway.com/graphql/v2';
export function object(value:unknown):Record<string,unknown>{assert.ok(value&&typeof value==='object'&&!Array.isArray(value),'Malformed provider response');return value as Record<string,unknown>;}
export function uuid(value:unknown):string{assert.ok(typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value),'Malformed provider identifier');return value;}
function label(value:unknown):string{assert.ok(typeof value==='string'&&/^[a-zA-Z0-9 _.-]{1,100}$/.test(value),'Malformed provider label');return value;}
function scoped(request:ReadRequest){
 assert.ok(Object.hasOwn(documents,request.operation));const v=request.variables;
 if(request.operation==='project')assert.deepEqual(v,{id:target.projectId});
 else if(request.operation==='service'){assert.deepEqual(Object.keys(v),['id']);uuid(v.id);}
 else if(request.operation==='instance')assert.deepEqual(v,{serviceId:uuid(v.serviceId),environmentId:target.environmentId});
 else if(request.operation==='domains')assert.deepEqual(v,{projectId:target.projectId,environmentId:target.environmentId,serviceId:uuid(v.serviceId)});
 else{const i=object(v.input);assert.deepEqual(v,{input:{projectId:target.projectId,environmentId:target.environmentId,serviceId:uuid(i.serviceId)},first:10});}
}
/** Explicit injected token supplier, no env/CLI credential lookup. No mutation or redirects. */
export function readOnlyRailwayTransport(token:()=>string,fetcher:typeof fetch=fetch):RailwayReadTransport{
 let allowedServices=new Set<string>(),inventoryAt=0;
 return async request=>{
  try{
   // Snapshot before invoking a credential callback or asynchronous transport.
   const r=structuredClone(request);scoped(r);assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED,'0');
   if(r.operation!=='project'){const v=r.variables,id=r.operation==='service'?v.id:r.operation==='deployments'?object(v.input).serviceId:v.serviceId;assert.ok(Date.now()>=inventoryAt&&Date.now()-inventoryAt<15*60e3&&allowedServices.has(uuid(id)),'Resource scope not independently established');}
   const secret=token();assert.ok(secret.length>=16&&!/[\r\n]/.test(secret));
   const response=await fetcher(railwayEndpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json','Accept-Encoding':'identity','Project-Access-Token':secret},body:JSON.stringify({query:documents[r.operation],variables:r.variables})});
   if(response.status!==200){await response.body?.cancel();throw Error('Unsuccessful provider read');}const body=await boundedBody(response,1024*1024);const value=object(JSON.parse(body.toString()));assert.ok(!value.errors);const data=object(value.data);
   if(r.operation==='project'){const inventory=projectInventory(data);allowedServices=new Set(inventory.services.map(s=>s.id));inventoryAt=inventory.observedAtMs;}
   return data;
  }catch{allowedServices.clear();inventoryAt=0;throw Error('RAILWAY_READ_BLOCKED: transport, scope, response or authorization invalid; no automatic retry');}
 };
}
export async function boundedBody(response:Response,max:number){
 assert.ok(!response.headers.get('content-encoding')||response.headers.get('content-encoding')==='identity','Encoded response not supported by bounded identity transport');
 const length=response.headers.get('content-length');if(length!==null)assert.ok(/^\d+$/.test(length)&&Number(length)<=max);
 assert.ok(response.body);const reader=response.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
 try{while(true){const next=await reader.read();if(next.done)break;bytes+=next.value.length;assert.ok(bytes<=max);chunks.push(next.value);}if(length!==null)assert.equal(bytes,Number(length));return Buffer.concat(chunks);}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function nodes(value:unknown){const c=object(value);assert.equal(object(c.pageInfo).hasNextPage,false,'Incomplete inventory: do not assume pagination is complete');assert.ok(Array.isArray(c.edges)&&c.edges.length<=100);return c.edges.map(e=>object(object(e).node));}
export type ProjectInventory={projectId:string;environmentId:string;observedAtMs:number;services:{id:string;name:string}[];volumes:{id:string;name:string}[]};
function validateInventory(inventory:ProjectInventory,now=Date.now()){
 assert.ok(inventory.projectId===target.projectId&&inventory.environmentId===target.environmentId,'Unexpected inventory scope');
 assert.ok(Number.isFinite(now)&&Number.isFinite(inventory.observedAtMs)&&now>=inventory.observedAtMs&&now-inventory.observedAtMs<15*60e3,'Stale inventory');
 assert.ok(Array.isArray(inventory.services)&&Array.isArray(inventory.volumes)&&inventory.services.length<=100&&inventory.volumes.length<=100);
 const ids=new Set<string>();for(const r of [...inventory.services,...inventory.volumes]){uuid(r.id);label(r.name);assert.ok(!ids.has(r.id),'Duplicate or conflicting resource identifier');ids.add(r.id);}
}
function projectInventory(data:unknown):ProjectInventory{
 const p=object(object(data).project);assert.ok(p.id===target.projectId,'Unexpected project');const envs=nodes(p.environments),envIds=new Set<string>();
 for(const e of envs){uuid(e.id);label(e.name);assert.ok(!envIds.has(String(e.id)));envIds.add(String(e.id));}
 assert.ok(envs.some(e=>e.id===target.environmentId&&e.name===target.environmentName));
 const project=(value:unknown)=>nodes(value).map(n=>({id:uuid(n.id),name:label(n.name)}));
 const result={...target,observedAtMs:Date.now(),services:project(p.services),volumes:project(p.volumes)};validateInventory(result);return result;
}
const statuses=['BUILDING','DEPLOYING','SUCCESS','FAILED','CRASHED','REMOVED','SLEEPING','SKIPPED','WAITING','QUEUED'];
export class RailwayRecoveryReads{
 constructor(private readonly transport:RailwayReadTransport){}
 async inventory():Promise<ProjectInventory>{
  try{return projectInventory(await this.transport({operation:'project',variables:{id:target.projectId}}));}catch{throw Error('RAILWAY_RESPONSE_BLOCKED');}
 }
 async inspectService(id:string){
  try{
  uuid(id);assert.ok((await this.inventory()).services.some(s=>s.id===id),'Service not in allowed project inventory');const s=object(object(await this.transport({operation:'service',variables:{id}})).service);assert.equal(s.id,id);assert.equal(s.projectId,target.projectId);
  const instance=object(object(await this.transport({operation:'instance',variables:{serviceId:id,environmentId:target.environmentId}})).serviceInstance);uuid(instance.id);assert.equal(instance.numReplicas,1);assert.equal(instance.region,'us-east4-eqdc4a');
  const domains=object(object(await this.transport({operation:'domains',variables:{projectId:target.projectId,environmentId:target.environmentId,serviceId:id}})).domains);
  assert.ok(Array.isArray(domains.serviceDomains)&&Array.isArray(domains.customDomains));assert.equal(domains.serviceDomains.length+domains.customDomains.length,0,'Public domain present');
  const latest=instance.latestDeployment===null?null:object(instance.latestDeployment);if(latest){uuid(latest.id);assert.ok(statuses.includes(String(latest.status)));}
  return {id,status:latest?.status??'NO_DEPLOYMENT',publicDomains:0,tcpProxy:'UNVERIFIED',configuredImage:'UNVERIFIED',privateDns:'UNVERIFIED',tls:'UNVERIFIED'};
  }catch{throw Error('RAILWAY_RESPONSE_BLOCKED');}
 }
 async deployments(serviceId:string){
  try{
  uuid(serviceId);assert.ok((await this.inventory()).services.some(s=>s.id===serviceId),'Service not in allowed project inventory');const r=await this.transport({operation:'deployments',variables:{input:{projectId:target.projectId,environmentId:target.environmentId,serviceId},first:10}});
  return nodes(object(r).deployments).map(n=>{uuid(n.id);assert.ok(statuses.includes(String(n.status)));assert.ok(typeof n.createdAt==='string'&&Number.isFinite(Date.parse(n.createdAt)));return {id:String(n.id),status:String(n.status),createdAt:String(n.createdAt)};});
  }catch{throw Error('RAILWAY_RESPONSE_BLOCKED');}
 }
}

export type ProviderCreateAction='create-source'|'create-restore'|'create-backup-worker'|'create-restore-worker'|'create-source-volume'|'create-restore-volume';
export type MutationPlan={kind:'service'|'volume';operation:string;name:string;image:string|null;planHash:string;document:string;variables:Record<string,unknown>;blockers:string[]};
export function railwayMutationPlan(plan:RecoveryPlan,run:string,action:ProviderCreateAction,serviceId?:string):MutationPlan{
 parseRecoveryPlan(plan);assert.match(run,/^[a-f0-9]{12}$/);assert.ok(recoveryActionPlan(plan,run).actions.some(a=>a.name===action));
 const volume=action.endsWith('-volume'),worker=action.endsWith('-worker');const image=volume?null:worker?plan.workerImage:plan.databaseImage;
 const name=`unlink-${action.slice(7)}-${run}`,operation=run+':'+action;
 if(volume){uuid(serviceId);return {kind:'volume',operation,name,image,planHash:planHash(plan),document:'mutation RecoveryVolume($input:VolumeCreateInput!){volumeCreate(input:$input){id name}}',variables:{input:{projectId:target.projectId,environmentId:target.environmentId,serviceId,mountPath:'/var/lib/postgresql/data',region:plan.region}},blockers:['volume sizing/PGDATA and capacity must be independently verified']};}
 if(image!==null)assert.match(image,/@sha256:[a-f0-9]{64}$/);
 return {kind:'service',operation,name,image,planHash:planHash(plan),document:'mutation RecoveryService($input:ServiceCreateInput!){serviceCreate(input:$input){id name}}',variables:{input:{projectId:target.projectId,name,...(image?{source:{image}}:{})}},blockers:['serviceCreate environment targeting/deploy side effects require live schema review','resource limits, private-only configuration and image provenance require approval',...(image?[]:['worker image missing'])]};
}
/** No mutation transport is exported, even for imports. Documents above are inert data. */
export function executeRailwayMutation():never{throw Error('CLOUD_EXECUTION_DISABLED');}
export type OperationReceipt=Readonly<{id:string;name:string;kind:'service'|'volume';operation:string;planHash:string;projectId:string;environmentId:string;observedAtMs:number;digest:string}>;
export class RailwayReceiptBook{
 private readonly receipts=new Map<string,OperationReceipt>();private readonly baseline:Set<string>;private readonly hash:string;
 constructor(private readonly plan:RecoveryPlan,private readonly run:string,baseline:ProjectInventory){try{parseRecoveryPlan(plan);assert.match(run,/^[a-f0-9]{12}$/);validateInventory(baseline);this.baseline=new Set([...baseline.services,...baseline.volumes].map(r=>r.id));this.hash=planHash(plan);}catch{throw Error('RAILWAY_RECEIPT_BLOCKED');}}
 record(intent:MutationPlan,response:unknown,now=Date.now()):OperationReceipt{
  try{assert.ok(Number.isFinite(now)&&Math.abs(Date.now()-now)<15*60e3);
  assert.equal(planHash(parseRecoveryPlan(this.plan)),this.hash);assert.equal(intent.planHash,this.hash);assert.ok(intent.operation.startsWith(this.run+':create-'));
  const action=intent.operation.slice(this.run.length+1) as ProviderCreateAction;
  assert.ok(['create-source','create-restore','create-backup-worker','create-restore-worker','create-source-volume','create-restore-volume'].includes(action));
  assert.deepEqual(intent,railwayMutationPlan(this.plan,this.run,action,intent.kind==='volume'?String(object(intent.variables.input).serviceId):undefined),'Unreviewed mutation plan');
  if(intent.kind==='volume'){const parent=[...this.receipts.values()].find(r=>r.kind==='service'&&r.operation===this.run+':'+(action==='create-source-volume'?'create-source':'create-restore'));assert.ok(parent&&parent.id===object(intent.variables.input).serviceId,'Unowned volume parent');}
  const r=object(response),id=uuid(r.id),name=label(r.name);if(intent.kind==='service')assert.equal(name,intent.name);assert.ok(!this.baseline.has(id));
  // VolumeCreate assigns its own name; the correlated ID/intent receipt establishes
  // ownership, never an assumed name or a later name-prefix inventory match.
  const value={id,name,kind:intent.kind,operation:intent.operation,planHash:this.hash,...target,observedAtMs:now};
  const receipt=Object.freeze({...value,digest:createHash('sha256').update(JSON.stringify(value)).digest('hex')});
  const prior=[...this.receipts.values()].find(r=>r.operation===intent.operation);if(prior){assert.equal(prior.id,id,'Duplicate API response differs; quarantine');assert.equal(prior.name,name);return prior;}
  assert.ok(!this.receipts.has(id));this.receipts.set(id,receipt);return receipt;
  }catch{throw Error('RAILWAY_RECEIPT_BLOCKED');}
 }
 reconcile(receipt:OperationReceipt|undefined,inventory:ProjectInventory,now=Date.now()){
  try{validateInventory(inventory,now);
  if(!receipt)return {status:'BLOCKED',reason:'lost response: never adopt by name'};
  assert.equal(planHash(parseRecoveryPlan(this.plan)),this.hash);assert.deepEqual(this.receipts.get(receipt.id),receipt);assert.ok(!this.baseline.has(receipt.id));
  assert.ok(now>=receipt.observedAtMs&&now-receipt.observedAtMs<15*60e3,'Stale receipt requires independent reconciliation');
  const match=(receipt.kind==='service'?inventory.services:inventory.volumes).find(r=>r.id===receipt.id);
  if(match)assert.equal(match.name,receipt.name);return {status:match?'OWNED_PRESENT':'ABSENT_UNVERIFIED_QUOTA',id:receipt.id};
  }catch{throw Error('RAILWAY_RECEIPT_BLOCKED');}
 }
 cleanupPlan(receipts:OperationReceipt[],inventory:ProjectInventory){return [...receipts].sort((a,b)=>Number(a.kind==='volume')-Number(b.kind==='volume')).map(receipt=>{assert.equal(this.reconcile(receipt,inventory).status,'OWNED_PRESENT');return {id:receipt.id,kind:receipt.kind,document:receipt.kind==='service'?'mutation RecoveryDelete($id:String!){serviceDelete(id:$id)}':'mutation RecoveryDelete($volumeId:String!){volumeDelete(volumeId:$volumeId)}',variables:receipt.kind==='service'?{id:receipt.id}:{volumeId:receipt.id},execute:'DISABLED',stopOnFailure:true};});}
}
export type QualificationEvidence={snapshot:ProviderSnapshot;entitlementVerified:boolean;creditOrSpendingVerified:boolean;resourceLimitsVerified:boolean;privateNetworkingVerified:boolean;approvedImages:readonly string[];operator:string|null;cleanupOwner:string|null;storageApproval:string|null;checkpointCustody:string|null;quotaReleaseVerified:boolean|null};
export function cloudRecoveryPreflight(plan:RecoveryPlan,e:QualificationEvidence,topology:'simultaneous'|'sequential'){
 assert.ok(topology==='simultaneous'||topology==='sequential');
 const base=preflightRecovery(plan,e.snapshot),blockers=[...base.blockers];
 if(!Array.isArray(e.approvedImages)||!e.approvedImages.includes(plan.databaseImage)||!plan.workerImage||!e.approvedImages.includes(plan.workerImage))blockers.push('exact-image-digests-unapproved');
 const named=(value:unknown)=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9 _.-]{1,63}$/.test(value);
 for(const [ok,reason]of [[e.entitlementVerified===true,'actual-plan-entitlement'],[e.creditOrSpendingVerified===true,'credit-or-approved-spending'],[e.resourceLimitsVerified===true,'resource-limits'],[e.privateNetworkingVerified===true,'private-network-evidence'],[named(e.operator),'named-operator'],[named(e.cleanupOwner),'cleanup-owner'],[named(e.storageApproval),'approved-external-storage'],[named(e.checkpointCustody),'independent-checkpoint-custody']] as const)if(!ok)blockers.push(reason);
 if(topology==='sequential'&&e.quotaReleaseVerified!==true)blockers.push('volume-quota-release-unverified');
 return {...base,status:blockers.length?'NO_GO':'TECHNICAL_PREFLIGHT_ONLY',blockers,authorization:'NOT_GRANTED',liveMutationAdapter:'DISABLED'};
}
export function recoveryTopology(plan:RecoveryPlan,topology:'simultaneous'|'sequential',hours=plan.durationHours){
 parseRecoveryPlan(plan);assert.ok(topology==='simultaneous'||topology==='sequential');assert.ok(Number.isFinite(hours)&&hours>=1&&hours<=24);
 const sequential=topology==='sequential',ram=sequential?1.5:2.5,cpu=ram;
 const conservative=sequential?hours*3600*(ram*rates.ramSecond+cpu*rates.cpuSecond)+2*.5*.15*hours/rates.hours+plan.egressGb*rates.egressGb:recoveryCost(plan,hours).meteredUsd;
 return {topology,totalServiceCreations:4,peakServices:sequential?2:3,peakActiveVolumes:sequential?1:2,volumesCreated:2,requiredReservedVolumeSlots:2,volumeGbEach:.5,peakRamGb:ram,peakCpu:cpu,estimatedMeteredUsd:conservative,volumeDeletion48HourPlanningReserveUsd:2*.5*.15*48/rates.hours,quotaRelease:'UNVERIFIED',invoiceGuarantee:false};
}

/** Bridges documented request/receipt contracts to the existing MOCK controller.
 * Journals keep mock IDs; real provider IDs never acquire deletion authority there. */
export class RailwayProtocolFixture extends MockRailwayRecovery{
 readonly plans:MutationPlan[]=[];private readonly book:RailwayReceiptBook;private readonly acknowledged=new Map<string,OperationReceipt>();
 constructor(private readonly recoveryPlan:RecoveryPlan,private readonly runId:string,snapshot:ProviderSnapshot){super(snapshot);this.book=new RailwayReceiptBook(recoveryPlan,runId,{...target,observedAtMs:Date.now(),services:[],volumes:[]});}
 providerInventory():ProjectInventory{return {...target,observedAtMs:Date.now(),services:[...this.resources.values()].filter(r=>r.kind==='service').flatMap(r=>{const p=this.acknowledged.get(r.id);return p?[{id:p.id,name:p.name}]:[];}),volumes:[...this.resources.values()].filter(r=>r.kind==='volume').flatMap(r=>{const p=this.acknowledged.get(r.id);return p?[{id:p.id,name:p.name}]:[];})};}
 override async create(kind:Resource['kind'],role:string,operation:string,image:string|null){
  assert.ok(operation.startsWith(this.runId+':'));const action=operation.slice(this.runId.length+1) as ProviderCreateAction;
  const source=action==='create-source-volume'?'source':'restore';const parent=[...this.resources.values()].find(r=>r.role===source);
  const intent=railwayMutationPlan(this.recoveryPlan,this.runId,action,kind==='volume'&&parent?this.acknowledged.get(parent.id)?.id:undefined);
  assert.equal(intent.kind,kind);assert.equal(intent.image,image);this.plans.push(intent);
  const r=await super.create(kind,role,operation,image),hex=createHash('sha256').update(operation).digest('hex').slice(0,32),id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  this.acknowledged.set(r.id,this.book.record(intent,{id,name:intent.name}));return r;
 }
 override async remove(resource:Resource){const receipt=this.acknowledged.get(resource.id);assert.ok(receipt,'No acknowledged provider receipt');this.book.cleanupPlan([receipt],this.providerInventory());await super.remove(resource);}
}
