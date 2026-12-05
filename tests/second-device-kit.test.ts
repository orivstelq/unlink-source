import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {encryptArchive,archiveChecksum} from '../scripts/backup-archive';
import {exportDeviceKit,loadDeviceRequest,devicePlatform,verifyDeviceOwnership,deviceSocketParent,deviceRequiredSourceFiles,readDeviceCiphertext} from '../scripts/second-device-kit';
import {verifyRecoveryCheckpoint,type RecoveryCheckpoint,type RecoveryWitness} from '../scripts/recovery-custody';
import {approvedManagedMigrations} from '../scripts/managed-database';
async function fixture(action:(v:{root:string;request:string;key:Buffer;ledgerKey:Buffer;exportInput:Parameters<typeof exportDeviceKit>[0]})=>Promise<void>){
 const root=await mkdtemp(resolve('.tmp/device-kit-unit-')),key=randomBytes(32),ledgerKey=randomBytes(32);try{
 const artifacts=join(root,'original');await mkdir(artifacts,{mode:0o700});const plain=join(root,'synthetic');await writeFile(plain,'PGDMP synthetic unit fixture',{mode:0o600});
 for(const n of ['snapshot.enc','ledger.enc','manifest.enc'])await encryptArchive(plain,join(artifacts,n),key);
 const now=Date.now(),checkpoint:RecoveryCheckpoint={version:1,run:'abcdef123456',sequence:2,previousSha256:'1'.repeat(64),manifestSha256:await archiveChecksum(join(artifacts,'manifest.enc')),ledgerSha256:await archiveChecksum(join(artifacts,'ledger.enc')),archiveKeyId:'archive-v2',ledgerKeyId:'ledger-v1',issuedAtMs:now,expiresAtMs:now+3600e3};const witness:RecoveryWitness={sequence:2,checkpointSha256:createHash('sha256').update(JSON.stringify(checkpoint)).digest('hex'),archiveKeyIds:['archive-v2'],ledgerKeyIds:['ledger-v1']};
 const sourceFiles:Record<string,string>={};for(const p of deviceRequiredSourceFiles)sourceFiles[p]=createHash('sha256').update(await readFile(p)).digest('hex');const migrations=approvedManagedMigrations({verifyHistoricalBaseline:true});
 const platforms=JSON.parse(await readFile('ops/recovery-packaging/noble-candidates.json','utf8')).platforms;
 const exportInput:Parameters<typeof exportDeviceKit>[0]={root:join(root,'kit'),run:checkpoint.run,artifacts,archiveKey:key,ledgerKey,checkpoint,witness,snapshotCompletedAtMs:now-1,software:{sourceFiles,sourceClusterIdentifier:'12345',sourceHead:'a'.repeat(40),migrations,platforms}};const kit=await exportDeviceKit(exportInput);await rm(artifacts,{recursive:true});await rm(plain);
 await action({root,request:kit.requestPath,key,ledgerKey,exportInput});
 }finally{key.fill(0);ledgerKey.fill(0);await rm(root,{recursive:true,force:true});}
}
test('fresh kit key escrow survives source copy removal without exposing keys in artifact or checkpoint channels',()=>fixture(async v=>{
 const material=await loadDeviceRequest(v.request);assert.equal(material.keys.archiveKey,v.key.toString('hex'));assert.equal(material.keys.ledgerKey,v.ledgerKey.toString('hex'));assert.equal(material.intake.sequence,2);
 for(const path of [material.request.receipt,material.request.checkpoint,material.request.witness,material.request.software]){const s=await readFile(path,'utf8');assert.ok(!s.includes(material.keys.archiveKey)&&!s.includes(material.keys.ledgerKey));}
 await assert.rejects(exportDeviceKit(v.exportInput),{code:'EEXIST'});
}));
test('missing or wrong unlock and modified key capsule fail with static diagnostics',()=>fixture(async v=>{
 const m=await loadDeviceRequest(v.request),original=await readFile(m.request.unlock);await writeFile(m.request.unlock,'0'.repeat(64));await assert.rejects(loadDeviceRequest(v.request),{message:'SECOND_DEVICE_MATERIALS_BLOCKED'});await writeFile(m.request.unlock,original);
 const bytes=await readFile(m.request.keyCapsule),originalCapsule=Buffer.from(bytes);bytes[bytes.length-1]^=1;await writeFile(m.request.keyCapsule,bytes);await assert.rejects(loadDeviceRequest(v.request),{message:'SECOND_DEVICE_MATERIALS_BLOCKED'});await writeFile(m.request.keyCapsule,Buffer.alloc(4097));await assert.rejects(loadDeviceRequest(v.request));await writeFile(m.request.keyCapsule,originalCapsule);await rm(m.request.unlock);await assert.rejects(loadDeviceRequest(v.request));await writeFile(m.request.unlock,original,{mode:0o600});await rm(m.request.keyCapsule);await assert.rejects(loadDeviceRequest(v.request));
}));
test('missing, corrupt, truncated, substituted ciphertext and a stale head fail before a database is created',()=>fixture(async v=>{
 const m=await loadDeviceRequest(v.request),path=join(m.request.artifacts,'snapshot.enc'),bytes=await readFile(path);
 for(const b of [bytes.subarray(0,-1),Buffer.alloc(bytes.length),Buffer.concat([bytes,Buffer.from('partial')])]){await writeFile(path,b);await assert.rejects(loadDeviceRequest(v.request));}
 await rm(path);await assert.rejects(loadDeviceRequest(v.request));await writeFile(path,bytes,{mode:0o600});
 const head=JSON.parse(await readFile(m.request.witness,'utf8'));await writeFile(m.request.witness,JSON.stringify({...head,sequence:1}));await assert.rejects(loadDeviceRequest(v.request));
}));
test('missing/expired independently held checkpoint and altered key references cannot be repaired by intake',()=>fixture(async v=>{
 const m=await loadDeviceRequest(v.request);const expired={...m.checkpoint,issuedAtMs:Date.now()-7200e3,expiresAtMs:Date.now()-1};const receipt=JSON.parse(await readFile(m.request.receipt,'utf8'));await writeFile(m.request.receipt,JSON.stringify({...receipt,snapshotCompletedAtMs:expired.issuedAtMs}));await writeFile(m.request.checkpoint,JSON.stringify(expired));await writeFile(m.request.witness,JSON.stringify({...m.witness,checkpointSha256:createHash('sha256').update(JSON.stringify(expired)).digest('hex')}));await assert.rejects(loadDeviceRequest(v.request));await writeFile(m.request.receipt,JSON.stringify(receipt));const altered={...m.checkpoint,archiveKeyId:'archive-v1'};await writeFile(m.request.checkpoint,JSON.stringify(altered));await writeFile(m.request.witness,JSON.stringify({...m.witness,checkpointSha256:createHash('sha256').update(JSON.stringify(altered)).digest('hex')}));await assert.rejects(loadDeviceRequest(v.request));await rm(m.request.checkpoint);await assert.rejects(loadDeviceRequest(v.request));
}));
test('cleanup ownership checks reject unowned, wrong-kind and substituted resource metadata',()=>{
 const run='abcdef123456',name='unlink-target-'+run,label='org.unlink.recovery-packaging';const x={Name:'/'+name,Id:'a'.repeat(64),Config:{Labels:{[label]:run}}};assert.equal(verifyDeviceOwnership('container',name,run,x,label),x);
 for(const patch of [{...x,Name:'/preexisting'},{...x,Config:{Labels:{[label]:'000000000000'}}},{...x,Id:''},{}])assert.throws(()=>verifyDeviceOwnership('container',name,run,patch,label));
 assert.throws(()=>verifyDeviceOwnership('volume',name,run,x,label));
});
test('unsupported platforms and live/unknown CLI modes fail closed without echoing private paths',()=>{
 assert.equal(devicePlatform('linux/arm64'),'linux/arm64');assert.equal(devicePlatform('linux/amd64'),'linux/amd64');for(const p of ['darwin/arm64','linux/ppc64le','linux/x64',''])assert.throws(()=>devicePlatform(p));
 const r=spawnSync(process.execPath,['--import','tsx','scripts/second-device-kit.ts','--execute','never-echo-private-path'],{encoding:'utf8',env:{PATH:process.env.PATH,NODE_ENV:'test'},timeout:15000});assert.equal(r.status,1);assert.equal(r.stdout,'');assert.equal(r.stderr.trim(),'SECOND_DEVICE_PREFLIGHT_BLOCKED');
 for(const args of [['--confirm-disposable','3e3000000003','--export-device-kit','--noble-ppc64'],['--confirm-disposable','3e3000000003','--export-device-kit','--noble-arm64','--execute'],['--confirm-disposable','3e3000000003','--restore-device-kit','--noble-arm64']]){const child=spawnSync(process.execPath,['--import','tsx','scripts/recovery-packaging-rehearsal.ts',...args],{encoding:'utf8',env:{PATH:process.env.PATH,NODE_ENV:'test'},timeout:15000});assert.equal(child.status,1);assert.equal(child.stdout,'');assert.match(child.stderr,/AssertionError/);}
});

