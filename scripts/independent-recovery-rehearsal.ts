/** Owned-cluster recovery test only. No provider, upload, or ordinary database fallback. */
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,rm,stat,realpath} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from 'pg';
import {hashPassword} from 'better-auth/crypto';
import {databaseName,databaseUrl,type DatabaseAccess} from './database-env';
import {applyDatabaseGrants} from './database-grants';
import {databaseSecurityInventory} from './database-security-inventory';
import {encryptArchive,decryptArchive,archiveChecksum} from './backup-archive';
import {publicCertificate,requireLiveCertificate} from './postgres-certificate-rehearsal';
import {type ArtifactName} from './recovery-artifact-handoff';
import {R2BackupStorage,OfflineR2Wire,authenticateCiphertext,type ObjectReceipt} from './recovery-r2-storage';
import {verifyRecoveryCheckpoint,type RecoveryWitness,type RecoveryCheckpoint} from './recovery-custody';
import {crossroadsFields} from '../tests/structured-fixtures';

process.umask(0o077);
assert.equal(process.argv.slice(2).join(' '),'--confirm-owned-independent-recovery');
assert.match(process.env.UNLINKED_DATABASE_REHEARSAL??'',/^[a-f0-9]{12}$/);
const sourceContainer=process.env.UNLINKED_REHEARSAL_CONTAINER!;
assert.equal(sourceContainer,'unlinked-rehearsal-'+process.env.UNLINKED_DATABASE_REHEARSAL);
const sourceUrl=new URL(databaseUrl('test','owner'));
const id=randomBytes(6).toString('hex'),name='unlinked-rehearsal-'+id,hostname=`restore-${id}.rehearsal.invalid`,database='unlinked_restore_drill_'+id;
const docker='/Applications/Docker.app/Contents/Resources/bin/docker',label='org.unlink.database-rehearsal';
const root=await mkdtemp(resolve('.tmp/restore-drill-independent-')),inputs=join(root,'inputs'),report=resolve('.tmp/independent-recovery',id);
await mkdir(inputs,{mode:0o700});await mkdir(report,{recursive:true,mode:0o700});
const result:Record<string,unknown>={id,sourceRun:process.env.UNLINKED_DATABASE_REHEARSAL,cloud:'NOT TESTED',release:'NO_GO',checks:[]};
const checks=result.checks as string[],roles:DatabaseAccess[]=['owner','content','identity','auth','onboarding','writer','safety','moderation','lifecycle','retention','curator','insider','mediaworker','activation'];
let artifactStore:R2BackupStorage|undefined,artifactWire:OfflineR2Wire|undefined,retrievalDirectory:string|undefined;const receipts:ObjectReceipt[]=[];
const created={network:false,volume:false,container:false};let paused=false,sourceVerified=false,source:Client|undefined,admin:Client|undefined,restored:Client|undefined,stage='source identity',failed=false;
const accounts:{id:string;session:string;credential:string;profile:string}[]=[],credentials=new Map<DatabaseAccess,string>();
function command(bin:string,args:string[],env:NodeJS.ProcessEnv=process.env){return execFileSync(bin,args,{env,timeout:120000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']}).toString();}
function dock(args:string[],env?:NodeJS.ProcessEnv){return command(docker,['--context','desktop-linux',...args],env);}
function pass(name:string){checks.push(name);}
function pg(tool:string,args:string[],url:URL,container:string,host='127.0.0.1'){
 return command(process.execPath,['scripts/rehearsal-pg-tool.mjs',tool,...args],{...process.env,UNLINKED_REHEARSAL_CONTAINER:container,UNLINKED_REHEARSAL_TOOL_HOST:host,PGDATABASE:url.pathname.slice(1),PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGOPTIONS:tool==='pg_dump'?'-c default_transaction_read_only=on -c statement_timeout=60000':'-c statement_timeout=60000'});
}
function ledger(action:string,path:string,restore?:string,apply=false){
 return JSON.parse(command(process.execPath,['--import','tsx','scripts/privacy-ledger.ts',restore?'restore-test':'test',action,path,...(restore?['--isolated-restore']:[]),...(apply?['--apply']:[])],{...process.env,...(restore?{RESTORE_MIGRATION_DATABASE_URL:restore,UNLINKED_REHEARSAL_PORT:new URL(restore).port,UNLINKED_REHEARSAL_CA:join(inputs,'ca.crt')}:{} )}));
}
try{
 assert.equal((await realpath(root)),root);assert.equal((await stat(root)).mode&0o077,0);
 const sourceInfo=JSON.parse(dock(['inspect',sourceContainer]))[0];assert.equal(sourceInfo.Config.Labels[label],process.env.UNLINKED_DATABASE_REHEARSAL);
 const binding=sourceInfo.NetworkSettings.Ports['5432/tcp'];assert.equal(binding.length,1);assert.equal(binding[0].HostIp,'127.0.0.1');assert.equal(binding[0].HostPort,sourceUrl.port);
 source=new Client({connectionString:sourceUrl.toString()});await source.connect();
 const before=await databaseSecurityInventory(source,databaseName('test'));assert.equal((await source.query('SELECT count(*)::int n FROM identity.accounts')).rows[0].n,0);assert.equal((await source.query('SELECT count(*)::int n FROM identity.deletion_ledger')).rows[0].n,0);
 const sourceAdmin=new Client({connectionString:process.env.UNLINKED_ADMIN_URL});await sourceAdmin.connect();let sourceSystem:string;
 try{assert.equal((await sourceAdmin.query('SELECT pg_postmaster_start_time()::text t')).rows[0].t,(await source.query('SELECT pg_postmaster_start_time()::text t')).rows[0].t);sourceSystem=(await sourceAdmin.query('SELECT system_identifier::text id FROM pg_control_system()')).rows[0].id;}finally{await sourceAdmin.end();}
 sourceVerified=true;pass('exact owned source identity, TLS, empty fixtures and catalog baseline');
 stage='synthetic fixtures';
 for(let i=0;i<2;i++){
  const account=(await source.query('INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id',[`independent-${id}-${i}@example.test`])).rows[0].id;
  const credential=(await source.query("INSERT INTO identity.auth_credentials(user_id,provider_id,provider_account_id,password) VALUES($1::uuid,'credential',$1::text,$2) RETURNING id",[account,await hashPassword(randomBytes(24).toString('hex'))])).rows[0].id;
  const session=(await source.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day') RETURNING id",[account,randomBytes(32).toString('hex')])).rows[0].id;
  const profile=(await source.query('SELECT * FROM identity.complete_onboarding($1,$2)',[session,`recovery_${id}_${i}`])).rows[0].id;accounts.push({id:account,credential,session,profile});
 }
 const post=(await source.query('SELECT * FROM community.publish_structured($1,$2,$3)',[accounts[1].session,JSON.stringify(crossroadsFields()),randomUUID()])).rows[0].id;
 const shelf=(await source.query("SELECT community.shelf_command($1,'create',NULL,$2,0,$3) v",[accounts[1].session,JSON.stringify({name:'Synthetic recovery shelf',description:''}),randomUUID()])).rows[0].v.id;
 await source.query('SELECT community.set_saved($1,$2,true)',[accounts[1].session,post]);
 const token=(await source.query('SELECT item_token FROM identity.saved_posts WHERE account_id=$1 AND post_id=$2',[accounts[1].id,post])).rows[0].item_token;
 await source.query("SELECT community.shelf_command($1,'item',$2,$3,0,$4)",[accounts[1].session,post,JSON.stringify({token,shelfId:shelf,note:'Synthetic private recovery note'}),randomUUID()]);
 const migrationManifest=(await source.query('SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name')).rows;
 const snapshot=join(root,'snapshot.dump'),archive=join(root,'snapshot.enc'),key=randomBytes(32),snapshotStart=Date.now();
 stage='custom format encrypted snapshot';pg('pg_dump',['--format=custom','--no-owner','--no-acl','--file',snapshot],sourceUrl,sourceContainer);
 const plaintextBytes=(await stat(snapshot)).size;assert.equal((await readFile(snapshot)).subarray(0,5).toString(),'PGDMP');
 await encryptArchive(snapshot,archive,key);await rm(snapshot);const checksum=await archiveChecksum(archive);
 result.backup={durationMs:Date.now()-snapshotStart,customFormatBytes:plaintextBytes,encryptedBytes:(await stat(archive)).size,sha256:checksum,encryption:'AES-256-GCM',globals:'fresh roles plus reviewed grant policy; no exported passwords'};
 const staleLedgerPath=join(root,'stale-ledger.private'),staleLedgerArchive=join(root,'stale-ledger.enc');assert.equal(ledger('export',staleLedgerPath).entries,0);await encryptArchive(staleLedgerPath,staleLedgerArchive,key);await rm(staleLedgerPath);
 await source.query('SELECT identity.complete_account_deletion($1,$2,0,$3,$4)',[accounts[0].session,accounts[0].credential,randomUUID(),randomBytes(32).toString('hex')]);
 const ledgerPath=join(root,'ledger.private'),ledgerArchive=join(root,'ledger.enc');assert.equal(ledger('export',ledgerPath).entries,1);await encryptArchive(ledgerPath,ledgerArchive,key);await rm(ledgerPath);
 const manifestPath=join(root,'manifest.private'),manifest={version:1,postgresMajor:17,format:'custom',roles,migrations:migrationManifest,grantPolicySha256:createHash('sha256').update(await readFile('scripts/database-grants.ts')).digest('hex'),snapshotSha256:checksum,ledgerSha256:await archiveChecksum(ledgerArchive)};
 await writeFile(manifestPath,JSON.stringify(manifest),{mode:0o600});await encryptArchive(manifestPath,join(root,'manifest.enc'),key);await rm(manifestPath);
 // Copy only authenticated ciphertext across the simulated backup handoff.
 let handoff=join(root,'handoff');await mkdir(handoff,{mode:0o700});
 const artifacts=[];for(const file of ['snapshot.enc','ledger.enc','manifest.enc']){await writeFile(join(handoff,file),await readFile(join(root,file)),{mode:0o600,flag:'wx'});artifacts.push({file,bytes:(await stat(join(handoff,file))).size,sha256:await archiveChecksum(join(handoff,file))});}result.artifacts=artifacts;
 const credential={accessKeyId:'SYNTHETIC',secretAccessKey:randomBytes(32).toString('hex'),version:'synthetic-v1',expiresAtMs:Date.now()+3600e3};artifactWire=new OfflineR2Wire(()=>credential);
 artifactStore=new R2BackupStorage({accountId:'0'.repeat(32),bucket:'unlink-synthetic-recovery',run:id,credentialVersion:credential.version,retainUntilMs:Date.now()+24*3600e3},()=>credential,artifactWire);
 for(const receipt of artifacts)receipts.push(await artifactStore.upload(await authenticateCiphertext(receipt.file as ArtifactName,join(root,receipt.file),key)));
 // This witness is intentionally operator-held in memory, never in the object store.
 // Durable off-platform custody and source-process loss are still cloud prerequisites.
 const checkpointIssued=Date.now(),checkpoint:RecoveryCheckpoint={version:1,run:id,sequence:1,previousSha256:null,manifestSha256:await archiveChecksum(join(root,'manifest.enc')),ledgerSha256:manifest.ledgerSha256,archiveKeyId:'synthetic-archive-v1',ledgerKeyId:'synthetic-ledger-v1',issuedAtMs:checkpointIssued,expiresAtMs:checkpointIssued+3600e3};
 const checkpointBytes=Buffer.from(JSON.stringify(checkpoint)),witness:RecoveryWitness={sequence:1,checkpointSha256:createHash('sha256').update(checkpointBytes).digest('hex'),archiveKeyIds:[checkpoint.archiveKeyId],ledgerKeyIds:[checkpoint.ledgerKeyId]};
 assert.equal(await archiveChecksum(join(handoff,'snapshot.enc')),checksum);
 await assert.rejects(decryptArchive(join(handoff,'snapshot.enc'),snapshot,randomBytes(32)));await assert.rejects(stat(snapshot),{code:'ENOENT'});
 const corrupted=join(root,'corrupt.enc'),bytes=await readFile(archive);bytes[bytes.length-20]^=1;await writeFile(corrupted,bytes,{mode:0o600});await assert.rejects(decryptArchive(corrupted,snapshot,key));await assert.rejects(stat(snapshot),{code:'ENOENT'});
 pass('custom dump encrypted before archive handoff; ciphertext hash, wrong-key and tamper rejection');
 stage='new cluster TLS and resource creation';
 const image=JSON.parse(await readFile('ops/hardened-database/image.lock.json','utf8'));const details=JSON.parse(dock(['image','inspect',image.image]))[0];assert.equal(details.Architecture,'arm64');assert.equal(details.Os,'linux');
 command('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(root,'ca.key'),'-out',join(inputs,'ca.crt'),'-days','1','-subj','/CN=Unlink independent restore CA']);
 command('/usr/bin/openssl',['req','-new','-newkey','rsa:2048','-nodes','-keyout',join(inputs,'server.key'),'-out',join(root,'server.csr'),'-subj','/CN='+hostname]);
 await writeFile(join(root,'server.ext'),`subjectAltName=DNS:${hostname},IP:127.0.0.1\nextendedKeyUsage=serverAuth\n`);
 command('/usr/bin/openssl',['x509','-req','-in',join(root,'server.csr'),'-CA',join(inputs,'ca.crt'),'-CAkey',join(root,'ca.key'),'-CAcreateserial','-CAserial',join(root,'ca.srl'),'-out',join(inputs,'server.crt'),'-days','1','-extfile',join(root,'server.ext')]);
 const adminPassword=randomBytes(32).toString('hex');await writeFile(join(inputs,'password'),adminPassword,{mode:0o600});
 await writeFile(join(inputs,'pg_hba.conf'),'local all all scram-sha-256\nhostssl all all 0.0.0.0/0 scram-sha-256\nhostnossl all all 0.0.0.0/0 reject\nhostssl all all ::/0 scram-sha-256\nhostnossl all all ::/0 reject\n');
 dock(['network','create','--label',`${label}=${id}`,name]);created.network=true;dock(['volume','create','--label',`${label}=${id}`,name]);created.volume=true;
 const uid=String(process.getuid!()),gid=String(process.getgid!());assert.notEqual(uid,'0');
 dock(['run','--rm','--network=none','--read-only','--cap-drop=ALL','--cap-add=CHOWN','--user=0','--mount',`type=volume,src=${name},dst=/var/lib/postgresql/data,volume-nocopy`,'--entrypoint=install',image.image,'-d','-o',uid,'-g',gid,'-m','0700','/var/lib/postgresql/data/pgdata']);
 dock(['create','--name',name,'--label',`${label}=${id}`,'--network',name,'--network-alias',hostname,'--publish','127.0.0.1::5432','--user',uid+':'+gid,'--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=768m','--memory-swap=768m','--cpus=1','--pids-limit=128','--restart=no','--tmpfs',`/tmp:rw,nosuid,nodev,size=16777216,uid=${uid},gid=${gid}`,'--tmpfs',`/var/run/postgresql:rw,nosuid,nodev,size=16777216,uid=${uid},gid=${gid}`,'--mount',`type=volume,src=${name},dst=/var/lib/postgresql/data,volume-nocopy`,'--mount',`type=bind,src=${inputs},dst=/run/rehearsal,readonly`,'-e','PGDATA=/var/lib/postgresql/data/pgdata','-e','POSTGRES_USER=recovery_admin','-e','POSTGRES_PASSWORD_FILE=/run/rehearsal/password','-e','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256',image.image,'postgres','-c','listen_addresses=*','-c','ssl=on','-c','ssl_cert_file=/run/rehearsal/server.crt','-c','ssl_key_file=/run/rehearsal/server.key','-c','hba_file=/run/rehearsal/pg_hba.conf','-c','password_encryption=scram-sha-256','-c','log_statement=none','-c','log_min_error_statement=panic','-c','log_min_messages=panic']);created.container=true;dock(['start',name]);
 const targetInfo=JSON.parse(dock(['inspect',name]))[0],port=targetInfo.NetworkSettings.Ports['5432/tcp'][0];assert.equal(port.HostIp,'127.0.0.1');assert.notEqual(port.HostPort,sourceUrl.port);assert.equal(targetInfo.HostConfig.ReadonlyRootfs,true);assert.deepEqual(targetInfo.HostConfig.CapDrop,['ALL']);
 const base=new URL('postgresql://127.0.0.1:'+port.HostPort+'/postgres');base.username='recovery_admin';base.password=adminPassword;base.searchParams.set('sslmode','verify-full');base.searchParams.set('sslrootcert',join(inputs,'ca.crt'));
 for(let n=0;n<100;n++){const c=new Client({connectionString:base.toString(),connectionTimeoutMillis:1000});try{await c.connect();admin=c;break;}catch{await c.end();await delay(100);}}assert.ok(admin);
 assert.notEqual((await admin.query('SELECT system_identifier::text id FROM pg_control_system()')).rows[0].id,sourceSystem);
 for(const access of roles){const pw=randomBytes(32).toString('hex'),role=database+'_'+access;await admin.query((await admin.query("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',$1::text,$2::text) sql",[role,pw])).rows[0].sql);const url=new URL(base);url.pathname='/'+database;url.username=role;url.password=pw;credentials.set(access,url.toString());}
 await admin.query(`CREATE DATABASE "${database}" OWNER "${database}_owner"`);await admin.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC; REVOKE CONNECT ON DATABASE postgres,recovery_admin,template1 FROM PUBLIC; GRANT CONNECT ON DATABASE "${database}" TO ${roles.map(r=>'"'+database+'_'+r+'"').join(',')}`);
 pass('new independent PostgreSQL system identifier, volume, credentials, CA and loopback-only endpoint');
 stage='source outage';await source.end();source=undefined;dock(['pause',sourceContainer]);paused=true;assert.equal(JSON.parse(dock(['inspect',sourceContainer]))[0].State.Paused,true);
 // Remove all recoverable source snapshot copies before independent retrieval.
 await rm(handoff,{recursive:true});for(const file of ['snapshot.enc','ledger.enc','manifest.enc','corrupt.enc'])await rm(join(root,file));
 retrievalDirectory=await mkdtemp(resolve('.tmp/restore-drill-retrieval-'));handoff=retrievalDirectory;
 assert.ok(artifactStore);for(const receipt of receipts)await artifactStore.retrieve(receipt,join(handoff,receipt.key.split('/').at(-1)!));
 assert.equal(JSON.parse(dock(['inspect',sourceContainer]))[0].State.Paused,true);
 result.artifactHandoff={boundary:'OFFLINE_R2_S3_PROTOCOL',originalSnapshotCopiesRemoved:true,freshRetrievalWorkspace:true,sourceUnavailable:true,cloudStorage:'NOT TESTED',archiveKeysAcceptedByStore:false};
 pass('independent encrypted S3-protocol fixture retrieval into a fresh workspace after source outage and source-copy removal');
 const recoveryStarted=Date.now(),targetUrl=new URL(credentials.get('owner')!);await decryptArchive(join(handoff,'manifest.enc'),manifestPath,key);
 const recoveredManifest=JSON.parse(await readFile(manifestPath,'utf8'));
 verifyRecoveryCheckpoint(checkpointBytes,witness,{run:id,manifestSha256:await archiveChecksum(join(handoff,'manifest.enc')),ledgerSha256:await archiveChecksum(join(handoff,'ledger.enc')),snapshotCompletedAtMs:checkpointIssued});
 assert.throws(()=>verifyRecoveryCheckpoint(checkpointBytes,{...witness,sequence:2},{run:id,manifestSha256:checkpoint.manifestSha256,ledgerSha256:checkpoint.ledgerSha256,snapshotCompletedAtMs:checkpointIssued}));
 result.checkpoint={externalWitnessBound:true,staleSequenceRejected:true,durableCustody:'NOT TESTED'};
 // This in-memory, separately held source checkpoint is local test evidence only.
 // Production requires independently durable, approved checkpoint custody.
 assert.deepEqual(recoveredManifest,manifest,'Bundle must match the independently held source checkpoint');
 assert.equal(recoveredManifest.version,1);assert.deepEqual(recoveredManifest.roles,roles);assert.equal(recoveredManifest.grantPolicySha256,createHash('sha256').update(await readFile('scripts/database-grants.ts')).digest('hex'));
 assert.equal(await archiveChecksum(join(handoff,'snapshot.enc')),recoveredManifest.snapshotSha256);
 const requireLedger=async(path:string)=>assert.equal(await archiveChecksum(path),recoveredManifest.ledgerSha256,'Ledger must match the required source checkpoint');
 await assert.rejects(requireLedger(staleLedgerArchive),{code:'ERR_ASSERTION'});
 await requireLedger(join(handoff,'ledger.enc'));await rm(manifestPath);await decryptArchive(join(handoff,'snapshot.enc'),snapshot,key);
 stage='independent custom-format restore';pg('pg_restore',['--exit-on-error','--no-owner','--no-acl','--dbname',database,snapshot],targetUrl,name,hostname);await rm(snapshot);
 restored=new Client({connectionString:targetUrl.toString()});await restored.connect();await applyDatabaseGrants(restored,database);
 const after=await databaseSecurityInventory(restored,database);assert.equal(after.tables.length,before.tables.length);assert.equal(after.functions.length,before.functions.length);assert.equal(after.policies.length,before.policies.length);
 const migrations=(await restored.query('SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name')).rows;assert.equal(migrations.length,68);assert.deepEqual(migrations,recoveredManifest.migrations);for(const m of migrations)assert.equal(m.checksum,createHash('sha256').update(await readFile(`prisma/migrations/${m.migration_name}/migration.sql`)).digest('hex'));
 command(process.execPath,['node_modules/prisma/build/index.js','migrate','diff','--from-config-datasource','--to-schema','prisma/schema.prisma','--exit-code'],{...process.env,MIGRATION_DATABASE_URL:targetUrl.toString()});
 assert.equal((await restored.query('SELECT count(*)::int n FROM identity.accounts')).rows[0].n,2);assert.equal((await restored.query('SELECT count(*)::int n FROM identity.career_shelves WHERE id=$1',[shelf])).rows[0].n,1);
 assert.deepEqual((await restored.query('SELECT title,body FROM community.posts WHERE id=$1',[post])).rows[0],{title:crossroadsFields().title,body:crossroadsFields().body});
 pass('source paused throughout restore; 68 checksums/zero drift, 14 rebound roles, RLS/definers and migration 068');
 stage='new TLS identity and restricted role assertions';
 const ca=await readFile(join(inputs,'ca.crt'),'utf8'),cfg={host:'127.0.0.1',port:Number(port.HostPort),database,user:decodeURIComponent(targetUrl.username),password:decodeURIComponent(targetUrl.password),connectionTimeoutMillis:3000,ssl:{ca,rejectUnauthorized:true,servername:hostname}};
 const named=new Client(cfg);await named.connect();try{
  assert.equal((await named.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0].ssl,true);
  const stream=(named as unknown as {connection:{stream:{encrypted:boolean;authorized:boolean;isSessionReused:()=>boolean;getPeerCertificate:()=>{fingerprint256:string}}}}).connection.stream;
  const expected=publicCertificate(await readFile(join(inputs,'server.crt'))),live={fingerprint:stream.getPeerCertificate().fingerprint256,encrypted:stream.encrypted,authorized:stream.authorized,reused:stream.isSessionReused()};
  requireLiveCertificate(expected,live);assert.throws(()=>requireLiveCertificate({...expected,fingerprint:'unexpected-certificate'},live));
  result.targetTls={hostname,caFingerprint:publicCertificate(ca).fingerprint,fingerprint:live.fingerprint,verified:true,nonResumed:!live.reused};
 }finally{await named.end();}
 for(const [ssl,codes]of [[{...cfg.ssl,servername:'wrong.invalid'},['ERR_TLS_CERT_ALTNAME_INVALID']],[{...cfg.ssl,ca:await readFile(process.env.UNLINKED_REHEARSAL_CA!,'utf8')},['UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT_LOCALLY']]] as const){const c=new Client({...cfg,ssl});try{await assert.rejects(c.connect(),e=>!!e&&typeof e==='object'&&'code'in e&&(codes as readonly string[]).includes(String(e.code)));}finally{await c.end();}}
 for(const access of roles.filter(r=>r!=='owner')){const c=new Client({connectionString:credentials.get(access)});await c.connect();try{assert.equal((await c.query('SELECT current_user role')).rows[0].role,database+'_'+access);await assert.rejects(c.query('UPDATE community.posts SET title=title WHERE false'),e=>(e as {code?:string}).code==='42501');if(!['identity','auth','onboarding','lifecycle','retention'].includes(access))await assert.rejects(c.query('SELECT * FROM identity.accounts'),e=>(e as {code?:string}).code==='42501');if(access==='content')assert.equal((await c.query('SELECT count(*)::int n FROM community.posts')).rows[0].n,1);if(access==='safety'){assert.equal((await c.query('SELECT * FROM community.own_shelves($1)',[accounts[0].session])).rows.length,0);const saved=(await c.query('SELECT * FROM community.career_saved_page($1,NULL,NULL,NULL,10)',[accounts[1].session])).rows;assert.equal(saved.length,1);assert.equal(saved[0].note,'Synthetic private recovery note');}}finally{await c.end();}}
 pass('new DNS SAN/CA verified by libpq and Node; wrong name/old CA rejected; actual restricted-role denials');
 await restored.end();restored=undefined;
 const deadline=Date.now()+2000;while((await admin.query('SELECT count(*)::int n FROM pg_stat_activity WHERE datname=$1',[database])).rows[0].n){assert.ok(Date.now()<deadline);await delay(25);}
 // Demonstrate why a valid signature alone does not establish ledger freshness.
 await decryptArchive(staleLedgerArchive,staleLedgerPath,key);
 assert.equal(ledger('check',staleLedgerPath,targetUrl.toString()).matched,0);
 result.staleLedger={signedOldLedgerAcceptedByExistingCli:true,requiredCheckpointRejectedSubstitution:true,productionDurableCheckpoint:'BLOCKED'};
 await rm(staleLedgerPath);
 await decryptArchive(join(handoff,'ledger.enc'),ledgerPath,key);
 const authenticLedger=await readFile(ledgerPath),invalidLedger=JSON.parse(authenticLedger.toString());invalidLedger.signature='0'.repeat(64);await writeFile(ledgerPath,JSON.stringify(invalidLedger));
 assert.throws(()=>ledger('check',ledgerPath,targetUrl.toString()));
 await writeFile(ledgerPath,authenticLedger);
 assert.equal(ledger('check',ledgerPath,targetUrl.toString()).matched,1);assert.equal(ledger('reconcile',ledgerPath,targetUrl.toString(),true).matched,1);assert.equal(ledger('check',ledgerPath,targetUrl.toString()).matched,0);assert.equal(ledger('reconcile',ledgerPath,targetUrl.toString(),true).matched,0);
 restored=new Client({connectionString:targetUrl.toString()});await restored.connect();assert.equal((await restored.query('SELECT count(*)::int n FROM identity.accounts')).rows[0].n,1);assert.equal((await restored.query('SELECT count(*)::int n FROM community.posts WHERE id=$1',[post])).rows[0].n,1);assert.equal((await restored.query('SELECT count(*)::int n FROM identity.auth_sessions WHERE user_id=$1',[accounts[0].id])).rows[0].n,0);
 result.recovery={durationMs:Date.now()-recoveryStarted,migrations:68,roles:14,rlsTables:after.tables.filter(t=>t.rls).length,policies:after.policies.length,deletedMatchesRemaining:0,newTlsHostname:hostname,differentCluster:true,sourcePaused:true,offPlatformUpload:'NOT TESTED'};
 pass('independent later signed ledger reconciliation, retry and unrelated-account preservation');result.status='PASS';
}catch(error){failed=true;result.status='FAIL';result.failedStage=stage;result.errorCode=(error as {code?:string}).code??'ASSERTION_OR_TOOL_FAILURE';result.errorName=error instanceof Error?error.name:'Unknown';result.failureLine=error instanceof Error?error.stack?.match(/independent-recovery-rehearsal\.ts:(\d+):\d+/)?.[1]:undefined;}
finally{
 const cleanupFailures:string[]=[];
 async function cleanup(label:string,action:()=>Promise<void>){try{await action();}catch{cleanupFailures.push(label);}}
 for(const [label,c]of [['restored',restored],['admin',admin],['source',source]] as const)await cleanup('close '+label,async()=>{await c?.end();});
 await cleanup('resume owned source',async()=>{if(paused){const info=JSON.parse(dock(['inspect',sourceContainer]))[0];assert.equal(info.Config.Labels[label],process.env.UNLINKED_DATABASE_REHEARSAL);dock(['unpause',sourceContainer]);paused=false;}});
 await cleanup('source synthetic fixtures',async()=>{if(sourceVerified&&accounts.length&&!paused){const c=new Client({connectionString:sourceUrl.toString()});await c.connect();try{for(const a of accounts){await c.query('SELECT identity.purge_account($1,clock_timestamp())',[a.id]);await c.query("DELETE FROM identity.deletion_ledger WHERE account_digest=identity.lifecycle_digest('account',$1)",[a.id]);}}finally{await c.end();}}});
 for(const [kind,args]of [['container',['rm','--force',name]],['volume',['volume','rm',name]],['network',['network','rm',name]]] as const)await cleanup('remove '+kind,async()=>{if(created[kind]){const info=JSON.parse(dock(kind==='container'?['inspect',name]:[kind,'inspect',name]))[0];assert.equal((kind==='container'?info.Config.Labels:info.Labels)[label],id);dock([...args]);created[kind]=false;}});
 await cleanup('verify resource absence',async()=>{for(const args of [['ps','-a','-q'],['volume','ls','-q'],['network','ls','-q']])assert.equal(dock([...args,'--filter',`label=${label}=${id}`]).trim(),'');});
 await cleanup('independent encrypted artifact store',async()=>{if(artifactStore){for(const receipt of receipts)await artifactStore.remove(receipt,receipt.retainUntilMs);assert.equal(artifactWire!.objects.size,0);result.artifactCleanup={boundary:'OFFLINE',retentionClock:'SIMULATED',remainingObjects:0};}});
 await cleanup('retrieval workspace',async()=>{if(retrievalDirectory){assert.equal(await realpath(retrievalDirectory),retrievalDirectory);await rm(retrievalDirectory,{recursive:true});}});
 await cleanup('private materials',async()=>{assert.equal(created.container,false,'Do not remove mounted inputs of a remaining container');assert.equal(await realpath(root),root);await rm(root,{recursive:true});await assert.rejects(stat(root),{code:'ENOENT'});result.credentialsAndCertificatesRemoved=true;});
 result.cleanup=cleanupFailures.length?'FAIL':'PASS';if(cleanupFailures.length){failed=true;result.cleanupFailures=cleanupFailures;result.ownedPrivateDirectory=root;}
 if(failed)result.status='FAIL';
 await writeFile(join(report,'results.json'),JSON.stringify(result,null,2),{mode:0o600});console.log(JSON.stringify(result));if(failed)process.exitCode=1;
}
