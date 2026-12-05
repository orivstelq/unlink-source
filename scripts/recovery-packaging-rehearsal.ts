/** Explicit local-only Docker qualification. Never accepts a database URL or provider adapter. */
import assert from 'node:assert/strict';
import {randomBytes,createHash,randomUUID,X509Certificate} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {exportDeviceKit,loadDeviceRequest,verifyDeviceOwnership,deviceSocketParent,readDeviceCiphertext} from './second-device-kit';
import {decryptArchive} from './backup-archive';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from 'pg';
import {applyDatabaseGrants} from './database-grants';
import {databaseSecurityInventory} from './database-security-inventory';
import {encryptArchive,archiveChecksum,publishPrivateArtifact} from './backup-archive';
import {withPinnedUnix,type WorkerInput,type WorkerDatabase} from './recovery-worker';
import {recoveryPackagingResult} from './recovery-packaging-result';
import {compareDebianVersions} from './container-vulnerability-triage';
import {type RecoveryCheckpoint,type RecoveryWitness} from './recovery-custody';
const [flag,buildId,mode,architecture,deviceRequestPath]=process.argv.slice(2);assert.equal(flag,'--confirm-disposable');assert.match(buildId,/^[a-f0-9]{12}$/);assert.ok(mode===undefined||['--certificates-only','--interruptions','--export-device-kit','--restore-device-kit'].includes(mode));assert.ok(architecture===undefined||['--amd64','--security-arm64','--security-amd64','--noble-arm64','--noble-amd64'].includes(architecture));assert.equal(process.argv.length,mode==='--restore-device-kit'?7:architecture?6:mode?5:4);
const exportKit=mode==='--export-device-kit',restoreKit=mode==='--restore-device-kit';if(exportKit||restoreKit)assert.ok(['--noble-arm64','--noble-amd64'].includes(architecture));if(restoreKit)assert.ok(deviceRequestPath);if(exportKit||restoreKit)assert.ok(!process.env.DOCKER_HOST&&!process.env.DOCKER_CONTEXT,'Docker host/context environment overrides rejected');
assert.ok(['darwin','linux'].includes(process.platform)&&['arm64','x64'].includes(process.arch),'Unsupported recovery host');
const imported=restoreKit?await loadDeviceRequest(resolve(deviceRequestPath)):undefined;const certificateOnly=mode==='--certificates-only',interruptions=mode==='--interruptions';
const securityPlatform=architecture==='--security-arm64'?'linux/arm64':architecture==='--security-amd64'?'linux/amd64':undefined;
const noblePlatform=architecture==='--noble-arm64'?'linux/arm64':architecture==='--noble-amd64'?'linux/amd64':undefined;
const config=noblePlatform?JSON.parse(await readFile('ops/recovery-packaging/noble-candidates.json','utf8')).platforms[noblePlatform]:securityPlatform?JSON.parse(await readFile('ops/recovery-packaging/security-candidates.json','utf8')).platforms[securityPlatform]:JSON.parse(await readFile(architecture?'ops/recovery-packaging/amd64-candidate.json':'ops/recovery-packaging/images.json','utf8'));
if(architecture){assert.equal(buildId,config.buildId);assert.equal(config.platform,noblePlatform??securityPlatform??'linux/amd64');for(const key of ['databaseArtifact','workerArtifact'])assert.match(config[key],/^sha256:[a-f0-9]{64}$/);}
if(noblePlatform)assert.match(config.workerBuildId,/^[a-f0-9]{12}$/);
process.umask(0o077);
const id=imported?.intake.run??randomBytes(6).toString('hex'),evidenceId=randomBytes(6).toString('hex'),base=resolve('.tmp/recovery-packaging',restoreKit?'device-'+evidenceId:id);await mkdir(base,{recursive:true,mode:0o700});const secrets=await mkdtemp(resolve('.tmp/recovery-package-private-'));
const docker=process.platform==='darwin'?'/Applications/Docker.app/Contents/Resources/bin/docker':'docker',dockerContext=process.platform==='darwin'?['--context','desktop-linux']:[],label='org.unlink.recovery-packaging',names={source:`unlink-source-${id}`,target:`unlink-target-${id}`},network=`unlink-recovery-${id}`,controllerNetwork=`unlink-control-${id}`;
let dbImage=`unlink-recovery-database:${buildId}`,workerImage=noblePlatform?config.workerArtifact:`unlink-recovery-worker:${buildId}`;
const created:{kind:'container'|'volume'|'network';name:string}[]=[],checks:{name:string;status:'PASS'|'FAIL'}[]=[],log:string[]=[];
let current='initialization',source:Client|undefined,target:Client|undefined,failed=false;
const report:Record<string,unknown>={id,buildId,platform:config.platform,checks,cloud:'NO_GO',secondDevice:'NOT TESTED'};
let journalSequence=0,operationSequence=0,previousReceiptHash='';let receiptTail=Promise.resolve();const journal=join(base,'operations');await mkdir(journal,{mode:0o700});
async function command(binary:string,args:string[],input?:Buffer|string,env?:NodeJS.ProcessEnv){
 return new Promise<Buffer>((ok,no)=>{const child=spawn(binary,args,{env:env??process.env,stdio:['pipe','pipe','pipe'],timeout:180000});const out:Buffer[]=[],errors:Buffer[]=[];let n=0;child.stdout.on('data',b=>{n+=b.length;if(n>24*1024*1024)child.kill();else out.push(b);});child.stderr.on('data',b=>{if(errors.length<16)errors.push(b);});child.on('error',()=>no(Error('LOCAL_COMMAND_START_FAILED')));child.on('close',code=>code===0?ok(Buffer.concat(binary===docker&&args.includes('logs')?[...out,...errors]:out)):no(Object.assign(Error('LOCAL_COMMAND_FAILED'),{operation:args.slice(0,4).join(' '),exit:code,diagnostic:Buffer.concat(errors).toString()})));child.stdin.on('error',()=>{});child.stdin.end(input);});
}
async function dock(args:string[],input?:Buffer|string){
 const mutation=['create','start','stop','kill','rm','cp'].includes(args[0])||['volume','network'].includes(args[0])&&['create','connect','rm'].includes(args[1]);
 const operationId=mutation?id+':'+(++operationSequence):null;
 const subjects=created.filter(r=>args.some(arg=>arg===r.name||arg.startsWith(r.name+':')||arg.includes('src='+r.name+','))).map(r=>({...r}));
 async function receipt(state:string){const saved=receiptTail.then(async()=>{const bytes=JSON.stringify({sequence:++journalSequence,previousReceiptHash,state,operationId,subjects,operation:args[0]+(['volume','network'].includes(args[0])?':'+args[1]:''),owned:created.map(r=>({...r})),stage:current});await publishPrivateArtifact(join(journal,String(journalSequence).padStart(6,'0')+'.json'),stage=>writeFile(stage,bytes));previousReceiptHash=createHash('sha256').update(bytes).digest('hex');});receiptTail=saved;await saved;}
 if(mutation)await receipt('intent');
 try{const result=await command(docker,[...dockerContext,...(architecture&&args[0]==='create'?['create','--platform',config.platform,...args.slice(1)]:args)],input);if(mutation)await receipt('complete');return result;}catch(error){if(mutation)await receipt('failed');throw error;}
}
async function register(kind:'container'|'volume'|'network',name:string){
 assert.ok(name.includes(id));assert.ok(!created.some(r=>r.kind===kind&&r.name===name));
 const args=kind==='container'?['ps','--all','--format','{{.Names}}']:[kind,'ls','--format','{{.Name}}'];
 assert.ok(!(await dock(args)).toString().trim().split('\n').includes(name),'Preexisting resource rejected');created.push({kind,name});
}
async function owned(kind:'container'|'volume'|'network',name:string){const x=JSON.parse((await dock([...(kind==='container'?[]:[kind]),'inspect',name])).toString())[0];verifyDeviceOwnership(kind,name,id,x,label);return x;}
async function check(name:string,run:()=>Promise<void>){current=name;try{await run();checks.push({name,status:'PASS'});}catch(error){checks.push({name,status:'FAIL'});throw error;}}
async function volume(name:string){assert.ok(!(await dock(['volume','ls','--format','{{.Name}}'])).toString().trim().split('\n').includes(name),'Preexisting volume rejected');await register('volume',name);await dock(['volume','create','--label',`${label}=${id}`,name]);await owned('volume',name);}
async function seedVolume(volumeName:string,directory:string){
 await owned('volume',volumeName);
 const helper=`unlink-copy-${id}-${created.filter(c=>c.kind==='container').length}`;
 await register('container',helper);await dock(['create','--name',helper,'--label',`${label}=${id}`,'--network=none','--read-only','--tmpfs','/var/lib/postgresql/data:rw,nosuid,nodev,size=1048576','--cap-drop=ALL','--cap-add=CHOWN','--cap-add=FOWNER','--cap-add=DAC_OVERRIDE','--user=0','--mount',`type=volume,src=${volumeName},dst=/out`,'--entrypoint=/bin/sh',config.postgres,'-ec','chmod 700 /out; find /out -type f -exec chmod 600 {} +; chown -R 10001:10001 /out']);
 await dock(['cp',directory+'/.',helper+':/out']);try{await dock(['start','--attach',helper]);}catch(error){const e=error as {diagnostic?:string};await writeFile(join(base,'volume-initializer-error.log'),(e.diagnostic??'').split('\n').filter(line=>/^(chmod|chown|find):/.test(line)).join('\n'));throw error;}assert.equal((await owned('container',helper)).State.ExitCode,0);await dock(['rm','--volumes',helper]);created.splice(created.findIndex(x=>x.name===helper),1);
}
async function utility(name:string,args:string[]){
 await register('container',name);await dock(['create','--name',name,'--label',`${label}=${id}`,...args]);
 try{return await dock(['start','--attach',name]);}
 finally{const x=await owned('container',name);if(x.State.Running)await dock(['kill','--signal=KILL',name]);await dock(['rm','--volumes',name]);created.splice(created.findIndex(r=>r.name===name),1);}
}
async function readVolume(volumeName:string,file:string){await owned('volume',volumeName);return utility(`unlink-read-${id}-${journalSequence}`,['--network=none','--read-only','--tmpfs','/var/lib/postgresql/data:rw,nosuid,nodev,size=1048576','--cap-drop=ALL','--user=10001:10001','--log-driver=none','--mount',`type=volume,src=${volumeName},dst=/artifacts,readonly`,'--entrypoint=cat',config.postgres,'/artifacts/'+file]);}
async function worker(input:WorkerInput,artifactVolume?:string,keep=false,interrupt?:(name:string)=>Promise<void>){
 const name=`unlink-worker-${id}-${created.filter(x=>x.kind==='container').length}`;
 const args=['create','--name',name,'--label',`${label}=${id}`,'--network',network,'--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=512m','--memory-swap=512m','--cpus=0.5','--pids-limit=64','--restart=no','--log-driver=none','--tmpfs','/work:rw,nosuid,nodev,noexec,size=134217728,mode=0700,uid=10001,gid=10001','--interactive'];
 if(artifactVolume)args.push('--mount',`type=volume,src=${artifactVolume},dst=/artifacts${input.action==='restore'?',readonly':''}`);
 await register('container',name);await dock([...args,workerImage]);
 try{
  const outcome=dock(['start','--attach','--interactive',name],JSON.stringify(input)).then(bytes=>({success:true,bytes,error:undefined}),error=>({success:false,bytes:Buffer.alloc(0),error}));
  if(interrupt){await interrupt(name);const result=await outcome;assert.equal(result.success,false,'Interrupted worker must not report success');assert.equal((await owned('container',name)).State.ExitCode,137);return {status:'INTERRUPTED',exit:137};}
  const result=await outcome;if(!result.success)throw result.error;const output=JSON.parse(result.bytes.toString());assert.equal((await owned('container',name)).State.ExitCode,0);return output;
 }
 finally{let x=await owned('container',name);if(x.State.Running){await dock(['kill','--signal=KILL',name]);x=await owned('container',name);}assert.equal(x.HostConfig.ReadonlyRootfs,true);assert.equal(x.Config.User,'10001:10001');assert.equal(x.HostConfig.Memory,512*1024*1024);assert.ok(!x.HostConfig.PortBindings||!Object.keys(x.HostConfig.PortBindings).length);if(!keep)assert.equal((await dock(['diff',name])).toString().trim(),'');await dock(['rm',name]);created.splice(created.findIndex(x=>x.name===name),1);}
}
const passwords={adminSource:randomBytes(32).toString('hex'),adminTarget:randomBytes(32).toString('hex'),source:randomBytes(32).toString('hex'),target:randomBytes(32).toString('hex')},key=imported?Buffer.from(imported.keys.archiveKey,'hex'):randomBytes(32),ledgerKey=imported?Buffer.from(imported.keys.ledgerKey,'hex'):randomBytes(32),roles=['owner','content','identity','auth','onboarding','writer','safety','moderation','lifecycle','retention','curator','insider','mediaworker','activation'];
const rolePasswords={source:new Map(roles.map(r=>[r,randomBytes(32).toString('hex')])),target:new Map(roles.map(r=>[r,randomBytes(32).toString('hex')]))};
const databases={source:`unlinked_rehearsal_${id}_test`,target:`unlinked_restore_drill_${id}`},tls:Record<string,{ca:string;fingerprint:string;directory:string}>={};
async function cert(which:'source'|'target'){
 const directory=join(secrets,which);await mkdir(directory,{mode:0o700});const ca=join(directory,'ca.crt'),caKey=join(directory,'ca.key'),keyPath=join(directory,'server.key'),csr=join(directory,'server.csr');
 await command('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',caKey,'-out',ca,'-subj','/CN=Unlink packaging CA '+which]);
 await command('/usr/bin/openssl',['req','-new','-newkey','rsa:2048','-nodes','-keyout',keyPath,'-out',csr,'-subj','/CN='+names[which]]);
 await writeFile(join(directory,'leaf.ext'),`subjectAltName=DNS:${names[which]},IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n`);
 await command('/usr/bin/openssl',['x509','-req','-in',csr,'-CA',ca,'-CAkey',caKey,'-CAserial',join(directory,'ca.srl'),'-CAcreateserial','-out',join(directory,'server.crt'),'-days','1','-extfile',join(directory,'leaf.ext')]);
 const c=new X509Certificate(await readFile(join(directory,'server.crt'))),publicKey=await command('/usr/bin/openssl',['pkey','-in',keyPath,'-pubout']);assert.equal(c.publicKey.export({type:'spki',format:'pem'}).toString(),publicKey.toString());
 const inputs=join(directory,'inputs');await mkdir(inputs,{mode:0o700});for(const f of ['server.crt','server.key'])await writeFile(join(inputs,f),await readFile(join(directory,f)),{mode:0o600});await writeFile(join(inputs,'admin-password'),passwords[which==='source'?'adminSource':'adminTarget'],{mode:0o600});
 tls[which]={ca:await readFile(ca,'utf8'),fingerprint:createHash('sha256').update(c.raw).digest('hex').toUpperCase(),directory};return inputs;
}
function workerDatabase(which:'source'|'target'):WorkerDatabase{return {host:names[which],database:databases[which],user:databases[which]+'_owner',password:passwords[which],ca:tls[which].ca,fingerprint:tls[which].fingerprint};}
const ports:Record<string,number>={};
async function owner(which:'source'|'target',role='owner'){
 const c=new Client({host:'127.0.0.1',port:ports[which],user:databases[which]+'_'+role,password:role==='owner'?passwords[which]:rolePasswords[which].get(role)!,database:databases[which],ssl:{ca:tls[which].ca,rejectUnauthorized:true},connectionTimeoutMillis:3000});await c.connect();return c;
}
async function startDatabase(which:'source'|'target'){
 report.substage=which+': generate public identities';const inputs=await cert(which),data=names[which]+'-data',credentials=names[which]+'-credentials';await volume(data);await volume(credentials);await seedVolume(credentials,inputs);
 await utility(`unlink-initialize-${which}-${id}`,['--network=none','--read-only','--tmpfs','/var/lib/postgresql/data:rw,nosuid,nodev,size=1048576','--cap-drop=ALL','--cap-add=CHOWN','--user=0','--mount',`type=volume,src=${data},dst=/out`,'--entrypoint=install',config.postgres,'-d','-o','10001','-g','10001','-m','0700','/out/pgdata']);
 await register('container',names[which]);await dock(['create','--name',names[which],'--label',`${label}=${id}`,'--network',controllerNetwork,'--publish','127.0.0.1::5432','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=1g','--memory-swap=1g','--cpus=1','--pids-limit=128','--restart=no','--log-driver=local','--log-opt=compress=false','--log-opt=max-size=1m','--log-opt=max-file=1','--tmpfs','/tmp:rw,nosuid,nodev,uid=10001,gid=10001','--tmpfs','/var/run/postgresql:rw,nosuid,nodev,uid=10001,gid=10001','--mount',`type=volume,src=${data},dst=/var/lib/postgresql/data`,'--mount',`type=volume,src=${credentials},dst=/run/credentials,readonly`,'-e','POSTGRES_USER=rehearsal_admin','-e','POSTGRES_PASSWORD_FILE=/run/credentials/admin-password','-e','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256',dbImage]);await dock(['network','connect','--alias',names[which],network,names[which]]);await dock(['start',names[which]]);
 report.substage=which+': inspect launched container';const x=await owned('container',names[which]);assert.equal(x.Config.User,'10001:10001');assert.equal(x.HostConfig.ReadonlyRootfs,true);const binding=x.NetworkSettings.Ports['5432/tcp'];assert.equal(binding.length,1);assert.equal(binding[0].HostIp,'127.0.0.1');ports[which]=Number(binding[0].HostPort);assert.notEqual(ports[which],5432);
 report.substage=which+': authenticated TLS readiness';let admin:Client|undefined;for(let n=0;n<70;n++){const c=new Client({host:'127.0.0.1',port:ports[which],user:'rehearsal_admin',password:passwords[which==='source'?'adminSource':'adminTarget'],database:'postgres',ssl:{ca:tls[which].ca,rejectUnauthorized:true},connectionTimeoutMillis:1000});try{await c.connect();admin=c;break;}catch{await c.end();await delay(100);}}assert.ok(admin,'Owned database startup failed');
 try{
  report[which+'ClusterIdentifier']=(await admin.query('SELECT system_identifier::text id FROM pg_control_system()')).rows[0].id;
  report.substage=which+': version and HBA inspection';assert.match((await admin.query('SHOW server_version')).rows[0].server_version,/^17\.12/);assert.ok((await admin.query('SELECT auth_method,error FROM pg_hba_file_rules')).rows.every(r=>!r.error&&['scram-sha-256','reject'].includes(r.auth_method)));
  await admin.query('REVOKE CONNECT ON DATABASE postgres,template1 FROM PUBLIC');
  for(const role of roles)await admin.query((await admin.query("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',$1::text,$2::text) sql",[databases[which]+'_'+role,role==='owner'?passwords[which]:rolePasswords[which].get(role)!])).rows[0].sql);
  await admin.query(`CREATE DATABASE "${databases[which]}" OWNER "${databases[which]}_owner"`);await admin.query(`REVOKE ALL ON DATABASE "${databases[which]}" FROM PUBLIC`);await admin.query(`GRANT CONNECT ON DATABASE "${databases[which]}" TO ${ (which==='source'?roles:['owner']).map(r=>'"'+databases[which]+'_'+r+'"').join(',')}`);
 }finally{await admin.end();}
 report[which]={hostname:names[which],caFingerprint:new X509Certificate(tls[which].ca).fingerprint256,fingerprint:tls[which].fingerprint,loopbackPort:ports[which],user:x.Config.User};
}
async function certificateChecks(){
 const admin=new Client({host:'127.0.0.1',port:ports.source,database:'postgres',user:'rehearsal_admin',password:passwords.adminSource,ssl:{ca:tls.source.ca,rejectUnauthorized:true}});await admin.connect();
 const old=tls.source.fingerprint,dir=tls.source.directory;let active=old;
 async function publish(filename:string,bytes:Buffer){
  assert.match(filename,/^[a-z-]+\.crt$/);const staging=await mkdtemp(join(secrets,'certificate-'));await writeFile(join(staging,filename),bytes,{flag:'wx',mode:0o600});
  assert.equal((await dock(['exec',names.source,'sh','-c',`test ! -e /run/credentials/${filename} && printf absent`])).toString(),'absent');
  await seedVolume(names.source+'-credentials',staging);
  const actual=(await dock(['exec',names.source,'sha256sum','/run/credentials/'+filename])).toString().split(' ')[0];assert.equal(actual,createHash('sha256').update(bytes).digest('hex'));
  await admin.query("ALTER SYSTEM SET ssl_cert_file = '/run/credentials/"+filename+"'");
  const before=(await admin.query('SELECT pg_conf_load_time()::text t')).rows[0].t;assert.equal((await admin.query('SELECT pg_reload_conf() v')).rows[0].v,true);
  let observed=false;for(let n=0;n<50;n++){await delay(100);if((await admin.query('SELECT pg_conf_load_time()::text t')).rows[0].t!==before){observed=true;break;}}assert.equal(observed,true);
  ((report.certificateTimeline??=[]) as unknown[]).push({filename,diskSha256:actual,reloadObserved:true,activationProven:false});
 }
 async function leaf(filename:string,san:string,keyPath=join(dir,'server.key')){
  const csr=join(dir,filename+'.csr'),out=join(dir,filename+'.crt'),ext=join(dir,filename+'.ext');await command('/usr/bin/openssl',['req','-new','-key',keyPath,'-out',csr,'-subj','/CN=Unlink disposable rotation']);
  await writeFile(ext,`subjectAltName=DNS:${san}${san===names.source?',IP:127.0.0.1':''}\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n`);
  await command('/usr/bin/openssl',['x509','-req','-in',csr,'-CA',join(dir,'ca.crt'),'-CAkey',join(dir,'ca.key'),'-CAserial',join(dir,'ca.srl'),'-CAcreateserial','-out',out,'-days','1','-extfile',ext]);return readFile(out);
 }
 const probe=()=>worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database:workerDatabase('source')});
 try{
  await check('certificate: new CA, exact hostname and fresh pinned non-superuser TLS session',async()=>{assert.equal((await probe()).status,'PASS');assert.equal((await admin.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0].ssl,true);});
  await check('certificate: immutable matching-key rotation activates the expected new fingerprint',async()=>{
   const bytes=await leaf('valid-rotation',names.source),c=new X509Certificate(bytes);active=createHash('sha256').update(c.raw).digest('hex').toUpperCase();assert.notEqual(active,old);
   await publish('valid-rotation.crt',bytes);tls.source.fingerprint=active;assert.equal((await probe()).status,'PASS');await assert.rejects(worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database:{...workerDatabase('source'),fingerprint:old}}));
   report.activeCertificate={diskFingerprint:active,liveFingerprint:active,verifiedByFreshPinnedHandshake:true};report.source={...(report.source as Record<string,unknown>),initialFingerprint:old,fingerprint:active};
  });
  await check('certificate: invalid PEM reload retains old context without false activation success',async()=>{
   await publish('invalid-pem.crt',Buffer.from('intentionally invalid test certificate'));assert.equal((await probe()).status,'PASS');const logs=(await dock(['logs',names.source])).toString();assert.match(logs,/could not load server certificate|SSL configuration was not reloaded/);report.invalidReloadLog=logs.split('\n').filter(s=>/could not load server certificate|SSL configuration was not reloaded/.test(s));
  });
  await check('certificate: mismatched key reload rejects proposed leaf and retains prior context',async()=>{
   await command('/usr/bin/openssl',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',join(dir,'other.key')]);const bytes=await leaf('mismatched-key',names.source,join(dir,'other.key'));
   await publish('mismatched-key.crt',bytes);assert.equal((await probe()).status,'PASS');const fp=createHash('sha256').update(new X509Certificate(bytes).raw).digest('hex').toUpperCase();await assert.rejects(worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database:{...workerDatabase('source'),fingerprint:fp}}));
  });
  await check('certificate: valid CA but wrong SAN rejected; original configuration restored immutably',async()=>{
   const bytes=await leaf('wrong-host','wrong.invalid');await publish('wrong-host.crt',bytes);await assert.rejects(probe());
   const c=new Client({host:'127.0.0.1',port:ports.source,database:'postgres',user:'rehearsal_admin',password:passwords.adminSource,ssl:{ca:tls.source.ca,rejectUnauthorized:true,servername:'wrong.invalid'}});try{await c.connect();const stream=(c as unknown as {connection:{stream:{getPeerCertificate:()=>{raw:Buffer}}}}).connection.stream;assert.equal(createHash('sha256').update(stream.getPeerCertificate().raw).digest('hex'),createHash('sha256').update(new X509Certificate(bytes).raw).digest('hex'));}finally{await c.end();}
   await publish('restored-valid.crt',await readFile(join(dir,'valid-rotation.crt')));assert.equal((await probe()).status,'PASS');
  });
  await check('certificate: wrong CA/pin and plaintext rejected; target has distinct CA and private hostname',async()=>{
   for(const database of [{...workerDatabase('source'),ca:tls.target.ca},{...workerDatabase('source'),fingerprint:'0'.repeat(64)}])await assert.rejects(worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database}));
   const c=new Client({host:'127.0.0.1',port:ports.source,user:databases.source+'_owner',password:passwords.source,database:databases.source,ssl:false});try{await assert.rejects(c.connect());}finally{await c.end();}
   assert.notEqual(tls.source.ca,tls.target.ca);assert.notEqual(names.source,names.target);assert.equal((await worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database:workerDatabase('target')})).status,'PASS');
   assert.equal((await admin.query("SELECT source FROM pg_settings WHERE name='ssl_cert_file'")).rows[0].source,'configuration file');
  });
 }finally{await admin.end();}
}
const env:NodeJS.ProcessEnv={NODE_ENV:'test',PATH:process.env.PATH,HOME:process.env.HOME,DOTENV_CONFIG_PATH:join(secrets,'empty.env'),UNLINKED_DATABASE_TARGET:'test',UNLINKED_DATABASE_REHEARSAL:id,TEST_DELETION_LEDGER_KEY:ledgerKey.toString('hex'),NEXT_TELEMETRY_DISABLED:'1'};
function url(which:'source'|'target'){const u=new URL(`postgresql://127.0.0.1:${ports[which]}/${databases[which]}`);u.username=databases[which]+'_owner';u.password=passwords[which];u.searchParams.set('sslmode','verify-full');u.searchParams.set('sslrootcert',join(tls[which].directory,'ca.crt'));return u.toString();}
async function ledger(action:string,filename:string,restored=false,apply=false){
 const childEnv={...env,UNLINKED_REHEARSAL_PORT:String(ports[restored?'target':'source']),UNLINKED_REHEARSAL_CA:join(tls[restored?'target':'source'].directory,'ca.crt'),...(restored?{RESTORE_MIGRATION_DATABASE_URL:url('target')}:{})};
 return JSON.parse((await command(process.execPath,['--import','tsx','scripts/privacy-ledger.ts',restored?'restore-test':'test',action,filename,...(restored?['--isolated-restore']:[]),...(apply?['--apply']:[])],undefined,childEnv)).toString());
}
/** Target-only intake: never opens a source connection or uses source credentials. */
async function restoreExternalDeviceKit(){
 assert.ok(imported);const kit=imported;
 await check('device intake: authenticated key capsule, independent head and reviewed platform',async()=>{
  assert.deepEqual(kit.software.platforms[config.platform].databaseArtifact,config.databaseArtifact);assert.deepEqual(kit.software.platforms[config.platform].workerArtifact,config.workerArtifact);
  const context=JSON.parse((await dock(['context','inspect'])).toString())[0];assert.match(context.Endpoints.docker.Host,/^unix:\/\//,'Local Unix Docker daemon required');
  for(const [image,expected,build] of [[dbImage,config.databaseArtifact,buildId],[workerImage,config.workerArtifact,config.workerBuildId]]){const x=JSON.parse((await dock(['image','inspect',image])).toString())[0];assert.equal(x.Id,expected);assert.equal(x.Architecture,config.platform.split('/')[1]);assert.equal(x.Config.Labels[label],build);assert.equal(x.Config.User,'10001:10001');assert.ok(!x.Config.Volumes||!Object.keys(x.Config.Volumes).length);}
  dbImage=config.databaseArtifact;workerImage=config.workerArtifact;
  const existing=(await dock(['ps','--all','--format','{{.Names}}'])).toString().split('\n');assert.ok(!existing.includes(names.source)&&!existing.includes(names.target),'Never reuse a source or target container');
 });
 await check('new target only: owned storage, quarantine and fresh CA hostname and peer',async()=>{
  await register('network',network);await dock(['network','create','--internal','--label',`${label}=${id}`,network]);assert.equal((await owned('network',network)).Internal,true);
  await register('network',controllerNetwork);await dock(['network','create','--label',`${label}=${id}`,controllerNetwork]);await startDatabase('target');target=await owner('target');
  assert.notEqual(String(report.targetClusterIdentifier),kit.software.sourceClusterIdentifier);report.sourceUnavailable='No source container, connection, credentials or volume used';
  const probe=await worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database:workerDatabase('target')});assert.equal(probe.status,'PASS');report.nativeProbe=probe.native;
  await assert.rejects(worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database:{...workerDatabase('target'),fingerprint:'0'.repeat(64)}}));
 });
 const copied=join(secrets,'device-ciphertext');await mkdir(copied,{mode:0o700});
 for(const name of ['snapshot.enc','ledger.enc','manifest.enc'])await publishPrivateArtifact(join(copied,name),async stage=>writeFile(stage,await readDeviceCiphertext(join(kit.request.artifacts,name))));
 const input:WorkerInput={mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'restore',database:workerDatabase('target'),archiveKey:key.toString('hex'),ledgerKey:ledgerKey.toString('hex'),checkpoint:kit.checkpoint,witness:kit.witness,snapshotCompletedAtMs:kit.snapshotCompletedAtMs};
 const retrieval=`unlink-device-retrieval-${id}`;await volume(retrieval);await seedVolume(retrieval,copied);
 await check('independent kit: wrong archive and HMAC keys fail before SQL import',async()=>{
  for(const override of [{archiveKey:'0'.repeat(64)},{ledgerKey:'0'.repeat(64)}])await assert.rejects(worker({...input,...override},retrieval));
  assert.equal((await target!.query("SELECT count(*)::int n FROM pg_namespace WHERE nspname='identity'")).rows[0].n,0);
 });
 await check('independent kit: interrupted worker stays quarantined and safe rerun required',async()=>{
  const result=await worker({...input,localPauseAt:'artifact-authentication'},retrieval,false,async name=>{
   const end=Date.now()+10000;let ready=false;while(Date.now()<end){try{ready=JSON.parse((await dock(['exec',name,'cat','/work/local-checkpoint.json'])).toString()).stage==='artifact-authentication';}catch{}if(ready)break;await delay(50);}assert.ok(ready,'Actual worker checkpoint required');await owned('container',name);await dock(['kill','--signal=KILL',name]);
  });assert.equal(result.status,'INTERRUPTED');assert.equal((await target!.query("SELECT count(*)::int n FROM pg_namespace WHERE nspname='identity'")).rows[0].n,0);
 });
 await check('independent kit: fresh native restore, roles RLS definers defaults and migration hashes',async()=>{
  const output=await worker(input,retrieval);assert.equal(output.status,'RESTORED_QUARANTINED');report.nativeRestore=output.native;await applyDatabaseGrants(target!,databases.target);
  const inventory=await databaseSecurityInventory(target!,databases.target);assert.equal(inventory.tables.filter(t=>t.rls).length,27);assert.equal(inventory.policies.length,6);report.targetInventory=inventory;
  const migrations=(await target!.query('SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name')).rows;assert.deepEqual(migrations,kit.software.migrations);assert.equal(migrations.length,68);
  for(const m of migrations)assert.equal(m.checksum,createHash('sha256').update(await readFile(`prisma/migrations/${m.migration_name}/migration.sql`)).digest('hex'));report.migrations=migrations;
  const scratch=await mkdtemp(join(await deviceSocketParent(),'unlink-device-drift-'));
  try{await withPinnedUnix(workerDatabase('target'),scratch,async directory=>{const u=new URL(url('target'));u.hostname='localhost';u.port='5432';u.search='';u.searchParams.set('host',directory);u.searchParams.set('sslmode','disable');await command(process.execPath,['node_modules/prisma/build/index.js','migrate','diff','--from-config-datasource','--to-schema','prisma/schema.prisma','--exit-code'],undefined,{...env,MIGRATION_DATABASE_URL:u.toString()});report.restoredSchemaDrift='ZERO';},16,{host:'127.0.0.1',port:ports.target});}finally{await rm(scratch,{recursive:true,force:true});}
  assert.equal((await target!.query('SELECT count(*)::int n FROM identity.accounts')).rows[0].n,2,'Synthetic snapshot must contain both accounts');
  await assert.rejects(worker(input,retrieval),'Occupied target must reject duplicate recovery');
 });
 await check('independent kit: deletion reconciliation, surviving fixture and actual restricted-role denial',async()=>{
  const path=join(secrets,'device-ledger.private');await decryptArchive(join(copied,'ledger.enc'),path,key);
  await target!.end();target=undefined;assert.equal((await ledger('check',path,true)).matched,1);assert.equal((await ledger('reconcile',path,true,true)).matched,1);assert.equal((await ledger('check',path,true)).matched,0);
  target=await owner('target');assert.equal((await target.query('SELECT count(*)::int n FROM identity.accounts')).rows[0].n,1);assert.equal((await target.query('SELECT count(*)::int n FROM community.profiles WHERE username=$1',['packaging_'+id+'_1'])).rows[0].n,1);
  // Only a restricted test login is enabled after reconciliation; never release the application.
  await target.query(`GRANT CONNECT ON DATABASE "${databases.target}" TO "${databases.target}_content"`);await target.query('CREATE FUNCTION community.device_denied() RETURNS int LANGUAGE sql AS $$SELECT 1$$');
  const c=await owner('target','content');try{assert.equal((await c.query('SELECT current_user r,session_user s')).rows[0].r,databases.target+'_content');assert.equal((await c.query('SELECT session_user s')).rows[0].s,databases.target+'_content');await c.query('SELECT count(*) FROM community.profiles');await assert.rejects(c.query('SELECT * FROM identity.accounts'),{code:'42501'});await assert.rejects(c.query('UPDATE community.profiles SET username=username'),{code:'42501'});await assert.rejects(c.query('SELECT community.device_denied()'),{code:'42501'});}finally{await c.end();}await target.query('DROP FUNCTION community.device_denied()');report.secondDevice='NOT TESTED: operator must attest actual physical device; controller never infers it';
 });
}

