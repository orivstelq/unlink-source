import {constants} from 'node:fs';
import {mkdir,open,realpath,stat,unlink,link,readdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {Readable} from 'node:stream';
import type {DatabaseTarget} from './database-env';
import {localMediaSettings} from './media-store';
import {VIDEO_LIMITS} from '../src/lib/video-policy';
export type VideoVariant='source'|'video'|'poster';
export class VideoStorageBusyError extends Error {}
export function videoSettings(target:DatabaseTarget,env:Readonly<Record<string,string|undefined>>=process.env){
 const base=localMediaSettings(target,env);
 if(env.VIDEO_PROCESSING_ENABLED!=='local')throw new Error('Local video processing is disabled');
 return base;
}
export async function videoStore(target:DatabaseTarget,env:Readonly<Record<string,string|undefined>>=process.env){
 const {root,parent}=localMediaSettings(target,env);await mkdir(parent,{recursive:true,mode:0o700});
 if(await realpath(parent)!==parent)throw new Error('Unsafe media parent');
 await mkdir(root,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
 if(await realpath(root)!==root||(await stat(root)).mode&0o077)throw new Error('Private media root required');
 const path=(key:string,variant:VideoVariant)=>{if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(key)||!['source','video','poster'].includes(variant))throw new Error('Invalid object');return resolve(root,`video-${key}.${variant==='source'?'quarantine':variant==='video'?'mp4':'poster.webp'}`);};
 const max=(variant:VideoVariant)=>variant==='source'?VIDEO_LIMITS.inputBytes:variant==='video'?VIDEO_LIMITS.outputBytes:VIDEO_LIMITS.posterBytes;
 const read=async(key:string,variant:VideoVariant)=>{const file=await open(path(key,variant),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const info=await file.stat();if(!info.isFile()||info.size<1||info.size>max(variant)||info.mode&0o077){await file.close();throw new Error('Invalid video object');}return {file,size:info.size};};
 const leases=resolve(root,'.video-leases');await mkdir(leases,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
 if(await realpath(leases)!==leases||(await stat(leases)).mode&0o077)throw new Error('Private lease directory required');
 const exists=async(name:string)=>stat(resolve(leases,name)).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
 const claim=async(name:string)=>{
  const pending=resolve(leases,`${process.pid}-${randomUUID()}.pending`),file=await open(pending,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  try{try{await file.writeFile(JSON.stringify({pid:process.pid}));await file.sync();}finally{await file.close();}await link(pending,resolve(leases,name));}finally{await unlink(pending);}
  let released:Promise<void>|undefined;
  return ()=>released??=unlink(resolve(leases,name));
 };
 return {
  async lease(){
   if(await exists('cleanup'))throw new VideoStorageBusyError('Media cleanup is active');
   for(const slot of ['writer-0','writer-1','writer-2']){
    let release:(()=>Promise<void>);try{release=await claim(slot);}catch(error){if(error instanceof Error&&'code'in error&&error.code==='EEXIST')continue;throw error;}
    if(await exists('cleanup')){await release();throw new VideoStorageBusyError('Media cleanup is active');}return release;
   }
   throw new VideoStorageBusyError('Video storage writers are active or need recovery');
  },
  async cleanupLease(){
   let release:(()=>Promise<void>);try{release=await claim('cleanup');}catch(error){if(error instanceof Error&&'code'in error&&error.code==='EEXIST')throw new VideoStorageBusyError('Media cleanup needs completion or recovery');throw error;}
   if((await readdir(leases)).some(name=>/^writer-[012]$/.test(name))){await release();throw new VideoStorageBusyError('A video writer is active or needs recovery');}return release;
  },
  async recoverLeases(){
   let removed=0;for(const name of (await readdir(leases)).slice(0,100)){
    if(!/^(writer-[012]|cleanup|\d+-[a-f0-9-]{36}\.pending)$/.test(name))throw new Error('Unknown lease file; automatic removal refused');
    const file=await open(resolve(leases,name),constants.O_RDONLY|constants.O_NOFOLLOW);let pid:number;
    try{const info=await file.stat();if(!info.isFile()||info.uid!==process.getuid?.()||info.mode&0o077||info.size>128)throw new Error('Unsafe lease');const body=await file.readFile('utf8');try{pid=JSON.parse(body).pid;}catch{if(!name.endsWith('.pending'))throw new Error('Corrupt active lease');pid=Number(name.split('-')[0]);}}finally{await file.close();}
    if(!Number.isInteger(pid)||pid<1)throw new Error('Invalid lease process');
    try{process.kill(pid,0);continue;}catch(error){if(!(error instanceof Error&&'code'in error&&error.code==='ESRCH'))throw error;}
    await unlink(resolve(leases,name));removed++;
   }return removed;
  },
  async put(key:string,variant:VideoVariant,bytes:Buffer){if(!bytes.length||bytes.length>max(variant))throw new Error('Invalid object size');const file=await open(path(key,variant),constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}},
  async get(key:string,variant:VideoVariant){const {file}=await read(key,variant);try{return await file.readFile();}finally{await file.close();}},
  async stream(key:string,variant:VideoVariant,start:number,end:number){const {file,size}=await read(key,variant);try{if(start<0||end<start||end>=size)throw new Error('Invalid range');return Readable.toWeb(file.createReadStream({start,end,autoClose:true,highWaterMark:65536})) as ReadableStream<Uint8Array>;}catch(error){await file.close();throw error;}},
  async size(key:string,variant:VideoVariant){const {file,size}=await read(key,variant);await file.close();return size;},
  async remove(key:string,variant:VideoVariant){try{await unlink(path(key,variant));}catch(e){if(!(e instanceof Error&&'code'in e&&e.code==='ENOENT'))throw e;}},
 };
}
