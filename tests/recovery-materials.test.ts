import test from 'node:test';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {encryptArchive,archiveChecksum} from '../scripts/backup-archive';
import {inspectRecoveryMaterials} from '../scripts/recovery-materials';
async function fixture(action:(paths:{root:string;artifacts:string;receipt:string;checkpoint:string;witness:string})=>Promise<void>){
 const root=await mkdtemp(resolve('.tmp/recovery-materials-')),artifacts=join(root,'ciphertext'),custody=join(root,'custody'),key=randomBytes(32);
 try{
  await mkdir(artifacts,{mode:0o700});await mkdir(custody,{mode:0o700});const source=join(root,'synthetic.private');await writeFile(source,'synthetic fixture',{mode:0o600});
  const entries=[];for(const name of ['snapshot.enc','ledger.enc','manifest.enc']){await encryptArchive(source,join(artifacts,name),key);entries.push({name,bytes:(await readFile(join(artifacts,name))).length,sha256:await archiveChecksum(join(artifacts,name))});}await rm(source);key.fill(0);
  const now=Date.now(),c={version:1,run:'012345abcdef',sequence:2,previousSha256:'1'.repeat(64),manifestSha256:entries[2].sha256,ledgerSha256:entries[1].sha256,archiveKeyId:'archive-v1',ledgerKeyId:'ledger-v1',issuedAtMs:now,expiresAtMs:now+3600e3};
  const bytes=Buffer.from(JSON.stringify(c)),receipt=join(root,'receipt.json'),checkpoint=join(custody,'checkpoint.json'),witness=join(custody,'head.json');
  await writeFile(receipt,JSON.stringify({version:1,run:c.run,snapshotCompletedAtMs:now,artifacts:entries}),{mode:0o600});await writeFile(checkpoint,bytes,{mode:0o600});await writeFile(witness,JSON.stringify({sequence:2,checkpointSha256:createHash('sha256').update(bytes).digest('hex'),archiveKeyIds:['archive-v1'],ledgerKeyIds:['ledger-v1']}),{mode:0o600});
  await action({root,artifacts,receipt,checkpoint,witness});
 }finally{key.fill(0);await rm(root,{recursive:true,force:true});}
}
test('off-device intake requires exact ciphertext and current independently supplied witness, never claims decryption',()=>fixture(async p=>{
 const r=await inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness);assert.equal(r.status,'INTAKE_VERIFIED_AUTHENTICATION_PENDING');assert.ok(r.requires.includes('archive GCM authentication'));
 await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,join(p.root,'missing.json')));
 const original=await readFile(p.witness,'utf8'),w=JSON.parse(original);
 for(const patch of [{sequence:1},{checkpointSha256:'0'.repeat(64)},{archiveKeyIds:[]},{ledgerKeyIds:[]}]){await writeFile(p.witness,JSON.stringify({...w,...patch}));await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));}await writeFile(p.witness,original);
 const c=JSON.parse(await readFile(p.checkpoint,'utf8'));c.archiveKeyId='a'.repeat(64);const bytes=Buffer.from(JSON.stringify(c));await writeFile(p.checkpoint,bytes);await writeFile(p.witness,JSON.stringify({...w,checkpointSha256:createHash('sha256').update(bytes).digest('hex'),archiveKeyIds:[c.archiveKeyId]}));await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));
}));
test('off-device intake rejects partial, substituted, missing and symlink ciphertext without accepting receipt fields',()=>fixture(async p=>{
 const file=join(p.artifacts,'snapshot.enc'),original=await readFile(file);await writeFile(file,original.subarray(0,-1));await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));
 const corrupt=Buffer.from(original);corrupt[20]^=1;await writeFile(file,corrupt);await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));
 await writeFile(file,Buffer.alloc(original.length));await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));await rm(file);await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));
 const elsewhere=join(p.root,'copy.enc');await writeFile(elsewhere,original,{mode:0o600});await symlink(elsewhere,file);await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));await rm(file);await writeFile(file,original,{mode:0o600});
 const receipt=JSON.parse(await readFile(p.receipt,'utf8'));
 for(const name of ['../private.enc','snapshot.enc']){const bad=structuredClone(receipt);bad.artifacts[1].name=name;await writeFile(p.receipt,JSON.stringify(bad));await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));}
 await writeFile(p.receipt,JSON.stringify({...receipt,password:'synthetic-forbidden-field'}));await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));
}));
test('off-device intake refuses co-packaged freshness and expired but otherwise matching checkpoints',()=>fixture(async p=>{
 const copied=join(p.artifacts,'head.json');await writeFile(copied,await readFile(p.witness),{mode:0o600});await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,copied));
 const c=JSON.parse(await readFile(p.checkpoint,'utf8'));c.issuedAtMs-=7200e3;c.expiresAtMs=Date.now()-1;const receipt=JSON.parse(await readFile(p.receipt,'utf8'));receipt.snapshotCompletedAtMs=c.issuedAtMs;await writeFile(p.receipt,JSON.stringify(receipt));const b=Buffer.from(JSON.stringify(c));await writeFile(p.checkpoint,b);const w=JSON.parse(await readFile(p.witness,'utf8'));w.checkpointSha256=createHash('sha256').update(b).digest('hex');await writeFile(p.witness,JSON.stringify(w));await assert.rejects(inspectRecoveryMaterials(p.artifacts,p.receipt,p.checkpoint,p.witness));
}));


test('intake CLI fails closed with static diagnostics and has no execution mode',()=>{
 const r=spawnSync(process.execPath,['--import','tsx','scripts/recovery-materials.ts','--execute','synthetic-private-path'],{encoding:'utf8',env:{PATH:process.env.PATH,NODE_ENV:'test'},timeout:15000});
 assert.equal(r.status,1);assert.equal(r.stdout,'');assert.match(r.stderr,/RECOVERY_MATERIALS_BLOCKED/);assert.ok(!r.stderr.includes('synthetic-private-path'));
});

test('intake rejects FIFO receipt and ciphertext inputs without waiting for a writer',async()=>{
 for(const field of ['receipt','snapshot'] as const)await fixture(async p=>{
  const file=field==='receipt'?p.receipt:join(p.artifacts,'snapshot.enc');await rm(file);
  const fifo=spawnSync('/usr/bin/mkfifo',['-m','600',file],{encoding:'utf8'});assert.equal(fifo.status,0);
  const child=spawnSync(process.execPath,['--import','tsx','scripts/recovery-materials.ts','--inspect',p.artifacts,p.receipt,p.checkpoint,p.witness],{encoding:'utf8',env:{PATH:process.env.PATH,NODE_ENV:'test'},timeout:5000,killSignal:'SIGKILL'});
  assert.equal(child.error,undefined,'A non-regular custody input must fail instead of blocking open()');
  assert.equal(child.status,1);assert.equal(child.stdout,'');assert.match(child.stderr,/RECOVERY_MATERIALS_BLOCKED/);
 });
});
