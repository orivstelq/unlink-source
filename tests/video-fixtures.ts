import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
export function syntheticVideos(briefOnly=false){
 const directory=resolve(`.tmp/video-fixtures-${randomUUID()}`);
 execFileSync('/usr/bin/python3',['-B','scripts/make-video-fixtures.py','--destination',directory,...(briefOnly?['--brief-only']:[])],{timeout:120000,maxBuffer:262144,stdio:['ignore','pipe','pipe']});
 return directory;
}
export function videoWorkerEnvironment(directory:string,origin='http://127.0.0.1:3000'):NodeJS.ProcessEnv{
 return {...process.env,NODE_ENV:'test',AUTH_BASE_URL:origin,MEDIA_STORAGE_PROVIDER:'local',MEDIA_TEST_STORAGE_DIR:directory,VIDEO_PROCESSING_ENABLED:'local'};
}
export function processSyntheticVideoJobs(directory:string,origin?:string){
 const result=execFileSync(process.execPath,['--import','tsx','scripts/process-videos.ts','test'],{env:videoWorkerEnvironment(directory,origin),timeout:45000,maxBuffer:262144,encoding:'utf8'});
 return JSON.parse(result) as {status:string;processed:number;failed:number;metrics:unknown[]};
}

// Keep HTTP clients responsive while the worker outlives their keep-alive sockets.
export async function processSyntheticVideoJobsAsync(directory:string,origin?:string){
 const {stdout}=await promisify(execFile)(process.execPath,['--import','tsx','scripts/process-videos.ts','test'],{env:videoWorkerEnvironment(directory,origin),timeout:45000,maxBuffer:262144,encoding:'utf8'});
 return JSON.parse(stdout) as {status:string;processed:number;failed:number;metrics:unknown[]};
}
