import assert from 'node:assert/strict';import test from 'node:test';import {mkdtemp,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {privateClient} from '../scripts/private-pg-bridge';
test('trusted SQL stdio bridge correlates responses and exposes only error codes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'unlink-bridge-'));
 try{const script=join(dir,'fake-docker');await writeFile(script,`#!${process.execPath}\nconst r=require('node:readline').createInterface({input:process.stdin});r.on('line',line=>{const m=JSON.parse(line);process.stdout.write(JSON.stringify(m.text==='denied'?{id:m.id,error:{code:'42501',message:'not forwarded'}}:{id:m.id,value:m.action==='query'?{rows:[{value:m.values[0]}],rowCount:1}:null})+'\\n')});`,{mode:0o700});
 const c=privateClient({docker:script,container:'synthetic-only',env:{PATH:process.env.PATH,NODE_ENV:'test'}},{password:'synthetic-never-log'});await c.connect();try{const rows=await Promise.all([1,2,3].map(n=>c.query('select',[n])));assert.deepEqual(rows.map(r=>r.rows[0].value),[1,2,3]);await assert.rejects(c.query('denied'),e=>e instanceof Error&&'code'in e&&e.code==='42501'&&!e.message.includes('not forwarded'));}finally{await c.end();}
 }finally{await rm(dir,{recursive:true});}
});
test('controller exit fails pending work without printing supplied credentials',async()=>{
 const c=privateClient({docker:process.execPath,container:'synthetic-only',env:{PATH:process.env.PATH,NODE_ENV:'test'}},{password:'synthetic-never-log'});await assert.rejects(c.connect(),e=>e instanceof Error&&!e.message.includes('synthetic-never-log'));await c.end();
});
