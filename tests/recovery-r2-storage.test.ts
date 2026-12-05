import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {encryptArchive,decryptArchive} from '../scripts/backup-archive';
import {authenticateCiphertext,R2BackupStorage,OfflineR2Wire,ReadOnlyR2Wire,signS3,type StorageCredential,type R2Config,type VerifiedCiphertext} from '../scripts/recovery-r2-storage';
const credential=():StorageCredential=>({accessKeyId:'SYNTHETIC',secretAccessKey:'synthetic-not-provider-secret',version:'test-v1',expiresAtMs:Date.now()+3600e3});
const config=():R2Config=>({accountId:'1'.repeat(32),bucket:'synthetic-backups',run:'abcdef123456',credentialVersion:'test-v1',retainUntilMs:Date.now()+3600e3});
async function fixture(){const root=await mkdtemp(resolve('.tmp/recovery-r2-test-')),plain=join(root,'plain'),cipher=join(root,'cipher'),key=randomBytes(32),wire=new OfflineR2Wire(credential),c=config(),storage=new R2BackupStorage(c,credential,wire);await writeFile(plain,'synthetic private recovery fixture',{mode:0o600});await encryptArchive(plain,cipher,key);return {root,plain,cipher,key,wire,c,storage};}
test('SigV4 agrees with the official AWS public example signature, not a real credential',()=>{
 // Public AWS documentation vector; the access-key label does not enter the signature.
 const signed=signS3({url:'https://examplebucket.s3.amazonaws.com/test.txt',method:'GET',headers:{range:'bytes=0-9'},body:Buffer.alloc(0)},
  {accessKeyId:'EXAMPLE',secretAccessKey:'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',version:'example',expiresAtMs:Date.parse('2013-05-25T00:00:00Z')},new Date('2013-05-24T00:00:00Z'),'us-east-1');
 assert.equal(signed.headers.authorization.split('Signature=')[1],'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});
test('R2 protocol handoff authenticates exact ciphertext before upload and restores without source files',async()=>{
 const f=await fixture();try{const artifact=await authenticateCiphertext('snapshot.enc',f.cipher,f.key);const receipt=await f.storage.upload(artifact);assert.deepEqual(await f.storage.upload(artifact),receipt);
  assert.ok([...f.wire.objects.values()].every(o=>!o.body.includes(Buffer.from('synthetic private recovery fixture'))));await rm(f.plain);await rm(f.cipher);
  await f.storage.retrieve(receipt,f.cipher);await decryptArchive(f.cipher,f.plain,f.key);assert.equal(await readFile(f.plain,'utf8'),'synthetic private recovery fixture');
  await assert.rejects(f.storage.remove(receipt));f.wire.interruptDelete=true;await assert.rejects(f.storage.remove(receipt,f.c.retainUntilMs));assert.equal(f.wire.objects.size,1);await f.storage.remove(receipt,f.c.retainUntilMs);assert.equal(f.wire.objects.size,0);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('plaintext, wrong keys, fabricated authentication capabilities and interrupted upload never publish an object',async()=>{
 const f=await fixture();try{
  await assert.rejects(authenticateCiphertext('snapshot.enc',f.plain,f.key));await assert.rejects(authenticateCiphertext('snapshot.enc',f.cipher,randomBytes(32)));
  await assert.rejects(f.storage.upload({receipt:{name:'snapshot.enc',sha256:'1'.repeat(64),bytes:100}} as VerifiedCiphertext));assert.equal(f.wire.objects.size,0);
  const artifact=await authenticateCiphertext('snapshot.enc',f.cipher,f.key);f.wire.interruptPut=true;await assert.rejects(f.storage.upload(artifact));assert.equal(f.wire.objects.size,0);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('missing, truncated, substituted and corrupt objects cannot publish a retrieved artifact',async()=>{
 const f=await fixture();try{const receipt=await f.storage.upload(await authenticateCiphertext('snapshot.enc',f.cipher,f.key)),[url,stored]=[...f.wire.objects.entries()][0];
  const destination=join(f.root,'retrieved');for(const body of [stored.body.subarray(0,-1),Buffer.alloc(stored.body.length)]){f.wire.objects.set(url,{body,headers:stored.headers});await assert.rejects(f.storage.retrieve(receipt,destination));await assert.rejects(stat(destination),{code:'ENOENT'});}
  f.wire.objects.clear();await assert.rejects(f.storage.retrieve(receipt,destination));await assert.rejects(f.storage.retrieve({...receipt,key:'qualification/other/snapshot.enc'},destination));
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('credential rotation is explicit, expired credentials fail and old encrypted receipts remain retrievable after rebind',async()=>{
 const f=await fixture();try{
  const receipt=await f.storage.upload(await authenticateCiphertext('snapshot.enc',f.cipher,f.key));let current=credential();const old=new R2BackupStorage(f.c,()=>current,f.wire);current={...current,version:'test-v2'};await assert.rejects(old.verify(receipt));
  const rebound=new R2BackupStorage({...f.c,credentialVersion:'test-v2'},()=>current,f.wire);assert.ok((await rebound.verify(receipt)).length>0);current={...current,expiresAtMs:0};await assert.rejects(rebound.verify(receipt));
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('live R2 transport cannot PUT/DELETE, follow redirects or reach another endpoint even when credentials are supplied',async()=>{
 let calls=0;const c=config(),wire=new ReadOnlyR2Wire(c,async()=>{calls++;return new Response('synthetic',{status:200});});
 const request={url:`https://${c.accountId}.r2.cloudflarestorage.com/synthetic-backups/object`,method:'PUT' as const,headers:{},body:Buffer.alloc(0)};
 await assert.rejects(wire.request(request));await assert.rejects(wire.request({...request,method:'DELETE'}));await assert.rejects(wire.request({...request,method:'GET',url:'https://other.example.invalid'}));assert.equal(calls,0);
 const f=await fixture();try{const storage=new R2BackupStorage(c,credential,wire);await assert.rejects(storage.upload(await authenticateCiphertext('snapshot.enc',f.cipher,f.key)));assert.equal(calls,0);}finally{await rm(f.root,{recursive:true,force:true});}
});
test('signer rejects ambiguous paths, caller authentication headers, query strings and unsupported methods',()=>{
 const request={url:'https://examplebucket.s3.amazonaws.com/test.txt',method:'GET' as const,headers:{},body:Buffer.alloc(0)};
 for(const url of ['https://examplebucket.s3.amazonaws.com/a/../test.txt','https://examplebucket.s3.amazonaws.com/a%2fb','https://examplebucket.s3.amazonaws.com/a//b','https://examplebucket.s3.amazonaws.com/test.txt?query=1'])assert.throws(()=>signS3({...request,url},credential()));
 assert.throws(()=>signS3({...request,headers:{authorization:'synthetic'}},credential()));assert.throws(()=>signS3({...request,method:'POST' as never},credential()));
});
test('offline storage rejects a modified signature before committing ciphertext',async()=>{
 const wire=new OfflineR2Wire(credential),c=config();const signed=signS3({url:`https://${c.accountId}.r2.cloudflarestorage.com/${c.bucket}/qualification/${c.run}/snapshot.enc`,method:'PUT',headers:{'if-none-match':'*'},body:Buffer.from('synthetic protocol payload')},credential());
 await assert.rejects(wire.request({...signed,headers:{...signed.headers,authorization:signed.headers.authorization.replace(/.$/,'X')}}));assert.equal(wire.objects.size,0);
});
test('object receipt cannot be rebound to a different storage account or bucket',async()=>{
 const f=await fixture();try{const receipt=await f.storage.upload(await authenticateCiphertext('snapshot.enc',f.cipher,f.key));await assert.rejects(f.storage.verify({...receipt,accountId:'2'.repeat(32),bucket:'unrelated-backups'}));}finally{await rm(f.root,{recursive:true,force:true});}
});
test('live read scope rejects changed signatures, old/future timestamps and wrong buckets; redirects never escape',async()=>{
 const c=config(),url=`https://${c.accountId}.r2.cloudflarestorage.com/${c.bucket}/qualification/${c.run}/snapshot.enc`;let calls=0,redirect=false;
 const wire=new ReadOnlyR2Wire(c,async(_url,options)=>{calls++;assert.equal(options?.method,'GET');assert.equal(options?.redirect,'error');return redirect?new Response(null,{status:302,headers:{location:'https://synthetic:do-not-log@unapproved.example.invalid/'}}):new Response('ok',{status:200});});
 const request={url,method:'GET' as const,headers:{},body:Buffer.alloc(0)},signed=signS3(request,credential());
 await assert.rejects(wire.request({...signed,headers:{...signed.headers,authorization:'modified'}}));
 await assert.rejects(wire.request(signS3({...request,url:url.replace(c.bucket,'other-bucket')},credential())));
 for(const offset of [-10*60e3,10*60e3])await assert.rejects(wire.request(signS3(request,credential(),new Date(Date.now()+offset))));assert.equal(calls,0);
 assert.equal((await wire.request(signed)).body.toString(),'ok');redirect=true;await assert.rejects(wire.request(signS3(request,credential())),e=>!String(e).includes('do-not-log'));assert.equal(calls,2);
});
test('a valid older ciphertext cannot replace the artifact bound by the current receipt',async()=>{
 const f=await fixture();try{
  const receipt=await f.storage.upload(await authenticateCiphertext('snapshot.enc',f.cipher,f.key));await writeFile(f.plain,'synthetic older backup',{mode:0o600});const older=join(f.root,'older');await encryptArchive(f.plain,older,f.key);
  await assert.rejects(f.storage.upload(await authenticateCiphertext('snapshot.enc',older,f.key)));
  const [url,stored]=[...f.wire.objects.entries()][0];f.wire.objects.set(url,{body:await readFile(older),headers:stored.headers});const destination=join(f.root,'stale-retrieved');await assert.rejects(f.storage.retrieve(receipt,destination));await assert.rejects(stat(destination),{code:'ENOENT'});
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('offline server rejects a revoked signing secret; an explicit credential rebind restores read access',async()=>{
 const f=await fixture();let server=credential(),client=server;const wire=new OfflineR2Wire(()=>server),storage=new R2BackupStorage(f.c,()=>client,wire);
 try{
  const receipt=await storage.upload(await authenticateCiphertext('snapshot.enc',f.cipher,f.key));server={...server,version:'test-v2',secretAccessKey:'synthetic-rotated-signing-secret'};
  await assert.rejects(storage.verify(receipt));assert.equal(wire.objects.size,1);
  client=server;await assert.rejects(storage.verify(receipt));const rebound=new R2BackupStorage({...f.c,credentialVersion:'test-v2'},()=>client,wire);assert.ok((await rebound.verify(receipt)).length>0);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
