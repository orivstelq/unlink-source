import assert from 'node:assert/strict';import test from 'node:test';import {execFileSync,spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';import {releaseProvenance} from '../scripts/release-provenance';
test('local provenance binds committed source and distinguishes dirty checkout from unverified release',()=>{
 const p=releaseProvenance();assert.equal(p.commit,execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim());assert.match(p.tree,/^[a-f0-9]{40}$/);assert.ok(p.migrationFiles>=67);assert.equal(p.sourceChecksums['package-lock.json'],createHash('sha256').update(execFileSync('git',['show','HEAD:package-lock.json'])).digest('hex'));
 assert.equal(p.workingTree,execFileSync('git',['status','--porcelain=v1'],{encoding:'utf8'}).trim()?'DIRTY':'CLEAN');assert.equal(p.release,'NO_GO');assert.equal(p.databaseChecksums,'NOT_QUERIED');assert.equal(p.artifactDigest,'NOT_ATTESTED_BY_THIS_COMMAND');assert.equal(p.remoteAccess,'NOT_VERIFIED');assert.equal(p.remoteReleaseProtection,'NOT_VERIFIED');
});
test('provenance CLI rejects approval or credential arguments without echoing them',()=>{
 const r=spawnSync(process.execPath,['--import','tsx','scripts/release-provenance.ts','--approve=synthetic-private-token'],{encoding:'utf8'});assert.equal(r.status,1);assert.ok(!r.stdout.includes('synthetic-private-token')&&!r.stderr.includes('synthetic-private-token'));assert.match(r.stderr,/NO_GO/);
});
