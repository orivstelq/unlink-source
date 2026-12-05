import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,rm} from 'node:fs/promises';
import {parseRecoveryPlan,target,type ProviderSnapshot} from '../scripts/railway-recovery-policy';
import {RecoveryJournal,RailwayRecoveryController} from '../scripts/railway-recovery-controller';
import {RailwayRecoveryReads,RailwayReceiptBook,RailwayProtocolFixture,railwayMutationPlan,executeRailwayMutation,readOnlyRailwayTransport,cloudRecoveryPreflight,recoveryTopology,type ProjectInventory,type QualificationEvidence} from '../scripts/railway-recovery-api';
const run='abcdef123456',id='11111111-1111-1111-1111-111111111111',volume='22222222-2222-2222-2222-222222222222';
async function plan(){return {...parseRecoveryPlan(JSON.parse(await readFile('ops/railway-qualification/recovery.json','utf8'))),imageProvenanceApproved:true,workerImage:'ghcr.io/example/recovery@sha256:'+'1'.repeat(64),externalDestination:'https://backup.example.invalid',custodyApproval:'review-'+'1'.repeat(16)};}
function snapshot():ProviderSnapshot{return {...target,plan:'trial',servicesAvailable:3,volumesAvailable:2,maxVolumeGb:.5,outboundHttps:true,periodSpentUsd:0,pendingUsd:0,subscriptionRemainingUsd:0,otherMonthlyCommitmentsUsd:0,spendingControlsVerified:true,individualMfaOperator:true,credentialsReady:true,emptyEnvironment:true,observedAtMs:Date.now()};}
const empty=():ProjectInventory=>({...target,observedAtMs:Date.now(),services:[],volumes:[]});
const connection=(nodes:unknown[])=>({edges:nodes.map(node=>({node})),pageInfo:{hasNextPage:false}});
const response=()=>({project:{id:target.projectId,name:'synthetic',environments:connection([{id:target.environmentId,name:target.environmentName}]),services:connection([{id,name:'synthetic-source'}]),volumes:connection([])}});
test('real read-only Railway transport emits catalog queries, never credentials in returned data or arbitrary mutations',async()=>{
 let calls=0;const transport=readOnlyRailwayTransport(()=> 'synthetic-project-token',async(url,options)=>{calls++;assert.equal(url,'https://backboard.railway.com/graphql/v2');assert.equal(options?.redirect,'error');const body=JSON.parse(String(options?.body));assert.ok(body.query.startsWith('query '));return new Response(JSON.stringify({data:response()}),{status:200});});
 const inventory=await new RailwayRecoveryReads(transport).inventory();assert.equal(inventory.services.length,1);
 await assert.rejects(transport({operation:'mutation' as never,variables:{}}));await assert.rejects(transport({operation:'project',variables:{id:'production'}}));assert.equal(calls,1);assert.throws(executeRailwayMutation,/DISABLED/);
});
test('GraphQL errors, redirects/transport errors and malformed or incomplete inventories fail closed',async()=>{
 for(const body of [{errors:[{message:'synthetic-sensitive-error'}],data:response()},{data:{project:{...response().project,id:volume}}},{data:{project:{...response().project,services:{...connection([]),pageInfo:{hasNextPage:true}}}}},{data:{project:{...response().project,environments:connection([{id:target.environmentId,name:'staging'}])}}}]){
  const transport=readOnlyRailwayTransport(()=> 'synthetic-project-token',async()=>new Response(JSON.stringify(body),{status:200}));await assert.rejects(new RailwayRecoveryReads(transport).inventory());
 }
 const transport=readOnlyRailwayTransport(()=> 'synthetic-project-token',async()=>{throw Error('synthetic-sensitive-error');});await assert.rejects(transport({operation:'project',variables:{id:target.projectId}}),e=>!String(e).includes('synthetic-sensitive-error'));
});
test('service inspection reports missing network/image evidence rather than claiming private readiness',async()=>{
 const reads=new RailwayRecoveryReads(async req=>{
  if(req.operation==='project')return response();if(req.operation==='service')return {service:{id,projectId:target.projectId}};
  if(req.operation==='instance')return {serviceInstance:{id,region:'us-east4-eqdc4a',numReplicas:1,latestDeployment:{id,status:'SUCCESS'}}};
  if(req.operation==='domains')return {domains:{serviceDomains:[],customDomains:[]}};
  return {deployments:connection([{id,status:'SUCCESS',createdAt:new Date().toISOString()}])};
 });
 assert.equal((await reads.inspectService(id)).tcpProxy,'UNVERIFIED');assert.equal((await reads.deployments(id))[0].status,'SUCCESS');await assert.rejects(reads.inspectService(volume));
});
test('typed mutation plans and receipts reject substitutions, stale state, foreign IDs and lost responses',async()=>{
 const p=await plan(),book=new RailwayReceiptBook(p,run,empty()),intent=railwayMutationPlan(p,run,'create-source');assert.ok(intent.blockers.length>0);const receipt=book.record(intent,{id,name:intent.name});assert.equal(book.record(intent,{id,name:intent.name}),receipt);
 assert.throws(()=>book.record(intent,{id:volume,name:intent.name}));assert.throws(()=>book.record({...intent,image:'postgres:latest'},{id,name:intent.name}));assert.throws(()=>book.record(intent,{id,name:'other'}));
 const inventory={...empty(),services:[{id,name:intent.name}]};assert.equal(book.reconcile(receipt,inventory).status,'OWNED_PRESENT');assert.equal(book.reconcile(undefined,inventory).status,'BLOCKED');
 assert.throws(()=>book.reconcile({...receipt,observedAtMs:0},inventory));assert.throws(()=>book.reconcile(receipt,{...inventory,environmentId:volume}));assert.throws(()=>book.reconcile(receipt,inventory,Date.now()+16*60e3));
 assert.equal(book.reconcile(receipt,empty()).status,'ABSENT_UNVERIFIED_QUOTA');assert.throws(()=>book.cleanupPlan([{...receipt,id:volume}],inventory));
 const preexisting=new RailwayReceiptBook(p,run,{...empty(),services:[{id,name:intent.name}]});assert.throws(()=>preexisting.record(intent,{id,name:intent.name}));
});
test('volume plans need a verified parent and cleanup is service first, with no executable transport',async()=>{
 const p=await plan(),book=new RailwayReceiptBook(p,run,empty());assert.throws(()=>railwayMutationPlan(p,run,'create-source-volume'));
 const s=railwayMutationPlan(p,run,'create-source'),v=railwayMutationPlan(p,run,'create-source-volume',id),sr=book.record(s,{id,name:s.name}),vr=book.record(v,{id:volume,name:'provider-assigned-volume'});
 const cleanup=book.cleanupPlan([vr,sr],{...empty(),services:[{id,name:s.name}],volumes:[{id:volume,name:vr.name}]});assert.deepEqual(cleanup.map(r=>r.kind),['service','volume']);assert.ok(cleanup.every(r=>r.execute==='DISABLED'&&r.stopOnFailure));
});
test('documented API protocol fixture integrates without weakening original mock journal IDs',async()=>{
 const p=await plan(),j=await RecoveryJournal.create(p,run),api=new RailwayProtocolFixture(p,run,snapshot()),controller=new RailwayRecoveryController(p,j,api);
 try{await controller.run();assert.equal(j.state.phase,'complete');assert.equal(api.plans.length,6);assert.ok(j.state.owned.every(r=>r.id.startsWith('mock-')));assert.equal((await controller.cleanup()).status,'PASS');assert.equal(api.inventory().length,0);}finally{await rm(j.directory,{recursive:true,force:true});}
});
test('protocol fixture preserves partial create/lost-response and cleanup failure evidence',async()=>{
 for(const failure of ['lost','partial','cleanup'] as const){const p=await plan(),j=await RecoveryJournal.create(p,run),api=new RailwayProtocolFixture(p,run,snapshot()),c=new RailwayRecoveryController(p,j,api);
  try{if(failure==='lost')api.loseCreateResponse=true;if(failure==='partial')api.failCreateAt=2;
   if(failure==='cleanup'){await c.run();api.failDeleteOnce=true;assert.equal((await c.cleanup()).status,'BLOCKED');assert.equal(api.inventory().filter(r=>r.kind==='volume').length,2);assert.equal((await c.cleanup()).status,'PASS');}
   else{await assert.rejects(c.run());const writes=api.writes.length;await assert.rejects(c.run());assert.equal(api.writes.length,writes);assert.equal((await c.cleanup()).status,'BLOCKED');}
  }finally{await rm(j.directory,{recursive:true,force:true});}
 }
});
test('registration alone, unknown entitlement, operators, capacity, networking or budget cannot pass',async()=>{
 const p=await plan(),e:QualificationEvidence={snapshot:snapshot(),entitlementVerified:true,creditOrSpendingVerified:true,resourceLimitsVerified:true,privateNetworkingVerified:true,approvedImages:[p.databaseImage,p.workerImage],operator:'synthetic-operator',cleanupOwner:'synthetic-cleanup',storageApproval:'synthetic-review',checkpointCustody:'synthetic-custody',quotaReleaseVerified:null};
 assert.equal(cloudRecoveryPreflight(p,e,'simultaneous').status,'TECHNICAL_PREFLIGHT_ONLY');assert.equal(cloudRecoveryPreflight(p,e,'sequential').status,'NO_GO');
 for(const change of [{entitlementVerified:false,registrationStatus:'REGISTERED'},{creditOrSpendingVerified:false},{resourceLimitsVerified:false},{privateNetworkingVerified:false},{approvedImages:[]},{operator:' '},{cleanupOwner:null},{storageApproval:null},{checkpointCustody:null},{snapshot:{...e.snapshot,volumesAvailable:1}},{snapshot:{...e.snapshot,periodSpentUsd:35}}])assert.equal(cloudRecoveryPreflight(p,{...e,...change},'simultaneous').status,'NO_GO');
});
test('sequential topology saves active resources but never assumes deleted volume quota or invoice guarantees',async()=>{
 const p=await plan(),a=recoveryTopology(p,'simultaneous'),b=recoveryTopology(p,'sequential');assert.equal(a.peakServices,3);assert.equal(b.peakServices,2);assert.equal(b.peakActiveVolumes,1);assert.equal(b.requiredReservedVolumeSlots,2);assert.ok(b.estimatedMeteredUsd<a.estimatedMeteredUsd);assert.equal(b.quotaRelease,'UNVERIFIED');assert.equal(b.invoiceGuarantee,false);
});
test('read transports reject disabled global TLS verification before any network request',async()=>{
 const original=process.env.NODE_TLS_REJECT_UNAUTHORIZED;let calls=0;
 try{process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';const transport=readOnlyRailwayTransport(()=> 'synthetic-project-token',async()=>{calls++;throw Error('Unexpected network');});await assert.rejects(transport({operation:'project',variables:{id:target.projectId}}));assert.equal(calls,0);}
 finally{if(original===undefined)delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;else process.env.NODE_TLS_REJECT_UNAUTHORIZED=original;}
});
test('raw read transport refuses a service ID before target-project inventory establishes its scope',async()=>{
 let calls=0;const t=readOnlyRailwayTransport(()=> 'synthetic-project-token',async()=>{calls++;return new Response(JSON.stringify({data:{service:{id,name:'synthetic',projectId:target.projectId}}}),{status:200});});
 await assert.rejects(t({operation:'service',variables:{id}}));assert.equal(calls,0);
});
test('malformed provider fields never escape response parsing as exception content',async()=>{
 const marker='synthetic-sensitive-provider-value';const reads=new RailwayRecoveryReads(async()=>({project:{...response().project,id:marker}}));
 await assert.rejects(reads.inventory(),e=>!String(e).includes(marker));
});
test('stale inventory, duplicate resource IDs and unowned volume parents cannot establish ownership',async()=>{
 const p=await plan();assert.throws(()=>new RailwayReceiptBook(p,run,{...empty(),observedAtMs:0}));
 const book=new RailwayReceiptBook(p,run,empty()),s=railwayMutationPlan(p,run,'create-source'),r=book.record(s,{id,name:s.name});
 assert.throws(()=>book.reconcile(r,{...empty(),services:[{id,name:s.name},{id,name:s.name}]}));
 const rogue=railwayMutationPlan(p,run,'create-restore-volume',id);assert.throws(()=>book.record(rogue,{id:volume,name:'synthetic-volume'}));
});
test('HTTP errors, credential-bearing redirects and partial/aborted reads are redacted without automatic retries',async()=>{
 const marker='synthetic-sensitive-provider-value';
 const responses=[()=>new Response(marker,{status:429}),()=>new Response(marker,{status:503}),()=>new Response(null,{status:302,headers:{location:`https://synthetic:${marker}@unapproved.example.invalid/`}}),()=>new Response('{}',{status:200,headers:{'content-length':'1000'}}),()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{'));c.error(Error(marker));}}),{status:200})];
 for(const response of responses){let calls=0;const t=readOnlyRailwayTransport(()=> 'synthetic-project-token',async(_url,options)=>{calls++;assert.equal(options?.method,'POST');assert.equal(options?.redirect,'error');assert.ok(options?.signal instanceof AbortSignal);return response();});await assert.rejects(t({operation:'project',variables:{id:target.projectId}}),e=>!String(e).includes(marker));assert.equal(calls,1);}
 let calls=0;const t=readOnlyRailwayTransport(()=> 'synthetic-project-token',async()=>{calls++;throw new DOMException(marker,'AbortError');});await assert.rejects(t({operation:'project',variables:{id:target.projectId}}),e=>!String(e).includes(marker));assert.equal(calls,1);
});
test('credential callbacks cannot change already validated Railway request scope',async()=>{
 const request:{operation:'project';variables:{id:string}}={operation:'project',variables:{id:target.projectId}};const t=readOnlyRailwayTransport(()=>{request.variables.id='unapproved';return 'synthetic-project-token';},async(_url,options)=>{assert.equal(JSON.parse(String(options?.body)).variables.id,target.projectId);return new Response(JSON.stringify({data:response()}),{status:200});});await t(request);
});
