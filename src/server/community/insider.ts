import 'server-only';
import {authSettings} from '../../lib/auth-policy';
import {insiderId,insiderInput,insiderPage} from '../../lib/insider-policy';
import {validateRequestId} from '../../lib/post-policy';
import {moderationInput} from '../../lib/moderation-policy';
import {insiderIdentity} from './insider-http';
import {getInsiderDatabase,getModerationDatabase} from '../db/clients';
import {CommunityError} from './errors';
import type {InsiderPage,InsiderQueue,InsiderReview} from '../../types/insider';
function failure(error:unknown):never{
 const pg=error as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};const code=pg.meta?.driverAdapterError?.cause?.originalCode??pg.meta?.code??pg.code;
 const errors:Record<string,[number,string]>={'28000':[401,'Sign in with a confirmed email to continue.'],UL428:[403,'Complete onboarding before contributing.'],UL403:[403,'This action is not permitted.'],UL404:[404,'That Insider contribution is unavailable.'],UL409:[409,'The request or review changed. Refresh before trying again.'],UL410:[410,'This content or retry has expired.'],UL429:[429,'Please wait before contributing again.'],'22023':[400,'Check the fields or restart pagination.'],'22P02':[400,'Invalid content identifier.'],'23514':[400,'Check the bounded contribution fields.']};
 if(code&&errors[code])throw new CommunityError(...errors[code]);throw new CommunityError(503,'Insider services are temporarily unavailable. Retry the same submission safely.');
}
async function database(moderator=false){return (moderator?getModerationDatabase:getInsiderDatabase)(authSettings(process.env).target);}
export async function readInsider(headers:Headers,view:'feed'|'mine'|'thread',params:URLSearchParams,id?:string):Promise<{data:InsiderPage;context:string}>{
 const {sessionId,context}=await insiderIdentity(headers),query=new URLSearchParams(params),focus=query.get('context');
 if(query.getAll('context').length>1||query.has('context')&&(!focus||view!=='thread'||query.has('cursor')))throw new CommunityError(400,'Invalid reply context.');
 query.delete('context');if(focus)insiderId(focus);const {category,cursor,limit}=insiderPage(query);if(id)insiderId(id);
 try{const db=await database();const[row]=await db.$queryRaw<{value:InsiderPage}[]>`SELECT insider.read(${sessionId}::uuid,${focus?'context':view}::text,${id??null}::uuid,${category}::text,${focus??cursor}::uuid,${focus?1:limit}::integer) AS value`;return {data:row.value,context};}catch(error){return failure(error);}
}
export async function mutateInsider(headers:Headers,action:'create'|'reply'|'delete'|'report',value:Record<string,unknown>,id?:string){
 const {sessionId}=await insiderIdentity(headers),input=insiderInput(action,value);if(id)insiderId(id);const key=action==='create'||action==='reply'?validateRequestId(headers.get('idempotency-key')):null;
 try{const db=await database();const[row]=await db.$queryRaw<{value:{id?:string;conversationId?:string;replayed?:boolean;ok?:boolean}}[]>`SELECT insider.mutate(${sessionId}::uuid,${action}::text,${id??null}::uuid,${JSON.stringify(input)}::jsonb,${key}::uuid) AS value`;return row.value;}catch(error){return failure(error);}
}
export async function reviewInsider(headers:Headers,params:URLSearchParams,id?:string):Promise<{data:InsiderReview|InsiderQueue;context:string}>{
 const{sessionId,context}=await insiderIdentity(headers),{cursor,limit}=insiderPage(params);if(id)insiderId(id);
 try{const db=await database(true);const[row]=await db.$queryRaw<{value:InsiderReview|InsiderQueue}[]>`SELECT insider.review(${sessionId}::uuid,${id??null}::uuid,${cursor}::uuid,${limit}::integer) AS value`;return {data:row.value,context};}catch(error){return failure(error);}
}
export async function moderateInsider(headers:Headers,id:string,value:Record<string,unknown>){
 const{sessionId}=await insiderIdentity(headers);insiderId(id);const input=moderationInput(value);
 try{const db=await database(true);await db.$queryRaw`SELECT insider.moderate(${sessionId}::uuid,${id}::uuid,${input.action}::text,${input.version}::integer,${input.reportId??null}::uuid)::text`;return {ok:true};}catch(error){return failure(error);}
}
