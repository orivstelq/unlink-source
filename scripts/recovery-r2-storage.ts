/** R2 S3 adapter preparation. The supplied live transport permits GET/HEAD only. */
import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {mkdtemp,open,writeFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {decryptArchive,publishPrivateArtifact} from './backup-archive';
import {artifactNames,type ArtifactName,type ArtifactReceipt} from './recovery-artifact-handoff';
import {boundedBody} from './railway-recovery-api';
const maximum=16*1024*1024,magic=Buffer.from('UNLINKED-BACKUP-1\n');
const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
export type StorageCredential={accessKeyId:string;secretAccessKey:string;sessionToken?:string;version:string;expiresAtMs:number};
export type S3Request={url:string;method:'PUT'|'GET'|'HEAD'|'DELETE';headers:Record<string,string>;body:Buffer};
export type S3Reply={status:number;headers:Record<string,string>;body:Buffer};
const signedRequests=new WeakMap<S3Request,string>();
const requestHash=(r:S3Request)=>sha(JSON.stringify([r.url,r.method,Object.entries(r.headers).sort(),sha(r.body)]));
function requestShape(r:S3Request){
 assert.ok(['PUT','GET','HEAD','DELETE'].includes(r.method));const u=new URL(r.url);
 // This bounded adapter supports only its ASCII/unreserved key space. Reject
 // queries, escapes and URL-normalized paths rather than mis-signing a general S3 URI.
 assert.ok(u.protocol==='https:'&&!u.search&&!u.hash&&!u.username&&!u.password&&!u.port);
 assert.ok(r.url===u.origin+u.pathname&&u.pathname.split('/').slice(1).every(s=>/^[a-zA-Z0-9._~-]+$/.test(s)&&s!=='.'&&s!=='..'));
 assert.ok(Buffer.isBuffer(r.body)&&(r.method==='PUT'||r.body.length===0));return u;
}
function signingDate(value:string){assert.ok(/^\d{8}T\d{6}Z$/.test(value));const iso=`${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)}T${value.slice(9,11)}:${value.slice(11,13)}:${value.slice(13,15)}Z`,date=new Date(iso);assert.ok(Number.isFinite(date.getTime())&&Math.abs(Date.now()-date.getTime())<=5*60e3,'Stale/future signed request');return date;}
/** AWS SigV4 single-chunk header signing; no custom backup cryptography or streaming signature. */
export function signS3(request:S3Request,credential:StorageCredential,now=new Date(),region='auto'):S3Request{
 try{
 const u=requestShape(request);assert.ok(region==='auto'||region==='us-east-1');
 assert.ok(Number.isFinite(now.getTime())&&credential.expiresAtMs>now.getTime());
 assert.match(credential.accessKeyId,/^[a-zA-Z0-9_-]{3,128}$/);assert.ok(credential.secretAccessKey.length>=16&&!/[\r\n]/.test(credential.secretAccessKey));
 const date=now.toISOString().replace(/[:-]|\.\d{3}/g,''),day=date.slice(0,8);
 const headers:Record<string,string>={};for(const [k,v]of Object.entries(request.headers)){assert.ok(['range','content-type','if-none-match','x-amz-meta-sha256'].includes(k));assert.ok(typeof v==='string'&&!/[\r\n]/.test(v));headers[k]=v.trim().replace(/\s+/g,' ');}
 headers.host=u.host;headers['x-amz-date']=date;headers['x-amz-content-sha256']=sha(request.body);
 if(credential.sessionToken){assert.ok(!/[\r\n]/.test(credential.sessionToken));headers['x-amz-security-token']=credential.sessionToken;}
 const names=Object.keys(headers).sort(),signed=names.join(';');
 const canonical=[request.method,u.pathname,'',names.map(n=>n+':'+headers[n]+'\n').join(''),signed,sha(request.body)].join('\n');
 const scope=`${day}/${region}/s3/aws4_request`,toSign=['AWS4-HMAC-SHA256',date,scope,sha(canonical)].join('\n');
 const hmac=(key:Buffer|string,value:string)=>createHmac('sha256',key).update(value).digest();
 const key=hmac(hmac(hmac(hmac('AWS4'+credential.secretAccessKey,day),region),'s3'),'aws4_request');
 headers.authorization=`AWS4-HMAC-SHA256 Credential=${credential.accessKeyId}/${scope},SignedHeaders=${signed},Signature=${hmac(key,toSign).toString('hex')}`;
 const result={...request,headers:Object.freeze(headers),body:Buffer.from(request.body)};signedRequests.set(result,requestHash(result));return Object.freeze(result);
 }catch{throw Error('S3_SIGNING_BLOCKED');}
}
export type R2Config={accountId:string;bucket:string;run:string;credentialVersion:string;retainUntilMs:number};
function config(c:R2Config){assert.match(c.accountId,/^[a-f0-9]{32}$/);assert.match(c.bucket,/^[a-z][a-z0-9-]{1,61}[a-z0-9]$/);assert.match(c.run,/^[a-f0-9]{12}$/);assert.match(c.credentialVersion,/^[a-zA-Z0-9-]{1,64}$/);assert.ok(Number.isSafeInteger(c.retainUntilMs)&&c.retainUntilMs>0);}
export class ReadOnlyR2Wire{
 readonly mode='READ_ONLY_LIVE';
 private readonly scope:R2Config;
 constructor(c:R2Config,private readonly fetcher:typeof fetch=fetch){config(c);this.scope=Object.freeze({...c});}
 matches(c:R2Config){return c.accountId===this.scope.accountId&&c.bucket===this.scope.bucket&&c.run===this.scope.run;}
 async request(r:S3Request):Promise<S3Reply>{
  try{
   assert.ok(signedRequests.get(r)===requestHash(r),'Modified/unissued signed request');
   assert.ok(r.method==='GET'||r.method==='HEAD','Live object mutation disabled');assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED,'0');const u=requestShape(r);
   assert.equal(u.origin,`https://${this.scope.accountId}.r2.cloudflarestorage.com`);
   assert.ok(artifactNames.some(n=>u.pathname===`/${this.scope.bucket}/qualification/${this.scope.run}/${n}`));signingDate(r.headers['x-amz-date']);
   const response=await this.fetcher(r.url,{method:r.method,headers:{...r.headers,'accept-encoding':'identity'},redirect:'error',signal:AbortSignal.timeout(10000)});
   if(response.status!==200){await response.body?.cancel();throw Error('Unsuccessful storage read; no automatic retry');}
   return {status:response.status,headers:Object.fromEntries(response.headers),body:r.method==='HEAD'?Buffer.alloc(0):await boundedBody(response,maximum)};
  }catch{throw Error('R2_READ_BLOCKED: scope, transport or response invalid');}
 }
}
/** Offline protocol fixture, not a provider emulator or durability claim. */
export class OfflineR2Wire{
 readonly mode='OFFLINE';readonly objects=new Map<string,{body:Buffer;headers:Record<string,string>}>();readonly methods:string[]=[];interruptPut=false;interruptDelete=false;
 constructor(private readonly credentials:()=>StorageCredential){}
 async request(r:S3Request):Promise<S3Reply>{
  requestShape(r);const credential=this.credentials();assert.ok(credential.expiresAtMs>Date.now());
  const date=signingDate(r.headers['x-amz-date']),headers:Record<string,string>={};
  for(const [k,v]of Object.entries(r.headers))if(!['authorization','host','x-amz-date','x-amz-content-sha256','x-amz-security-token'].includes(k))headers[k]=v;
  const expected=signS3({...r,headers},credential,date);
  const actualBytes=Buffer.from(JSON.stringify(Object.entries(r.headers).sort())),expectedBytes=Buffer.from(JSON.stringify(Object.entries(expected.headers).sort()));
  assert.ok(actualBytes.length===expectedBytes.length&&timingSafeEqual(actualBytes,expectedBytes),'Invalid offline request signature');
  this.methods.push(r.method);const stored=this.objects.get(r.url),reply=(status:number,body=Buffer.alloc(0),headers:Record<string,string>={})=>({status,body,headers});
  if(r.method==='PUT'){
   assert.equal(r.headers['if-none-match'],'*');if(stored)return reply(412);
   if(this.interruptPut){this.interruptPut=false;throw Error('SYNTHETIC_TRANSFER_INTERRUPTED');}
   const headers={'content-length':String(r.body.length),etag:'"'+sha(r.body)+'"','x-amz-meta-sha256':sha(r.body)};this.objects.set(r.url,{body:Buffer.from(r.body),headers});return reply(200,Buffer.alloc(0),headers);
  }
  if(r.method==='DELETE'){if(this.interruptDelete){this.interruptDelete=false;throw Error('SYNTHETIC_DELETE_INTERRUPTED');}this.objects.delete(r.url);return reply(204);}
  if(!stored)return reply(404);return reply(200,r.method==='HEAD'?Buffer.alloc(0):Buffer.from(stored.body),{...stored.headers});
 }
}
export type VerifiedCiphertext=Readonly<{receipt:ArtifactReceipt}>;
const verified=new WeakMap<VerifiedCiphertext,Buffer>();
/** Authentication stays with the operator/worker; storage never receives the encryption key.
 * Authenticate an immutable private copy, then hand off those exact ciphertext bytes. */
