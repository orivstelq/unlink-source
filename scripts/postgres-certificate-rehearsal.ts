/** TLS-only, owned-container diagnostic. Never accepts an ordinary database URL. */
import assert from 'node:assert/strict';
import {createHash, X509Certificate} from 'node:crypto';
import {chmod, readFile, stat, writeFile, appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client, type ClientConfig} from 'pg';

export type CertificateObservation = {
  fingerprint: string; san: string; issuer: string; serial: string; expires: string;
};
export function publicCertificate(pem: string | Buffer): CertificateObservation {
  const certificate = new X509Certificate(pem);
  return {fingerprint: certificate.fingerprint256, san: certificate.subjectAltName ?? '',
    issuer: certificate.issuer, serial: certificate.serialNumber, expires: certificate.validTo};
}
/** A reload acknowledgement alone must never satisfy the activation gate. */
export function requireLiveCertificate(expected: CertificateObservation, live: {
  fingerprint?: string; authorized?: boolean; encrypted?: boolean; reused?: boolean;
}) {
  assert.equal(live.encrypted, true, 'Fresh encrypted transport required');
  assert.equal(live.authorized, true, 'CA and hostname verification required');
  assert.equal(live.reused, false, 'A resumed TLS session cannot prove certificate activation');
  assert.equal(live.fingerprint, expected.fingerprint, 'Fresh TLS peer must match the installed certificate');
}

export function requireCertificateFile(expectedSha256:string, containerSha256:string) {
  assert.match(expectedSha256,/^[a-f0-9]{64}$/);
  assert.equal(containerSha256,expectedSha256,'Container must see the complete immutable certificate before selection');
}
/** Never truncate/rewrite a certificate that a postmaster can concurrently open. */
export async function selectImmutableCertificate(admin:Client, dock:(args:string[])=>Promise<string>,
  name:string, inputs:string, filename:string, certificate:Buffer) {
  assert.match(name,/^unlinked-rehearsal-[a-f0-9]{12}$/);
  assert.match(filename,/^[a-z][a-z0-9-]{0,70}\.crt$/);
  assert.notEqual((await admin.query("SELECT source FROM pg_settings WHERE name='ssl_cert_file'")).rows[0].source,'command line','Certificate path cannot be rotated through a command-line override');
  const identity=publicCertificate(certificate),path='/run/rehearsal/'+filename;
  await writeFile(join(inputs,filename),certificate,{flag:'wx',mode:0o600});
  requireCertificateFile(createHash('sha256').update(certificate).digest('hex'),
    (await dock(['exec',name,'sha256sum',path])).trim().split(' ')[0]);
  await admin.query((await admin.query("SELECT format('ALTER SYSTEM SET ssl_cert_file = %L',$1::text) AS sql",[path])).rows[0].sql);
  return {identity,path};
}

