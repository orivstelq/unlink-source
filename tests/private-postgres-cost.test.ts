import assert from 'node:assert/strict';import test from 'node:test';
import {estimatePrivate,privateScenarios} from '../scripts/private-postgres-cost';
test('same-platform model bills one workspace minimum including app, SQL, jobs and isolated staging',()=>{
 const r=estimatePrivate(privateScenarios.A);assert.ok(r.underlying.database>0&&r.underlying.staging>0);assert.equal(r.railwayBilledUsd,r.railwayMeteredUsd);assert.equal(r.release,'NO_GO');assert.equal(r.providerTested,false);
 const zero=JSON.parse(JSON.stringify(privateScenarios.A));for(const group of ['database','backup','staging'])for(const k of Object.keys(zero[group]))zero[group][k]=0;zero.base.averageAppGb=0;zero.base.averageCpuCores=0;zero.base.appEgressGb=0;
 assert.equal(estimatePrivate(zero).railwayBilledUsd,5);assert.equal(estimatePrivate(zero,'pro').railwayBilledUsd,20);
});
test('WAL, independent backup upload and persistent storage are charged even with idle compute',()=>{
 const a=estimatePrivate(privateScenarios.A),b=estimatePrivate({...privateScenarios.A,backup:{...privateScenarios.A.backup,uploadGb:114.4}});assert.equal(Math.round((b.railwayMeteredUsd-a.railwayMeteredUsd)*100),500);assert.ok(a.underlying.volumes>0&&a.underlying.pitrStorage>0&&a.external.independentArchiveStorage>0);
 assert.equal(estimatePrivate(privateScenarios.C).withinBudget,false);assert.equal(estimatePrivate(privateScenarios.B).hobbyVolumeEligible,false);assert.equal(estimatePrivate(privateScenarios.A).hobbyVolumeEligible,true);
});
test('private cost inputs reject invalid, missing and unbounded allocations',()=>{
 for(const bad of [-1,Infinity,NaN,1e7])assert.throws(()=>estimatePrivate({...privateScenarios.A,database:{...privateScenarios.A.database,memoryGb:bad}}));
 assert.throws(()=>estimatePrivate({...privateScenarios.A,backup:{} as typeof privateScenarios.A.backup}));
});