export async function authenticateCiphertext(name:ArtifactName,path:string,key:Buffer):Promise<VerifiedCiphertext>{
 assert.ok(artifactNames.includes(name));const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let bytes:Buffer;
 try{const info=await file.stat();assert.ok(info.isFile()&&!(info.mode&0o077)&&info.size<=maximum);bytes=await file.readFile();assert.ok(bytes.length>=46&&bytes.length<=maximum&&bytes.subarray(0,magic.length).equals(magic));}finally{await file.close();}
 const root=await mkdtemp(resolve('.tmp/recovery-authenticate-'));
 try{await writeFile(join(root,'cipher'),bytes,{mode:0o600,flag:'wx'});await decryptArchive(join(root,'cipher'),join(root,'plain'),key);}
 finally{await rm(root,{recursive:true,force:true});}
 const artifact=Object.freeze({receipt:Object.freeze({name,bytes:bytes.length,sha256:sha(bytes)})});verified.set(artifact,bytes);return artifact;
}
export type ObjectReceipt=Readonly<{accountId:string;bucket:string;key:string;sha256:string;bytes:number;credentialVersion:string;retainUntilMs:number}>;
export class R2BackupStorage{
 private readonly configuration:R2Config;
 constructor(c:R2Config,private readonly credentials:()=>StorageCredential,private readonly wire:ReadOnlyR2Wire|OfflineR2Wire){config(c);this.configuration=Object.freeze({...c});assert.ok(wire instanceof ReadOnlyR2Wire||wire instanceof OfflineR2Wire);if(wire instanceof ReadOnlyR2Wire)assert.ok(wire.matches(c));}
 private url(name:ArtifactName){assert.ok(artifactNames.includes(name));const c=this.configuration;return `https://${c.accountId}.r2.cloudflarestorage.com/${c.bucket}/qualification/${c.run}/${name}`;}
 private checked(receipt:ObjectReceipt){assert.ok(receipt.accountId===this.configuration.accountId&&receipt.bucket===this.configuration.bucket);assert.ok(artifactNames.some(n=>receipt.key===`qualification/${this.configuration.run}/${n}`));assert.ok(typeof receipt.sha256==='string'&&/^[a-f0-9]{64}$/.test(receipt.sha256));assert.ok(Number.isSafeInteger(receipt.bytes)&&receipt.bytes>=46&&receipt.bytes<=maximum);assert.ok(typeof receipt.credentialVersion==='string'&&/^[a-zA-Z0-9-]{1,64}$/.test(receipt.credentialVersion));assert.ok(receipt.retainUntilMs===this.configuration.retainUntilMs);}
 private async send(method:S3Request['method'],name:ArtifactName,body:Buffer=Buffer.alloc(0)){
  try{
   const credential=this.credentials();assert.equal(credential.version,this.configuration.credentialVersion,'Credential rotation requires reviewed rebind');
   const request=signS3({url:this.url(name),method,body,headers:method==='PUT'?{'if-none-match':'*','content-type':'application/octet-stream','x-amz-meta-sha256':sha(body)}:{}},credential);
   return await this.wire.request(request);
  }catch{throw Error('BACKUP_STORAGE_OPERATION_BLOCKED');}
 }
 async upload(artifact:VerifiedCiphertext):Promise<ObjectReceipt>{
  const bytes=verified.get(artifact);assert.ok(bytes,'Only locally authenticated ciphertext may be published');const a=artifact.receipt;
  const expected=Object.freeze({accountId:this.configuration.accountId,bucket:this.configuration.bucket,key:`qualification/${this.configuration.run}/${a.name}`,sha256:a.sha256,bytes:a.bytes,credentialVersion:this.configuration.credentialVersion,retainUntilMs:this.configuration.retainUntilMs});
  const result=await this.send('PUT',a.name,bytes);
  if(result.status===412){await this.verify(expected);return expected;}assert.equal(result.status,200);await this.verify(expected);return expected;
 }
 async verify(receipt:ObjectReceipt){
  try{
  this.checked(receipt);const name=receipt.key.split('/').at(-1) as ArtifactName,result=await this.send('GET',name);
  assert.equal(result.status,200,'Required encrypted artifact unavailable');assert.equal(result.headers['content-length'],String(receipt.bytes));assert.equal(result.body.length,receipt.bytes);assert.equal(sha(result.body),receipt.sha256,'Artifact integrity mismatch');return result.body;
  }catch{throw Error('BACKUP_ARTIFACT_BLOCKED: required artifact scope, availability or integrity invalid');}
 }
 async retrieve(receipt:ObjectReceipt,destination:string){const bytes=await this.verify(receipt);await publishPrivateArtifact(destination,stage=>writeFile(stage,bytes));}
 async remove(receipt:ObjectReceipt,now=Date.now()){
  this.checked(receipt);assert.ok(now>=receipt.retainUntilMs,'Retention not satisfied');
  // Conditional DeleteObject/ownership race semantics have NOT been provider-qualified.
  assert.ok(this.wire instanceof OfflineR2Wire,'Live deletion disabled pending independent ownership/retention qualification');
  await this.verify(receipt);assert.equal((await this.send('DELETE',receipt.key.split('/').at(-1) as ArtifactName)).status,204);
 }
}
