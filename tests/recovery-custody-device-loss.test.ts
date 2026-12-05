/** Filesystem-only custody model: not a vault, MFA, physical-device or cloud certification. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash,createHmac} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,stat,copyFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {encryptArchive,decryptArchive,archiveChecksum} from '../scripts/backup-archive';
import {verifyRecoveryCheckpoint,type RecoveryCheckpoint,type RecoveryWitness} from '../scripts/recovery-custody';
import {signS3,OfflineR2Wire} from '../scripts/recovery-r2-storage';

async function custodyWorkspace(){
 await mkdir(resolve('.tmp'),{mode:0o700,recursive:true});
 return mkdtemp(resolve('.tmp/custody-device-loss-'));
}

test('modeled laptop loss recovers encrypted backup and ledger key from a separate custody copy',async()=>{
 const root=await custodyWorkspace(),laptop=join(root,'laptop'),store=join(root,'object-store'),recovery=join(root,'recovery-device'),witnessCopy=join(root,'independent-witness');
 const archiveKey=randomBytes(32),ledgerKey=randomBytes(32),wrappingKey=randomBytes(32);
 try{
  for(const dir of [laptop,store,recovery,witnessCopy])await mkdir(dir,{mode:0o700});
  // The wrapping key represents separately held operator recovery material.
  // It is never copied into the object store or escrow file.
  await writeFile(join(laptop,'escrow.private'),JSON.stringify({archive:archiveKey.toString('hex'),ledger:ledgerKey.toString('hex')}),{mode:0o600});
  await encryptArchive(join(laptop,'escrow.private'),join(recovery,'escrow.enc'),wrappingKey);
  await writeFile(join(laptop,'snapshot.private'),'synthetic recoverable database bytes',{mode:0o600});await encryptArchive(join(laptop,'snapshot.private'),join(store,'snapshot.enc'),archiveKey);
  const payload={version:1,database:'synthetic-model',exportedAt:new Date().toISOString(),entries:[]};
  const signature=createHmac('sha256',ledgerKey).update('ledger-file:'+JSON.stringify(payload)).digest('hex');
  await writeFile(join(laptop,'ledger.private'),JSON.stringify({payload,signature}),{mode:0o600});await encryptArchive(join(laptop,'ledger.private'),join(store,'ledger.enc'),archiveKey);
  const manifest={snapshotSha256:await archiveChecksum(join(store,'snapshot.enc')),ledgerSha256:await archiveChecksum(join(store,'ledger.enc'))};
  await writeFile(join(laptop,'manifest.private'),JSON.stringify(manifest),{mode:0o600});await encryptArchive(join(laptop,'manifest.private'),join(store,'manifest.enc'),archiveKey);
  const now=Date.now(),checkpoint:RecoveryCheckpoint={version:1,run:'012345abcdef',sequence:2,previousSha256:'1'.repeat(64),manifestSha256:await archiveChecksum(join(store,'manifest.enc')),ledgerSha256:manifest.ledgerSha256,archiveKeyId:'archive-v1',ledgerKeyId:'ledger-v1',issuedAtMs:now,expiresAtMs:now+3600e3};
  const bytes=Buffer.from(JSON.stringify(checkpoint)),witness:RecoveryWitness={sequence:2,checkpointSha256:createHash('sha256').update(bytes).digest('hex'),archiveKeyIds:['archive-v1'],ledgerKeyIds:['ledger-v1']};
  await writeFile(join(witnessCopy,'checkpoint.json'),bytes,{mode:0o600});await writeFile(join(witnessCopy,'head.json'),JSON.stringify(witness),{mode:0o600});
  await rm(laptop,{recursive:true});archiveKey.fill(0);ledgerKey.fill(0);await assert.rejects(stat(laptop),{code:'ENOENT'});
  assert.deepEqual((await readdir(store)).sort(),['ledger.enc','manifest.enc','snapshot.enc']);
  await assert.rejects(decryptArchive(join(recovery,'escrow.enc'),join(recovery,'wrong.private'),randomBytes(32)));await assert.rejects(stat(join(recovery,'wrong.private')),{code:'ENOENT'});
  const vault=join(recovery,'vault.private');await decryptArchive(join(recovery,'escrow.enc'),vault,wrappingKey);const recovered=JSON.parse(await readFile(vault,'utf8'));await rm(vault);
  const recoveredArchive=Buffer.from(recovered.archive,'hex'),recoveredLedger=Buffer.from(recovered.ledger,'hex');
  try{
   const expected={run:checkpoint.run,manifestSha256:await archiveChecksum(join(store,'manifest.enc')),ledgerSha256:await archiveChecksum(join(store,'ledger.enc')),snapshotCompletedAtMs:now};
   const restoredWitness=JSON.parse(await readFile(join(witnessCopy,'head.json'),'utf8'));verifyRecoveryCheckpoint(await readFile(join(witnessCopy,'checkpoint.json')),restoredWitness,expected);
   assert.throws(()=>verifyRecoveryCheckpoint(bytes,{...restoredWitness,sequence:3},expected));assert.throws(()=>verifyRecoveryCheckpoint(bytes,undefined,expected));
   await decryptArchive(join(store,'manifest.enc'),join(recovery,'manifest.private'),recoveredArchive);const m=JSON.parse(await readFile(join(recovery,'manifest.private'),'utf8'));assert.equal(m.snapshotSha256,await archiveChecksum(join(store,'snapshot.enc')));
   await decryptArchive(join(store,'snapshot.enc'),join(recovery,'snapshot.private'),recoveredArchive);assert.equal(await readFile(join(recovery,'snapshot.private'),'utf8'),'synthetic recoverable database bytes');
   await decryptArchive(join(store,'ledger.enc'),join(recovery,'ledger.private'),recoveredArchive);const signed=JSON.parse(await readFile(join(recovery,'ledger.private'),'utf8'));
   assert.equal(createHmac('sha256',recoveredLedger).update('ledger-file:'+JSON.stringify(signed.payload)).digest('hex'),signed.signature);
  }finally{recoveredArchive.fill(0);recoveredLedger.fill(0);}
 }finally{archiveKey.fill(0);ledgerKey.fill(0);wrappingKey.fill(0);await rm(root,{recursive:true,force:true});}
});

test('synthetic temporary-credential session header is required by the offline restore authentication model',async()=>{
 const credential={accessKeyId:'SYNTHETIC',secretAccessKey:'synthetic-session-signing-secret',sessionToken:'synthetic-not-a-real-provider-token',version:'fixture-v1',expiresAtMs:Date.now()+60000};
 const wire=new OfflineR2Wire(()=>credential),request=signS3({url:'https://'+'1'.repeat(32)+'.r2.cloudflarestorage.com/synthetic-backups/qualification/012345abcdef/snapshot.enc',method:'GET',headers:{},body:Buffer.alloc(0)},credential);
 assert.ok(request.headers['x-amz-security-token']===credential.sessionToken);
 // A 404 proves fixture authentication completed; no bucket or remote object exists.
 assert.equal((await wire.request(request)).status,404);
 const missing={...request.headers};delete missing['x-amz-security-token'];await assert.rejects(wire.request({...request,headers:missing}));
 await assert.rejects(wire.request({...request,headers:{...request.headers,'x-amz-security-token':'substituted-synthetic-session'}}));
});

test('escrow loss, corruption and rotation preserve fail-closed recovery and retained old backup keys',async()=>{
 const root=await custodyWorkspace(),oldKey=randomBytes(32),newKey=randomBytes(32),wrapping=randomBytes(32);
 try{
  const plain=join(root,'source.private');await writeFile(plain,'synthetic historical backup',{mode:0o600});await encryptArchive(plain,join(root,'old.enc'),oldKey);
  await writeFile(join(root,'bundle.private'),oldKey.toString('hex'),{mode:0o600});await encryptArchive(join(root,'bundle.private'),join(root,'escrow.enc'),wrapping);await rm(join(root,'bundle.private'));await rm(plain);
  await assert.rejects(decryptArchive(join(root,'missing.enc'),plain,wrapping),{code:'ENOENT'});await assert.rejects(stat(plain),{code:'ENOENT'});
  await copyFile(join(root,'escrow.enc'),join(root,'damaged.enc'));const bad=await readFile(join(root,'damaged.enc'));bad[bad.length-1]^=1;await writeFile(join(root,'damaged.enc'),bad,{mode:0o600});await assert.rejects(decryptArchive(join(root,'damaged.enc'),plain,wrapping));await assert.rejects(stat(plain),{code:'ENOENT'});
  await assert.rejects(decryptArchive(join(root,'old.enc'),plain,newKey));await assert.rejects(stat(plain),{code:'ENOENT'});
  // A new encryption key does not make the historical key disposable.
  await decryptArchive(join(root,'escrow.enc'),join(root,'recovered-key.private'),wrapping);const retained=Buffer.from((await readFile(join(root,'recovered-key.private'),'utf8')),'hex');
  try{await rm(join(root,'recovered-key.private'));await decryptArchive(join(root,'old.enc'),plain,retained);assert.equal(await readFile(plain,'utf8'),'synthetic historical backup');}finally{retained.fill(0);}
 }finally{oldKey.fill(0);newKey.fill(0);wrapping.fill(0);await rm(root,{recursive:true,force:true});}
});
