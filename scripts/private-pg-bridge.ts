/** Trusted controller transport; SQL is never published on the host or logged. */
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import type {Client,ClientConfig} from 'pg';
export function privateClient(options:{docker:string;container:string;env:NodeJS.ProcessEnv},config:ClientConfig):Client{
 const child=spawn(options.docker,['--context','desktop-linux','start','--attach','--interactive',options.container],{env:options.env,stdio:['pipe','pipe','pipe']});
 let next=0;const pending=new Map<number,{resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 const fail=(error:Error)=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();};
 child.stderr.resume();child.stdin.on('error',fail);child.on('error',fail);child.on('exit',()=>fail(new Error('Private SQL controller exited')));
 createInterface({input:child.stdout}).on('line',line=>{try{const reply=JSON.parse(line),p=pending.get(reply.id);if(!p)return;pending.delete(reply.id);clearTimeout(p.timer);if(reply.error)p.reject(Object.assign(new Error('Private SQL command rejected'),{code:reply.error.code}));else p.resolve(reply.value);}catch{fail(new Error('Invalid private controller response'));child.kill('SIGKILL');}});
 function call(action:string,payload:object={}){const id=next++;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Private SQL deadline'));child.kill('SIGKILL');},30000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,action,...payload})+'\n');});}
 // This adapter is test-only: the controller uses only these three pg operations.
 return {connect:()=>call('connect',{config}),query:(text:string,values?:unknown[])=>call('query',{text,values}),end:async()=>{try{if(child.exitCode===null)await call('end');}finally{child.stdin.end();}}} as unknown as Client;
}