test('portable migration socket path fits macOS sun_path without using its long default TMPDIR',async()=>{assert.ok(Buffer.byteLength(join(await deviceSocketParent(),'unlink-device-drift-123456','socket-123456','.s.PGSQL.5432'))<100);});

test('an older valid checkpoint cannot replace the independently retained newer witness',()=>fixture(async v=>{
 const m=await loadDeviceRequest(v.request),old={...m.checkpoint,sequence:1,previousSha256:null};const bytes=Buffer.from(JSON.stringify(old));const oldWitness={...m.witness,sequence:1,checkpointSha256:createHash('sha256').update(bytes).digest('hex')};
 assert.equal(verifyRecoveryCheckpoint(bytes,oldWitness,{run:old.run,manifestSha256:old.manifestSha256,ledgerSha256:old.ledgerSha256,snapshotCompletedAtMs:m.snapshotCompletedAtMs}).sequence,1);
 await writeFile(m.request.checkpoint,bytes);await assert.rejects(loadDeviceRequest(v.request));
}));
test('untrusted software inventory rejects a FIFO rather than blocking preflight',()=>fixture(async v=>{
 const m=await loadDeviceRequest(v.request),path='scripts/device-kit-fifo-'+randomBytes(6).toString('hex');
 try{assert.equal(spawnSync('/usr/bin/mkfifo',['-m','600',path]).status,0);const software=JSON.parse(await readFile(m.request.software,'utf8'));software.sourceFiles={...software.sourceFiles,[path]:'0'.repeat(64)};await writeFile(m.request.software,JSON.stringify(software));
 const child=spawnSync(process.execPath,['--import','tsx','scripts/second-device-kit.ts','--preflight',v.request],{encoding:'utf8',env:{PATH:process.env.PATH,NODE_ENV:'test'},timeout:5000,killSignal:'SIGKILL'});assert.equal(child.error,undefined);assert.equal(child.status,1);assert.equal(child.stderr.trim(),'SECOND_DEVICE_PREFLIGHT_BLOCKED');
 }finally{await rm(path,{force:true});}
}));

