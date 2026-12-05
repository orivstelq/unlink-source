// Node-only implementation shared by server-only application code and offline cleanup.
import {constants} from 'node:fs';
import {mkdir,open,realpath,stat,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import type {DatabaseTarget} from './database-env';
import {IMAGE_LIMITS} from '../src/lib/media-policy';
export interface MediaStore {put(key:string,value:Buffer):Promise<void>;get(key:string):Promise<Buffer>;remove(key:string):Promise<void>}
export function localMediaSettings(target:DatabaseTarget,env:Readonly<Record<string,string|undefined>>=process.env){
 if(target==='managed'||!['development','test'].includes(env.NODE_ENV??'')||env.MEDIA_STORAGE_PROVIDER!=='local')throw new Error('Media storage is unavailable');
 const origin=new URL(env.AUTH_BASE_URL??'');
 if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname))throw new Error('Local media requires a loopback authentication origin');
 const directory=target==='development'?'.secrets/community-media-development':env.MEDIA_TEST_STORAGE_DIR;
 if(!directory||target==='test'&&!/^\.tmp\/media-test-[0-9a-f-]{36}$/.test(directory))throw new Error('Isolated test media directory required');
 return {root:resolve(directory),parent:resolve(target==='development'?'.secrets':'.tmp')};
}
export async function localMediaStore(target:DatabaseTarget,env:Readonly<Record<string,string|undefined>>=process.env):Promise<MediaStore>{
 const {root,parent}=localMediaSettings(target,env);
 await mkdir(parent,{recursive:true,mode:0o700});
 if(await realpath(parent)!==parent)throw new Error('Unsafe media parent');
 await mkdir(root,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
 if(await realpath(root)!==root||((await stat(root)).mode&0o077)!==0)throw new Error('Private nonsymlink media directory required');
 const path=(key:string)=>{if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key))throw new Error('Invalid object key');return resolve(root,`${key}.webp`);};
 return {
  async put(key,value){if(!value.length||value.length>IMAGE_LIMITS.bytes)throw new Error('Invalid output size');const file=await open(path(key),constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);try{await file.writeFile(value);await file.sync();}finally{await file.close();}},
  async get(key){const file=await open(path(key),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const info=await file.stat();if(!info.isFile()||info.size>IMAGE_LIMITS.bytes||info.mode&0o077)throw new Error('Invalid object');return await file.readFile();}finally{await file.close();}},
  async remove(key){try{await unlink(path(key));}catch(error){if(!(error instanceof Error&&'code'in error&&error.code==='ENOENT'))throw error;}},
 };
}