const baselineVolumes=new Set((await dock(['volume','ls','--quiet'])).toString().trim().split('\n').filter(Boolean));
try{
 await writeFile(join(secrets,'empty.env'),'');
 const context=JSON.parse((await dock(['context','inspect'])).toString())[0];assert.match(context.Endpoints.docker.Host,/^unix:\/\//,'Local Unix Docker daemon required');
 if(restoreKit){await restoreExternalDeviceKit();}else{
 await check('local image identity, private internal network and fresh restricted instances',async()=>{
  for(const image of [dbImage,workerImage]){const x=JSON.parse((await dock(['image','inspect',image])).toString())[0];assert.equal(x.Config.Labels[label],image===dbImage?buildId:config.workerBuildId??buildId);assert.equal(x.Architecture,config.platform.split('/')[1]);if(architecture)assert.equal(x.Id,image===dbImage?config.databaseArtifact:config.workerArtifact);log.push(x.Id);}
  report.images={database:log[0],worker:log[1]};dbImage=log[0];workerImage=log[1];
  await register('network',network);await dock(['network','create','--internal','--label',`${label}=${id}`,network]);assert.equal((await owned('network',network)).Internal,true);await register('network',controllerNetwork);await dock(['network','create','--label',`${label}=${id}`,controllerNetwork]);
  await startDatabase('source');await startDatabase('target');assert.notEqual(report.sourceClusterIdentifier,report.targetClusterIdentifier,'Source and restore must be different initialized clusters');source=await owner('source');target=await owner('target');
  report.clusters={source:(await source.query('SELECT pg_postmaster_start_time()::text t')).rows[0].t,target:(await target.query('SELECT pg_postmaster_start_time()::text t')).rows[0].t};
  if(noblePlatform){
   const packages:Record<string,string>={};
   for(const which of ['source','target'] as const){const version=(await dock(['exec',names[which],'dpkg-query','-W','-f=${Version}','libxml2'])).toString();assert.equal(version,config.libxml2Package);assert.ok(compareDebianVersions(version,config.libxml2VendorFixedMinimum)>=0);packages[which]=version;}
   report.noble={xmlVendorFix:{installed:packages,minimum:config.libxml2VendorFixedMinimum,scope:'Ubuntu vendor-fixed package, not an exploit test'},locale:(await source.query("SELECT datcollate AS collate,datctype AS ctype,pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname=current_database()")).rows[0]};
  }
  if(noblePlatform)assert.deepEqual((report.noble as {locale:unknown}).locale,{collate:'en_US.utf8',ctype:'en_US.utf8',encoding:'UTF8'});
  // Separate initialized volumes/containers are required, not just different connections.
  assert.notEqual((await owned('container',names.source)).Id,(await owned('container',names.target)).Id);
  for(const which of ['source','target'] as const){assert.equal((await dock(['exec',names[which],'stat','-c','%a:%u','/var/lib/postgresql/data/pgdata','/run/credentials/server.key'])).toString().trim(),'700:10001\n600:10001');}
 });
 await certificateChecks();
 if(!certificateOnly){
 await check('production schema bootstrap, exact migration checksums and owner protections',async()=>{
  env.UNLINKED_REHEARSAL_PORT=String(ports.source);env.UNLINKED_REHEARSAL_CA=join(tls.source.directory,'ca.crt');env.MIGRATION_DATABASE_URL=url('source');env.TEST_MIGRATION_DATABASE_URL=url('source');
  const socketRoot=await mkdtemp(join(await deviceSocketParent(),'unlink-migrate-'));
  try{await withPinnedUnix(workerDatabase('source'),socketRoot,async directory=>{
   const migrationUrl=new URL(url('source'));migrationUrl.hostname='localhost';migrationUrl.port='5432';migrationUrl.search='';migrationUrl.searchParams.set('host',directory);migrationUrl.searchParams.set('sslmode','disable');
   const output=await command(process.execPath,['node_modules/prisma/build/index.js','migrate','deploy'],undefined,{...env,MIGRATION_DATABASE_URL:migrationUrl.toString()});await writeFile(join(base,'migrate.log'),output);
  },16,{host:'127.0.0.1',port:ports.source});}finally{await rm(socketRoot,{recursive:true,force:true});}
  await applyDatabaseGrants(source!,databases.source);
  await command(process.execPath,['--import','tsx','scripts/initialize-privacy-key.ts','test'],undefined,env);
  const migrations=(await source!.query('SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name')).rows;assert.equal(migrations.length,68);
  for(const m of migrations)assert.equal(m.checksum,createHash('sha256').update(await readFile(`prisma/migrations/${m.migration_name}/migration.sql`)).digest('hex'));report.migrations=migrations;
  const inventory=await databaseSecurityInventory(source!,databases.source);report.sourceInventory=inventory;
 });
 const accounts:{id:string;session:string;credential:string}[]=[];
 await check('synthetic account fixtures and peer-verified non-superuser worker session',async()=>{
  if(securityPlatform||noblePlatform){const reader=await owner('source','content');try{const row=(await reader.query("SELECT current_user AS role,XMLPARSE(DOCUMENT '<a>synthetic XML capability check</a>')::text AS xml")).rows[0];assert.equal(row.role,databases.source+'_content');assert.equal(row.xml,'<a>synthetic XML capability check</a>');report.xmlCapability={restrictedRoleVerified:true,publicSqlXmlAvailable:true,exploitAttempted:false};}finally{await reader.end();}}
  for(let n=0;n<2;n++){
   const account=(await source!.query('INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id',[`packaging-${id}-${n}@example.test`])).rows[0].id;
   const credential=(await source!.query("INSERT INTO identity.auth_credentials(user_id,provider_id,provider_account_id,password) VALUES($1::uuid,'credential',$1::text,$2) RETURNING id",[account,randomBytes(32).toString('hex')])).rows[0].id;
   const session=(await source!.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day') RETURNING id",[account,randomBytes(32).toString('hex')])).rows[0].id;
   await source!.query('SELECT identity.complete_onboarding($1,$2)',[session,'packaging_'+id+'_'+n]);accounts.push({id:account,session,credential});
  }
  const probed=await worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database:workerDatabase('source')});assert.equal(probed.status,'PASS');report.nativeProbe=probed.native;
 });
 const artifactVolume=`unlink-artifacts-${id}`;await volume(artifactVolume);const empty=join(secrets,'empty');await mkdir(empty);await seedVolume(artifactVolume,empty);
 await check('pre-authentication CA hostname and peer pin rejection; plaintext denied',async()=>{
  for(const database of [{...workerDatabase('source'),ca:tls.target.ca},{...workerDatabase('source'),fingerprint:'0'.repeat(64)},{...workerDatabase('source'),host:names.target},{...workerDatabase('source'),password:'0'.repeat(64)}])await assert.rejects(worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database}));
  const noTls=new Client({host:'127.0.0.1',port:ports.source,user:databases.source+'_owner',password:passwords.source,database:databases.source,ssl:false});try{await assert.rejects(noTls.connect());}finally{await noTls.end();}
  // A wrong pin also rejects backup; native pre-authentication rejection is independently exercised by the protocol fixture.
  await assert.rejects(worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'backup',database:{...workerDatabase('source'),fingerprint:'0'.repeat(64)},archiveKey:key.toString('hex')},artifactVolume));
 });
 const artifacts=join(secrets,'independent-artifacts');await mkdir(artifacts,{mode:0o700});let snapshotAt=0,backupStart=0;
 await check('direct native TLS pg_dump with required channel binding; encrypted artifact handoff',async()=>{
  backupStart=Date.now();const backup=await worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'backup',database:workerDatabase('source'),archiveKey:key.toString('hex')},artifactVolume);snapshotAt=Date.now();
  await writeFile(join(artifacts,'snapshot.enc'),await readVolume(artifactVolume,'snapshot.enc'),{mode:0o600});assert.equal(await archiveChecksum(join(artifacts,'snapshot.enc')),backup.sha256);report.backup={...backup,durationMs:Date.now()-backupStart};
  await source!.query('SELECT identity.complete_account_deletion($1,$2,0,$3,$4)',[accounts[0].session,accounts[0].credential,randomUUID(),randomBytes(32).toString('hex')]);
  const ledgerPath=join(secrets,'ledger.private');assert.equal((await ledger('export',ledgerPath)).entries,1);await encryptArchive(ledgerPath,join(artifacts,'ledger.enc'),key);
  const manifest={snapshotSha256:backup.sha256,ledgerSha256:await archiveChecksum(join(artifacts,'ledger.enc'))};const manifestPath=join(secrets,'manifest.private');await writeFile(manifestPath,JSON.stringify(manifest),{mode:0o600});await encryptArchive(manifestPath,join(artifacts,'manifest.enc'),key);await rm(manifestPath);
 });
 const now=Date.now(),checkpoint:RecoveryCheckpoint={version:1,run:id,sequence:1,previousSha256:null,manifestSha256:await archiveChecksum(join(artifacts,'manifest.enc')),ledgerSha256:await archiveChecksum(join(artifacts,'ledger.enc')),archiveKeyId:'archive-v1',ledgerKeyId:'ledger-v1',issuedAtMs:now,expiresAtMs:now+(exportKit?24:1)*3600e3},witness:RecoveryWitness={sequence:1,checkpointSha256:createHash('sha256').update(JSON.stringify(checkpoint)).digest('hex'),archiveKeyIds:['archive-v1'],ledgerKeyIds:['ledger-v1']};
 const restoreInput:WorkerInput={mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'restore',database:workerDatabase('target'),archiveKey:key.toString('hex'),ledgerKey:ledgerKey.toString('hex'),checkpoint,witness,snapshotCompletedAtMs:snapshotAt};
 await publishPrivateArtifact(join(base,'independent-checkpoint.json'),stage=>writeFile(stage,JSON.stringify(checkpoint)));await publishPrivateArtifact(join(base,'independent-witness.json'),stage=>writeFile(stage,JSON.stringify(witness)));
 const restoreVolume=`unlink-retrieval-${id}`;await volume(restoreVolume);await seedVolume(restoreVolume,artifacts);
 await check('original source unavailable and original worker archive copies removed',async()=>{
  await source!.end();source=undefined;await dock(['stop',names.source]);assert.equal((await owned('container',names.source)).State.Running,false);
  await owned('volume',artifactVolume);await dock(['volume','rm',artifactVolume]);created.splice(created.findIndex(x=>x.kind==='volume'&&x.name===artifactVolume),1);
  await assert.rejects(worker({mode:'LOCAL_DISPOSABLE_ONLY',run:id,action:'probe',database:workerDatabase('source')}));
 });
 await check('missing keys, stale checkpoint and altered key references fail before restore',async()=>{
  await assert.rejects(worker({...restoreInput,archiveKey:'0'.repeat(64)},restoreVolume));
  await assert.rejects(worker({...restoreInput,ledgerKey:'0'.repeat(64)},restoreVolume));
  await assert.rejects(worker({...restoreInput,witness:{...witness,sequence:2}},restoreVolume));
  await assert.rejects(worker({...restoreInput,witness:{...witness,archiveKeyIds:[]}},restoreVolume));
  assert.equal((await target!.query("SELECT count(*)::int n FROM pg_namespace WHERE nspname='identity'")).rows[0].n,0);
 });
 if(interruptions){
 const stageResults:{stage:string;result:string}[]=[];report.interruptionTests=stageResults;
 async function waitFor(condition:()=>Promise<boolean>){const deadline=Date.now()+10000;while(Date.now()<deadline){if(await condition())return;await delay(50);}throw Error('LOCAL_INTERRUPTION_CHECKPOINT_NOT_OBSERVED');}
 async function marker(name:string,stage:string){await waitFor(async()=>{try{return JSON.parse((await dock(['exec',name,'cat','/work/local-checkpoint.json'])).toString()).stage===stage;}catch{return false;}});}
 async function killWorker(name:string){await owned('container',name);await dock(['kill','--signal=KILL',name]);}
 async function admin(database='postgres'){const c=new Client({host:'127.0.0.1',port:ports.target,user:'rehearsal_admin',password:passwords.adminTarget,database,ssl:{ca:tls.target.ca,rejectUnauthorized:true},connectionTimeoutMillis:3000});c.on('error',()=>{});await c.connect();assert.equal((await c.query('SELECT system_identifier::text id FROM pg_control_system()')).rows[0].id,report.targetClusterIdentifier);return c;}
 async function reset(unprotected=false){await target?.end();target=undefined;const c=await admin();try{await c.query(`DROP DATABASE "${databases.target}"`);await c.query(`CREATE DATABASE "${databases.target}" OWNER "${databases.target}_owner"`);if(!unprotected)await c.query(`REVOKE ALL ON DATABASE "${databases.target}" FROM PUBLIC`);}finally{await c.end();}target=await owner('target');}
 async function empty(){assert.equal((await target!.query("SELECT count(*)::int n FROM pg_namespace WHERE nspname IN ('identity','community')")).rows[0].n,0);}
 async function unchanged(){for(const name of ['snapshot.enc','manifest.enc','ledger.enc'])assert.equal(createHash('sha256').update(await readVolume(restoreVolume,name)).digest('hex'),await archiveChecksum(join(artifacts,name)));assert.equal(createHash('sha256').update(await readFile(join(base,'independent-checkpoint.json'))).digest('hex'),witness.checkpointSha256);}
 await check('interruption: partial encrypted retrieval cannot be published or restored',async()=>{
  const partial=names.target+'-partial';await volume(partial);await seedVolume(partial,join(secrets,'empty'));
  const name='unlink-transfer-'+id;await register('container',name);
  const script="const fs=require('node:fs');const b=fs.readFileSync('/in/snapshot.enc');fs.writeFileSync('/out/snapshot.enc.part',b.subarray(0,Math.floor(b.length/2)),{flag:'wx',mode:0o600});fs.writeFileSync('/work/local-checkpoint.json',JSON.stringify({stage:'retrieval'}));setInterval(()=>{},1000);";
  await dock(['create','--name',name,'--label',`${label}=${id}`,'--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=128m','--pids-limit=32','--log-driver=none','--tmpfs','/work:rw,nosuid,nodev,noexec,size=1048576,mode=0700,uid=10001,gid=10001','--mount',`type=volume,src=${restoreVolume},dst=/in,readonly`,'--mount',`type=volume,src=${partial},dst=/out`,'--entrypoint=node',workerImage,'-e',script]);
  await dock(['start',name]);await marker(name,'retrieval');await killWorker(name);assert.equal((await owned('container',name)).State.ExitCode,137);await dock(['rm','--volumes',name]);created.splice(created.findIndex(r=>r.name===name),1);
  await assert.rejects(worker(restoreInput,partial));await empty();await unchanged();stageResults.push({stage:'encrypted retrieval',result:'PASS: actual copy helper SIGKILL; only ciphertext .part remains, no successful import'});
 });
 await check('interruption: artifact authentication kills actual worker without plaintext persistence',async()=>{
  assert.equal((await worker({...restoreInput,localPauseAt:'artifact-authentication'},restoreVolume,false,async name=>{await marker(name,'artifact-authentication');assert.equal((await owned('container',name)).HostConfig.ReadonlyRootfs,true);await killWorker(name);})).status,'INTERRUPTED');await empty();await unchanged();stageResults.push({stage:'artifact authentication',result:'PASS: SIGKILL after manifest GCM verification, before remaining ledger/dump authentication; private scratch was tmpfs'});
 });
 await check('interruption: actual initdb bootstrap is stopped and killed on fresh owned volume',async()=>{
  const partial=names.target+'-init-interrupted';await volume(partial);await seedVolume(partial,join(secrets,'empty'));
  const name='unlink-initdb-'+id;await register('container',name);
  const script="setsid /bin/bash -ec '. /usr/local/bin/docker-entrypoint.sh; docker_setup_env; docker_init_database_dir' > /work/initdb.log 2>&1 & pid=$!; n=0; while ! test -d /var/lib/postgresql/data/pgdata/base/1; do kill -0 $pid || exit 70; n=$((n+1)); test $n -lt 100000 || exit 71; done; kill -STOP -$pid; printf '{\"stage\":\"initdb-bootstrap\"}' > /work/local-checkpoint.json; while :; do sleep 1; done";
  await dock(['create','--name',name,'--label',`${label}=${id}`,'--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--memory=512m','--pids-limit=64','--log-driver=none','--tmpfs','/work:rw,nosuid,nodev,noexec,size=33554432,mode=0700,uid=10001,gid=10001','--tmpfs','/tmp:rw,nosuid,nodev,uid=10001,gid=10001','--mount',`type=volume,src=${partial},dst=/var/lib/postgresql/data`,'--mount',`type=volume,src=${names.target}-credentials,dst=/run/credentials,readonly`,'-e','POSTGRES_USER=rehearsal_admin','-e','POSTGRES_PASSWORD_FILE=/run/credentials/admin-password','-e','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256','--entrypoint=/bin/sh',dbImage,'-ec',script]);
  await dock(['start',name]);await marker(name,'initdb-bootstrap');const processes=(await dock(['top',name,'-eo','pid,comm,state'])).toString();assert.match(processes,/initdb\s+T/);report.initdbInterruptedProcessStates=processes;assert.equal((await dock(['exec',name,'test','-d','/var/lib/postgresql/data/pgdata/base/1'])).length,0);await killWorker(name);assert.equal((await owned('container',name)).State.ExitCode,137);await dock(['rm','--volumes',name]);created.splice(created.findIndex(r=>r.name===name),1);await owned('volume',partial);await dock(['volume','rm',partial]);created.splice(created.findIndex(r=>r.name===partial),1);await unchanged();stageResults.push({stage:'initdb filesystem bootstrap',result:'PASS: actual initdb process group SIGSTOP after base/1 creation, then container SIGKILL; partial fresh volume discarded, never reopened as ready'});
 });
 await check('interruption: incomplete target quarantine initialization refuses restore',async()=>{
  await reset(true);await assert.rejects(worker(restoreInput,restoreVolume));await empty();await reset();stageResults.push({stage:'target initialization',result:'PASS at quarantine boundary: fresh CREATE DATABASE interrupted before PUBLIC CONNECT revocation; worker rejects it. separate bootstrap SIGKILL group covers filesystem interruption'});
 });
 await check('interruption: pg_restore SQL blocked in server is killed and rolls back',async()=>{
  const lock=await admin(databases.target),observer=await admin();
  try{await worker({...restoreInput,localPauseAt:'pg-restore'},restoreVolume,false,async name=>{await marker(name,'pg-restore');await lock.query('BEGIN');await lock.query('LOCK TABLE pg_catalog.pg_namespace IN ACCESS EXCLUSIVE MODE');await dock(['exec',name,'touch','/work/local-resume']);await waitFor(async()=>{const row=(await observer.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=$1 AND application_name='unlink-native-pg_restore' AND state='active' AND wait_event_type='Lock' AND query<>''",[databases.target])).rows[0];return row.n===1;});await killWorker(name);});}
  finally{await lock.query('ROLLBACK');await lock.end();await observer.end();}await empty();await unchanged();stageResults.push({stage:'pg_restore',result:'PASS: actual native pg_restore backend active/lock-waiting; worker SIGKILL, single transaction rolled back'});
 });
 await check('interruption: final validation never releases committed but unvalidated restore',async()=>{
  await worker({...restoreInput,localPauseAt:'final-validation'},restoreVolume,false,async name=>{await marker(name,'final-validation');await killWorker(name);});assert.equal((await target!.query("SELECT count(*)::int n FROM pg_namespace WHERE nspname='identity'")).rows[0].n,1);await assert.rejects(worker(restoreInput,restoreVolume));await unchanged();stageResults.push({stage:'final validation',result:'PASS: SIGKILL after restore commit, no success response; quarantine retained and blind re-import rejected'});
 });
 await check('interruption: actual privilege rebinding disconnect rolls back and permits safe rerun',async()=>{
  const c=await owner('target');c.on('error',()=>{});const pid=(await c.query('SELECT pg_backend_pid() pid')).rows[0].pid,controller=await admin();let terminated=false;
  const original=c.query.bind(c) as unknown as (...args:unknown[])=>Promise<unknown>;
  const proxy=Object.create(c) as Client;proxy.query=(async(...args:unknown[])=>{const result=await original(...args);if(typeof args[0]==='string'&&args[0].startsWith('GRANT USAGE ON SCHEMA community')){assert.equal((await controller.query('SELECT pg_terminate_backend($1) ok',[pid])).rows[0].ok,true);terminated=true;}return result;}) as Client['query'];
  try{await assert.rejects(applyDatabaseGrants(proxy,databases.target));assert.equal(terminated,true);}finally{await c.end();await controller.end();}
  assert.equal((await target!.query("SELECT has_schema_privilege($1,'community','USAGE') ok",[databases.target+'_content'])).rows[0].ok,false);await applyDatabaseGrants(target!,databases.target);await unchanged();stageResults.push({stage:'grant rebinding',result:'PASS: actual backend terminated inside grant transaction; rollback verified; full policy reapplied'});
 });
 await check('interruption: actual deletion reconciliation disconnect preserves retry semantics',async()=>{
  const lock=await owner('target'),c=await owner('target'),controller=await admin();c.on('error',()=>{});const pid=(await c.query('SELECT pg_backend_pid() pid')).rows[0].pid;
  const signed=JSON.parse(await readFile(join(secrets,'ledger.private'),'utf8'));const digests=signed.payload.entries.map((entry:{accountDigest:string})=>entry.accountDigest);
  try{await lock.query('BEGIN');await lock.query('LOCK TABLE identity.accounts IN ACCESS EXCLUSIVE MODE');await c.query('BEGIN');const outcome=c.query('SELECT identity.reconcile_deletions($1::text[],false)',[digests]).then(()=>false,()=>true);await waitFor(async()=>Boolean((await controller.query("SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND state='active' AND wait_event_type='Lock'",[pid])).rows[0]));await controller.query('SELECT pg_terminate_backend($1)',[pid]);assert.equal(await outcome,true);}
  finally{await lock.query('ROLLBACK');await lock.end();await c.end();await controller.end();}
  assert.equal((await target!.query('SELECT count(*)::int n FROM identity.accounts WHERE id=$1',[accounts[0].id])).rows[0].n,1);await target!.end();target=undefined;
  assert.equal((await ledger('reconcile',join(secrets,'ledger.private'),true,true)).matched,1);assert.equal((await ledger('check',join(secrets,'ledger.private'),true)).matched,0);target=await owner('target');await unchanged();stageResults.push({stage:'deletion reconciliation',result:'PASS: real function interrupted while lock-waiting; transaction rolled back; existing CLI reconciliation rerun succeeds'});
 });
 await check('interruption: owned-volume cleanup refusal is journaled without unowned deletion',async()=>{
  await owned('volume',names.target+'-data');await assert.rejects(dock(['volume','rm',names.target+'-data']));await owned('volume',names.target+'-data');await unchanged();stageResults.push({stage:'cleanup',result:'PASS: actual in-use owned volume deletion rejected by Docker, failed receipt retained; normal ordered cleanup remains required'});
 });
 report.interruptionTests=stageResults;await reset();
 }
 await check('fresh-target restoration, roles RLS defaults and migration identity',async()=>{
  const started=Date.now();const restoredWorker=await worker(restoreInput,restoreVolume);assert.equal(restoredWorker.status,'RESTORED_QUARANTINED');report.nativeRestore=restoredWorker.native;
  await applyDatabaseGrants(target!,databases.target);
  const inventory=await databaseSecurityInventory(target!,databases.target);report.targetInventory=inventory;assert.equal(inventory.tables.filter(t=>t.rls).length,27);assert.equal(inventory.policies.length,6);
  const migrations=(await target!.query('SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name')).rows;assert.deepEqual(migrations,report.migrations);report.restoreMs=Date.now()-started;
  const socketRoot=await mkdtemp(join(await deviceSocketParent(),'unlink-drift-'));
  try{await withPinnedUnix(workerDatabase('target'),socketRoot,async directory=>{
   const migrationUrl=new URL(url('target'));migrationUrl.hostname='localhost';migrationUrl.port='5432';migrationUrl.search='';migrationUrl.searchParams.set('host',directory);migrationUrl.searchParams.set('sslmode','disable');
   const output=await command(process.execPath,['node_modules/prisma/build/index.js','migrate','diff','--from-config-datasource','--to-schema','prisma/schema.prisma','--exit-code'],undefined,{...env,MIGRATION_DATABASE_URL:migrationUrl.toString()});await writeFile(join(base,'restored-drift.log'),output);report.restoredSchemaDrift='ZERO';
  },16,{host:'127.0.0.1',port:ports.target});}finally{await rm(socketRoot,{recursive:true,force:true});}

 });
 await check('restored ledger HMAC key match, stale secret refusal and deletion reconciliation',async()=>{
  assert.equal((await target!.query("SELECT secret=decode($1,'hex') matches FROM identity.lifecycle_keys WHERE name='deletion-v1'",[ledgerKey.toString('hex')])).rows[0].matches,true);
  assert.equal((await target!.query('SELECT count(*)::int n FROM identity.accounts WHERE id=$1',[accounts[0].id])).rows[0].n,1);
  await target!.end();target=undefined;const ledgerPath=join(secrets,'ledger.private');
  assert.equal((await ledger('check',ledgerPath,true)).matched,1);
  // Controlled stale-key fixture: target remains quarantined to its owner.
  target=await owner('target');await target.query("UPDATE identity.lifecycle_keys SET secret=decode($1,'hex') WHERE name='deletion-v1'",[randomBytes(32).toString('hex')]);await target.end();target=undefined;
  await assert.rejects(ledger('check',ledgerPath,true));
  target=await owner('target');await target.query("UPDATE identity.lifecycle_keys SET secret=decode($1,'hex') WHERE name='deletion-v1'",[ledgerKey.toString('hex')]);await target.end();target=undefined;
  assert.equal((await ledger('check',ledgerPath,true)).matched,1);assert.equal((await ledger('reconcile',ledgerPath,true,true)).matched,1);assert.equal((await ledger('check',ledgerPath,true)).matched,0);
  target=await owner('target');assert.equal((await target.query('SELECT count(*)::int n FROM identity.accounts WHERE id=$1',[accounts[0].id])).rows[0].n,0);assert.equal((await target.query('SELECT count(*)::int n FROM identity.accounts WHERE id=$1',[accounts[1].id])).rows[0].n,1);
  await target.query(`GRANT CONNECT ON DATABASE "${databases.target}" TO ${roles.map(r=>'"'+databases.target+'_'+r+'"').join(',')}`);
  await target!.query('CREATE FUNCTION community.packaging_denied() RETURNS int LANGUAGE sql AS $$SELECT 1$$');
  const content=await owner('target','content');try{assert.equal((await content.query('SELECT current_user AS role,session_user AS login')).rows[0].role,databases.target+'_content');assert.equal((await content.query('SELECT session_user AS login')).rows[0].login,databases.target+'_content');await content.query('SELECT count(*) FROM community.profiles');await content.query('SELECT community.public_item_visible($1)',[randomUUID()]);await assert.rejects(content.query('SELECT community.packaging_denied()'),{code:'42501'});await assert.rejects(content.query('SELECT * FROM identity.accounts'),{code:'42501'});await assert.rejects(content.query('UPDATE community.profiles SET username=username'),{code:'42501'});}finally{await content.end();}
  await target!.query('DROP FUNCTION community.packaging_denied()');
 });
 if(exportKit){await check('fresh portable synthetic kit, separate encrypted key capsule and current head',async()=>{
  const root=resolve('.tmp/second-device-kits');await mkdir(root,{recursive:true,mode:0o700});
  const sourcePaths=(await command('git',['ls-files','scripts','src','prisma','ops/recovery-packaging','package.json','package-lock.json','prisma.config.ts','tsconfig.json'])).toString().trim().split('\n');sourcePaths.push('scripts/second-device-kit.ts');
  const sourceFiles:Record<string,string>={};for(const path of sourcePaths)sourceFiles[path]=createHash('sha256').update(await readFile(path)).digest('hex');
  report.deviceKit=await exportDeviceKit({root:join(root,id),run:id,artifacts,archiveKey:key,ledgerKey,checkpoint,witness,snapshotCompletedAtMs:snapshotAt,software:{sourceFiles,sourceClusterIdentifier:String(report.sourceClusterIdentifier),sourceHead:(await command('git',['rev-parse','HEAD'])).toString().trim(),migrations:report.migrations as {migration_name:string;checksum:string}[],platforms:JSON.parse(await readFile('ops/recovery-packaging/noble-candidates.json','utf8')).platforms}});
 });}
 }
 }
 report.status='PASS';
}catch(error){failed=true;report.status='FAIL';report.failedStage=current;const e=error as {operation?:string;exit?:number;code?:string};report.commandFailure={operation:e.operation,exit:e.exit,code:e.code};let diagnostic=(error as {diagnostic?:string}).diagnostic??'';for(const secret of [...Object.values(passwords),...rolePasswords.source.values(),...rolePasswords.target.values(),ledgerKey.toString('hex'),key.toString('hex')])diagnostic=diagnostic.split(secret).join('[REDACTED]');diagnostic=diagnostic.replace(/postgres(?:ql)?:\/\/[^\s]+/g,'[REDACTED_DATABASE_URL]');await writeFile(join(base,'command-failure.log'),diagnostic);for(const which of ['source','target'] as const)if(created.some(x=>x.name===names[which]))try{let text=(await dock(['logs',names[which]])).toString();for(const secret of [...Object.values(passwords),...rolePasswords.source.values(),...rolePasswords.target.values()])text=text.split(secret).join('[REDACTED]');await writeFile(join(base,which+'-startup.log'),text);}catch{/* Preserve the original failure; missing diagnostic is not success. */}if(e.operation?.startsWith('--context desktop-linux start unlink-')){const safe=(error as {diagnostic?:string}).diagnostic??'';await writeFile(join(base,'docker-start-error.log'),safe.slice(0,1600));}}
finally{
 await source?.end();await target?.end();key.fill(0);ledgerKey.fill(0);
 for(const x of created.filter(x=>x.kind==='container').reverse())try{await owned(x.kind,x.name);await dock(['rm','--force','--volumes',x.name]);}catch{failed=true;((report.cleanupFailures??=[]) as string[]).push(x.kind+':'+x.name);}
 for(const kind of ['volume','network'] as const)for(const x of created.filter(x=>x.kind===kind).reverse())try{await owned(kind,x.name);await dock([kind,'rm',x.name]);}catch{failed=true;((report.cleanupFailures??=[]) as string[]).push(kind+':'+x.name);}
 await rm(secrets,{recursive:true,force:true});report.privateWorkspaceRemoved=true;
 const remaining:Record<string,string>={};for(const [kind,args]of [['container',['ps','--all','--quiet']],['volume',['volume','ls','--quiet']],['network',['network','ls','--quiet']]] as const)remaining[kind]=(await dock([...args,'--filter',`label=${label}=${id}`])).toString().trim();
 report.unexpectedNewVolumes=(await dock(['volume','ls','--quiet'])).toString().trim().split('\n').filter(v=>v&&!baselineVolumes.has(v));if((report.unexpectedNewVolumes as string[]).length)failed=true;
 report.remaining=remaining;report.cleanup=Object.values(remaining).every(x=>!x)&&!report.cleanupFailures&&!(report.unexpectedNewVolumes as string[]).length?'PASS':'FAIL';if(report.cleanup!=='PASS')failed=true;
 report.status=recoveryPackagingResult(checks,String(report.cleanup),failed);
 report.operationJournal={entries:journalSequence,head:previousReceiptHash,scope:'local hash-chain receipts, not authenticated provider receipts or a resumable cloud adapter'};
 await writeFile(join(base,'results.json'),JSON.stringify(report,null,2),{mode:0o600});if(report.deviceKit&&report.status==='PASS'){const kit=report.deviceKit as {root:string};await publishPrivateArtifact(join(kit.root,'generation-result.json'),stage=>writeFile(stage,JSON.stringify({status:'LOCAL_KIT_GENERATED',run:id,cleanup:report.cleanup,secondDevice:'NOT TESTED',evidence:base})));}console.log(JSON.stringify({id,status:failed?'FAIL':'PASS',checks:checks.length,failedStage:report.failedStage,cleanup:report.cleanup,evidence:base}));if(failed)process.exitCode=1;
}
