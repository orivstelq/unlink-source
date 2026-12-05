// Trusted disposable controller only; stdio is private RPC, Docker logging is disabled.
import readline from 'node:readline';
import {createRequire} from 'node:module';
const {Client}=createRequire('/run/local-runtime/package.json')('pg');
let client;
try{for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
 const message=JSON.parse(line);let value;
 try{
  if(message.action==='connect'){if(client)throw Error();client=new Client(message.config);await client.connect();value=null;}
  else if(message.action==='query'){if(!client)throw Error();const r=await client.query(message.text,message.values);value={rows:r.rows,rowCount:r.rowCount};}
  else if(message.action==='end'){await client?.end();client=undefined;value=null;}
  else throw Error();
  process.stdout.write(JSON.stringify({id:message.id,value})+'\n');
 }catch(error){process.stdout.write(JSON.stringify({id:message.id,error:{code:error.code??'BRIDGE_ERROR'}})+'\n');}
}}finally{await client?.end();}
