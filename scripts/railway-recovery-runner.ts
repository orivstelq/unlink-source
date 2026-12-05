/** Plan-only by default. No live provider SDK, fetch, credential reader or deployment path. */
import {readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {parseRecoveryPlan,recoveryActionPlan,preflightRecovery,requireCloudAuthorization,target,type ProviderSnapshot} from './railway-recovery-policy';
import {RecoveryJournal,MockRailwayRecovery,RailwayRecoveryController} from './railway-recovery-controller';
export const unknownProviderSnapshot:ProviderSnapshot={projectId:null,environmentId:null,environmentName:null,plan:'unknown',servicesAvailable:null,volumesAvailable:null,maxVolumeGb:null,outboundHttps:null,periodSpentUsd:null,pendingUsd:null,subscriptionRemainingUsd:null,otherMonthlyCommitmentsUsd:null,spendingControlsVerified:false,individualMfaOperator:false,credentialsReady:false,emptyEnvironment:false,observedAtMs:0};
export async function recoveryCli(args:string[]){
 if(args.length>1||args.length===1&&!['plan','simulate','execute'].includes(args[0]))throw Error('INVALID_COMMAND');
 const plan=parseRecoveryPlan(JSON.parse(await readFile('ops/railway-qualification/recovery.json','utf8'))),run=randomBytes(6).toString('hex');
 if(args[0]==='execute')requireCloudAuthorization();
 const prepared=recoveryActionPlan(plan,run),preflight=preflightRecovery(plan,unknownProviderSnapshot);
 if(args[0]!=='simulate')return {prepared,preflight,liveIntegration:'NOT TESTED'};
 // Explicitly synthetic assumptions only, never saved as real approvals/capacity.
 const fixture={...plan,imageProvenanceApproved:true,workerImage:'ghcr.io/example/fixture@sha256:'+'1'.repeat(64),externalDestination:'https://backup.example.invalid',custodyApproval:'review-'+'1'.repeat(16)};
 const snapshot:ProviderSnapshot={...target,plan:'trial',servicesAvailable:3,volumesAvailable:2,maxVolumeGb:.5,outboundHttps:true,periodSpentUsd:0,pendingUsd:0,subscriptionRemainingUsd:0,otherMonthlyCommitmentsUsd:0,spendingControlsVerified:true,individualMfaOperator:true,credentialsReady:true,emptyEnvironment:true,observedAtMs:Date.now()};
 const journal=await RecoveryJournal.create(fixture,run),provider=new MockRailwayRecovery(snapshot),controller=new RailwayRecoveryController(fixture,journal,provider);
 let completed=false;try{await controller.run();completed=true;}finally{const cleanup=await controller.cleanup();if(cleanup.status!=='PASS')throw Error('LOCAL_CLEANUP_BLOCKED');}
 return {mode:'LOCAL_MOCK_SIMULATION',completed,journal:journal.directory,cloudIntegration:'NOT TESTED',realAuthorization:'NOT_GRANTED',realPreflight:preflight.status,mockedResourcesRemaining:provider.inventory().length,staging:'NO_GO',production:'NO_GO'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 recoveryCli(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result,null,2))).catch(()=>{console.error(JSON.stringify({status:'BLOCKED',authorization:'NOT_GRANTED',cloudExecution:'DISABLED',reason:'Command, approval, configuration or local simulation check failed; no live provider transport is present'}));process.exitCode=1;});
}