test('empty source inventories and path-substituted migration histories cannot claim software verification',()=>fixture(async v=>{
 const m=await loadDeviceRequest(v.request),software=JSON.parse(await readFile(m.request.software,'utf8'));await writeFile(m.request.software,JSON.stringify({...software,sourceFiles:{}}));await assert.rejects(loadDeviceRequest(v.request));
 const bad=structuredClone(software);bad.migrations[0].migration_name='../outside';await writeFile(m.request.software,JSON.stringify(bad));await assert.rejects(loadDeviceRequest(v.request));const modified=structuredClone(software);modified.sourceFiles['scripts/second-device-kit.ts']='0'.repeat(64);await writeFile(m.request.software,JSON.stringify(modified));await assert.rejects(loadDeviceRequest(v.request));const missing=structuredClone(software);delete missing.platforms['linux/amd64'];await writeFile(m.request.software,JSON.stringify(missing));await assert.rejects(loadDeviceRequest(v.request));
}));

test('export rejects source path traversal before creating any output directory',()=>fixture(async v=>{
 const root=join(v.root,'new-export');const input={...v.exportInput,root,software:{...v.exportInput.software,sourceFiles:{'../outside':'0'.repeat(64)}}};await assert.rejects(exportDeviceKit(input));await assert.rejects(lstat(root),{code:'ENOENT'});const plaintext=join(v.root,'plaintext');await writeFile(plaintext,'unrelated synthetic plaintext content',{mode:0o600});await assert.rejects(readDeviceCiphertext(plaintext));const oversized=Buffer.alloc(16*1024*1024+1);Buffer.from('UNLINKED-BACKUP-1\n').copy(oversized);await writeFile(plaintext,oversized);await assert.rejects(readDeviceCiphertext(plaintext));
}));

