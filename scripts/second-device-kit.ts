/** Synthetic local kit custody. Existing archive/checkpoint formats; no provider capability. */
import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import {mkdir,mkdtemp,open,realpath,rm,writeFile} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';
import {archiveChecksum,decryptArchive,encryptArchive,publishPrivateArtifact} from './backup-archive';
import {inspectRecoveryMaterials} from './recovery-materials';
import {type RecoveryCheckpoint,type RecoveryWitness} from './recovery-custody';
export async function deviceSocketParent(){const path=await realpath('/tmp');assert.ok(Buffer.byteLength(path)<=40,'Socket parent too long');return path;}
export const deviceRequiredSourceFiles=['package.json','package-lock.json','prisma/schema.prisma','scripts/recovery-packaging-rehearsal.ts','scripts/recovery-worker.ts','scripts/database-grants.ts','scripts/second-device-kit.ts'] as const;
export const deviceArtifactNames=['snapshot.enc','ledger.enc','manifest.enc'] as const;
export function devicePlatform(value:string){assert.ok(['linux/arm64','linux/amd64'].includes(value),'Unsupported device platform');return value as 'linux/arm64'|'linux/amd64';}
export async function readDeviceCiphertext(path:string){const bytes=await privateDeviceBytes(path,16*1024*1024),magic=Buffer.from('UNLINKED-BACKUP-1\n');assert.ok(bytes.length>=46&&bytes.subarray(0,magic.length).equals(magic),'Encrypted archive envelope required');return bytes;}
export async function privateDeviceJson(path:string){return JSON.parse((await privateDeviceBytes(path,256*1024)).toString());}
async function privateDeviceBytes(path:string,max:number,privateMode=true){
 path=resolve(path);assert.equal(await realpath(dirname(path)),dirname(path),'Canonical private parent required');
 const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const m=await f.stat();assert.ok(m.isFile()&&m.uid===process.getuid?.()&&(!privateMode||!(m.mode&0o077))&&m.size>0&&m.size<=max);const bytes=Buffer.alloc(m.size+1);let count=0;while(count<bytes.length){const part=await f.read(bytes,count,bytes.length-count,count);if(!part.bytesRead)break;count+=part.bytesRead;}assert.equal(count,m.size);return bytes.subarray(0,count);}finally{await f.close();}
}
export type DeviceRequest={artifacts:string;receipt:string;checkpoint:string;witness:string;keyCapsule:string;unlock:string;software:string};
export type DeviceSoftware={version:1;run:string;sourceClusterIdentifier:string;sourceHead:string;sourceFiles:Record<string,string>;migrations:{migration_name:string;checksum:string}[];platforms:Record<string,{databaseArtifact:string;workerArtifact:string}>;keyCapsuleSha256:string};
export async function loadDeviceRequest(requestPath:string){
 try{return await loadDeviceRequestInternal(requestPath);}catch{throw Error('SECOND_DEVICE_MATERIALS_BLOCKED');}
}
async function loadDeviceRequestInternal(requestPath:string){
 const r=await privateDeviceJson(requestPath) as DeviceRequest;
 assert.deepEqual(Object.keys(r).sort(),['artifacts','receipt','checkpoint','witness','keyCapsule','unlock','software'].sort());
 for(const p of Object.values(r))assert.ok(typeof p==='string'&&p===resolve(p));
 // Physical independence must be attested by an operator. Distinct paths alone do not prove it.
 for(const p of [r.keyCapsule,r.unlock,r.software,r.checkpoint,r.witness])assert.ok(!p.startsWith(r.artifacts+'/'));
 assert.notEqual(dirname(r.keyCapsule),dirname(r.unlock),'Capsule and unlock must be separately staged');assert.notEqual(r.checkpoint,r.witness);
 // Capture custody metadata once. Never return a later filesystem version after
 // inspection: a transferred file may change while keys are being recovered.
 const metadata=await mkdtemp(join(await realpath(tmpdir()),'unlink-device-intake-'));
 try{
 const captured={receipt:await privateDeviceBytes(r.receipt,16384),checkpoint:await privateDeviceBytes(r.checkpoint,16384),witness:await privateDeviceBytes(r.witness,16384)};
 for(const [name,bytes] of Object.entries(captured))await writeFile(join(metadata,name+'.json'),bytes,{flag:'wx',mode:0o600});
 const intake=await inspectRecoveryMaterials(r.artifacts,join(metadata,'receipt.json'),join(metadata,'checkpoint.json'),join(metadata,'witness.json'));
 const software=await privateDeviceJson(r.software) as DeviceSoftware;assert.equal(software.version,1);assert.equal(software.run,intake.run);assert.match(software.sourceClusterIdentifier,/^[0-9]+$/);assert.match(software.sourceHead,/^[a-f0-9]{40}$/);
 assert.ok(software.sourceFiles&&typeof software.sourceFiles==='object'&&!Array.isArray(software.sourceFiles));
 for(const path of deviceRequiredSourceFiles)assert.ok(Object.hasOwn(software.sourceFiles,path),'Required reviewed source missing');
 assert.deepEqual(Object.keys(software.platforms).sort(),['linux/amd64','linux/arm64']);for(const profile of Object.values(software.platforms))for(const key of ['databaseArtifact','workerArtifact'] as const)assert.match(profile[key],/^sha256:[a-f0-9]{64}$/);
 assert.ok(Array.isArray(software.migrations)&&software.migrations.length===68);assert.equal(new Set(software.migrations.map(m=>m.migration_name)).size,68);
 for(const m of software.migrations){assert.match(m.migration_name,/^[0-9]{14}_[a-z0-9_]+$/);assert.match(m.checksum,/^[a-f0-9]{64}$/);assert.equal(createHash('sha256').update(await privateDeviceBytes('prisma/migrations/'+m.migration_name+'/migration.sql',16*1024*1024,false)).digest('hex'),m.checksum);}

 for(const [path,hash] of Object.entries(software.sourceFiles)){validateSourcePath(path);assert.match(hash,/^[a-f0-9]{64}$/);assert.equal(createHash('sha256').update(await privateDeviceBytes(path,16*1024*1024,false)).digest('hex'),hash,'Reviewed software differs from kit');}
 const capsule=await privateDeviceBytes(r.keyCapsule,4096);assert.equal(createHash('sha256').update(capsule).digest('hex'),software.keyCapsuleSha256);await writeFile(join(metadata,'capsule.enc'),capsule,{flag:'wx',mode:0o600});
 const unlockBytes=await privateDeviceBytes(r.unlock,128),text=unlockBytes.toString().trim();assert.match(text,/^[a-f0-9]{64}$/);const unlock=Buffer.from(text,'hex');
 const scratch=await mkdtemp(join(await realpath(tmpdir()),'unlink-device-keys-'));
 try{
  await decryptArchive(join(metadata,'capsule.enc'),join(scratch,'keys'),unlock);const keys=await privateDeviceJson(join(scratch,'keys'));
  assert.deepEqual(Object.keys(keys).sort(),['version','run','archiveKeyId','ledgerKeyId','archiveKey','ledgerKey'].sort());
  assert.equal(keys.version,1);assert.equal(keys.run,intake.run);assert.equal(keys.archiveKeyId,intake.archiveKeyId);assert.equal(keys.ledgerKeyId,intake.ledgerKeyId);
  for(const k of ['archiveKey','ledgerKey'])assert.match(keys[k],/^[a-f0-9]{64}$/);
  return {request:r,intake,software,keys:keys as {archiveKey:string;ledgerKey:string},checkpoint:JSON.parse(captured.checkpoint.toString()) as RecoveryCheckpoint,witness:JSON.parse(captured.witness.toString()) as RecoveryWitness,snapshotCompletedAtMs:JSON.parse(captured.receipt.toString()).snapshotCompletedAtMs as number};
 }finally{unlock.fill(0);unlockBytes.fill(0);await rm(scratch,{recursive:true,force:true});}
 }finally{await rm(metadata,{recursive:true,force:true});}
}
function validateSourcePath(path:string){assert.match(path,/^(?:(?:scripts|src|prisma|ops\/recovery-packaging)\/[A-Za-z0-9_./@()[\]-]+|package(?:-lock)?\.json|prisma\.config\.ts|tsconfig\.json)$/);assert.ok(!path.split('/').includes('..'));}
export async function exportDeviceKit(input:{root:string;run:string;artifacts:string;archiveKey:Buffer;ledgerKey:Buffer;checkpoint:RecoveryCheckpoint;witness:RecoveryWitness;snapshotCompletedAtMs:number;software:Omit<DeviceSoftware,'keyCapsuleSha256'|'version'|'run'>}){
 const root=resolve(input.root);assert.match(input.run,/^[a-f0-9]{12}$/);assert.equal(input.checkpoint.run,input.run);assert.equal(input.archiveKey.length,32);assert.equal(input.ledgerKey.length,32);
 assert.equal(await realpath(dirname(root)),dirname(root));for(const path of Object.keys(input.software.sourceFiles))validateSourcePath(path);
 await mkdir(root,{mode:0o700}); // Exclusive: reruns never overwrite an existing kit.
 const dirs={artifacts:join(root,'A-ciphertext'),keys:join(root,'B-key-capsule'),checkpoint:join(root,'C-checkpoint'),head:join(root,'D-current-head'),software:join(root,'E-software'),unlock:join(root,'F-unlock')};
 for(const d of Object.values(dirs))await mkdir(d,{mode:0o700});
 const publish=(path:string,bytes:Buffer|string)=>publishPrivateArtifact(path,s=>writeFile(s,bytes));
 const receipts=[];
 for(const name of deviceArtifactNames){const source=join(input.artifacts,name);const bytes=await readDeviceCiphertext(source);await publish(join(dirs.artifacts,name),bytes);receipts.push({name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}
 const receipt=join(dirs.artifacts,'transfer-receipt.json');await publish(receipt,JSON.stringify({version:1,run:input.run,snapshotCompletedAtMs:input.snapshotCompletedAtMs,artifacts:receipts}));
 await publish(join(dirs.checkpoint,'checkpoint.json'),JSON.stringify(input.checkpoint));await publish(join(dirs.head,'head.json'),JSON.stringify(input.witness));
 const capsule=join(dirs.keys,'keys.enc'),unlockPath=join(dirs.unlock,'unlock.secret'),unlock=randomBytes(32),scratch=await mkdtemp(join(await realpath(tmpdir()),'unlink-device-escrow-'));
 try{
  const raw=join(scratch,'keys');await writeFile(raw,JSON.stringify({version:1,run:input.run,archiveKeyId:input.checkpoint.archiveKeyId,ledgerKeyId:input.checkpoint.ledgerKeyId,archiveKey:input.archiveKey.toString('hex'),ledgerKey:input.ledgerKey.toString('hex')}),{flag:'wx',mode:0o600});
  await encryptArchive(raw,capsule,unlock);await publish(unlockPath,unlock.toString('hex')+'\n');
 }finally{unlock.fill(0);await rm(scratch,{recursive:true,force:true});}
 await publish(join(dirs.software,'software.json'),JSON.stringify({version:1,run:input.run,...input.software,keyCapsuleSha256:await archiveChecksum(capsule)}));
 const sourceRoot=join(dirs.software,'source');await mkdir(sourceRoot,{mode:0o700});
 for(const path of Object.keys(input.software.sourceFiles)){const dest=join(sourceRoot,path);await mkdir(dirname(dest),{recursive:true,mode:0o700});await publish(dest,await privateDeviceBytes(path,16*1024*1024,false));}
 const request:DeviceRequest={artifacts:dirs.artifacts,receipt,checkpoint:join(dirs.checkpoint,'checkpoint.json'),witness:join(dirs.head,'head.json'),keyCapsule:capsule,unlock:unlockPath,software:join(dirs.software,'software.json')};
 const requestPath=join(root,'restore-request.json');await publish(requestPath,JSON.stringify(request));
 // Authentication/readback before any READY marker. Do not reissue a stale checkpoint.
 await loadDeviceRequest(requestPath);
 return {root,requestPath,expiresAtMs:input.checkpoint.expiresAtMs,channels:Object.keys(dirs),status:'LOCAL_STAGING_ONLY_REQUIRES_INDEPENDENT_TRANSFER'};
}

// Read-only intake; no CLI option here can create a database or call a provider.
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{const [flag,path,...extra]=process.argv.slice(2);assert.equal(flag,'--preflight');assert.ok(path&&!extra.length);const v=await loadDeviceRequest(resolve(path));console.log(JSON.stringify({status:'INTAKE_AND_KEY_CAPSULE_VERIFIED_ARTIFACT_AUTHENTICATION_PENDING',run:v.intake.run,sequence:v.intake.sequence,archiveKeyId:v.intake.archiveKeyId,ledgerKeyId:v.intake.ledgerKeyId,secondDevice:'NOT TESTED'}));}
 catch{console.error('SECOND_DEVICE_PREFLIGHT_BLOCKED');process.exitCode=1;}
}

export function verifyDeviceOwnership(kind:'container'|'volume'|'network',name:string,run:string,value:unknown,label:string){
 assert.match(run,/^[a-f0-9]{12}$/);assert.ok(name.includes(run));assert.ok(value&&typeof value==='object');const x=value as {Name?:string;Id?:string;Config?:{Labels?:Record<string,string>};Labels?:Record<string,string>};
 assert.equal(kind==='container'?x.Name:'/'+x.Name,'/'+name);assert.equal((kind==='container'?x.Config?.Labels:x.Labels)?.[label],run,'Unowned resource rejected');if(kind!=='volume')assert.match(x.Id!,/^[a-f0-9]{64}$/);return x;
}
