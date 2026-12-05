import 'dotenv/config';
import {Client} from 'pg';
import {constants} from 'node:fs';
import {open,mkdir,readFile,writeFile,unlink,rename,readdir,realpath,rmdir,lstat} from 'node:fs/promises';
import {resolve,basename,dirname} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {databaseName,databaseUrl,type DatabaseTarget} from './database-env';
import {videoSettings,videoStore,type VideoVariant} from './video-store';
import {processImage} from '../src/lib/image-processing';
import {validatedVideoResult} from '../src/lib/video-policy';
import {UUID_PATTERN} from '../src/lib/post-policy';
const execute=promisify(execFile),guard=resolve('.tmp/video-processing.lock'),controller=resolve('scripts/verify-video-worker.py');
type Job={id:string;lease:string;source:string;inputBytes:number;inputHash:string;video:string;poster:string};
type Guard={pid:number;target:DatabaseTarget;root?:string;job?:Job};
const sha=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
async function python(args:string[]){await execute('/usr/bin/python3',['-B',controller,...args],{timeout:35000,maxBuffer:262144,killSignal:'SIGTERM'});}
async function recoverRoot(root:string){
 if(dirname(root)!==resolve('.tmp')||!basename(root).startsWith('video-worker-')||!UUID_PATTERN.test(basename(root).slice(13)))throw new Error('Invalid recovery root');
 const info=await lstat(root).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!info)return;
 if(!info.isDirectory()||info.uid!==process.getuid?.()||info.mode&0o077||await realpath(root)!==root)throw new Error('Unsafe recovery root');
 let valid=false;try{const manifest=JSON.parse(await readFile(`${root}/manifest.json`,'utf8'));valid=manifest.purpose==='local-video-processing'&&manifest.run===basename(root).slice(13);}catch{/* A killed initializer can leave only an empty input directory and partial metadata. */}
 if(valid){await python(['--recover',root]);return;}
 const entries=await readdir(root);if(entries.some(name=>!['input','manifest.json'].includes(name)))throw new Error('Unknown incomplete work; automatic removal refused');
 if(entries.includes('input')){const input=await lstat(`${root}/input`);if(!input.isDirectory()||input.isSymbolicLink()||(await readdir(`${root}/input`)).length)throw new Error('Incomplete work contains data; removal refused');await rmdir(`${root}/input`);}
 if(entries.includes('manifest.json')){const file=await lstat(`${root}/manifest.json`);if(!file.isFile()||file.isSymbolicLink()||file.size>256||file.mode&0o077)throw new Error('Unsafe incomplete metadata');await unlink(`${root}/manifest.json`);}
 await rmdir(root);
}
export async function cleanupVideos(db:Client,target:DatabaseTarget,limit:number,dryRun:boolean,worker=false){
 let release:(()=>Promise<void>)|undefined;
 if(!dryRun){
  if(!(await db.query('SELECT pg_try_advisory_lock(1936617316,1701737600) AS ok')).rows[0].ok)throw new Error('Media writes are active');
 }
 try{
 const query=worker?'SELECT community.video_garbage($1,NULL) AS v':'SELECT identity.video_cleanup($1,$2,NULL) AS v';
 const value=(await db.query(query,worker?[limit]:[limit,dryRun])).rows[0].v as {items:{key:string;variant:VideoVariant}[];expiredRecords?:number};
 const items=value.items,expiredVideoRecords=value.expiredRecords??0;
 if(dryRun||!items.length)return {eligibleVideoObjects:items.length,erasedVideoObjects:0,expiredVideoRecords};
 const store=await videoStore(target);release=await store.cleanupLease();
 for(const item of items){await store.remove(item.key,item.variant);await db.query(worker?'SELECT community.video_garbage($1,$2)':'SELECT identity.video_cleanup($1,false,$2)',[limit,item.key]);}
 return {eligibleVideoObjects:0,erasedVideoObjects:items.length,expiredVideoRecords};
 }finally{await release?.();if(!dryRun)await db.query('SELECT pg_advisory_unlock(1936617316,1701737600)');}
}
async function connection(target:DatabaseTarget){
 const db=new Client({connectionString:databaseUrl(target,'mediaworker'),connectionTimeoutMillis:5000,statement_timeout:5000,query_timeout:6000,options:'-c timezone=UTC -c lock_timeout=2000'});
 // A disconnected worker must fail through its next query, without logging connection details.
 db.on('error',()=>undefined);
 try{await db.connect();
 const role=(await db.query("SELECT current_database() AS database,current_user AS role,(rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls) AS elevated,EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS memberships,has_schema_privilege(current_user,'identity','USAGE') OR has_schema_privilege(current_user,'verification','USAGE') OR has_schema_privilege(current_user,'insider','USAGE') AS private FROM pg_roles r WHERE rolname=current_user")).rows[0];
 const name=databaseName(target);
 if(role.database!==name||role.role!==`${name}_mediaworker`||role.elevated||role.memberships||role.private)throw new Error('Unexpected worker privileges');
 return db;
 }catch(error){await db.end();throw error;}
}
export async function recoverVideoWorker(target:DatabaseTarget){
 const file=await open(guard,constants.O_RDONLY|constants.O_NOFOLLOW);let entry:Guard;
 try{const info=await file.stat();if(!info.isFile()||info.uid!==process.getuid?.()||info.mode&0o077||info.size>4096)throw new Error('Unsafe worker guard');entry=JSON.parse(await file.readFile('utf8'));}finally{await file.close();}
 if(entry.target!==target)throw new Error('Worker recovery database mismatch');
 if(!Number.isInteger(entry.pid)||entry.pid<1)throw new Error('Invalid worker process');
 try{process.kill(entry.pid,0);throw new Error('Worker is still running; recovery refused');}catch(error){if(!(error instanceof Error&&'code'in error&&error.code==='ESRCH'))throw error;}
 if(entry.root)await recoverRoot(entry.root);
 await (await videoStore(target)).recoverLeases();
 const db=await connection(target);try{if(entry.job)await db.query('SELECT community.fail_video($1,$2,false)',[entry.job.id,entry.job.lease]);await db.query('SELECT community.recover_videos(100)');await cleanupVideos(db,target,100,false,true);}finally{await db.end();}
 await unlink(guard);return {recovered:true};
}
export async function runVideoJobs(target:DatabaseTarget,limit=1){
 videoSettings(target);if(!Number.isInteger(limit)||limit<1||limit>5)throw new Error('One to five jobs required');
 await mkdir('.tmp',{recursive:true,mode:0o700});
 const lock=await open(guard,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
 const state:Guard={pid:process.pid,target};
 const save=async()=>{const temporary=`${guard}.${randomUUID()}.tmp`;const journal=await open(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);try{await journal.writeFile(JSON.stringify(state));await journal.sync();}finally{await journal.close();}await rename(temporary,guard);};
 await save();let db:Client|undefined;let root:string|undefined;let cleanupOkay=true;
 const result={status:'completed',processed:0,failed:0,recoveredLeases:0,metrics:[] as unknown[]};
 let releaseStorage:(()=>Promise<void>)|undefined;
 const started=Date.now();
 try{
  db=await connection(target);
  if(!(await db.query('SELECT pg_try_advisory_lock_shared(1936617316,1701737600) AS ok')).rows[0].ok)throw new Error('Media cleanup is active');
  result.recoveredLeases=(await db.query('SELECT community.recover_videos(100) AS n')).rows[0].n;
  for(let index=0;index<limit&&Date.now()-started<60000;index++){
   await cleanupVideos(db,target,100,false,true);
   const localStore=await videoStore(target),release=await localStore.lease();releaseStorage=release;
   let job:Job|null;
   try{job=(await db.query('SELECT community.claim_video() AS v')).rows[0].v as Job|null;}catch(error){await release();releaseStorage=undefined;throw error;}
   if(!job){await release();releaseStorage=undefined;break;}
   const run=randomUUID();root=resolve(`.tmp/video-worker-${run}`);state.root=root;state.job=job;await save();
   try{
    await mkdir(root,{mode:0o700});await mkdir(`${root}/input`,{mode:0o700});
    await writeFile(`${root}/manifest.json`,JSON.stringify({purpose:'local-video-processing',run}),{mode:0o600,flag:'wx'});
    const store=await videoStore(target),input=await store.get(job.source,'source');
    if(input.length!==job.inputBytes||sha(input)!==job.inputHash)throw new Error('Input integrity failed');
    await writeFile(`${root}/input/source.mp4`,input,{mode:0o400,flag:'wx'});
    await python(['--process-root',root]);
    const manifest=validatedVideoResult(JSON.parse(await readFile(`${root}/processed.json`,'utf8')));
    const video=await readFile(`${root}/outputs/transcode/video.mp4`),png=await readFile(`${root}/outputs/transcode/poster.png`);
    if(video.length!==manifest.bytes||sha(video)!==manifest.sha256||png.length!==manifest.posterBytes||sha(png)!==manifest.posterSha256)throw new Error('Output integrity failed');
    const poster=await processImage(png,'image/png');if(poster.width!==manifest.width||poster.height!==manifest.height)throw new Error('Poster dimensions changed');
    await store.put(job.video,'video',video);await store.put(job.poster,'poster',poster.data);
    const {metrics,controllerWallSeconds,...metadata}=manifest;
    void controllerWallSeconds;
    const committed=(await db.query('SELECT community.finish_video($1,$2,$3) AS ok',[job.id,job.lease,{...metadata,posterBytes:poster.data.length,posterSha256:sha(poster.data)}])).rows[0].ok;
    if(!committed)throw new Error('Lease or ownership changed');
    result.processed++;result.metrics.push(metrics);
   }catch{
    await db.query('SELECT community.fail_video($1,$2,false)',[job.id,job.lease]);result.failed++;
   }finally{
    try{await python(['--recover',root]);root=undefined;delete state.root;delete state.job;await save();}finally{await release();releaseStorage=undefined;}
   }
   await cleanupVideos(db,target,100,false,true);
  }
 }finally{
  if(root){try{await python(['--recover',root]);}catch{cleanupOkay=false;}}
  await releaseStorage?.();await db?.end();await lock.close();if(cleanupOkay)await unlink(guard);
 }
 return {...result,status:result.failed?'failed':result.status,durationMs:Date.now()-started};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const target=process.argv[2],option=process.argv[3];
 try{if(!['development','test'].includes(target)||process.argv.length>4||option&&!['--recover','--recover-storage-leases'].includes(option))throw new Error('Invalid video worker options');const result=option==='--recover-storage-leases'?{recoveredStorageLeases:await(await videoStore(target as DatabaseTarget)).recoverLeases()}:option?await recoverVideoWorker(target as DatabaseTarget):await runVideoJobs(target as DatabaseTarget);console.log(JSON.stringify(result));if('status'in result&&result.status!=='completed')process.exitCode=1;}catch{console.error(JSON.stringify({status:'failed',message:'Video worker stopped. Verify local configuration and isolation; use explicit scoped recovery after a confirmed interruption.'}));process.exitCode=1;}
}
