import test from 'node:test';
import assert from 'node:assert/strict';
import {validateWorkerInput,type WorkerInput} from '../scripts/recovery-worker';
const run='012345abcdef';
const input:WorkerInput={mode:'LOCAL_DISPOSABLE_ONLY',run,action:'probe',database:{host:'unlink-source-'+run,database:'unlinked_rehearsal_'+run+'_test',user:'unlinked_rehearsal_'+run+'_test_owner',password:'a'.repeat(64),ca:'-----BEGIN CERTIFICATE-----\nsynthetic public certificate placeholder',fingerprint:'A'.repeat(64)}};
test('worker refuses cloud targets, configuration substitutions and privileged login names',()=>{
 assert.equal(validateWorkerInput(input),input);
 for(const database of [{...input.database,host:'source.railway.internal'},{...input.database,user:'postgres'},{...input.database,database:'unlinked_test'},{...input.database,fingerprint:'not-a-pin'},{...input.database,ssl:false}])assert.throws(()=>validateWorkerInput({...input,database}));
 for(const changed of [{mode:'CLOUD'},{action:'execute'},{run:'unknown'},{endpoint:'https://provider.invalid'}])assert.throws(()=>validateWorkerInput({...input,...changed}));
});
test('restore requires fresh target identity plus independent archive and ledger key references',()=>{
 assert.throws(()=>validateWorkerInput({...input,action:'restore',archiveKey:'a'.repeat(64)}));
 assert.throws(()=>validateWorkerInput({...input,action:'backup'}));
 assert.doesNotThrow(()=>validateWorkerInput({...input,action:'backup',archiveKey:'b'.repeat(64)}));
});

test('TLS peer pin never substitutes for the hostname check',async()=>{
 const {verifyWorkerPeer}=await import('../scripts/recovery-worker');
 const {createHash}=await import('node:crypto');
 const raw=Buffer.from('synthetic public certificate bytes'),host='unlink-source-'+run;
 const certificate={raw,subjectaltname:'DNS:'+host} as Parameters<typeof verifyWorkerPeer>[2];
 const fingerprint=createHash('sha256').update(raw).digest('hex').toUpperCase();
 assert.equal(verifyWorkerPeer(host,fingerprint,certificate),undefined);
 assert.ok(verifyWorkerPeer(host,'0'.repeat(64),certificate) instanceof Error);
 assert.ok(verifyWorkerPeer('wrong.invalid',fingerprint,certificate) instanceof Error);
});

test('refused PostgreSQL TLS negotiation forwards no buffered authentication bytes',async()=>{
 const {withPinnedUnix}=await import('../scripts/recovery-worker');const {createServer,createConnection}=await import('node:net');const {mkdtemp,rm}=await import('node:fs/promises');
 const root=await mkdtemp('/private/tmp/unlink-tls-test-'),received:Buffer[]=[];
 const server=createServer(socket=>{socket.once('data',b=>{received.push(b);socket.end('N');});});
 try{
  await new Promise<void>((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});const address=server.address();assert.ok(address&&typeof address!=='string');
  await withPinnedUnix(input.database,root,async directory=>{
   await new Promise<void>((ok,no)=>{const client=createConnection(directory+'/.s.PGSQL.5432');client.on('error',e=>{if((e as NodeJS.ErrnoException).code!=='ECONNRESET')no(e);});client.on('connect',()=>client.write('synthetic-authentication-must-not-reach-server'));client.on('close',()=>ok());});
  },1,{host:'127.0.0.1',port:address.port});
  assert.equal(Buffer.concat(received).toString('hex'),'0000000804d2162f');
 }finally{await new Promise<void>(ok=>server.close(()=>ok()));await rm(root,{recursive:true,force:true});}
});

test('native clients require direct verified TLS and channel binding, without inherited routing or password environment',async()=>{
 const {nativeConnectionEnvironment}=await import('../scripts/recovery-worker');
 const env=nativeConnectionEnvironment(input.database,'/work/recovery-fixture/native-ca.pem','/work/recovery-fixture/native-password.private','/work/recovery-fixture/native-peer.jsonl');
 assert.equal(env.PGHOST,input.database.host);assert.equal(env.PGPORT,'5432');assert.equal(env.PGSSLMODE,'verify-full');assert.equal(env.PGCHANNELBINDING,'require');assert.equal(env.PGREQUIREAUTH,'scram-sha-256');
 assert.equal(env.PGSSLMINPROTOCOLVERSION,'TLSv1.3');assert.equal(env.PGSSLMAXPROTOCOLVERSION,'TLSv1.3');assert.equal(env.PGSSLROOTCERT,'/work/recovery-fixture/native-ca.pem');
 assert.equal(env.UNLINK_NATIVE_PEER_SHA256,input.database.fingerprint);assert.equal(env.UNLINK_NATIVE_HOSTNAME,input.database.host);
 for(const forbidden of ['LD_PRELOAD','LD_AUDIT','OPENSSL_CONF','PGHOSTADDR','PGPASSWORD','PGSERVICE','PGOPTIONS','DATABASE_URL','TEST_MIGRATION_DATABASE_URL'])assert.equal(env[forbidden],undefined);
 assert.throws(()=>nativeConnectionEnvironment({...input.database,host:'127.0.0.1'},'/work/recovery-fixture/native-ca.pem','/work/recovery-fixture/native-password.private','/work/recovery-fixture/native-peer.jsonl'));
 assert.throws(()=>nativeConnectionEnvironment(input.database,'/tmp/ca.pem','/work/recovery-fixture/native-password.private','/work/recovery-fixture/native-peer.jsonl'));
 assert.throws(()=>validateWorkerInput({...input,channelBinding:'disable'}));assert.throws(()=>validateWorkerInput({...input,database:{...input.database,hostaddr:'127.0.0.1'}}));
});

test('local interruption controls only pause known restoration stages and cannot alter TLS or action',()=>{
 const restore={...input,action:'restore',database:{...input.database,host:'unlink-target-'+run,database:'unlinked_restore_drill_'+run,user:'unlinked_restore_drill_'+run+'_owner'},archiveKey:'b'.repeat(64),ledgerKey:'c'.repeat(64),checkpoint:{},witness:{},snapshotCompletedAtMs:1};
 for(const localPauseAt of ['artifact-authentication','pg-restore','final-validation'])assert.doesNotThrow(()=>validateWorkerInput({...restore,localPauseAt}));
 for(const localPauseAt of ['skip-tls','release','',null])assert.throws(()=>validateWorkerInput({...restore,localPauseAt}));
 assert.throws(()=>validateWorkerInput({...input,localPauseAt:'pg-restore'}));
 assert.throws(()=>validateWorkerInput({...restore,localPauseAt:'pg-restore',skipVerification:true}));
});

test('final qualification never reports PASS after interrupted cleanup or incomplete checks',async()=>{
 const {recoveryPackagingResult}=await import('../scripts/recovery-packaging-result');
 const complete=[{status:'PASS'}];
 assert.equal(recoveryPackagingResult(complete,'PASS',false),'PASS');
 assert.equal(recoveryPackagingResult(complete,'FAIL',false),'FAIL');
 assert.equal(recoveryPackagingResult(complete,'NOT TESTED',false),'FAIL');
 assert.equal(recoveryPackagingResult(complete,'PASS',true),'FAIL');
 assert.equal(recoveryPackagingResult([],'PASS',false),'FAIL');
 assert.equal(recoveryPackagingResult([{status:'FAIL'}],'PASS',false),'FAIL');
});