type Context = {
  admin: Client; root: string; inputs: string; reportRoot: string; id: string; name: string;
  config: ClientConfig;
  command: (binary: string, args: string[]) => Promise<string>;
  dock: (args: string[]) => Promise<string>;
  readLogs: () => Promise<string>;
};
export async function runCertificateRehearsal(ctx: Context) {
  const {admin, root, inputs, reportRoot, name, id, dock, command} = ctx;
  assert.match(name, /^unlinked-rehearsal-[a-f0-9]{12}$/); assert.equal(name, 'unlinked-rehearsal-'+id);
  const inspected=JSON.parse(await dock(['inspect', name]))[0];
  assert.equal(inspected.Config.Labels['org.unlink.database-rehearsal'],id);
  const binding=inspected.NetworkSettings.Ports['5432/tcp'];assert.equal(binding.length,1);assert.equal(binding[0].HostIp,'127.0.0.1');
  assert.equal(ctx.config.host,'127.0.0.1');assert.equal(ctx.config.port,Number(binding[0].HostPort));
  assert.deepEqual((await admin.query('SELECT current_database() AS database,current_user AS role')).rows[0],{database:'postgres',role:'rehearsal_admin'});
  const timeline=join(reportRoot,'certificate-timeline.jsonl'),checks: {name:string;status:string}[]=[];
  let sequence=0,certificateNumber=0,diskFilename='server.crt';
  async function event(operation:string, details:Record<string,unknown>={}) {
    await appendFile(timeline,JSON.stringify({sequence:++sequence,at:new Date().toISOString(),operation,...details})+'\n',{mode:0o600});
  }
  const original=await readFile(join(inputs,'server.crt')), originalCA=await readFile(join(root,'ca.crt'),'utf8');
  const originalIdentity=publicCertificate(original), caIdentity=publicCertificate(originalCA);
  const trusted={...ctx.config,ssl:{ca:originalCA,rejectUnauthorized:true}};
  const result:Record<string,unknown>={rootCause:'NOT PROVEN',checks,originalIdentity,caIdentity,controlledLegacyFaults:1};
  async function check(label:string,action:()=>Promise<void>){await event('group-start',{label});try{await action();checks.push({name:label,status:'PASS'});await event('group-pass',{label});}catch(error){checks.push({name:label,status:'FAIL'});await event('group-fail',{label,code:(error as {code?:string}).code??'ASSERTION'});throw error;}}
  async function files(label:string){
    const cert=await readFile(join(inputs,diskFilename)),meta=await stat(join(inputs,diskFilename)),keyMeta=await stat(join(inputs,'server.key'));
    const certificate=publicCertificate(cert);
    // Derive only the PUBLIC key. Private PEM never enters returned data/logs.
    const keyPublic=await command('/usr/bin/openssl',['pkey','-in',join(inputs,'server.key'),'-pubout']);
    const pair=new X509Certificate(cert).publicKey.export({type:'spki',format:'pem'}).toString()===keyPublic;
    const containerHash=(await dock(['exec',name,'sha256sum','/run/rehearsal/'+diskFilename])).trim().split(' ')[0];
    const containerModes=(await dock(['exec',name,'stat','-c','%a:%u:%g:%i:%Y','/run/rehearsal/'+diskFilename,'/run/rehearsal/server.key'])).trim().split('\n');
    const details={label,path:'/run/rehearsal/'+diskFilename,hostSha256:createHash('sha256').update(cert).digest('hex'),containerSha256:containerHash,
      certificate,containerModes,certificateMode:meta.mode&0o777,keyMode:keyMeta.mode&0o777,keyUid:keyMeta.uid,keyGid:keyMeta.gid,certificateInode:meta.ino,modifiedMs:meta.mtimeMs,pairMatches:pair};
    await event('certificate-on-disk',details);return details;
  }
  async function reload(label:string){
    const before=(await admin.query('SELECT pg_conf_load_time()::text AS t')).rows[0].t;
    await event('reload-request',{label,before});assert.equal((await admin.query('SELECT pg_reload_conf() AS requested')).rows[0].requested,true);
    for(let n=0;n<50;n++){await delay(100);const observed=(await admin.query('SELECT pg_conf_load_time()::text AS t')).rows[0].t;if(observed!==before){await event('backend-reload-observed',{label,observed,effectiveCertificatePath:(await admin.query('SHOW ssl_cert_file')).rows[0].ssl_cert_file,proofOfCertificateActivation:false});return;}}
    throw new Error('Existing backend did not observe reload within original deadline');
  }
  async function fresh(config:ClientConfig,label:string){
    assert.equal(typeof config.ssl,'object');assert.equal((config.ssl as {rejectUnauthorized?:boolean}).rejectUnauthorized,true);
    const c=new Client(config);
    await event('new-client-start',{label,hostname:(config.ssl as {servername?:string}).servername??config.host,expectedCA:publicCertificate((config.ssl as {ca:string}).ca).fingerprint});
    try{
      await c.connect();
      const stream=(c as unknown as {connection:{stream:{encrypted:boolean;authorized:boolean;isSessionReused:()=>boolean;getPeerCertificate:()=>{raw:Buffer};getProtocol:()=>string}}}).connection.stream;
      const peer=publicCertificate(stream.getPeerCertificate().raw);
      const row=(await c.query('SELECT pg_backend_pid() AS pid,pg_postmaster_start_time()::text AS started,(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS ssl')).rows[0];
      assert.equal(row.ssl,true);const observed={...peer,encrypted:stream.encrypted,authorized:stream.authorized,reused:stream.isSessionReused(),protocol:stream.getProtocol(),backendPid:row.pid,postmasterStarted:row.started};
      await event('new-client-verified',{label,...observed});return observed;
    }catch(error){const e=error as {code?:string;cert?:{fingerprint256?:string;subjectaltname?:string}};await event('new-client-rejected',{label,code:e.code??'UNKNOWN',fingerprint:e.cert?.fingerprint256??null,san:e.cert?.subjectaltname??null});throw error;
    }finally{await c.end();}
  }
  async function active(expected:CertificateObservation,config:ClientConfig,label:string){const live=await fresh(config,label);requireLiveCertificate(expected,live);return live;}
  async function immutableCertificate(bytes:Buffer,label:string){
    diskFilename='certificate-'+(++certificateNumber)+'.crt';
    const selected=await selectImmutableCertificate(admin,dock,name,inputs,diskFilename,bytes);
    await event('immutable-certificate-selected',{label,...selected});
  }

  async function leaf(file:string,caFile:string,caKey:string,san:string,key=join(inputs,'server.key')){
    const csr=join(root,file+'.csr'),out=join(root,file+'.crt'),ext=join(root,file+'.ext');
    await command('/usr/bin/openssl',['req','-new','-key',key,'-out',csr,'-subj','/CN=Unlink disposable TLS lifecycle']);
    await writeFile(ext,`subjectAltName=${san}\nextendedKeyUsage=serverAuth\n`);
    await command('/usr/bin/openssl',['x509','-req','-in',csr,'-CA',caFile,'-CAkey',caKey,'-CAserial',join(root,'ca.srl'),'-CAcreateserial','-out',out,'-days','1','-extfile',ext]);
    return readFile(out);
  }
  async function logs(){const text=await ctx.readLogs();return text.split('\n').filter(line=>/SSL|TLS|SIGHUP|certificate|private key|configuration|ready to accept|starting PostgreSQL|shutdown/i.test(line));}
  // Docker sends PostgreSQL logs on stderr; the caller supplies the safe combined log reader below.
  async function logCheckpoint(label:string){await event('server-log-checkpoint',{label,lines:await logs()});}
  const valid=await leaf('valid-new',join(root,'ca.crt'),join(root,'ca.key'),'IP:127.0.0.1');
  const wrongHost={...trusted,ssl:{ca:originalCA,rejectUnauthorized:true,servername:'127.0.0.2'}};
  let currentIdentity=originalIdentity;
  try{
    await event('server-identity',{container:name,containerHostPid:inspected.State.Pid,postmasterPid:(await dock(['exec',name,'head','-n','1','/var/lib/postgresql/data/pgdata/postmaster.pid'])).trim(),postmasterStarted:(await admin.query('SELECT pg_postmaster_start_time()::text AS t')).rows[0].t});
    await files('startup');await active(originalIdentity,trusted,'startup');
    await check('A/E valid new leaf and matching key; fresh versus existing transport',async()=>{
      const oldStream=(admin as unknown as {connection:{stream:{getPeerCertificate:()=>{raw:Buffer}}}}).connection.stream;
      await immutableCertificate(valid,'valid-leaf');await files('valid-leaf');await reload('valid-leaf');
      await active(publicCertificate(valid),trusted,'valid-leaf');currentIdentity=publicCertificate(valid);
      assert.equal(publicCertificate(oldStream.getPeerCertificate().raw).fingerprint,originalIdentity.fingerprint);
      await event('existing-connection-retains-peer',{fingerprint:originalIdentity.fingerprint,proofOfNewActivation:false});
    });
    await check('B invalid key pair retains prior context and rejects the proposed identity',async()=>{
      await command('/usr/bin/openssl',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',join(root,'mismatched.key')]);
      const mismatched=await leaf('mismatched',join(root,'ca.crt'),join(root,'ca.key'),'IP:127.0.0.1',join(root,'mismatched.key'));
      await immutableCertificate(mismatched,'mismatched');assert.equal((await files('mismatched')).pairMatches,false);await reload('mismatched');
      const live=await active(currentIdentity,trusted,'mismatched-reload-old-context');assert.notEqual(live.fingerprint,publicCertificate(mismatched).fingerprint);
      assert.match((await logs()).join('\n'),/key values mismatch|check of private key failed/);
      await logCheckpoint('mismatched');await immutableCertificate(valid,'pair-repair');await reload('pair-repair');await active(currentIdentity,trusted,'pair-repair');
    });
    await check('C invalid key permissions reject reload without activating replacement',async()=>{
      await immutableCertificate(original,'permissions');await chmod(join(inputs,'server.key'),0o644);
      try{await files('invalid-key-mode');await reload('invalid-key-mode');await active(currentIdentity,trusted,'invalid-key-mode-retains-context');assert.match((await logs()).join('\n'),/private key file .* has group or world access/);await logCheckpoint('invalid-key-mode');}
      finally{await chmod(join(inputs,'server.key'),0o600);}
      await immutableCertificate(valid,'permission-repair');await reload('permission-repair');await active(currentIdentity,trusted,'permission-repair');
    });
    await check('D/F deterministic partial-write rejection, stale live context and immutable repair',async()=>{
      const wrong=await leaf('fault-wrong-host',join(root,'ca.crt'),join(root,'ca.key'),'IP:127.0.0.2'),wrongIdentity=publicCertificate(wrong);
      await immutableCertificate(wrong,'fault-baseline');await files('fault-baseline');await reload('fault-baseline');await active(wrongIdentity,wrongHost,'fault-baseline');
      // Deterministic writer barrier: reload while an in-place writer has not
      // completed the PEM ending. This is the error observed in c38419eb9ac2.
      const beforeLogs=(await logs()).length;
      await writeFile(join(inputs,diskFilename),valid.subarray(0,valid.length-20));
      await event('incomplete-active-certificate-written',{path:'/run/rehearsal/'+diskFilename,expectedFullFingerprint:currentIdentity.fingerprint});
      await reload('partial-write');
      await assert.rejects(fresh(trusted,'partial-write'),{code:'ERR_TLS_CERT_ALTNAME_INVALID'});
      await active(wrongIdentity,wrongHost,'partial-write-retained-peer');
      const rejectionLogs=(await logs()).slice(beforeLogs).join('\n');
      assert.match(rejectionLogs,/could not load server certificate file/);assert.match(rejectionLogs,/SSL configuration was not reloaded/);
      await event('invalid-reload-rejected',{lines:rejectionLogs.split('\n')});
      // Completing the file afterwards does not retroactively reload OpenSSL.
      await writeFile(join(inputs,diskFilename),valid);const completed=await files('complete-disk-stale-live');
      assert.equal(completed.pairMatches,true);requireCertificateFile(completed.hostSha256,completed.containerSha256);
      await assert.rejects(fresh(trusted,'completed-without-another-reload'),{code:'ERR_TLS_CERT_ALTNAME_INVALID'});
      await active(wrongIdentity,wrongHost,'completed-disk-still-old-peer');
      result.controlledLegacyFault={expectedReload:'REJECTED',legacyRotation:'FAIL',correctDiskFingerprint:currentIdentity.fingerprint,retainedLiveFingerprint:wrongIdentity.fingerprint};
      await immutableCertificate(valid,'immutable-repair');await files('immutable-repair');await reload('immutable-repair');await active(currentIdentity,trusted,'immutable-repair');
      result.rootCause='PROVEN for the instrumented reproduction: in-place active-file rewrite, invalid PEM read on reload, old context retained';
      result.historicalAttribution='Same legacy sequence and error signature reproduced; missing historical server logs cannot prove every older failure';
    });
    await check('G fresh hostname and CA; old CA and wrong hostname denied',async()=>{
      const caFile=join(root,'next-ca.crt'),caKey=join(root,'next-ca.key');
      await command('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',caKey,'-out',caFile,'-days','1','-subj','/CN=Unlink next isolated CA']);
      const hostname=`restore-${id}.rehearsal.invalid`,next=await leaf('next-hostname',caFile,caKey,'DNS:'+hostname),ca=await readFile(caFile,'utf8');
      const nextConfig={...trusted,ssl:{ca,rejectUnauthorized:true,servername:hostname}};
      await event('new-ca-identity',{ca:publicCertificate(ca),hostname});await immutableCertificate(next,'new-ca');await files('new-ca');await reload('new-ca');
      currentIdentity=publicCertificate(next);await active(currentIdentity,nextConfig,'new-ca');
      await assert.rejects(fresh({...nextConfig,ssl:{...nextConfig.ssl,ca:originalCA}},'old-ca'),e=>['UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(String((e as {code?:string}).code)));
      await assert.rejects(fresh({...nextConfig,ssl:{...nextConfig.ssl,servername:'wrong.invalid'}},'wrong-hostname'),{code:'ERR_TLS_CERT_ALTNAME_INVALID'});
      result.nextCA=publicCertificate(ca);result.nextIdentity=currentIdentity;
      await check('H shutdown, invalid startup, repair and new postmaster readiness',async()=>{
        const oldStart=(await admin.query('SELECT pg_postmaster_start_time()::text AS t')).rows[0].t;await admin.end();
        await event('shutdown-request');await dock(['stop','--time','5',name]);assert.equal(JSON.parse(await dock(['inspect',name]))[0].State.Running,false);await event('shutdown-observed');
        await chmod(join(inputs,'server.key'),0o644);await dock(['start',name]);
        for(let n=0;n<50;n++){if(!JSON.parse(await dock(['inspect',name]))[0].State.Running)break;await delay(100);}
        const stopped=JSON.parse(await dock(['inspect',name]))[0].State;assert.equal(stopped.Running,false);assert.notEqual(stopped.ExitCode,0);await event('invalid-startup-rejected',{exitCode:stopped.ExitCode});await logCheckpoint('invalid-startup');
        await chmod(join(inputs,'server.key'),0o600);await dock(['start',name]);
        const restarted=JSON.parse(await dock(['inspect',name]))[0],nextBinding=restarted.NetworkSettings.Ports['5432/tcp'];assert.equal(nextBinding.length,1);assert.equal(nextBinding[0].HostIp,'127.0.0.1');
        const restartConfig={...nextConfig,port:Number(nextBinding[0].HostPort)};await event('restart-binding',{previousPort:nextConfig.port,port:restartConfig.port,host:nextBinding[0].HostIp,containerHostPid:restarted.State.Pid});
        let live;for(let n=0;n<50;n++){try{live=await active(currentIdentity,restartConfig,'restart-readiness');break;}catch(error){if(!['ECONNREFUSED','ECONNRESET','57P03'].includes(String((error as {code?:string}).code)))throw error;await delay(100);}}
        assert.ok(live);assert.notEqual(live.postmasterStarted,oldStart);await event('restart-ready',{postmasterStarted:live.postmasterStarted,fingerprint:live.fingerprint});
      });
    });
    await logCheckpoint('final');result.correctedActivationGate='PASS';result.status='PASS';return result;
  }catch(error){result.status='FAIL';throw error;}finally{await writeFile(join(reportRoot,'certificate-results.json'),JSON.stringify(result,null,2),{mode:0o600});}
}
