/** Offline planning arithmetic, not a billing quote or deployment approval. */
import {pathToFileURL} from 'node:url';
export type BetaUsage={
 registered:number;dailyActive:number;averageAppGb:number;averageCpuCores:number;
 appEgressGb:number;databaseGb:number;databaseEgressGb:number;objectsGb:number;
 classA:number;classB:number;emails:number;peakEmailsDay:number;
 backupReserveUsd:number;domainReserveUsd:number;unknownReserveUsd:number;
};
// Official rates retrieved 2026-11-18; see docs/beta-staging-architecture.md.
export const rates={hours:730,ramSecond:.00000386,cpuSecond:.00000772,egressGb:.05,
 databasePro:25,smallHour:.0206,computeCredit:10,databaseIncludedGb:8,databaseExtraGb:.125,
 databaseIncludedEgressGb:250,databaseExtraEgressGb:.09,
 objectIncludedGb:10,objectGb:.015,classAIncluded:1e6,classARate:4.5,classBIncluded:10e6,classBRate:.36} as const;
const usageKeys=['registered','dailyActive','averageAppGb','averageCpuCores','appEgressGb','databaseGb','databaseEgressGb','objectsGb','classA','classB','emails','peakEmailsDay','backupReserveUsd','domainReserveUsd','unknownReserveUsd'] as const;
const excess=(n:number,included:number)=>Math.max(0,n-included);
const money=(n:number)=>Math.round((n+Number.EPSILON)*100)/100;
export function estimateBeta(usage:BetaUsage,plan:'hobby'|'pro'='hobby'){
 if(Object.keys(usage).length!==usageKeys.length||usageKeys.some(k=>!Object.hasOwn(usage,k)))throw new Error('Invalid usage shape');
 for(const [key,value]of Object.entries(usage))if(!Number.isFinite(value)||value<0||value>1e9)throw new Error('Invalid bounded usage: '+key);
 if(!Number.isInteger(usage.registered)||!Number.isInteger(usage.dailyActive)||usage.dailyActive>usage.registered)throw new Error('DAU must be an integer subset of registered members');
 if(!['hobby','pro'].includes(plan))throw new Error('Unsupported plan');
 const seconds=rates.hours*3600;
 const app=usage.averageAppGb*seconds*rates.ramSecond+usage.averageCpuCores*seconds*rates.cpuSecond+usage.appEgressGb*rates.egressGb;
 const lineItems={railway:Math.max(plan==='hobby'?5:20,app),supabase:rates.databasePro+excess(rates.smallHour*rates.hours,rates.computeCredit)+excess(usage.databaseGb,rates.databaseIncludedGb)*rates.databaseExtraGb+excess(usage.databaseEgressGb,rates.databaseIncludedEgressGb)*rates.databaseExtraEgressGb,
 r2:Math.ceil(excess(usage.objectsGb,rates.objectIncludedGb))*rates.objectGb+Math.ceil(excess(usage.classA,rates.classAIncluded)/1e6)*rates.classARate+Math.ceil(excess(usage.classB,rates.classBIncluded)/1e6)*rates.classBRate,
 email:usage.emails<=3000&&usage.peakEmailsDay<=100?0:20+Math.ceil(excess(usage.emails,50000)/1000)*.9,
 independentBackupEstimate:usage.backupReserveUsd,domainEstimate:usage.domainReserveUsd};
 const pretax=Object.values(lineItems).reduce((a,b)=>a+b,0),reserved=pretax+usage.unknownReserveUsd;
 return {plan,lineItems:Object.fromEntries(Object.entries(lineItems).map(([k,v])=>[k,money(v)])),pretaxUsd:money(pretax),withUnknownReserveUsd:money(reserved),budgetOnlyFits:reserved<=50,marginUsd:money(50-reserved),release:'NO_GO' as const,providerCompatibility:'NOT_VERIFIED' as const};
}
export const betaScenarios:Record<string,BetaUsage>={
 tiny:{registered:25,dailyActive:15,averageAppGb:.25,averageCpuCores:.02,appEgressGb:5,databaseGb:1,databaseEgressGb:5,objectsGb:.5,classA:1000,classB:100000,emails:200,peakEmailsDay:50,backupReserveUsd:4,domainReserveUsd:1.5,unknownReserveUsd:5},
 hundredMembers:{registered:100,dailyActive:35,averageAppGb:.5,averageCpuCores:.05,appEgressGb:30,databaseGb:4,databaseEgressGb:30,objectsGb:2,classA:10000,classB:1000000,emails:800,peakEmailsDay:80,backupReserveUsd:8,domainReserveUsd:1.5,unknownReserveUsd:5},
 fiveHundredDau:{registered:1500,dailyActive:500,averageAppGb:1,averageCpuCores:.2,appEgressGb:400,databaseGb:16,databaseEgressGb:300,objectsGb:20,classA:100000,classB:12000000,emails:1800,peakEmailsDay:90,backupReserveUsd:45,domainReserveUsd:1.5,unknownReserveUsd:5},
};
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 console.log(JSON.stringify({scope:'offline-estimates-2026-11-18',staging:'NO_GO',production:'NO_GO',scenarios:Object.fromEntries(Object.entries(betaScenarios).map(([name,usage])=>[name,{usage,hobby:estimateBeta(usage),pro:estimateBeta(usage,'pro')}]))},null,2));
}
