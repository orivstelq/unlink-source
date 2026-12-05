/** Read-only ciphertext intake. No key, database, provider or restore capability. */
import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import {open,realpath,lstat} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {verifyRecoveryCheckpoint,type RecoveryWitness} from './recovery-custody';
const names=['snapshot.enc','ledger.enc','manifest.enc'] as const;
type Receipt={version:1;run:string;snapshotCompletedAtMs:number;artifacts:{name:typeof names[number];bytes:number;sha256:string}[]};
async function privateBytes(path:string){
 assert.equal(await realpath(dirname(path)),dirname(path),'Custody parent must be canonical');
 // A FIFO can block open() before fstat has a chance to reject it. Regular
 // files are unaffected by O_NONBLOCK; all other types still fail below.
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const meta=await file.stat();assert.ok(meta.isFile()&&!(meta.mode&0o077)&&meta.size>0&&meta.size<=16384);return await file.readFile();}finally{await file.close();}
}
async function privateJson(path:string){return JSON.parse((await privateBytes(path)).toString());}
export async function inspectRecoveryMaterials(directory:string,receiptFile:string,checkpointFile:string,witnessFile:string){
 const root=resolve(directory),meta=await lstat(root);assert.ok(meta.isDirectory()&&!meta.isSymbolicLink()&&!(meta.mode&0o077));assert.equal(await realpath(root),root);
 // Distinct local paths catch accidental co-packaging, not common-device loss or
 // rollback of both witness and checkpoint. Human custody must establish trust.
 for(const p of [checkpointFile,witnessFile]){const path=resolve(p);assert.ok(path!==root&&!path.startsWith(root+'/'),'Trusted freshness material must arrive separately from ciphertext');}
 assert.notEqual(resolve(checkpointFile),resolve(witnessFile));
 const r=await privateJson(resolve(receiptFile)) as Receipt;
 assert.ok(r&&typeof r==='object'&&!Array.isArray(r));assert.deepEqual(Object.keys(r).sort(),['version','run','snapshotCompletedAtMs','artifacts'].sort());
 assert.equal(r.version,1);assert.match(r.run,/^[a-f0-9]{12}$/);assert.ok(Number.isSafeInteger(r.snapshotCompletedAtMs)&&r.snapshotCompletedAtMs>0);
 assert.ok(Array.isArray(r.artifacts));assert.deepEqual(r.artifacts.map(a=>a.name).sort(),[...names].sort());
 for(const a of r.artifacts){
  assert.deepEqual(Object.keys(a).sort(),['name','bytes','sha256'].sort());assert.match(a.sha256,/^[a-f0-9]{64}$/);assert.ok(Number.isSafeInteger(a.bytes)&&a.bytes>=46&&a.bytes<=16*1024*1024);
  const path=join(root,a.name),f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const m=await f.stat();assert.ok(m.isFile()&&!(m.mode&0o077));assert.equal(m.size,a.bytes);const magic=Buffer.from('UNLINKED-BACKUP-1\n'),prefix=Buffer.alloc(magic.length);assert.equal((await f.read(prefix,0,prefix.length,0)).bytesRead,prefix.length);assert.ok(prefix.equals(magic));
   const hash=createHash('sha256');let count=0;for await(const chunk of f.createReadStream({start:0,autoClose:false})){count+=chunk.length;assert.ok(count<=a.bytes);hash.update(chunk);}assert.equal(count,a.bytes);assert.equal(hash.digest('hex'),a.sha256);
  }finally{await f.close();}
 }
 const bytes=await privateBytes(resolve(checkpointFile));
 const witness=await privateJson(resolve(witnessFile)) as RecoveryWitness;
 // Exact bytes are checked against the independently supplied witness.
 const hash=(name:typeof names[number])=>r.artifacts.find(a=>a.name===name)!.sha256;
 const c=verifyRecoveryCheckpoint(bytes,witness,{run:r.run,manifestSha256:hash('manifest.enc'),ledgerSha256:hash('ledger.enc'),snapshotCompletedAtMs:r.snapshotCompletedAtMs});
 // Public references must be version labels, never pasted secret bytes.
 assert.match(c.archiveKeyId,/^archive-v[1-9][0-9]{0,5}$/);assert.match(c.ledgerKeyId,/^ledger-v[1-9][0-9]{0,5}$/);
 return {status:'INTAKE_VERIFIED_AUTHENTICATION_PENDING' as const,run:r.run,sequence:c.sequence,archiveKeyId:c.archiveKeyId,ledgerKeyId:c.ledgerKeyId,artifactBytes:r.artifacts.reduce((n,a)=>n+a.bytes,0),requires:['independent latest-head custody','archive GCM authentication','ledger HMAC authentication','fresh target TLS and identity','quarantined SQL restore and reconciliation']};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{const [flag,directory,receipt,checkpoint,witness,...extra]=process.argv.slice(2);assert.equal(flag,'--inspect');assert.ok(directory&&receipt&&checkpoint&&witness&&!extra.length);console.log(JSON.stringify(await inspectRecoveryMaterials(directory,receipt,checkpoint,witness)));}
 catch{console.error('RECOVERY_MATERIALS_BLOCKED: verify private files, complete ciphertext and independently trusted current checkpoint');process.exitCode=1;}
}
