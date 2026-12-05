// Isolated native-protocol regression. Never connects to an actual database.
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {TLSSocket,createSecureContext} from 'node:tls';
import {X509Certificate,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
const openssl=process.argv.length===2?'/opt/pg/bin/openssl':process.argv.length===3&&process.argv[2]==='--external-diagnostic-openssl'?'/diagnostic-openssl':null;assert.ok(openssl,'Only an explicit read-only diagnostic tool mount is supported');
const root=await mkdtemp('/work/recovery-native-'),host='unlink-source-012345abcdef',otherHost='unlink-target-012345abcdef';
async function command(binary,args,env){return new Promise((ok,no)=>{const c=spawn(binary,args,{env,stdio:['ignore','ignore','pipe'],timeout:10000});let error='';c.stderr.on('data',b=>{if(error.length<8192)error+=b;});c.once('error',no);c.once('close',code=>ok({code,error}));});}
const baseEnv={PATH:'/usr/bin:/bin',LD_LIBRARY_PATH:'/opt/pg/lib'};
const results=[];
try{
 process.umask(0o077);
 for(const name of ['ca','untrusted'])assert.equal((await command(openssl,['req','-config','/dev/null','-x509','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign','-newkey','rsa:2048','-nodes','-keyout',root+'/'+name+'.key','-out',root+'/'+name+'.crt','-days','1','-subj','/CN=synthetic-'+name],baseEnv)).code,0);
 assert.equal((await command(openssl,['req','-config','/dev/null','-new','-newkey','rsa:2048','-nodes','-keyout',root+'/server.key','-out',root+'/server.csr','-subj','/CN=synthetic-server'],baseEnv)).code,0);
 await writeFile(root+'/leaf.ext',`subjectAltName=DNS:${host}\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n`);
 assert.equal((await command(openssl,['x509','-req','-in',root+'/server.csr','-CA',root+'/ca.crt','-CAkey',root+'/ca.key','-CAserial',root+'/ca.srl','-CAcreateserial','-out',root+'/server.crt','-days','1','-extfile',root+'/leaf.ext'],baseEnv)).code,0);
 assert.equal((await command(openssl,['x509','-req','-in',root+'/server.csr','-CA',root+'/ca.crt','-CAkey',root+'/ca.key','-CAserial',root+'/ca.srl','-out',root+'/rotated.crt','-days','1','-extfile',root+'/leaf.ext'],baseEnv)).code,0);
 const rotated=await readFile(root+'/rotated.crt');
 const cert=await readFile(root+'/server.crt'),key=await readFile(root+'/server.key'),pin=createHash('sha256').update(new X509Certificate(cert).raw).digest('hex').toUpperCase();
 await writeFile(root+'/password.private',`${host}:5432:synthetic:synthetic:synthetic-not-a-secret\n${otherHost}:5432:synthetic:synthetic:synthetic-not-a-secret\n`,{mode:0o600});
 for(const name of ['selects-plus','selects-plus-dump','concurrent','rotated-leaf','preload-injection','no-plus','password-auth','no-auth','wrong-ca','wrong-host','wrong-pin','missing-binding','tls-downgrade','unexpected-route','missing-pin']){
  const streams=new Set();let startupPackets=0,authFrames=0,selectedMechanism=null,protocolError=false,connections=0;const mechanismsObserved=[];
  const context=createSecureContext({cert:name==='rotated-leaf'?rotated:cert,key,minVersion:name==='tls-downgrade'?'TLSv1.2':'TLSv1.3',maxVersion:name==='tls-downgrade'?'TLSv1.2':'TLSv1.3'});
  const server=createServer(raw=>{
   connections++;streams.add(raw);raw.on('error',()=>{});raw.setTimeout(5000,()=>raw.destroy());
   raw.once('data',request=>{
    if(request.toString('hex')!=='0000000804d2162f'){protocolError=true;raw.destroy();return;}
    raw.write('S');const secure=new TLSSocket(raw,{isServer:true,secureContext:context});streams.add(secure);secure.on('error',()=>{});let buffer=Buffer.alloc(0),state='startup';
    secure.on('data',b=>{
     buffer=Buffer.concat([buffer,b]);
     if(state==='startup'&&buffer.length>=4&&buffer.length>=buffer.readInt32BE(0)){
      buffer=buffer.subarray(buffer.readInt32BE(0));startupPackets++;state='sasl';
      const mechanisms=Buffer.from((name==='no-plus'?'':'SCRAM-SHA-256-PLUS\0')+'SCRAM-SHA-256\0\0'),response=Buffer.alloc(9);
      response[0]=82;response.writeInt32BE(name==='password-auth'||name==='no-auth'?8:8+mechanisms.length,1);response.writeInt32BE(name==='password-auth'?3:name==='no-auth'?0:10,5);
      secure.write(name==='password-auth'||name==='no-auth'?response:Buffer.concat([response,mechanisms]));
      if(name==='no-auth')secure.write(Buffer.from([90,0,0,0,5,73]));
     }
     if(state==='sasl'&&buffer.length>=5&&buffer.length>=1+buffer.readInt32BE(1)){
      authFrames++;if(buffer[0]!==112){protocolError=true;secure.destroy();return;}
      const stop=buffer.indexOf(0,5);selectedMechanism=stop<0?null:buffer.toString('ascii',5,stop);mechanismsObserved.push(selectedMechanism);secure.destroy();
     }
    });
   });
  });
  const receipt=root+'/'+name+'.jsonl';await writeFile(receipt,'',{mode:0o600});
  const env={...baseEnv,HOME:'/nonexistent',PGHOST:name==='wrong-host'?otherHost:host,PGPORT:'5432',PGUSER:'synthetic',PGDATABASE:'synthetic',PGPASSFILE:root+'/password.private',PGSSLMODE:'verify-full',PGSSLROOTCERT:root+(name==='wrong-ca'?'/untrusted.crt':'/ca.crt'),PGCHANNELBINDING:'require',PGREQUIREAUTH:'scram-sha-256',PGSSLMINPROTOCOLVERSION:'TLSv1.3',PGSSLMAXPROTOCOLVERSION:'TLSv1.3',PGGSSENCMODE:'disable',PGCONNECT_TIMEOUT:'3',UNLINK_NATIVE_PEER_SHA256:name==='wrong-pin'?'0'.repeat(64):pin,UNLINK_NATIVE_HOSTNAME:name==='wrong-host'?otherHost:host,UNLINK_NATIVE_TLS_RECEIPT:receipt};
  if(name==='preload-injection')env.LD_PRELOAD='/nonexistent/pin.so';
  if(name==='missing-binding')delete env.PGCHANNELBINDING;
  if(name==='missing-pin')delete env.UNLINK_NATIVE_PEER_SHA256;
  if(name==='unexpected-route')env.PGHOSTADDR='127.0.0.1';
  try{
   await new Promise((ok,no)=>{server.once('error',no);server.listen(5432,'127.0.0.1',ok);});
   const invoke=()=>command(name==='selects-plus-dump'?'/opt/pg/bin/pg_dump':'/opt/pg/bin/psql',name==='selects-plus-dump'?['--schema-only']:['--no-psqlrc','--command','SELECT 1'],env);
   const attempts=name==='concurrent'?await Promise.all([invoke(),invoke()]):[await invoke()];
   for(const result of attempts)assert.notEqual(result.code,0,'Fixture never completes real authentication');const result=attempts[0];assert.equal(protocolError,false);
   const early=['missing-binding','missing-pin','unexpected-route','preload-injection'].includes(name);assert.equal(connections,early?0:attempts.length,'Intended endpoint reached unless startup policy deliberately rejects before networking');
   if(['selects-plus','selects-plus-dump','concurrent'].includes(name)){assert.equal(startupPackets,attempts.length);assert.equal(authFrames,attempts.length);assert.deepEqual(mechanismsObserved,attempts.map(()=>'SCRAM-SHA-256-PLUS'));const peers=(await readFile(receipt,'utf8')).trim().split('\n').map(line=>JSON.parse(line));assert.equal(peers.length,attempts.length);assert.ok(peers.every(p=>p.fingerprint===pin&&p.resumed===false&&p.libpqVersion===180007));}
   else{assert.equal(authFrames,0,'No authentication response may be sent on a rejected path');if(['no-plus','password-auth','no-auth'].includes(name)){assert.equal(startupPackets,1);assert.match(result.error,/channel binding|authentication/i);}else assert.equal(startupPackets,0);}
   results.push({name,result:'PASS',startupPackets,authFrames,selectedMechanism});
  }finally{for(const s of streams)s.destroy();await new Promise(ok=>server.close(ok));}
 }
 console.log(JSON.stringify({status:'PASS',checks:results.length,results,scope:'Synthetic TLS/SASL fixture. Real completed authentication is verified separately against PostgreSQL.'}));
}finally{await rm(root,{recursive:true,force:true});}
