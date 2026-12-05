import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,writeFile,rm,stat,realpath,lstat,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from 'pg';
import {databaseName,databaseUrl,type DatabaseAccess} from './database-env';
import {applyDatabaseGrants} from './database-grants';
import {databaseSecurityInventory} from './database-security-inventory';
import {runCertificateRehearsal,selectImmutableCertificate,publicCertificate,requireLiveCertificate,type CertificateObservation} from './postgres-certificate-rehearsal';
const execute=promisify(execFile),docker='/Applications/Docker.app/Contents/Resources/bin/docker';
process.umask(0o077);
const flags=process.argv.slice(2).join(' '),tlsCertificatesOnly=flags==='--confirm-disposable-rehearsal --tls-certificates-only',independentRecovery=flags==='--confirm-disposable-rehearsal --independent-recovery',restoreOnly=independentRecovery||flags==='--confirm-disposable-rehearsal --restore-only';
if(flags!=='--confirm-disposable-rehearsal'&&!restoreOnly&&!tlsCertificatesOnly)throw new Error('Explicit disposable rehearsal confirmation required');
const id=randomBytes(6).toString('hex'),name=`unlinked-rehearsal-${id}`,label='org.unlink.database-rehearsal';
const reportRoot=resolve('.tmp/security-rehearsal',id);await mkdir(reportRoot,{recursive:true,mode:0o700});
const root=await mkdtemp(resolve('.tmp/hardened-database-')),inputs=join(root,'inputs');await mkdir(inputs,{mode:0o700});
assert.equal(await realpath(root),root);assert.equal((await stat(root)).mode&0o077,0);
const image=JSON.parse(await readFile('ops/hardened-database/image.lock.json','utf8')) as {image:string;platform:string;version:string};
const accesses:DatabaseAccess[]=['owner','content','identity','auth','onboarding','writer','safety','moderation','lifecycle','retention','curator','insider','mediaworker','activation'];
const env:NodeJS.ProcessEnv={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,NODE_ENV:'test',UNLINKED_DATABASE_TARGET:'test',UNLINKED_DATABASE_REHEARSAL:id,UNLINKED_REHEARSAL_CA:join(root,'ca.crt'),DOTENV_CONFIG_PATH:join(root,'empty.env'),NEXT_TELEMETRY_DISABLED:'1',PGSSLMODE:'verify-full',PGSSLROOTCERT:join(root,'ca.crt')};
const secretValues:string[]=[],checks:{name:string;status:string}[]=[],created={network:false,volume:false,container:false};
let stage='image verification',admin:Client|undefined,failed=false;
const summary:Record<string,unknown>={id,mode:tlsCertificatesOnly?'tls-certificates-only':independentRecovery?'independent-recovery':restoreOnly?'restore-only':'full',image:image.image,checks,production:'BLOCKED',existingMacPostgresChanged:false};
async function command(binary:string,args:string[],options:{env?:NodeJS.ProcessEnv;timeout?:number}={}){return (await execute(binary,args,{env:options.env??process.env,timeout:options.timeout??30000,maxBuffer:8*1024*1024})).stdout;}
async function dock(args:string[]){return command(docker,['--context','desktop-linux',...args]);}
function sanitize(text:string){for(const s of secretValues.filter(s=>s.length>=8).sort((a,b)=>b.length-a.length))text=text.split(s).join('[REDACTED]');return text;}
async function check(title:string,action:()=>Promise<void>){stage=title;try{await action();checks.push({name:title,status:'VERIFIED'});}catch(error){checks.push({name:title,status:'FAILED'});throw error;}}
async function child(title:string,args:string[],extra:Partial<NodeJS.ProcessEnv>={}){stage=title;console.log(JSON.stringify({stage:title,status:'RUNNING'}));try{const output=await command(process.execPath,args,{env:{...env,...extra},timeout:600000});await writeFile(join(reportRoot,title+'.log'),sanitize(output),{mode:0o600});checks.push({name:title,status:'VERIFIED'});}catch(error){const e=error as {stdout?:string;stderr?:string};await writeFile(join(reportRoot,title+'.log'),sanitize((e.stdout??'')+'\n'+(e.stderr??'')),{mode:0o600});checks.push({name:title,status:'FAILED'});throw new Error('Rehearsal child check failed');}}
function base(){const u=new URL(env.TEST_CONTENT_DATABASE_URL!);return {host:'127.0.0.1',port:Number(u.port),user:decodeURIComponent(u.username),password:decodeURIComponent(u.password),database:u.pathname.slice(1),connectionTimeoutMillis:3000,ssl:{ca:''}};}
async function reload(){const before=(await admin!.query('SELECT pg_conf_load_time()::text AS t')).rows[0].t;await admin!.query('SELECT pg_reload_conf()');for(let i=0;i<50;i++){await delay(100);if((await admin!.query('SELECT pg_conf_load_time()::text AS t')).rows[0].t!==before)return;}throw new Error('Configuration reload not confirmed');}
async function attempt(config:ConstructorParameters<typeof Client>[0],expected?:CertificateObservation){const c=new Client(config);try{await c.connect();const result=(await c.query('SELECT pid,ssl,version,bits FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0];const stream=(c as unknown as {connection:{stream:{encrypted?:boolean;authorized?:boolean;getProtocol?:()=>string;getPeerCertificate:()=>{fingerprint256:string};isSessionReused:()=>boolean}}}).connection.stream;
 assert.equal(result?.pid,(c as unknown as {processID:number}).processID,'Statistics must describe this exact transport backend');
 if(config&&typeof config==='object'&&config.ssl){const observed={backendPid:result.pid,driverPid:(c as unknown as {processID:number}).processID,encrypted:stream.encrypted===true,authorized:stream.authorized===true,protocol:stream.getProtocol?.()??null,statSsl:result?.ssl,statVersion:result?.version,statBits:result?.bits};if(!observed.encrypted||!observed.authorized||result?.ssl!==true){const samples=[];for(let n=0;n<3;n++){await c.query('SELECT pg_stat_clear_snapshot()');samples.push((await c.query('SELECT pid,ssl,version,bits FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0]);}summary.tlsObservation={...observed,samples};await writeFile(join(reportRoot,'tls-observation.json'),JSON.stringify(summary.tlsObservation,null,2),{mode:0o600});}assert.equal(observed.encrypted,true,'TLS transport required');assert.equal(observed.authorized,true,'Verified server certificate required');}
 if(expected)requireLiveCertificate(expected,{fingerprint:stream.getPeerCertificate().fingerprint256,encrypted:stream.encrypted,authorized:stream.authorized,reused:stream.isSessionReused()});
 return result?.ssl;}catch(error){
 // Only public certificate identity/error codes: never serialize driver errors,
 // connection options, SQL, credentials or private account data.
 if(stage==='server with wrong identity rejected'){
  const e=error as {code?:string;cert?:{fingerprint256?:string;subjectaltname?:string}};
  const observations=(summary.certificateRejections??=[]) as unknown[];
  if(observations.length<55)observations.push({code:e.code??'UNKNOWN',fingerprint:e.cert?.fingerprint256??null,san:e.cert?.subjectaltname??null});
 }
 throw error;
 }finally{await c.end();}}
const pgCode=(code:string)=>(error:unknown)=>error instanceof Error&&'code'in error&&error.code===code;
try{
 const context=JSON.parse(await dock(['context','inspect','desktop-linux']))[0];assert.equal(context.Endpoints.docker.Host,'unix://'+process.env.HOME+'/.docker/run/docker.sock');
 const details=JSON.parse(await dock(['image','inspect',image.image]))[0];assert.equal(details.Architecture,'arm64');assert.equal(details.Os,'linux');
 summary.imageId=details.Id;assert.match(await dock(['run','--rm','--network=none','--entrypoint=postgres',image.image,'--version']),/PostgreSQL\) 17\.12 /);
 stage='certificate generation';await writeFile(join(root,'empty.env'),'');
 await command('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(root,'ca.key'),'-out',join(root,'ca.crt'),'-days','1','-subj','/CN=Unlink disposable rehearsal CA']);
 await command('/usr/bin/openssl',['req','-new','-newkey','rsa:2048','-nodes','-keyout',join(inputs,'server.key'),'-out',join(root,'server.csr'),'-subj','/CN=Unlink disposable database']);
 await writeFile(join(root,'server.ext'),'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n');
 await command('/usr/bin/openssl',['x509','-req','-in',join(root,'server.csr'),'-CA',join(root,'ca.crt'),'-CAkey',join(root,'ca.key'),'-CAcreateserial','-CAserial',join(root,'ca.srl'),'-out',join(inputs,'server.crt'),'-days','1','-extfile',join(root,'server.ext')]);
 await writeFile(join(inputs,'ca.crt'),await readFile(join(root,'ca.crt')));
 await command('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(root,'untrusted.key'),'-out',join(root,'untrusted.crt'),'-days','1','-subj','/CN=Untrusted synthetic CA']);
 const password=randomBytes(32).toString('hex');secretValues.push(password);await writeFile(join(inputs,'admin-password'),password,{mode:0o600});
 await writeFile(join(inputs,'postgresql.conf'),"data_directory='/var/lib/postgresql/data/pgdata'\nlisten_addresses='*'\nssl=on\nssl_cert_file='/run/rehearsal/server.crt'\nssl_key_file='/run/rehearsal/server.key'\n");
 await writeFile(join(inputs,'pg_hba.conf'),'local all all scram-sha-256\nhostssl all all 0.0.0.0/0 scram-sha-256\nhostssl all all ::/0 scram-sha-256\nhostnossl all all 0.0.0.0/0 reject\nhostnossl all all ::/0 reject\n');
 stage='container provisioning';await dock(['network','create','--label',`${label}=${id}`,name]);created.network=true;
 await dock(['volume','create','--label',`${label}=${id}`,name]);created.volume=true;
 const uid=String(process.getuid!()),gid=String(process.getgid!());assert.notEqual(uid,'0');
 await dock(['run','--rm','--network=none','--read-only','--cap-drop=ALL','--cap-add=CHOWN','--user=0','--mount',`type=volume,src=${name},dst=/var/lib/postgresql/data,volume-nocopy`,'--entrypoint=install',image.image,'-d','-o',uid,'-g',gid,'-m','0700','/var/lib/postgresql/data/pgdata']);
 const cid=(await dock(['create','--name',name,'--label',`${label}=${id}`,'--network',name,'--publish','127.0.0.1::5432','--user',`${uid}:${gid}`,'--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--cpus=1','--memory=768m','--memory-swap=768m','--pids-limit=128','--shm-size=64m','--restart=no','--log-driver=local','--log-opt=compress=false','--log-opt=max-size=1m','--log-opt=max-file=1','--tmpfs',`/tmp:rw,nosuid,nodev,size=16777216,uid=${uid},gid=${gid}`,'--tmpfs',`/var/run/postgresql:rw,nosuid,nodev,size=16777216,uid=${uid},gid=${gid}`,'--mount',`type=volume,src=${name},dst=/var/lib/postgresql/data,volume-nocopy`,'--mount',`type=bind,src=${inputs},dst=/run/rehearsal,readonly`,'-e','PGDATA=/var/lib/postgresql/data/pgdata','-e','POSTGRES_USER=rehearsal_admin','-e','POSTGRES_PASSWORD_FILE=/run/rehearsal/admin-password','-e','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256',image.image,'postgres','-c','config_file=/run/rehearsal/postgresql.conf','-c','hba_file=/run/rehearsal/pg_hba.conf','-c','password_encryption=scram-sha-256','-c','log_statement=none','-c','log_min_error_statement=panic','-c','log_min_messages=warning'])).trim();created.container=true;
 await dock(['start',cid]);
 const inspect=JSON.parse(await dock(['inspect',cid]))[0],binding=inspect.NetworkSettings.Ports['5432/tcp'][0];assert.equal(binding.HostIp,'127.0.0.1');assert.deepEqual(Object.keys(inspect.NetworkSettings.Ports),['5432/tcp']);assert.equal(inspect.NetworkSettings.Ports['5432/tcp'].length,1);assert.equal(inspect.HostConfig.NetworkMode,name);assert.equal(inspect.HostConfig.ReadonlyRootfs,true);assert.deepEqual(inspect.HostConfig.CapDrop,['ALL']);env.UNLINKED_REHEARSAL_PORT=binding.HostPort;assert.notEqual(binding.HostPort,'5432');
 summary.container={user:inspect.Config.User,readOnlyRoot:inspect.HostConfig.ReadonlyRootfs,capDrop:inspect.HostConfig.CapDrop,networkInternal:false,publishedHost:binding.HostIp,publishedPort:binding.HostPort,cpu:inspect.HostConfig.NanoCpus,memory:inspect.HostConfig.Memory,pids:inspect.HostConfig.PidsLimit};
 const ca=await readFile(env.UNLINKED_REHEARSAL_CA!,'utf8');
 const adminUrl=new URL(`postgresql://rehearsal_admin:${password}@127.0.0.1:${binding.HostPort}/postgres`);adminUrl.searchParams.set('sslmode','verify-full');adminUrl.searchParams.set('sslrootcert',env.UNLINKED_REHEARSAL_CA!);env.UNLINKED_ADMIN_URL=adminUrl.toString();secretValues.push(adminUrl.toString());
 stage='database startup';for(let n=0;n<100;n++){const client=new Client({connectionString:adminUrl.toString(),connectionTimeoutMillis:1000});try{await client.connect();admin=client;break;}catch{await client.end();await delay(100);}}assert.ok(admin,'PostgreSQL readiness failed');
 summary.bootstrapPublicConnectBefore=(await admin.query("SELECT count(*)::int AS n FROM pg_database d CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname IN('postgres','rehearsal_admin','template1') AND a.grantee=0 AND a.privilege_type='CONNECT'")).rows[0].n;await admin.query('REVOKE CONNECT ON DATABASE postgres,rehearsal_admin,template1 FROM PUBLIC');
 const clockSamples=[];for(let n=0;n<10;n++){const before=Date.now(),server=Number((await admin.query("SELECT extract(epoch FROM clock_timestamp())*1000 AS ms")).rows[0].ms),after=Date.now();clockSamples.push({offsetLowerMs:server-after,offsetUpperMs:server-before});}summary.clockSamples=clockSamples;
 await check('SCRAM and TLS effective configuration',async()=>{assert.equal((await admin!.query('SHOW password_encryption')).rows[0].password_encryption,'scram-sha-256');assert.ok((await admin!.query('SELECT auth_method,error FROM pg_hba_file_rules')).rows.every(r=>!r.error&&['scram-sha-256','reject'].includes(r.auth_method)));assert.equal((await admin!.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0].ssl,true);summary.serverVersion=(await admin!.query('SHOW server_version')).rows[0].server_version;summary.tls=(await admin!.query('SELECT version,cipher,bits FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0];for(const path of [join(root,'ca.key'),join(inputs,'server.key')])assert.equal((await stat(path)).mode&0o077,0);});
 if(tlsCertificatesOnly){
  stage='TLS certificate lifecycle diagnosis';
  summary.certificateDiagnostic=await runCertificateRehearsal({admin,root,inputs,reportRoot,id,name,
   config:{host:'127.0.0.1',port:Number(binding.HostPort),user:'rehearsal_admin',password,database:'postgres',connectionTimeoutMillis:3000},command,dock,
   readLogs:async()=>{const logs=await execute(docker,['--context','desktop-linux','logs',name],{timeout:5000,maxBuffer:1048576});return sanitize(logs.stdout+'\n'+logs.stderr);}});
  assert.equal((summary.certificateDiagnostic as {status:string}).status,'PASS','Legacy restoration failure reproduced; inspect diagnostic results');
 }else{
 for(const target of ['development','test'] as const){const db=databaseName(target,env),roles=[];
  for(const access of accesses){const role=`${db}_${access}`,pw=randomBytes(32).toString('hex');secretValues.push(pw);roles.push(role);const sql=(await admin.query("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',$1::text,$2::text) AS sql",[role,pw])).rows[0].sql;await admin.query(sql);const u=new URL(adminUrl);u.pathname='/'+db;u.username=role;u.password=pw;const variable=`${target==='test'?'TEST_':''}${access==='owner'?'MIGRATION':access.toUpperCase()}_DATABASE_URL`;env[variable]=u.toString();secretValues.push(u.toString());}
  await admin.query(`CREATE DATABASE "${db}" OWNER "${db}_owner"`);await admin.query(`REVOKE ALL ON DATABASE "${db}" FROM PUBLIC`);await admin.query(`GRANT CONNECT ON DATABASE "${db}" TO ${roles.map(r=>`"${r}"`).join(',')}`);
  const migrationArgs=['node_modules/prisma/build/index.js','migrate','deploy'];
  if(target==='development'){
   // Real upgrade fixture: exact historical files 001–067, then the regression
   // invokes normal migrate deploy for 068. The test database bootstraps all 068.
   const prior=join(root,'pre-defaults-migrations');await mkdir(prior,{mode:0o700});
   for(const entry of (await readdir('prisma/migrations')).filter(n=>/^\d/.test(n)&&n<'20261121006800_private_function_defaults').sort()){
    await mkdir(join(prior,entry),{mode:0o700});await writeFile(join(prior,entry,'migration.sql'),await readFile(`prisma/migrations/${entry}/migration.sql`),{mode:0o600});
   }
   await writeFile(join(prior,'migration_lock.toml'),await readFile('prisma/migrations/migration_lock.toml'),{mode:0o600});
   const config=join(root,'pre-defaults.config.ts');
   await writeFile(config,`export default {schema:${JSON.stringify(resolve('prisma/schema.prisma'))},migrations:{path:${JSON.stringify(prior)}},datasource:{url:process.env.MIGRATION_DATABASE_URL}};`,{mode:0o600});
   migrationArgs.push('--config',config);
  }
  await child(`migrate-${target}`,migrationArgs,{MIGRATION_DATABASE_URL:databaseUrl(target,'owner',env)});
  if(target==='test'){const owner=new Client({connectionString:databaseUrl(target,'owner',env)});await owner.connect();try{await applyDatabaseGrants(owner,db);}finally{await owner.end();}}
  env[`${target==='test'?'TEST_':''}DELETION_LEDGER_KEY`]=randomBytes(32).toString('hex');secretValues.push(env[`${target==='test'?'TEST_':''}DELETION_LEDGER_KEY`]!);await child(`privacy-key-${target}`,['--import','tsx','scripts/initialize-privacy-key.ts',target]);
 }
 await child('function-defaults-regression',['--import','tsx','--test','--test-concurrency=1','tests/function-defaults.integration.ts']);
 const opts={...base(),ssl:{ca,rejectUnauthorized:true}};
 await check('correct password and verified server succeed',async()=>{assert.equal(await attempt(opts),true);});
 await check('wrong password rejected',async()=>{await assert.rejects(attempt({...opts,password:'intentionally-wrong'}),pgCode('28P01'));});
 await check('missing password rejected',async()=>{await assert.rejects(attempt({...opts,password:''}),/password|SASL/i);});
 await check('unauthorized role rejected',async()=>{await assert.rejects(attempt({...opts,user:'unassigned_rehearsal_role'}),pgCode('28P01'));});
 await check('valid but ungranted role cannot connect',async()=>{const role=`unlinked_denied_${id}`,pw=randomBytes(32).toString('hex');secretValues.push(pw);await admin!.query((await admin!.query("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',$1::text,$2::text) AS sql",[role,pw])).rows[0].sql);await assert.rejects(attempt({...opts,user:role,password:pw}),pgCode('42501'));});
 await check('runtime roles cannot connect to bootstrap or template databases',async()=>{for(const database of ['postgres','rehearsal_admin','template1'])await assert.rejects(attempt({...opts,database}),pgCode('42501'));});
 await check('plaintext connection rejected',async()=>{await assert.rejects(attempt({...opts,ssl:false}),pgCode('28000'));});
 await check('untrusted CA rejected',async()=>{await assert.rejects(attempt({...opts,ssl:{ca:await readFile(join(root,'untrusted.crt'),'utf8'),rejectUnauthorized:true}}),error=>error instanceof Error&&'code'in error&&['UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(String(error.code)));});
 await check('hostname mismatch rejected',async()=>{await assert.rejects(attempt({...opts,ssl:{ca,rejectUnauthorized:true,servername:'wrong.invalid'}}),pgCode('ERR_TLS_CERT_ALTNAME_INVALID'));});
 await check('TLS unavailable fails closed without plaintext fallback',async()=>{await admin!.query("ALTER SYSTEM SET ssl='off'");await reload();try{await assert.rejects(attempt(opts),/does not support SSL/);}finally{await admin!.query("ALTER SYSTEM SET ssl='on'");await reload();}assert.equal(await attempt(opts),true);});
 await check('server with wrong identity rejected',async()=>{
  const original=await readFile(join(inputs,'server.crt')),expected=publicCertificate(original);
  await writeFile(join(root,'invalid.ext'),'subjectAltName=IP:127.0.0.2\nextendedKeyUsage=serverAuth\n');
  // Generate away from the active certificate. In-place host bind-mount writes
  // were observed as invalid PEM by PostgreSQL during reload (Phase 3A).
  await command('/usr/bin/openssl',['x509','-req','-in',join(root,'server.csr'),'-CA',join(root,'ca.crt'),'-CAkey',join(root,'ca.key'),'-CAcreateserial','-CAserial',join(root,'ca.srl'),'-out',join(root,'invalid.crt'),'-days','1','-extfile',join(root,'invalid.ext')]);
  const injected=await selectImmutableCertificate(admin!,dock,name,inputs,'injected-'+id+'.crt',await readFile(join(root,'invalid.crt')));
  summary.certificateFiles={original:expected,injected};await reload();
  try{
   assert.equal(await attempt({...opts,ssl:{ca,rejectUnauthorized:true,servername:'127.0.0.2'}},injected.identity),true);
   await assert.rejects(attempt(opts),pgCode('ERR_TLS_CERT_ALTNAME_INVALID'));
  }finally{
   const restored=await selectImmutableCertificate(admin!,dock,name,inputs,'restored-'+id+'.crt',original);
   (summary.certificateFiles as Record<string,unknown>).restored=restored;await reload();
  }
  // Backend reload observation is not activation proof. Require a fresh,
  // authenticated, hostname-verified handshake with the exact original leaf.
  let trusted=false;for(let n=0;n<50;n++){try{trusted=await attempt(opts,expected);summary.restoredTlsHandshakeAttempts=n+1;break;}catch(error){if(!pgCode('ERR_TLS_CERT_ALTNAME_INVALID')(error))throw error;await delay(100);}}assert.equal(trusted,true);
 });
 await check('verified TLS transport and statistics remain consistent across 100 connections',async()=>{for(let n=0;n<100;n++){assert.equal(await attempt(opts),true);summary.repeatedVerifiedTlsConnections=n+1;}});
 await check('six simultaneous TLS transports match their own backend statistics across 20 rounds',async()=>{
  for(let round=0;round<20;round++){
   const clients=Array.from({length:6},()=>new Client(opts));
   try{await Promise.all(clients.map(c=>c.connect()));const pids:number[]=[];
    for(const c of clients){const row=(await c.query('SELECT pid,ssl,version FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0];const state=c as unknown as {processID:number;connection:{stream:{encrypted:boolean;authorized:boolean}}};assert.equal(row.pid,state.processID);assert.equal(row.ssl,true);assert.equal(state.connection.stream.encrypted,true);assert.equal(state.connection.stream.authorized,true);pids.push(row.pid);}
    assert.equal(new Set(pids).size,6);await admin!.query('SELECT pg_stat_clear_snapshot()');assert.equal((await admin!.query('SELECT count(*)::int n FROM pg_catalog.pg_stat_ssl WHERE pid=ANY($1::int[]) AND ssl',[pids])).rows[0].n,6);summary.concurrentVerifiedTlsConnections=(round+1)*6;summary.concurrentTlsClients=6;
   }finally{await Promise.all(clients.map(c=>c.end()));}
  }
 });
 await check('all stored role passwords are SCRAM verifiers',async()=>{const row=(await admin!.query("SELECT count(*)::int AS n FROM pg_authid WHERE rolname LIKE $1 AND rolpassword LIKE 'SCRAM-SHA-256$%'",[`unlinked_rehearsal_${id}_%`])).rows[0];assert.equal(row.n,28);});
 // The existing suite runs only in the namespaced cluster; no source fixture guard is bypassed.
 if(!restoreOnly){for(const suite of ['database','interviews','structured-posts','shelves','auth-http','insider','media','videos','community-activation']) await child(suite+'-regression',[...(suite==='auth-http'?[]:['--conditions=react-server']),'--import','tsx','--test','--test-concurrency=1',`tests/${suite}.integration.ts`]);
 await child('retention-operations',['--import','tsx','--test','--test-concurrency=1','tests/operations.integration.ts']);}
 const bin=join(root,'bin');await mkdir(bin,{mode:0o700});env.UNLINKED_REHEARSAL_CONTAINER=name;
 for(const tool of ['pg_dump','pg_restore'])await writeFile(join(bin,tool),`#!/bin/sh\nexec '${process.execPath}' '${resolve('scripts/rehearsal-pg-tool.mjs')}' '${tool}' "$@"\n`,{mode:0o700});
 env.PATH=bin+':'+env.PATH;
 await child('encrypted-restore',['--import','tsx','scripts/restore-drill.ts','--confirm-disposable-drill']);
 if(independentRecovery)await child('independent-recovery',['--import','tsx','scripts/independent-recovery-rehearsal.ts','--confirm-owned-independent-recovery']);
 for(const target of ['development','test'] as const)await child(`drift-${target}`,['node_modules/prisma/build/index.js','migrate','diff','--from-config-datasource','--to-schema','prisma/schema.prisma','--exit-code'],{MIGRATION_DATABASE_URL:databaseUrl(target,'owner',env)});
 for(const target of ['development','test'] as const){const c=new Client({connectionString:databaseUrl(target,'owner',env)});await c.connect();try{const rows=(await c.query('SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')).rows;assert.equal(rows.length,(await readdir("prisma/migrations")).filter(name=>/^\d/.test(name)).length);for(const row of rows)assert.equal(createHash('sha256').update(await readFile(`prisma/migrations/${row.migration_name}/migration.sql`)).digest('hex'),row.checksum);}finally{await c.end();}}
 const catalogs:Record<string,unknown>={};
 for(const target of ['development','test'] as const)await check('read-only security catalog '+target,async()=>{const c=new Client({connectionString:databaseUrl(target,'owner',env)});await c.connect();try{catalogs[target]=await databaseSecurityInventory(c,databaseName(target,env));}finally{await c.end();}});
 summary.securityCatalogs=catalogs;
 summary.migrationChecksums=(await readdir("prisma/migrations")).filter(name=>/^\d/.test(name)).length;
 }
 summary.result='VERIFIED';
}catch(error){failed=true;summary.result='FAILED';summary.failedStage=stage;const e=error as {stack?:string;stderr?:string};await writeFile(join(reportRoot,'failure.log'),sanitize((e.stack??'Rehearsal failed')+'\n'+(e.stderr??'')),{mode:0o600});if(created.container){const logs=await execute(docker,['--context','desktop-linux','logs',name],{timeout:5000,maxBuffer:1048576}).catch(()=>({stdout:'',stderr:''}));await writeFile(join(reportRoot,'database-diagnostic.log'),sanitize(logs.stdout+'\n'+logs.stderr),{mode:0o600});const state=JSON.parse(await dock(['inspect',name]))[0].State;summary.containerFailure={status:state.Status,exitCode:state.ExitCode,error:state.Error};}}
finally{
 await admin?.end();
 try{
  if(created.container){const info=JSON.parse(await dock(['inspect',name]))[0];assert.equal(info.Config.Labels[label],id);await dock(['rm','--force',name]);}
  if(created.volume){const info=JSON.parse(await dock(['volume','inspect',name]))[0];assert.equal(info.Labels[label],id);await dock(['volume','rm',name]);}
  if(created.network){const info=JSON.parse(await dock(['network','inspect',name]))[0];assert.equal(info.Labels[label],id);await dock(['network','rm',name]);}
  assert.equal(await realpath(root),root);assert.ok((await lstat(root)).isDirectory());await rm(root,{recursive:true});await assert.rejects(lstat(root),pgCode('ENOENT'));summary.credentialsAndCertificatesRemoved=true;
  for(const [resource,args]of [['container',['ps','--all','--quiet','--filter',`label=${label}=${id}`]],['volume',['volume','ls','--quiet','--filter',`label=${label}=${id}`]],['network',['network','ls','--quiet','--filter',`label=${label}=${id}`]]] as const)assert.equal((await dock([...args])).trim(),'',resource+' cleanup');
  summary.cleanup='VERIFIED';
 }catch{summary.cleanup='FAILED';failed=true;}
 await writeFile(join(reportRoot,'results.json'),JSON.stringify(summary,null,2),{mode:0o600});console.log(JSON.stringify({status:failed?'FAILED':'VERIFIED',checks:checks.length,report:'.tmp/security-rehearsal/'+id+'/results.json',failedStage:summary.failedStage,cleanup:summary.cleanup}));if(failed)process.exitCode=1;
}