test('intake keeps the exact verified checkpoint head and cutoff despite later input replacement',()=>fixture(async v=>{
 const m=await loadDeviceRequest(v.request),old={...m.checkpoint,sequence:1,previousSha256:null};const oldBytes=JSON.stringify(old),oldHead={...m.witness,sequence:1,checkpointSha256:createHash('sha256').update(oldBytes).digest('hex')};
 const script=join(v.root,'replace-after-inspection.mjs');
 await writeFile(script,`import fs from 'node:fs/promises';import {syncBuiltinESMExports} from 'node:module';import assert from 'node:assert/strict';
 const original=fs.open;let reads=0;fs.open=async function(path,...args){if(String(path)===${JSON.stringify(m.request.keyCapsule)}&&++reads===1){await fs.writeFile(${JSON.stringify(m.request.checkpoint)},${JSON.stringify(oldBytes)});await fs.writeFile(${JSON.stringify(m.request.witness)},${JSON.stringify(JSON.stringify(oldHead))});}return original.call(this,path,...args);};syncBuiltinESMExports();
 const {loadDeviceRequest}=await import(${JSON.stringify(new URL('../scripts/second-device-kit.ts',import.meta.url).href)});const loaded=await loadDeviceRequest(${JSON.stringify(v.request)});assert.ok(reads>=1,'Replacement trigger must run in both versions');assert.equal(loaded.checkpoint.sequence,loaded.intake.sequence,'Unverified replacement must not become restore authority');assert.equal(loaded.checkpoint.sequence,2);console.log('VERIFIED_SNAPSHOT_RETAINED');`,{flag:'wx',mode:0o600});
 const child=spawnSync(process.execPath,['--import','tsx',script],{encoding:'utf8',env:{PATH:process.env.PATH,NODE_ENV:'test'},timeout:10000});assert.equal(child.error,undefined);assert.equal(child.status,0,child.stderr);assert.equal(child.stdout.trim(),'VERIFIED_SNAPSHOT_RETAINED');
}));

test('capsule hash validation and key recovery use the same encrypted artifact',()=>fixture(async v=>{
 const m=await loadDeviceRequest(v.request),replacement=join(v.root,'replacement.enc'),plaintext=join(v.root,'replacement.private'),unlock=Buffer.from((await readFile(m.request.unlock,'utf8')).trim(),'hex');
 try{await writeFile(plaintext,JSON.stringify({version:1,run:m.intake.run,archiveKeyId:m.intake.archiveKeyId,ledgerKeyId:m.intake.ledgerKeyId,archiveKey:'0'.repeat(64),ledgerKey:'0'.repeat(64)}),{flag:'wx',mode:0o600});await encryptArchive(plaintext,replacement,unlock);}finally{unlock.fill(0);await rm(plaintext,{force:true});}
 const expected=createHash('sha256').update(v.key).digest('hex'),script=join(v.root,'replace-capsule.mjs');
 await writeFile(script,`import fs from 'node:fs/promises';import {syncBuiltinESMExports} from 'node:module';import {createHash} from 'node:crypto';import assert from 'node:assert/strict';
 const original=fs.open;let swapped=false;fs.open=async function(path,...args){if(String(path)===${JSON.stringify(m.request.unlock)}&&!swapped){swapped=true;await fs.copyFile(${JSON.stringify(replacement)},${JSON.stringify(m.request.keyCapsule)});}return original.call(this,path,...args);};syncBuiltinESMExports();
 const {loadDeviceRequest}=await import(${JSON.stringify(new URL('../scripts/second-device-kit.ts',import.meta.url).href)});const loaded=await loadDeviceRequest(${JSON.stringify(v.request)});assert.ok(swapped);assert.ok(createHash('sha256').update(Buffer.from(loaded.keys.archiveKey,'hex')).digest('hex')===${JSON.stringify(expected)},'Unverified capsule replacement must not supply recovery keys');console.log('VERIFIED_CAPSULE_RETAINED');`,{flag:'wx',mode:0o600});
 const child=spawnSync(process.execPath,['--import','tsx',script],{encoding:'utf8',env:{PATH:process.env.PATH,NODE_ENV:'test'},timeout:10000});assert.equal(child.error,undefined);assert.equal(child.status,0,child.stderr);assert.equal(child.stdout.trim(),'VERIFIED_CAPSULE_RETAINED');
}));
