/** Same-platform private SQL planning; published rates, unverified allocations. */
import {pathToFileURL} from 'node:url';
import {betaScenarios,estimateBeta,rates,type BetaUsage} from './beta-cost-model';
export type PrivateUsage={base:BetaUsage;database:{memoryGb:number;cpuCores:number;volumeGb:number;snapshotGb:number;pitrGb:number;archiveUploadGb:number};backup:{memoryGbHours:number;cpuCoreHours:number;storedGb:number;uploadGb:number};staging:{memoryGb:number;cpuCores:number;volumeGb:number;pitrGb:number;archiveUploadGb:number}};
const money=(v:number)=>Math.round((v+Number.EPSILON)*100)/100;
export function estimatePrivate(usage:PrivateUsage,plan:'hobby'|'pro'='hobby'){
 const baseline=estimateBeta(usage.base,plan);const db=usage.database,b=usage.backup,s=usage.staging;
 const shapes={database:['memoryGb','cpuCores','volumeGb','snapshotGb','pitrGb','archiveUploadGb'],backup:['memoryGbHours','cpuCoreHours','storedGb','uploadGb'],staging:['memoryGb','cpuCores','volumeGb','pitrGb','archiveUploadGb']};
 for(const key of ['database','backup','staging'] as const){const entries=Object.entries(usage[key]);if(entries.length!==shapes[key].length||shapes[key].some(k=>!Object.hasOwn(usage[key],k))||entries.some(([,v])=>!Number.isFinite(v)||v<0||v>1e6))throw Error('Invalid bounded private-service usage');}
 const seconds=rates.hours*3600,compute=(gb:number,cpu:number)=>seconds*(gb*rates.ramSecond+cpu*rates.cpuSecond);
 const underlying={application:compute(usage.base.averageAppGb,usage.base.averageCpuCores),database:compute(db.memoryGb,db.cpuCores),volumes:(db.volumeGb+db.snapshotGb+s.volumeGb)*.15,
  pitrStorage:Math.ceil(db.pitrGb+s.pitrGb)*.015,backupJob:b.memoryGbHours*3600*rates.ramSecond+b.cpuCoreHours*3600*rates.cpuSecond,
  network:(usage.base.appEgressGb+db.archiveUploadGb+b.uploadGb+s.archiveUploadGb)*rates.egressGb,staging:compute(s.memoryGb,s.cpuCores)};
 const metered=Object.values(underlying).reduce((a,b)=>a+b,0),railway=Math.max(plan==='hobby'?5:20,metered);
 // Archive R2 is independent from Railway; conservatively allocate no second free tier.
 const external={mediaR2:baseline.lineItems.r2,email:baseline.lineItems.email,independentArchiveStorage:Math.ceil(b.storedGb)*.015,domainEstimate:usage.base.domainReserveUsd};
 const total=railway+Object.values(external).reduce((a,b)=>a+b,0),reserved=total+usage.base.unknownReserveUsd;
 return {plan,hobbyVolumeEligible:db.volumeGb<=5&&s.volumeGb<=5,underlying:Object.fromEntries(Object.entries(underlying).map(([k,v])=>[k,money(v)])),railwayMeteredUsd:money(metered),railwayBilledUsd:money(railway),external,pretaxUsd:money(total),withReserveUsd:money(reserved),withinBudget:reserved<=50,release:'NO_GO',providerTested:false};
}
export const privateScenarios:Record<string,PrivateUsage>={
 A:{base:betaScenarios.tiny,database:{memoryGb:.5,cpuCores:.02,volumeGb:5,snapshotGb:1,pitrGb:5,archiveUploadGb:5},backup:{memoryGbHours:10,cpuCoreHours:3,storedGb:2,uploadGb:14.4},staging:{memoryGb:.5,cpuCores:.02,volumeGb:2,pitrGb:1,archiveUploadGb:1}},
 B:{base:betaScenarios.hundredMembers,database:{memoryGb:.75,cpuCores:.05,volumeGb:10,snapshotGb:3,pitrGb:15,archiveUploadGb:15},backup:{memoryGbHours:30,cpuCoreHours:10,storedGb:6,uploadGb:72},staging:{memoryGb:.5,cpuCores:.02,volumeGb:2,pitrGb:1,archiveUploadGb:1}},
 C:{base:betaScenarios.fiveHundredDau,database:{memoryGb:1.5,cpuCores:.2,volumeGb:40,snapshotGb:10,pitrGb:60,archiveUploadGb:60},backup:{memoryGbHours:90,cpuCoreHours:30,storedGb:54,uploadGb:720},staging:{memoryGb:.5,cpuCores:.02,volumeGb:2,pitrGb:1,archiveUploadGb:1}},
};
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const scenarios=Object.fromEntries(Object.entries(privateScenarios).map(([name,u])=>[name,{usage:u,hobby:estimatePrivate(u),pro:estimatePrivate(u,'pro')}]));
 console.log(JSON.stringify(scenarios,null,2));
}
