import 'server-only';
import {Client} from 'pg';
import {createHash} from 'node:crypto';
import {databaseUrl} from '../../../scripts/database-env';
import {videoSettings,videoStore,type VideoVariant} from '../../../scripts/video-store';
import {VIDEO_LIMITS,mp4Signature,videoRange,transcriptVtt} from '../../lib/video-policy';
import {validateRequestId,UUID_PATTERN} from '../../lib/post-policy';
import {authSettings} from '../../lib/auth-policy';
import {getWriterDatabase,getContentDatabase,getModerationDatabase,runtimeDatabaseTarget} from '../db/clients';
import {mediaIdentity,mediaFailure} from './uploads';
import {CommunityError} from '../community/errors';
import {currentIdentity} from '../auth/identity';
export function videosAvailable(){try{videoSettings(runtimeDatabaseTarget());return true;}catch{return false;}}
export async function uploadVideo(request:Request){
 const {target,origin}=authSettings(process.env);videoSettings(target);
 if(request.headers.get('origin')!==origin)throw new Response(null,{status:403});
 const identity=await mediaIdentity(request.headers),requestId=validateRequestId(request.headers.get('idempotency-key'));
 if(new URL(request.url).search)throw new Response(null,{status:400});
 if(request.headers.get('content-type')!=='video/mp4')throw new CommunityError(415,'Choose an MP4 video with H.264 and optional AAC audio.');
 const length=request.headers.get('content-length');if(!length||!/^\d{1,10}$/.test(length))throw new CommunityError(411,'Upload a video with a known size.');
 if(Number(length)<1||Number(length)>VIDEO_LIMITS.inputBytes)throw new CommunityError(413,'Videos must contain at most 8 MiB.');
 await getWriterDatabase(target);
 const db=new Client({connectionString:databaseUrl(target,'writer'),connectionTimeoutMillis:5000,statement_timeout:5000,query_timeout:6000});
 let leaseFailed=false;db.on('error',()=>{leaseFailed=true;});
 try{
  await db.connect();
  if(!(await db.query('SELECT pg_try_advisory_lock_shared(1936617316,1701737600) AS ok')).rows[0].ok)throw new CommunityError(503,'Media cleanup is running. Try again shortly.');
  let slot=false;for(const key of [1701737702,1701737703])if((await db.query('SELECT pg_try_advisory_lock(1936617316,$1) AS ok',[key])).rows[0].ok){slot=true;break;}
  if(!slot)throw new CommunityError(429,'Video uploads are busy. Try shortly.',10);
  const reader=request.body?.getReader();if(!reader)throw new Response(null,{status:400});
  const timeout=AbortSignal.timeout(10000),chunks:Uint8Array[]=[];let bytes=0;
  const cancel=()=>{void reader.cancel().catch(()=>undefined);};timeout.addEventListener('abort',cancel,{once:true});request.signal.addEventListener('abort',cancel,{once:true});
  try{while(true){const item=await reader.read();if(timeout.aborted||request.signal.aborted)throw new CommunityError(408,'Upload interrupted. Retry the same file.');if(item.done)break;bytes+=item.value.length;if(bytes>VIDEO_LIMITS.inputBytes){cancel();throw new CommunityError(413,'Videos must contain at most 8 MiB.');}chunks.push(item.value);}}finally{timeout.removeEventListener('abort',cancel);request.signal.removeEventListener('abort',cancel);reader.releaseLock();}
  const input=Buffer.concat(chunks);if(bytes!==Number(length)||!mp4Signature(input))throw new CommunityError(400,'This file is not a supported MP4 video.');
  if(leaseFailed||request.signal.aborted)throw new CommunityError(408,'Upload interrupted. Retry safely.');
  const hash=createHash('sha256').update(input).digest('hex');
  const store=await videoStore(target),release=await store.lease();
  try{
  const item=(await db.query("SELECT community.begin_video($1,$2,$3,$4,$5,'') AS v",[identity.sessionId,requestId,hash,bytes,hash])).rows[0].v as {id:string;key:string;created:boolean;state:string};
  if(item.state==='uploaded'){
   try{await store.put(item.key,'source',input);}catch(error){if(!(error instanceof Error&&'code'in error&&error.code==='EEXIST'))throw error;const prior=await store.get(item.key,'source');if(createHash('sha256').update(prior).digest('hex')!==hash)throw new CommunityError(409,'This upload is in progress or was interrupted. Retry the same file shortly, or remove this selection and start again.');}
   await db.query('SELECT community.queue_video($1,$2)',[identity.sessionId,item.id]);
  }
  return {id:item.id,state:item.state==='uploaded'?'queued':item.state,replayed:!item.created};
  }finally{await release();}
 }catch(error){return mediaFailure(error);}finally{await db.end();}
}
export async function videoStatus(headers:Headers,id:string){
 videoSettings(runtimeDatabaseTarget());if(!UUID_PATTERN.test(id))throw new Response(null,{status:404});
 const identity=await mediaIdentity(headers),db=await getWriterDatabase(runtimeDatabaseTarget());
 try{const [row]=await db.$queryRaw<{value:unknown}[]>`SELECT community.video_status(${identity.sessionId}::uuid,${id}::uuid) AS value`;if(!row.value)throw new Response(null,{status:404});return row.value;}catch(error){return mediaFailure(error);}
}
export async function readVideo(request:Request,id:string,requestedVariant:Exclude<VideoVariant,'source'>|'captions'='video',access:'public'|'owner'|'moderation'='public'){
 videoSettings(runtimeDatabaseTarget());if(!UUID_PATTERN.test(id)||new URL(request.url).search)throw new Response(null,{status:404});
 const variant=requestedVariant==='captions'?'video':requestedVariant;
 const target=runtimeDatabaseTarget();let value:{key:string;bytes:number;sha256:string;transcript:string;durationMs:number}|null;
 if(access==='public'){const db=await getContentDatabase(target);const [row]=await db.$queryRaw<{v:typeof value}[]>`SELECT community.public_video(${id}::uuid,${variant}::text) AS v`;value=row.v;}
 else{const identity=access==='owner'?await mediaIdentity(request.headers):await currentIdentity(request.headers);const db=await(access==='owner'?getWriterDatabase(target):getModerationDatabase(target));try{const [row]=access==='owner'?await db.$queryRaw<{v:typeof value}[]>`SELECT community.own_video(${identity.sessionId}::uuid,${id}::uuid,${variant}::text) AS v`:await db.$queryRaw<{v:typeof value}[]>`SELECT community.review_video(${identity.sessionId}::uuid,${id}::uuid,${variant}::text) AS v`;value=row.v;}catch(error){return mediaFailure(error);}}
 if(!value)throw new Response(null,{status:404});
 if(requestedVariant==='captions'){
  if(!value.transcript)throw new Response(null,{status:404});
  const body=transcriptVtt(value.transcript,value.durationMs);
  return new Response(request.method==='HEAD'?null:body,{headers:{'Content-Type':'text/vtt; charset=utf-8','Content-Length':String(Buffer.byteLength(body)),'Cache-Control':'private, no-store, max-age=0, no-transform','Vary':'Cookie','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'}});
 }
 const store=await videoStore(target);if(await store.size(value.key,variant)!==value.bytes)throw new Response(null,{status:404});
 const headers:Record<string,string>={'Content-Type':variant==='video'?'video/mp4':'image/webp','Cache-Control':'private, no-store, max-age=0, no-transform','Vary':'Cookie','Accept-Ranges':'bytes','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin','X-Robots-Tag':'noindex, noarchive','Content-Security-Policy':"default-src 'none'; sandbox"};
 // This provider emits no validators; an If-Range condition cannot be established.
 let range;try{range=videoRange(request.method==='HEAD'||request.headers.has('if-range')?null:request.headers.get('range'),value.bytes);}catch(error){if(!(error instanceof RangeError))throw error;return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${value.bytes}`,'Content-Length':'0'}});}
 headers['Content-Length']=String(range.end-range.start+1);if(range.partial)headers['Content-Range']=`bytes ${range.start}-${range.end}/${value.bytes}`;
 const data=request.method==='HEAD'?null:await store.stream(value.key,variant,range.start,range.end);
 return new Response(data,{status:range.partial?206:200,headers});
}
