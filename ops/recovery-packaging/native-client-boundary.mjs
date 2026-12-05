// Regression fixture only: an AF_UNIX SASL server, no DB, TLS bypass or real secret.
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
const root=await mkdtemp('/work/native-sasl-'),frames=[];
const server=createServer(socket=>{
 socket.on('error',()=>{});
 socket.once('data',startup=>{
  frames.push(startup);const mechanisms=Buffer.from('SCRAM-SHA-256-PLUS\0SCRAM-SHA-256\0\0'),response=Buffer.alloc(9);
  response[0]=82;response.writeInt32BE(8+mechanisms.length,1);response.writeInt32BE(10,5);socket.write(Buffer.concat([response,mechanisms]));
  socket.on('data',b=>frames.push(b));
 });
});
try{
 await new Promise((ok,no)=>{server.once('error',no);server.listen(root+'/.s.PGSQL.5432',ok);});
 let diagnostic='';const code=await new Promise((ok,no)=>{
  const c=spawn('/opt/pg/bin/pg_dump',['--schema-only'],{env:{PATH:'/usr/bin:/bin',LD_LIBRARY_PATH:'/opt/pg/lib',PGHOST:root,PGUSER:'synthetic',PGDATABASE:'synthetic',PGPASSWORD:'synthetic-not-a-secret',PGSSLMODE:'disable'},stdio:['ignore','ignore','pipe'],timeout:5000});c.stderr.on('data',b=>diagnostic+=b);c.once('error',no);c.once('close',ok);
 });
 assert.notEqual(code,0);assert.match(diagnostic,/server offered SCRAM-SHA-256-PLUS authentication over a non-SSL connection/);assert.equal(frames.length,1,'No authentication frame may follow startup');
 console.log(JSON.stringify({status:'EXPECTED_REJECTION',authenticationFrames:0,meaning:'obsolete AF_UNIX architecture rejected; this fixture proves the original failure, not a failure of the corrected native TCP path'}));
}finally{await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
