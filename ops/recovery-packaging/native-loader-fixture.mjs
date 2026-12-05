// Run only in a disposable worker with /opt/unlink hidden or its .so masked.
// Proves missing/corrupt mandatory dependencies stop before networking.
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
let connections=0;
const server=createServer(socket=>{connections++;socket.destroy();});
await new Promise((ok,no)=>{server.once('error',no);server.listen(5432,'127.0.0.1',ok);});
try{
 for(const tool of ['psql','pg_dump','pg_restore']){
  const result=await new Promise((ok,no)=>{const c=spawn('/opt/pg/bin/'+tool,['--version'],{env:{PATH:'/usr/bin:/bin',LD_LIBRARY_PATH:'/opt/pg/lib'},stdio:['ignore','ignore','pipe'],timeout:5000});let error='';c.stderr.on('data',b=>error+=b);c.once('error',no);c.once('close',code=>ok({code,error}));});
  assert.notEqual(result.code,0);assert.match(result.error,/libpq-peer-pin\.so/);assert.equal(connections,0);
 }
 console.log(JSON.stringify({status:'PASS',checks:3,connections,scope:'Required ELF dependency load failure stops all native clients before main/networking'}));
}finally{await new Promise(ok=>server.close(ok));}
