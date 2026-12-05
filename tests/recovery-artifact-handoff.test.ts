import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,stat,readdir,symlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {LocalEncryptedArtifactStore,type ArtifactName} from '../scripts/recovery-artifact-handoff';
import {encryptArchive,decryptArchive} from '../scripts/backup-archive';
test('independent store accepts ciphertext only, retrieves after source copy removal and authenticates before use',async()=>{
 const root=await mkdtemp(resolve('.tmp/railway-artifact-test-')),store=await LocalEncryptedArtifactStore.create(),key=randomBytes(32);
 try{
  const plain=join(root,'source'),cipher=join(root,'archive'),restored=join(root,'restored');await writeFile(plain,'synthetic backup only',{mode:0o600});await encryptArchive(plain,cipher,key);
  await assert.rejects(store.put('snapshot.enc',Buffer.from('plaintext')));
  const receipt=await store.put('snapshot.enc',await readFile(cipher));await assert.rejects(store.put('snapshot.enc',await readFile(cipher)),{code:'EEXIST'});
  await rm(plain);await rm(cipher);await store.retrieve(receipt,cipher);await decryptArchive(cipher,restored,key);assert.equal(await readFile(restored,'utf8'),'synthetic backup only');
  await assert.rejects(decryptArchive(cipher,join(root,'wrong-key'),randomBytes(32)));await assert.rejects(stat(join(root,'wrong-key')),{code:'ENOENT'});
  const damaged=await readFile(join(store.directory,'snapshot.enc'));damaged[damaged.length-20]^=1;await writeFile(join(store.directory,'snapshot.enc'),damaged);
  await assert.rejects(store.retrieve(receipt,join(root,'corrupt')));await rm(join(store.directory,'snapshot.enc'));await assert.rejects(store.retrieve(receipt,join(root,'missing')),{code:'ENOENT'});
 }finally{await store.cleanup();await rm(root,{recursive:true,force:true});}
});
test('partial handoff and symlink substitution publish nothing and retrieval never overwrites an existing file',async()=>{
 const root=await mkdtemp(resolve('.tmp/railway-artifact-test-')),store=await LocalEncryptedArtifactStore.create();
 try{
  const plain=join(root,'plain'),cipher=join(root,'cipher'),destination=join(root,'destination');
  await writeFile(plain,'synthetic transfer',{mode:0o600});await encryptArchive(plain,cipher,randomBytes(32));
  const bytes=await readFile(cipher),receipt=await store.put('snapshot.enc',bytes);
  await writeFile(destination,'preserve',{mode:0o600});await assert.rejects(store.retrieve(receipt,destination),{code:'EEXIST'});assert.equal(await readFile(destination,'utf8'),'preserve');await rm(destination);
  await writeFile(join(store.directory,'snapshot.enc'),bytes.subarray(0,-1));await assert.rejects(store.retrieve(receipt,destination));await assert.rejects(stat(destination),{code:'ENOENT'});
  await rm(join(store.directory,'snapshot.enc'));await symlink(cipher,join(store.directory,'snapshot.enc'));
  await assert.rejects(store.retrieve(receipt,destination));await assert.rejects(stat(destination),{code:'ENOENT'});
 }finally{await store.cleanup();await rm(root,{recursive:true,force:true});}
});
test('store refuses substituted ledger receipts, private keys and unowned cleanup entries',async()=>{
 const root=await mkdtemp(resolve('.tmp/railway-ledger-test-')),store=await LocalEncryptedArtifactStore.create(),key=randomBytes(32);
 try{
  const plain=join(root,'plain'),cipher=join(root,'cipher');await writeFile(plain,'synthetic current signed-ledger envelope placeholder',{mode:0o600});await encryptArchive(plain,cipher,key);const expected=await store.put('ledger.enc',await readFile(cipher));
  await writeFile(plain,'synthetic stale envelope');await encryptArchive(plain,join(root,'stale'),key);await writeFile(join(store.directory,'ledger.enc'),await readFile(join(root,'stale')));await assert.rejects(store.retrieve(expected,join(root,'retrieved')));
  await assert.rejects(store.put('key.enc' as ArtifactName,Buffer.from('synthetic-not-a-real-key')));
  assert.deepEqual((await readdir(store.directory)).sort(),['ledger.enc','owner']);
  await writeFile(join(store.directory,'unowned'),'preserve',{mode:0o600});await assert.rejects(store.cleanup(),/Unowned/);assert.equal(await readFile(join(store.directory,'unowned'),'utf8'),'preserve');await rm(join(store.directory,'unowned'));
 }finally{await store.cleanup();await rm(root,{recursive:true,force:true});}
});
