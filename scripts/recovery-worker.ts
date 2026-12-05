/** Local qualification worker only. No provider adapter, endpoint override or cloud mode. */
import assert from 'node:assert/strict';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {createConnection,createServer,type Socket} from 'node:net';
import {connect as tlsConnect,checkServerIdentity,type TLSSocket} from 'node:tls';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,statfs,stat,lstat,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import packagingImages from '../ops/recovery-packaging/images.json';
import {encryptArchive,decryptArchive,archiveChecksum} from './backup-archive';
import {verifyRecoveryCheckpoint,type RecoveryCheckpoint,type RecoveryWitness} from './recovery-custody';

export type WorkerDatabase={host:string;database:string;user:string;password:string;ca:string;fingerprint:string};
export type WorkerInput={mode:'LOCAL_DISPOSABLE_ONLY';run:string;action:'probe'|'backup'|'restore';database:WorkerDatabase;archiveKey?:string;ledgerKey?:string;checkpoint?:RecoveryCheckpoint;witness?:RecoveryWitness;snapshotCompletedAtMs?:number;localPauseAt?:'artifact-authentication'|'pg-restore'|'final-validation'};
export function validateWorkerInput(value:unknown):WorkerInput{
 assert.ok(value&&typeof value==='object'&&!Array.isArray(value));const v=value as WorkerInput;
 assert.equal(v.mode,'LOCAL_DISPOSABLE_ONLY');assert.match(v.run,/^[a-f0-9]{12}$/);assert.ok(['probe','backup','restore'].includes(v.action));
 assert.deepEqual(Object.keys(v).sort(),['mode','run','action','database',...(v.action==='probe'?[]:['archiveKey']),...(v.action==='restore'?['ledgerKey','checkpoint','witness','snapshotCompletedAtMs']:[]),...(v.localPauseAt===undefined?[]:['localPauseAt'])].sort());
 if(v.localPauseAt!==undefined){assert.equal(v.action,'restore');assert.ok(['artifact-authentication','pg-restore','final-validation'].includes(v.localPauseAt));}
 const d=v.database;assert.ok(d&&typeof d==='object');assert.deepEqual(Object.keys(d).sort(),['host','database','user','password','ca','fingerprint'].sort());
 assert.ok(d.host===`unlink-source-${v.run}`||d.host===`unlink-target-${v.run}`);assert.match(d.database,new RegExp(`^(unlinked_rehearsal_${v.run}_test|unlinked_restore_drill_${v.run})$`));
 assert.equal(d.user,d.database+'_owner');assert.match(d.password,/^[a-f0-9]{64}$/);assert.match(d.fingerprint,/^[A-F0-9]{64}$/);assert.ok(typeof d.ca==='string'&&d.ca.length<8192&&d.ca.includes('BEGIN CERTIFICATE'));
 if(v.action==='backup')assert.equal(d.host,`unlink-source-${v.run}`);
 if(v.action==='restore'){assert.equal(d.host,`unlink-target-${v.run}`);assert.equal(d.database,`unlinked_restore_drill_${v.run}`);assert.match(v.ledgerKey!,/^[a-f0-9]{64}$/);}
 if(v.action!=='probe')assert.match(v.archiveKey!,/^[a-f0-9]{64}$/);
 return v;
}
export function verifyWorkerPeer(host:string,fingerprint:string,certificate:Parameters<typeof checkServerIdentity>[1]){
 const error=checkServerIdentity(host,certificate);if(error)return error;
 return createHash('sha256').update(certificate.raw).digest('hex').toUpperCase()===fingerprint?undefined:new Error('TLS_PEER_PIN_REJECTED');
}
/** PostgreSQL SSLRequest, then TLS. No application/auth bytes sent until validation. */
async function pinnedTransport(d:WorkerDatabase,dial?:{host:'127.0.0.1';port:number}):Promise<TLSSocket>{
 if(dial){assert.equal(dial.host,'127.0.0.1');assert.ok(dial.port>=1024&&dial.port<=65535&&dial.port!==5432);}
 const raw=createConnection(dial??{host:d.host,port:5432});raw.setTimeout(5000,()=>raw.destroy(new Error('TLS_DEADLINE')));
 try{
  await new Promise<void>((ok,no)=>{raw.once('error',no);raw.once('connect',()=>{raw.removeListener('error',no);ok();});});
  const response=await new Promise<Buffer>((ok,no)=>{const fail=(e:Error)=>{raw.removeListener('data',got);no(e);};const got=(b:Buffer)=>{raw.removeListener('error',fail);ok(b);};raw.once('error',fail);raw.once('data',got);const request=Buffer.alloc(8);request.writeInt32BE(8);request.writeInt32BE(80877103,4);raw.write(request);});
  assert.equal(response.length,1);assert.equal(response[0],83,'TLS is mandatory');
  const secure=tlsConnect({socket:raw,servername:d.host,ca:d.ca,rejectUnauthorized:true,minVersion:'TLSv1.3',checkServerIdentity:(host,cert)=>verifyWorkerPeer(host,d.fingerprint,cert)});
  await new Promise<void>((ok,no)=>{secure.once('error',no);secure.once('secureConnect',()=>{secure.removeListener('error',no);ok();});});
  assert.equal(secure.authorized,true);assert.equal(secure.isSessionReused(),false);assert.equal(createHash('sha256').update(secure.getPeerCertificate().raw).digest('hex').toUpperCase(),d.fingerprint);
  secure.setTimeout(30000,()=>secure.destroy(new Error('TRANSPORT_DEADLINE')));return secure;
 }catch(error){raw.destroy();throw error;}
}
/** Owner-only AF_UNIX transport, with a new pinned TLS session for each client.
 * Optional loopback dial is only for the verified local Docker controller.
 */
