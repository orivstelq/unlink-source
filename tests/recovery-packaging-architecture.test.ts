import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
test('AMD64 qualification has a separate exact artifact lock; ARM64 remains the default',async()=>{
 const original=JSON.parse(await readFile('ops/recovery-packaging/images.json','utf8')),candidate=JSON.parse(await readFile('ops/recovery-packaging/amd64-candidate.json','utf8'));
 assert.equal(original.platform,'linux/arm64');assert.equal(candidate.platform,'linux/amd64');assert.notEqual(original.postgres,candidate.postgres);assert.notEqual(original.node,candidate.node);
 for(const key of ['workerArtifact','databaseArtifact'])assert.match(candidate[key],/^sha256:[a-f0-9]{64}$/);
 assert.equal(candidate.buildId,'3e0000000001');assert.match(candidate.imageCveScan,/FAIL/);
});
test('unknown architecture, wrong candidate and execution flags fail before creating owned workspaces',async()=>{
 const before=(await readdir('.tmp')).sort();
 for(const args of [
  ['--confirm-disposable','000000000000','--interruptions','--amd64'],
  ['--confirm-disposable','3e0000000001','--interruptions','--arm64'],
  ['--confirm-disposable','3e0000000001','--interruptions','--amd64','--execute'],
  ['--confirm-disposable','000000000000','--interruptions','--security-arm64'],
  ['--confirm-disposable','000000000000','--interruptions','--security-amd64'],
  ['--confirm-disposable','3e0000000001','--interruptions','--security-unknown'],
  ['--confirm-disposable','000000000000','--interruptions','--noble-arm64'],
  ['--confirm-disposable','000000000000','--interruptions','--noble-amd64'],
  ['--confirm-disposable','3e3000000001','--interruptions','--noble-arm64','--execute'],
 ]){
  const child=spawnSync(process.execPath,['--import','tsx','scripts/recovery-packaging-rehearsal.ts',...args],{encoding:'utf8',env:{PATH:process.env.PATH,NODE_ENV:'test'},timeout:15000});assert.equal(child.status,1);assert.equal(child.stdout,'');assert.match(child.stderr,/AssertionError/);
 }
 const after=(await readdir('.tmp')).sort();
 assert.deepEqual(after.filter(v=>v.startsWith('recovery-package-private-')),before.filter(v=>v.startsWith('recovery-package-private-')));
});


test('remediation profiles keep exact artifact/platform and supported library identity gates',async()=>{
 const r=JSON.parse(await readFile('ops/recovery-packaging/security-candidates.json','utf8'));
 for(const platform of ['linux/arm64','linux/amd64']){const c=r.platforms[platform];assert.equal(c.platform,platform);assert.equal(c.libpqVersion,180007);assert.equal(c.opensslNumeric,'0x30500090');assert.match(c.buildId,/^[a-f0-9]{12}$/);for(const key of ['workerArtifact','databaseArtifact'])assert.match(c[key],/^sha256:[a-f0-9]{64}$/);assert.equal(c.publisherSignatureVerification,'BLOCKED');}
});


test('Noble candidate keeps the existing worker exact ABI and a vendor-fixed XML package',async()=>{
 const {compareDebianVersions}=await import('../scripts/container-vulnerability-triage');
 const noble=JSON.parse(await readFile('ops/recovery-packaging/noble-candidates.json','utf8')),prior=JSON.parse(await readFile('ops/recovery-packaging/security-candidates.json','utf8'));
 for(const platform of ['linux/arm64','linux/amd64']){const c=noble.platforms[platform];assert.equal(c.platform,platform);assert.equal(c.workerArtifact,prior.platforms[platform].workerArtifact);assert.equal(c.workerBuildId,prior.platforms[platform].buildId);assert.notEqual(c.databaseArtifact,prior.platforms[platform].databaseArtifact);assert.match(c.databaseArtifact,/^sha256:[a-f0-9]{64}$/);assert.equal(c.postgres,c.databaseArtifact);assert.equal(c.publisherSignatureVerification,'BLOCKED');
 const lock=(await readFile('ops/recovery-packaging/noble-'+platform.split('/')[1]+'.packages.lock','utf8')).trim().split('\n');assert.ok(lock.every(v=>/^[a-z0-9][a-z0-9+.:~-]*=[0-9][A-Za-z0-9+.:~_-]*$/.test(v)));const version=lock.find(v=>v.startsWith('libxml2:')||v.startsWith('libxml2='))!.split('=')[1];assert.equal(version,c.libxml2Package);assert.ok(compareDebianVersions(version,c.libxml2VendorFixedMinimum)>=0);
 }
});
