import assert from 'node:assert/strict';
import test from 'node:test';
import {betaScenarios,estimateBeta} from '../scripts/beta-cost-model';
test('planning distinguishes registered accounts and daily active members and never approves release',()=>{
 const tiny=estimateBeta(betaScenarios.tiny);assert.equal(tiny.lineItems.railway,5);assert.equal(tiny.lineItems.supabase,30.04);assert.equal(tiny.budgetOnlyFits,true);assert.equal(tiny.release,'NO_GO');assert.equal(tiny.providerCompatibility,'NOT_VERIFIED');
 assert.equal(estimateBeta(betaScenarios.tiny,'pro').budgetOnlyFits,false);assert.equal(estimateBeta(betaScenarios.hundredMembers).budgetOnlyFits,false);assert.equal(estimateBeta(betaScenarios.fiveHundredDau).budgetOnlyFits,false);
});
test('included credits are not billed twice and object operations round by billing unit',()=>{
 const base={...betaScenarios.tiny,averageAppGb:0,averageCpuCores:0,appEgressGb:0,objectsGb:10,classA:1e6,classB:10e6};
 assert.equal(estimateBeta(base).lineItems.railway,5);assert.equal(estimateBeta(base,'pro').lineItems.railway,20);assert.equal(estimateBeta(base).lineItems.r2,0);
 assert.equal(estimateBeta({...base,objectsGb:10.1,classA:1000001,classB:10000001}).lineItems.r2,4.88);
});
test('email daily limits and database overages remain visible instead of forcing the budget',()=>{
 assert.equal(estimateBeta({...betaScenarios.tiny,peakEmailsDay:101}).lineItems.email,20);
 assert.equal(estimateBeta({...betaScenarios.tiny,emails:50001}).lineItems.email,20.9);
 assert.equal(estimateBeta({...betaScenarios.tiny,databaseGb:16,databaseEgressGb:300}).lineItems.supabase,35.54);
});
test('invalid or misleading planning inputs fail without reading credentials or calling providers',()=>{
 assert.throws(()=>estimateBeta({} as typeof betaScenarios.tiny),/usage shape/);
 for(const value of [-1,Infinity,NaN,1e10])assert.throws(()=>estimateBeta({...betaScenarios.tiny,averageAppGb:value}),/bounded usage/);
 assert.throws(()=>estimateBeta({...betaScenarios.tiny,dailyActive:26}),/subset/);assert.throws(()=>estimateBeta({...betaScenarios.tiny,dailyActive:.5}),/integer/);
});

test('review-only runtime manifest cannot approve deployment or introduce maintenance credentials',async()=>{
 const {readFileSync}=await import('node:fs');const {parse}=await import('dotenv');const {stagingPreflight}=await import('../scripts/staging-preflight-policy');
 const env=parse(readFileSync('ops/staging-plan/runtime.env.example'));const result=stagingPreflight(env);assert.equal(result.readiness,'NO_GO');
 for(const id of ['staging_routing','private_media','linux_worker','operator_mfa'])assert.equal(result.checks.find(c=>c.id===id)?.status,'BLOCKED');
 assert.equal(result.checks.find(c=>c.id==='secret_separation')?.status,'CONFIG_ONLY');
 for(const [key,value]of Object.entries(env))if(key.endsWith('_DATABASE_URL')){const u=new URL(value);assert.ok(u.hostname.endsWith('.invalid'));assert.ok(u.password.startsWith('REPLACE_'));assert.equal(u.searchParams.get('sslmode'),'verify-full');}
 assert.ok(!Object.keys(env).some(k=>k.startsWith('NEXT_PUBLIC_')||/OWNER|MIGRATION|ADMIN|RETENTION|MEDIAWORKER|DOCKER|LEDGER/.test(k)));
});
