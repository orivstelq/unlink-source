import assert from 'node:assert/strict';import test from 'node:test';import {readFileSync} from 'node:fs';import {spawnSync} from 'node:child_process';import {reviewExperiment} from '../scripts/railway-experiment-plan';
const plan=()=>JSON.parse(readFileSync('ops/railway-qualification/experiment.json','utf8'));
test('experiment is a bounded offline proposal and never authorizes provider execution',()=>{
 const r=reviewExperiment(plan());assert.equal(r.preparation,'READY_FOR_AUTHORIZATION');assert.equal(r.authorization,'NOT_GRANTED');assert.equal(r.providerValidation,'NOT_EXECUTED');assert.equal(r.staging,'NO_GO');assert.equal(r.production,'NO_GO');assert.equal(r.invoiceGuarantee,false);assert.equal(r.projected.railwayBeforeTaxUsd,20);assert.equal(r.projected.withReserveAndAgentLimitUsd,25.01);assert.ok(r.projected.meteredUsd<10);
});
test('proposal rejects public ingress, approval injection, unknown resources and unsafe limits',()=>{
 for(const [key,value]of [['publicDatabase',true],['publicApplication',true],['syntheticOnly',false],['priorWorkspaceUsageMustBeZero',false],['durationHours',25],['agentHardLimitUsd',0],['computeHardLimitUsd',35],['approved',true],['subscriptionUsd',0]] as const){assert.throws(()=>reviewExperiment({...plan(),[key]:value}));}
 const duplicate=plan();duplicate.resources[3]=duplicate.resources[0];assert.throws(()=>reviewExperiment(duplicate));
 for(const invalid of [-1,NaN,Infinity,2]){const p=plan();p.resources[0].cpu=invalid;assert.throws(()=>reviewExperiment(p));}
});
test('idle resources retain volume charges and CLI cannot accept credentials or approval flags',()=>{
 const p=plan();for(const r of p.resources)r.hours=0;const r=reviewExperiment(p);assert.equal(r.projected.computeUsd,0);assert.ok(r.projected.volumeUsd>0);assert.equal(r.projected.railwayBeforeTaxUsd,20);
 const output=spawnSync(process.execPath,['--import','tsx','scripts/railway-experiment-plan.ts','--approved=synthetic-private-token'],{encoding:'utf8'});assert.equal(output.status,1);assert.ok(!output.stdout.includes('synthetic-private-token')&&!output.stderr.includes('synthetic-private-token'));
});