export async function withPinnedUnix<T>(d:WorkerDatabase,workspace:string,action:(directory:string)=>Promise<T>,maximum=1,dial?:{host:'127.0.0.1';port:number}){
 assert.ok(Number.isSafeInteger(maximum)&&maximum>=1&&maximum<=16);const run=d.host.match(/^unlink-(?:source|target)-([a-f0-9]{12})$/)?.[1];validateWorkerInput({mode:'LOCAL_DISPOSABLE_ONLY',run,action:'probe',database:d});
 const meta=await lstat(workspace);assert.ok(meta.isDirectory()&&!meta.isSymbolicLink()&&!(meta.mode&0o077)&&meta.uid===process.getuid?.());assert.equal(await realpath(workspace),workspace);
 const directory=await mkdtemp(join(workspace,'socket-'));const streams=new Set<Socket>();const pending=new Set<Promise<void>>();let connections=0,closed=false;
 const server=createServer({pauseOnConnect:true},socket=>{
  streams.add(socket);socket.on('error',()=>{});socket.on('close',()=>streams.delete(socket));
  if(++connections>maximum){socket.destroy();return;}
  const task=pinnedTransport(d,dial).then(secure=>{
   if(closed||socket.destroyed){secure.destroy();return;}
   streams.add(secure);secure.on('error',()=>socket.destroy());socket.on('close',()=>secure.destroy());secure.on('close',()=>{streams.delete(secure);socket.destroy();});
   socket.pipe(secure).pipe(socket);socket.resume();
  }).catch(()=>{socket.destroy();}).finally(()=>pending.delete(task));pending.add(task);
 });
 try{
  await new Promise<void>((ok,no)=>{server.once('error',no);server.listen(join(directory,'.s.PGSQL.5432'),()=>ok());});
  return await action(directory);
 }finally{closed=true;for(const s of streams)s.destroy();await Promise.allSettled(pending);await new Promise<void>(ok=>server.close(()=>ok()));await rm(directory,{recursive:true,force:true});}
}
/** Fixed native TLS/authentication policy; caller routing/env cannot be inherited. */
export function nativeConnectionEnvironment(d:WorkerDatabase,caFile:string,passwordFile:string,receipt:string):NodeJS.ProcessEnv{
 const run=d.host.match(/^unlink-(?:source|target)-([a-f0-9]{12})$/)?.[1];validateWorkerInput({mode:'LOCAL_DISPOSABLE_ONLY',run,action:'probe',database:d});
 for(const path of [caFile,passwordFile,receipt])assert.match(path,/^\/work\/recovery-[a-zA-Z0-9-]+\/[a-z-]+\.(?:pem|private|jsonl)$/);
 return {NODE_ENV:'production',PATH:'/usr/bin:/bin',HOME:'/nonexistent',LD_LIBRARY_PATH:'/opt/pg/lib',
  PGHOST:d.host,PGPORT:'5432',PGDATABASE:d.database,PGUSER:d.user,PGPASSFILE:passwordFile,
  PGSSLMODE:'verify-full',PGSSLROOTCERT:caFile,PGCHANNELBINDING:'require',PGREQUIREAUTH:'scram-sha-256',
  PGSSLMINPROTOCOLVERSION:'TLSv1.3',PGSSLMAXPROTOCOLVERSION:'TLSv1.3',PGGSSENCMODE:'disable',PGCONNECT_TIMEOUT:'5',
  UNLINK_NATIVE_PEER_SHA256:d.fingerprint,UNLINK_NATIVE_HOSTNAME:d.host,UNLINK_NATIVE_TLS_RECEIPT:receipt};
}
async function pgTool(tool:'pg_dump'|'pg_restore'|'psql',d:WorkerDatabase,workspace:string,path?:string,sql?:string){
 const caFile=join(workspace,'native-ca.pem'),passwordFile=join(workspace,'native-password.private'),receipt=join(workspace,'native-peer.jsonl');
 const pin='/opt/unlink/libpq-peer-pin.so',hash=(await readFile('/opt/unlink/peer-pin.sha256','utf8')).split(/\s/)[0];
 assert.equal(createHash('sha256').update(await readFile(pin)).digest('hex'),hash,'Native peer verifier integrity');
 const meta=await lstat(pin);assert.ok(meta.isFile()&&!meta.isSymbolicLink()&&!(meta.mode&0o222));
 await writeFile(caFile,d.ca,{flag:'wx',mode:0o600});await writeFile(passwordFile,`${d.host}:5432:${d.database}:${d.user}:${d.password}\n`,{flag:'wx',mode:0o600});await writeFile(receipt,'',{flag:'wx',mode:0o600});
 try{
 const args=tool==='pg_dump'?['--format=custom','--no-owner','--no-acl','--file',path!]:tool==='pg_restore'?['--exit-on-error','--single-transaction','--no-owner','--no-acl','--dbname',d.database,path!]:['--no-psqlrc','--tuples-only','--no-align','--set=ON_ERROR_STOP=1','--file=-'];
 const output=await new Promise<string>((ok,no)=>{
  let bytes=0,text='';const child=spawn('/opt/pg/bin/'+tool,args,{env:{...nativeConnectionEnvironment(d,caFile,passwordFile,receipt),PGAPPNAME:'unlink-native-'+tool},stdio:['pipe','pipe','pipe'],timeout:90000});
  child.stdout?.on('data',b=>{bytes+=b.length;if(bytes>8192)child.kill();else text+=b.toString();});child.stdin.on('error',()=>{});child.stdin.end(tool==='psql'?sql+';\n':undefined);child.stderr?.resume();child.once('error',()=>no(new Error('PG_TOOL_START_FAILED')));child.once('close',code=>code===0?ok(text):no(new Error('PG_TOOL_FAILED')));
 });
 const peers=(await readFile(receipt,'utf8')).trim().split('\n').map(line=>JSON.parse(line));assert.equal(peers.length,1,'Exactly one native TLS peer must be verified');
 assert.deepEqual(peers[0],{fingerprint:d.fingerprint,protocol:'TLSv1.3',resumed:false,caVerified:true,hostnameVerified:true,libpqVersion:packagingImages.libpqVersion});
 const data=tool==='psql'?JSON.parse(output):undefined;
 if(data){assert.equal(data.database,d.database);assert.equal(data.role,d.user);assert.equal(data.ssl,true);assert.equal(data.protocol,'TLSv1.3');assert.equal(data.superuser,false);}
 return {...(data?{data}:{}),tool,peer:peers[0],sslmode:'verify-full',channelBinding:'require',requiredAuth:'scram-sha-256',nativeAuthentication:'SCRAM-SHA-256-PLUS'};
 }finally{for(const file of [caFile,passwordFile,receipt])await rm(file,{force:true});}
}
export async function runRecoveryWorker(input:unknown){
 const v=validateWorkerInput(input);assert.notEqual(process.getuid?.(),0);assert.equal((await statfs('/work')).type,0x01021994,'Memory-backed scratch required');assert.equal((await stat('/work')).mode&0o077,0);
 const workspace=await mkdtemp('/work/recovery-'),key=v.archiveKey?Buffer.from(v.archiveKey,'hex'):undefined;
 try{
  async function checkpoint(stage:WorkerInput['localPauseAt']){
   if(v.localPauseAt!==stage)return;
   await writeFile('/work/local-checkpoint.json',JSON.stringify({stage}),{flag:'wx',mode:0o600});
   const deadline=Date.now()+30000;
   while(Date.now()<deadline){try{await lstat('/work/local-resume');return;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}await wait(25);}
   throw Error('LOCAL_CHECKPOINT_DEADLINE');
  }
  const identitySql="'database',current_database(),'role',current_user,'ssl',(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),'protocol',(SELECT version FROM pg_stat_ssl WHERE pid=pg_backend_pid()),'superuser',(SELECT rolsuper FROM pg_roles WHERE rolname=current_user)";
  const quarantinedSql="NOT EXISTS(SELECT 1 FROM pg_database d CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname=current_database() AND a.privilege_type='CONNECT' AND a.grantee<>d.datdba)";
  async function identity(extra='') {return pgTool('psql',v.database,workspace,undefined,"SELECT json_build_object("+identitySql+extra+")");}
  if(v.action==='probe'){const native=await identity();return {status:'PASS',transport:'direct native TLSv1.3 with channel binding and pre-authentication pin',uid:process.getuid?.(),native};}
  const dump=join(workspace,'snapshot.dump');
  if(v.action==='backup'){
   await identity();
   const native=await pgTool('pg_dump',v.database,workspace,dump);const customFormatBytes=(await stat(dump)).size;assert.ok(customFormatBytes<16*1024*1024);assert.equal((await readFile(dump)).subarray(0,5).toString(),'PGDMP');
   await encryptArchive(dump,'/artifacts/snapshot.enc',key!);return {status:'PASS',native,customFormatBytes,sha256:await archiveChecksum('/artifacts/snapshot.enc'),bytes:(await stat('/artifacts/snapshot.enc')).size};
  }
  const manifestHash=await archiveChecksum('/artifacts/manifest.enc'),ledgerHash=await archiveChecksum('/artifacts/ledger.enc');
  verifyRecoveryCheckpoint(Buffer.from(JSON.stringify(v.checkpoint)),v.witness,{run:v.run,manifestSha256:manifestHash,ledgerSha256:ledgerHash,snapshotCompletedAtMs:v.snapshotCompletedAtMs!});
  await decryptArchive('/artifacts/manifest.enc',join(workspace,'manifest'),key!);const manifest=JSON.parse(await readFile(join(workspace,'manifest'),'utf8'));await checkpoint('artifact-authentication');
  assert.equal(manifest.snapshotSha256,await archiveChecksum('/artifacts/snapshot.enc'));assert.equal(manifest.ledgerSha256,ledgerHash);
  await decryptArchive('/artifacts/ledger.enc',join(workspace,'ledger'),key!);const ledger=JSON.parse(await readFile(join(workspace,'ledger'),'utf8'));
  assert.match(ledger.signature,/^[a-f0-9]{64}$/);assert.ok(timingSafeEqual(Buffer.from(ledger.signature,'hex'),createHmac('sha256',Buffer.from(v.ledgerKey!,'hex')).update('ledger-file:'+JSON.stringify(ledger.payload)).digest()),'Ledger HMAC mismatch');
  assert.equal(ledger.payload.database,`unlinked_rehearsal_${v.run}_test`);assert.ok(Array.isArray(ledger.payload.entries));
  await decryptArchive('/artifacts/snapshot.enc',dump,key!);
  const before=await identity(",'quarantined',"+quarantinedSql+",'occupied',EXISTS(SELECT 1 FROM pg_namespace WHERE nspname IN ('identity','community'))");
  assert.equal(before.data.quarantined,true,'Target must deny CONNECT to PUBLIC and non-owner roles');assert.equal(before.data.occupied,false,'Fresh target required');
  await checkpoint('pg-restore');
  const native=await pgTool('pg_restore',v.database,workspace,dump);
  await checkpoint('final-validation');
  const after=await identity(",'quarantined',"+quarantinedSql+",'keyMatches',(SELECT secret=decode('"+v.ledgerKey+"','hex') FROM identity.lifecycle_keys WHERE name='deletion-v1')");
  assert.equal(after.data.quarantined,true);assert.equal(after.data.keyMatches,true,'Restored lifecycle key mismatch');
  return {status:'RESTORED_QUARANTINED',native,grantsAndDeletionReconciliation:'REQUIRED_BEFORE_APPLICATION_ACCESS'};
 }finally{key?.fill(0);await rm(workspace,{recursive:true,force:true});}
}
// The bundled entrypoint supplies stdin; imports have no execution side effects.
export async function workerMain(){
 process.umask(0o077);let bytes=0;const chunks:Buffer[]=[];
 try{assert.equal(process.argv.length,2);assert.ok(!process.env.NODE_PG_FORCE_NATIVE&&!process.env.PG_FORCE_NATIVE&&!process.env.PGOPTIONS&&!process.env.NODE_OPTIONS);assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED,'0');for await(const b of process.stdin){bytes+=b.length;if(bytes>65536)throw Error('INPUT_LIMIT');chunks.push(b);}const result=await runRecoveryWorker(JSON.parse(Buffer.concat(chunks).toString()));process.stdout.write(JSON.stringify(result)+'\n');}
 catch(error){const message=error instanceof Error?error.message:'';const code=['PG_TOOL_FAILED','PG_TOOL_START_FAILED'].includes(message)?message:'VALIDATION_OR_TRANSPORT_FAILED';process.stderr.write('RECOVERY_WORKER_FAILED:'+code+'\n');process.exitCode=1;}
}
