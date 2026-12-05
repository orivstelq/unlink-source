// Negative-only fixture: mount the known legacy verifier into the new runtime.
// All policy variables are valid; the exact OpenSSL ABI mismatch must stop
// before networking. No PostgreSQL server, password or trusted key is involved.
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
const root=await mkdtemp('/work/recovery-abi-');let connections=0;
const server=createServer(s=>{connections++;s.destroy();});
try{
 await new Promise((ok,no)=>{server.once('error',no);server.listen(5432,'127.0.0.1',ok);});
 const receipt=root+'/peer.jsonl';await writeFile(receipt,'',{mode:0o600});
 const env={PATH:'/usr/bin:/bin',LD_LIBRARY_PATH:'/opt/pg/lib',PGHOST:'unlink-source-012345abcdef',PGPORT:'5432',PGDATABASE:'synthetic',PGUSER:'synthetic',PGSSLMODE:'verify-full',PGCHANNELBINDING:'require',PGREQUIREAUTH:'scram-sha-256',PGSSLMINPROTOCOLVERSION:'TLSv1.3',PGSSLMAXPROTOCOLVERSION:'TLSv1.3',PGGSSENCMODE:'disable',UNLINK_NATIVE_HOSTNAME:'unlink-source-012345abcdef',UNLINK_NATIVE_PEER_SHA256:'A'.repeat(64),UNLINK_NATIVE_TLS_RECEIPT:receipt};
 for(const tool of ['psql','pg_dump','pg_restore']){
  const result=await new Promise((ok,no)=>{const c=spawn('/opt/pg/bin/'+tool,['--version'],{env,stdio:['ignore','ignore','pipe'],timeout:5000});let error='';c.stderr.on('data',b=>error+=b);c.once('error',no);c.once('close',code=>ok({code,error}));});
  assert.equal(result.code,78);assert.equal(result.error,'NATIVE_TLS_IDENTITY_REJECTED\n');assert.equal(connections,0);
 }
 console.log(JSON.stringify({status:'PASS',checks:3,connections,scope:'Legacy exact-ABI verifier rejects the new OpenSSL runtime before client main/networking'}));
}finally{await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
