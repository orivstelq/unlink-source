/** Railway-specific preparation. Public resource IDs are routing constraints, never authorization. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {rates} from './beta-cost-model';
import {requireLiveCertificate, type CertificateObservation} from './postgres-certificate-rehearsal';
export const candidateImage='ghcr.io/ncontiero/postgres-ssl@sha256:adb3c9aa16cb7af036e638b163e3b8912971e4c6dff11392fdef04427250086a';
export const target=Object.freeze({projectId:'00000000-0000-4000-8000-000000000001',environmentId:'00000000-0000-4000-8000-000000000002',environmentName:'qualification'});
export type RecoveryPlan={version:1;projectId:string;environmentId:string;environmentName:string;region:string;durationHours:number;emergencyHours:number;experimentCeilingUsd:number;monthlyCeilingUsd:number;taxAndDelayReserveUsd:number;externalStorageReserveUsd:number;egressGb:number;databaseImage:string;platform:'linux/amd64';imageProvenanceApproved:boolean;workerImage:string|null;externalDestination:string|null;custodyApproval:string|null;executionAuthorization:null};
const fields=['version','projectId','environmentId','environmentName','region','durationHours','emergencyHours','experimentCeilingUsd','monthlyCeilingUsd','taxAndDelayReserveUsd','externalStorageReserveUsd','egressGb','databaseImage','platform','imageProvenanceApproved','workerImage','externalDestination','custodyApproval','executionAuthorization'];
export function parseRecoveryPlan(value:unknown):RecoveryPlan{
 assert.ok(value&&typeof value==='object'&&!Array.isArray(value));const v=value as Record<string,unknown>;
 assert.deepEqual(Object.keys(v).sort(),[...fields].sort());assert.equal(v.version,1);
 for(const [key,expected] of Object.entries(target))assert.equal(v[key],expected,'Unapproved Railway target');
 assert.equal(v.region,'us-east4-eqdc4a');assert.equal(v.platform,'linux/amd64');
 for(const [key,min,max]of [['durationHours',1,2],['emergencyHours',2,24],['experimentCeilingUsd',1,35],['monthlyCeilingUsd',50,50],['taxAndDelayReserveUsd',5,10],['externalStorageReserveUsd',1,5],['egressGb',0,.25]] as const){assert.equal(typeof v[key],'number');assert.ok(Number.isFinite(v[key])&&Number(v[key])>=min&&Number(v[key])<=max);}
 assert.ok(Number(v.emergencyHours)>=Number(v.durationHours));
 assert.equal(v.databaseImage,candidateImage,'Unreviewed image substitution');
 assert.equal(typeof v.imageProvenanceApproved,'boolean');
 assert.ok(v.workerImage===null||typeof v.workerImage==='string'&&/^ghcr\.io\/[a-z0-9/-]+@sha256:[a-f0-9]{64}$/.test(v.workerImage));
 // No credential-bearing URLs. A destination still needs separate account/bucket authorization.
 if(v.externalDestination!==null){const u=new URL(String(v.externalDestination));assert.equal(u.protocol,'https:');assert.ok(!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/');assert.ok(!u.hostname.endsWith('.railway.internal')&&!['localhost','127.0.0.1'].includes(u.hostname));}
 assert.ok(v.custodyApproval===null||typeof v.custodyApproval==='string'&&/^review-[a-f0-9]{16}$/.test(v.custodyApproval));
 assert.equal(v.executionAuthorization,null,'A saved plan cannot authorize spending');
 return v as RecoveryPlan;
}
export function recoveryCost(plan:RecoveryPlan,hours=plan.emergencyHours){
 parseRecoveryPlan(plan);assert.ok(Number.isFinite(hours)&&hours>=1&&hours<=24);
 // At most two 1GB/1CPU DBs plus one .5GB/.5CPU worker concurrently.
 // Count both sequential worker jobs for the full window: conservative overestimate.
 const compute=hours*3600*(3*rates.ramSecond+3*rates.cpuSecond),volumes=2*.5*.15*hours/rates.hours,network=plan.egressGb*rates.egressGb;
 return {hours,computeUsd:compute,volumesUsd:volumes,networkUsd:network,meteredUsd:compute+volumes+network,externalReserveUsd:plan.externalStorageReserveUsd,invoiceGuarantee:false};
}
export const actionNames=['create-source','create-source-volume','create-backup-worker','backup-and-upload','remove-backup-worker','source-unavailable','create-restore','create-restore-volume','create-restore-worker','retrieve-and-restore','validate','cleanup'] as const;
export type RecoveryAction=typeof actionNames[number];
export function recoveryActionPlan(plan:RecoveryPlan,run:string){
 assert.match(run,/^[a-f0-9]{12}$/);
 return {provider:'Railway',mode:'PLAN_ONLY',authorization:'NOT_GRANTED',cloudExecution:'DISABLED',staging:'NO_GO',production:'NO_GO',run,
  target,resources:{peakServices:3,totalServiceCreations:4,volumes:2,volumeGbEach:.5,offPlatformBucketsToCreate:0,publicEndpoints:0},
  allocations:[{role:'source',name:`unlink-source-${run}`,cpu:1,memoryGb:1,volumeGb:.5},{role:'restore',name:`unlink-restore-${run}`,cpu:1,memoryGb:1,volumeGb:.5},{role:'backup-worker',name:`unlink-backup-${run}`,cpu:.5,memoryGb:.5,volumeGb:0},{role:'restore-worker',name:`unlink-retrieve-${run}`,cpu:.5,memoryGb:.5,volumeGb:0}],
  proposedHours:plan.durationHours,emergencyHours:plan.emergencyHours,cost:recoveryCost(plan),
  actions:actionNames.map((name,index)=>({index,name,operationKey:`${run}:${name}`,requiresAuthorization:true})),
  workerIsolation:'destroy backup worker; create a new restore worker without source credentials or source filesystem',
  image:plan.databaseImage,imageProvenanceApproved:plan.imageProvenanceApproved};
}
export type ProviderSnapshot={projectId:string|null;environmentId:string|null;environmentName:string|null;plan:'free'|'trial'|'hobby'|'pro'|'unknown';servicesAvailable:number|null;volumesAvailable:number|null;maxVolumeGb:number|null;outboundHttps:boolean|null;periodSpentUsd:number|null;pendingUsd:number|null;subscriptionRemainingUsd:number|null;otherMonthlyCommitmentsUsd:number|null;spendingControlsVerified:boolean;individualMfaOperator:boolean;credentialsReady:boolean;emptyEnvironment:boolean;observedAtMs:number};
export function preflightRecovery(plan:RecoveryPlan,s:ProviderSnapshot,now=Date.now()){
 parseRecoveryPlan(plan);
 const blockers:string[]=[];const require=(ok:boolean,reason:string)=>{if(!ok)blockers.push(reason);};
 require(s.projectId===target.projectId&&s.environmentId===target.environmentId&&s.environmentName===target.environmentName,'provider-target-unverified-or-production');
 require(Number.isFinite(s.observedAtMs)&&s.observedAtMs<=now&&now-s.observedAtMs<=15*60e3,'stale-or-future-provider-observation');
 require(['trial','hobby','pro'].includes(s.plan),'account-plan-unknown');require(s.plan!=='free','free-one-volume-limit');
 require(s.servicesAvailable!==null&&Number.isSafeInteger(s.servicesAvailable)&&s.servicesAvailable>=3,'service-capacity');require(s.volumesAvailable!==null&&Number.isSafeInteger(s.volumesAvailable)&&s.volumesAvailable>=2,'volume-capacity');require(s.maxVolumeGb!==null&&Number.isFinite(s.maxVolumeGb)&&s.maxVolumeGb>=.5,'volume-size');
 require(s.outboundHttps===true,'outbound-https-unverified');require(s.emptyEnvironment===true,'preexisting-environment-resources');require(s.spendingControlsVerified===true,'spending-controls-unverified');require(s.individualMfaOperator===true,'operator-mfa-unverified');require(s.credentialsReady===true,'temporary-credentials-unverified');
 require(plan.imageProvenanceApproved,'image-provenance-unapproved');require(plan.workerImage!==null,'worker-image-unreviewed');require(plan.externalDestination!==null,'off-platform-destination-unapproved');require(plan.custodyApproval!==null,'checkpoint-key-custody-unapproved');
 const numbers=[s.periodSpentUsd,s.pendingUsd,s.subscriptionRemainingUsd,s.otherMonthlyCommitmentsUsd];
 require(numbers.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0),'billing-unknown');
 const estimated= numbers.every(n=>n!==null&&Number.isFinite(n)&&n>=0) ? s.periodSpentUsd!+s.pendingUsd!+s.subscriptionRemainingUsd!+recoveryCost(plan).meteredUsd+plan.externalStorageReserveUsd+plan.taxAndDelayReserveUsd : null;
 require(estimated!==null&&estimated<=plan.experimentCeilingUsd,'experiment-budget');require(estimated!==null&&estimated+s.otherMonthlyCommitmentsUsd!<=plan.monthlyCeilingUsd,'monthly-budget');
 return {status:blockers.length?'NO_GO':'TECHNICAL_PREFLIGHT_ONLY',blockers,estimatedWholePeriodUsd:estimated,authorization:'NOT_GRANTED',cloudExecution:'DISABLED'};
}
export function requireCloudAuthorization():never{
 // Deliberate hard boundary. No live transport/capability is shipped, and no token,
 // CLI flag, JSON approval, trial credit or environment variable unlocks one.
 throw new Error('CLOUD_EXECUTION_DISABLED: separate owner authorization, approved custody/images and reviewed live transport required');
}
export function planHash(plan:RecoveryPlan){return createHash('sha256').update(JSON.stringify(plan)).digest('hex');}
export function verifyRecoveryPeer(expected:CertificateObservation,live:{fingerprint:string;encrypted:boolean;authorized:boolean;reused:boolean;hostname:string;caFingerprint:string},hostname:string,caFingerprint:string){
 assert.match(hostname,/^[a-z0-9-]+\.railway\.internal$/);assert.equal(live.hostname,hostname,'Exact private hostname required');assert.equal(live.caFingerprint,caFingerprint,'Expected independent CA identity required');requireLiveCertificate(expected,live);
}
