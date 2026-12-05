import 'server-only';
import {Client} from 'pg';
import {createHash} from 'node:crypto';
import {databaseUrl} from '../../../scripts/database-env';
import {IMAGE_LIMITS,IMAGE_MIME} from '../../lib/media-policy';
import {processImage,ImageInputError} from '../../lib/image-processing';
import {validateRequestId,UUID_PATTERN} from '../../lib/post-policy';
import {authSettings} from '../../lib/auth-policy';
import {currentIdentity,currentPublicProfile} from '../auth/identity';
import {getWriterDatabase,getContentDatabase,getModerationDatabase,runtimeDatabaseTarget} from '../db/clients';
import {CommunityError} from '../community/errors';
import {localMediaSettings,localMediaStore} from './storage';
export function mediaAvailable(){try{localMediaSettings(runtimeDatabaseTarget());return true;}catch{return false;}}
export async function mediaIdentity(headers:Headers){
 const identity=await currentIdentity(headers),profile=await currentPublicProfile(headers);
 if(!profile)throw new CommunityError(403,'Choose your public username before uploading media.');
 const expected=headers.get('X-Unlinked-Profile');
 if(expected&&(!UUID_PATTERN.test(expected)||expected!==profile.id))throw new CommunityError(409,'Your sign-in changed. Reload before publishing or uploading.');
 return identity;
}
export function mediaFailure(error:unknown):never{
 if(error instanceof CommunityError||error instanceof Response)throw error;
 if(error instanceof ImageInputError)throw new CommunityError(400,error.message);
 const e=error as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
 const code=e.meta?.driverAdapterError?.cause?.originalCode??e.meta?.code??e.code;
 const errors:Record<string,[number,string]>={'28000':[401,'Sign in with a confirmed email to continue.'],UL428:[403,'Choose your public username first.'],UL403:[403,'That media item is unavailable to this account.'],UL404:[404,'That media item is unavailable.'],UL409:[409,'This upload retry changed. Use the original file or start again.'],UL410:[410,'This upload expired or was removed. Select it again.'],UL429:[429,'Media capacity or the twenty-per-hour upload limit was reached. Remove unused uploads or try later.'],'22023':[400,'Check the media request.']};
 if(code&&errors[code])throw new CommunityError(...errors[code],3600);
 throw new CommunityError(503,'The media operation could not be confirmed. Retry safely.');
}
export async function uploadImage(request:Request){
 const settings=authSettings(process.env);localMediaSettings(settings.target);
 if(request.headers.get('origin')!==settings.origin)throw new Response(null,{status:403});
 const identity=await mediaIdentity(request.headers),key=validateRequestId(request.headers.get('idempotency-key'));
 const mime=request.headers.get('content-type')??'';
 if(!(IMAGE_MIME as readonly string[]).includes(mime))throw new CommunityError(415,'Choose a JPEG, PNG or WebP image.');
 if(new URL(request.url).search)throw new Response(null,{status:400});
 const declaredLength=request.headers.get('content-length');
 if(!declaredLength||!/^\d{1,10}$/.test(declaredLength))throw new CommunityError(411,'Upload a file with a known size. Streaming uploads are not supported.');
 if(Number(declaredLength)>IMAGE_LIMITS.bytes)throw new CommunityError(413,'Each image must contain at most 5 MiB.');
 await getWriterDatabase(settings.target); // Validates the same restricted role used by the lease connection.
 const lease=new Client({connectionString:databaseUrl(settings.target,'writer'),connectionTimeoutMillis:5000,statement_timeout:5000,query_timeout:6000,options:'-c timezone=UTC -c lock_timeout=2000'});
 let leaseFailed=false;lease.on('error',()=>{leaseFailed=true;});lease.on('end',()=>{leaseFailed=true;});
 let upload:{id:string;key:string;created:boolean;width?:number;height?:number}|undefined;
 try{
  await lease.connect();
  if(!(await lease.query('SELECT pg_try_advisory_lock_shared(1936617316,1701737600) AS ok')).rows[0].ok)throw new CommunityError(503,'Image cleanup is running. Try again shortly.');
  let permitted=false;for(const slot of [1701737601,1701737602])if((await lease.query('SELECT pg_try_advisory_lock(1936617316,$1) AS ok',[slot])).rows[0].ok){permitted=true;break;}
  if(!permitted)throw new CommunityError(429,'Image processing is busy. Try again shortly.',10);
  const reader=request.body?.getReader();if(!reader)throw new Response(null,{status:400});
  const timeout=AbortSignal.timeout(10000),chunks:Uint8Array[]=[];let size=0;
  const cancel=()=>{void reader.cancel().catch(()=>undefined);};timeout.addEventListener('abort',cancel,{once:true});request.signal.addEventListener('abort',cancel,{once:true});
  try{while(true){const {done,value}=await reader.read();if(timeout.aborted||request.signal.aborted)throw new CommunityError(408,'The upload was interrupted. Select the image and retry.');if(done)break;size+=value.byteLength;if(size>IMAGE_LIMITS.bytes){throw new CommunityError(413,'Each image must contain at most 5 MiB.');}chunks.push(value);}}finally{timeout.removeEventListener('abort',cancel);request.signal.removeEventListener('abort',cancel);reader.releaseLock();}
  const input=Buffer.concat(chunks);const hash=createHash('sha256').update(mime).update(input).digest('hex');
  const reserved=await lease.query('SELECT community.begin_image($1,$2,$3) AS value',[identity.sessionId,key,hash]);upload=reserved.rows[0].value as NonNullable<typeof upload>;
  if(!upload.created)return {id:upload.id,width:upload.width!,height:upload.height!,replayed:true};
  const processed=await processImage(input,mime);
  if(request.signal.aborted||leaseFailed)throw new CommunityError(408,'The upload was interrupted. Retry with a new image selection.');
  const store=await localMediaStore(settings.target);await store.put(upload.key,processed.data);
  await lease.query('SELECT community.finish_image($1,$2,$3,$4,$5)',[identity.sessionId,upload.id,processed.width,processed.height,processed.data.length]);
  return {id:upload.id,width:processed.width,height:processed.height,replayed:false};
 }catch(error){if(upload?.created&&!leaseFailed)await lease.query('SELECT community.fail_image($1,$2)',[identity.sessionId,upload.id]).catch(()=>undefined);return mediaFailure(error);}
 finally{await lease.end();}
}
export async function discardImage(headers:Headers,id:string){
 if(!UUID_PATTERN.test(id))throw new Response(null,{status:404});const identity=await mediaIdentity(headers);
 try{const db=await getWriterDatabase(authSettings(process.env).target);await db.$executeRaw`SELECT community.discard_image(${identity.sessionId}::uuid,${id}::uuid)`;return {discarded:true};}catch(error){return mediaFailure(error);}
}
export async function readImage(id:string,headers?:Headers,preview=false){
 if(!UUID_PATTERN.test(id))throw new Response(null,{status:404});
 const target=runtimeDatabaseTarget();let value:{key:string;bytes:number}|null;
 if(headers){const identity=await currentIdentity(headers),db=await (preview?getWriterDatabase(target):getModerationDatabase(target));try{const [r]=preview?await db.$queryRaw<{value:typeof value}[]>`SELECT community.own_image(${identity.sessionId}::uuid,${id}::uuid) AS value`:await db.$queryRaw<{value:typeof value}[]>`SELECT community.review_image(${identity.sessionId}::uuid,${id}::uuid) AS value`;value=r.value;}catch(error){return mediaFailure(error);}}
 else{const db=await getContentDatabase(target);const [r]=await db.$queryRaw<{value:typeof value}[]>`SELECT community.public_image(${id}::uuid) AS value`;value=r.value;}
 if(!value)throw new Response(null,{status:404});
 const store=await localMediaStore(target),data=await store.get(value.key);
 if(data.length!==value.bytes)throw new Response(null,{status:404});
 return new Response(new Uint8Array(data),{headers:{'Content-Type':'image/webp','Content-Length':String(data.length),'Cache-Control':'private, no-store, max-age=0','Vary':'Cookie','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; sandbox",'Cross-Origin-Resource-Policy':'same-origin','X-Robots-Tag':'noindex, noarchive'}});
}
