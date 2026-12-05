/** Local off-platform boundary simulation, never a cloud storage client. No keys accepted. */
import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {mkdir,open,readFile,readdir,realpath,rm,rmdir,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {archiveChecksum,publishPrivateArtifact} from './backup-archive';
export const artifactNames=['snapshot.enc','ledger.enc','manifest.enc'] as const;
export type ArtifactName=typeof artifactNames[number];
export type ArtifactReceipt={name:ArtifactName;sha256:string;bytes:number};
const magic=Buffer.from('UNLINKED-BACKUP-1\n');
export class LocalEncryptedArtifactStore{
 readonly boundary='LOCAL_FILESYSTEM_MOCK';
 private readonly names=new Set<ArtifactName>();
 private constructor(readonly directory:string,private readonly ownership:string){}
 static async create(){
  const ownership=randomBytes(16).toString('hex'),directory=resolve('.tmp/railway-artifact-store-'+randomBytes(6).toString('hex'));
  await mkdir(directory,{mode:0o700});
  await writeFile(join(directory,'owner'),ownership,{flag:'wx',mode:0o600});return new LocalEncryptedArtifactStore(directory,ownership);
 }
 private async owned(){assert.equal(await realpath(this.directory),this.directory);assert.equal((await stat(this.directory)).mode&0o077,0);assert.equal(await readFile(join(this.directory,'owner'),'utf8'),this.ownership);}
 async put(name:ArtifactName,ciphertext:Buffer):Promise<ArtifactReceipt>{
  await this.owned();assert.ok(artifactNames.includes(name));assert.ok(ciphertext.length>=46&&ciphertext.length<=16*1024*1024&&ciphertext.subarray(0,magic.length).equals(magic),'Only bounded archive envelopes may cross the storage boundary');
  await publishPrivateArtifact(join(this.directory,name),stage=>writeFile(stage,ciphertext));this.names.add(name);
  return {name,sha256:await archiveChecksum(join(this.directory,name)),bytes:ciphertext.length};
 }
 async retrieve(receipt:ArtifactReceipt,destination:string){
  await this.owned();assert.ok(this.names.has(receipt.name));assert.match(receipt.sha256,/^[a-f0-9]{64}$/);assert.ok(Number.isSafeInteger(receipt.bytes)&&receipt.bytes>=46&&receipt.bytes<=16*1024*1024);
  // The expected receipt/checkpoint is held outside the store. GCM authentication
  // must still complete via decryptArchive before any recovered artifact is used.
  const file=await open(join(this.directory,receipt.name),constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
   const metadata=await file.stat();assert.ok(metadata.isFile()&&!(metadata.mode&0o077));assert.equal(metadata.size,receipt.bytes);
   const bytes=await file.readFile();assert.equal(bytes.length,receipt.bytes);
   assert.equal(createHash('sha256').update(bytes).digest('hex'),receipt.sha256,'Artifact substitution/corruption');
   await publishPrivateArtifact(destination,stage=>writeFile(stage,bytes));
  }finally{await file.close();}
 }
 async cleanup(){
  await this.owned();const entries=await readdir(this.directory);assert.ok(entries.every(n=>n==='owner'||this.names.has(n as ArtifactName)),'Unowned store entry: cleanup requires review');
  for(const n of this.names)await rm(join(this.directory,n),{force:true});await rm(join(this.directory,'owner'));await rmdir(this.directory);
 }
}
