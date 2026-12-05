/** Offline proposal review only. No provider client, credentials or approval input. */
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {rates} from './beta-cost-model';
const keys=['version','plan','region','durationHours','spendCeilingUsd','subscriptionUsd','taxAndDelayReserveUsd','priorWorkspaceUsageMustBeZero','syntheticOnly','publicDatabase','publicApplication','computeAlertUsd','computeHardLimitUsd','agentAlertUsd','agentHardLimitUsd','resources','snapshotGb','pitrGb','egressGb'];
function exact(value:unknown,fields:string[]):asserts value is Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==fields.length||fields.some(k=>!Object.hasOwn(value,k)))throw Error('Invalid experiment shape');
}
function bounded(value:unknown,min:number,max:number):number{if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)throw Error('Invalid bounded experiment allocation');return value;}
const money=(n:number)=>Math.round((n+Number.EPSILON)*100)/100;
export function reviewExperiment(input:unknown){
 exact(input,keys);
 if(input.version!==1||input.plan!=='pro'||input.region!=='us-east4-eqdc4a'||input.subscriptionUsd!==20||input.spendCeilingUsd!==35||input.priorWorkspaceUsageMustBeZero!==true||input.syntheticOnly!==true||input.publicDatabase!==false||input.publicApplication!==false)throw Error('Experiment boundary differs from reviewed proposal');
 const hours=bounded(input.durationHours,1,24),reserve=bounded(input.taxAndDelayReserveUsd,5,10);
 if(input.computeAlertUsd!==5||input.computeHardLimitUsd!==10||input.agentAlertUsd!==.01||input.agentHardLimitUsd!==.01)throw Error('Usage controls differ from reviewed proposal');
 if(!Array.isArray(input.resources)||input.resources.length!==4)throw Error('Exact owned resource inventory required');
 const roles=new Set(['application','postgres','maintenance','restore']);let compute=0,volumes=0;
 for(const resource of input.resources){
  exact(resource,['role','cpu','memoryGb','hours','volumeGb']);
  if(typeof resource.role!=='string'||!roles.delete(resource.role))throw Error('Duplicate or unknown resource');
  const cpu=bounded(resource.cpu,.1,1),memory=bounded(resource.memoryGb,.25,1),active=bounded(resource.hours,0,hours),volume=bounded(resource.volumeGb,0,10);
  if((resource.role==='application'||resource.role==='maintenance')&&volume!==0)throw Error('No application/maintenance persistent volume');
  if((resource.role==='postgres'||resource.role==='restore')&&volume!==10)throw Error('Reviewed SQL volume required');
  compute+=active*3600*(memory*rates.ramSecond+cpu*rates.cpuSecond);
  // Conservatively charge every allocated volume for the whole experiment, including downtime.
  volumes+=volume*.15*hours/rates.hours;
 }
 const snapshots=bounded(input.snapshotGb,0,2)*.15*hours/rates.hours;
 const pitr=Math.ceil(bounded(input.pitrGb,0,5))*.015*hours/rates.hours;
 const network=bounded(input.egressGb,0,2)*rates.egressGb;
 const metered=compute+volumes+snapshots+pitr+network;
 if(metered>10||20+.01+reserve>35)throw Error('Proposed budget does not fit');
 return {scope:'offline-experiment-preparation',preparation:'READY_FOR_AUTHORIZATION',authorization:'NOT_GRANTED',providerValidation:'NOT_EXECUTED',staging:'NO_GO',production:'NO_GO',
  projected:{computeUsd:money(compute),volumeUsd:money(volumes+snapshots),pitrUsd:money(pitr),egressUsd:money(network),meteredUsd:money(metered),
   railwayBeforeTaxUsd:money(Math.max(20,metered)),withReserveAndAgentLimitUsd:money(Math.max(20,metered)+reserve+.01)},
  invoiceGuarantee:false,technicalBlockers:['application cloud routing/startup preflight unchanged','PITR versus immutable patch policy requires review','actual provider isolation, CA renewal and recovery unverified'],
  requiredHumanApprovals:['account and Pro plan/region','35 USD whole-period total including subscription and taxes','verified compute and separate agent limits','named operators and MFA','exact synthetic-only resources','cleanup and billing ownership']};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{if(process.argv.length!==2)throw Error();console.log(JSON.stringify(reviewExperiment(JSON.parse(readFileSync('ops/railway-qualification/experiment.json','utf8'))),null,2));}
 catch{console.error(JSON.stringify({preparation:'BLOCKED',authorization:'NOT_GRANTED',staging:'NO_GO',production:'NO_GO',reason:'Experiment proposal failed offline validation'}));process.exitCode=1;}
}
