import 'server-only';
import { authSettings } from '@/lib/auth-policy';
import { postIdentifier } from '@/lib/moderation-policy';
import {PostInputError} from '@/lib/post-policy';
import { validateRequestId } from '@/lib/post-policy';
import { validateStructuredInput,validateStructuredEdit,type StructuredEditContext } from '@/lib/structured-post-policy';
import { currentIdentity } from '../auth/identity';
import { getSafetyDatabase,getWriterDatabase } from '../db/clients';
import { getPublicPost } from '../db/content';
import { CommunityError } from './errors';
function failure(error:unknown):never{
 const pg=error as {meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
 const code=pg.meta?.driverAdapterError?.cause?.originalCode??pg.meta?.code;
 const errors:Record<string,[number,string]>={
  '28000':[401,'Sign in with a confirmed email to continue.'],UL428:[403,'Choose your public username before posting.'],
  UL404:[404,'That editable post is unavailable.'],UL403:[403,'This post, Room or public field tag is unavailable.'],UL410:[410,'That post is no longer available.'],
  UL409:[409,'This save conflicts with the latest content or submission key. Your form is retained; load the latest version before trying again.'],
  UL429:[429,'You can make five content changes per minute. Wait before trying again.'],
  '22023':[400,'Check the post fields and selected format.'],'23514':[400,'Check the bounded post fields.'],'22001':[400,'One of the post fields is too long.'],
 };
 if(code&&errors[code])throw new CommunityError(...errors[code]);
 throw new CommunityError(503,'The save could not be confirmed. Keep this form and retry the same submission safely.');
}
export async function publishStructured(headers:Headers,value:Record<string,unknown>){
 const actor=await currentIdentity(headers),input=validateStructuredInput(value),key=validateRequestId(headers.get('idempotency-key')),target=authSettings(process.env).target;
 if(input.kind==='crossroads'&&input.crossroads.followUp)throw new PostInputError('Publish the decision before adding a Follow-Up.');
 let result:{id:string;created:boolean}|undefined;
 try{const db=await getWriterDatabase(target);[result]=await db.$transaction(async tx=>{
  await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;await tx.$executeRaw`SET LOCAL lock_timeout='2000ms'`;
  return tx.$queryRaw<{id:string;created:boolean}[]>`SELECT * FROM community.publish_structured(${actor.sessionId}::uuid,${JSON.stringify(input)}::jsonb,${key}::uuid)`;
 },{maxWait:2000,timeout:6000});}catch(error){failure(error);}
 if(!result)throw new CommunityError(503,'The save could not be confirmed.');
 const post=await getPublicPost(result.id,target);if(!post?.structured)throw new CommunityError(410,'That post is no longer available.');
 return {post,replayed:!result.created};
}
export async function ownStructured(headers:Headers,id:string):Promise<StructuredEditContext>{
 postIdentifier(id);const actor=await currentIdentity(headers);
 try{const db=await getSafetyDatabase(authSettings(process.env).target);const [row]=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<{value:StructuredEditContext}[]>`SELECT community.own_structured(${actor.sessionId}::uuid,${id}::uuid) AS value`;},{maxWait:2000,timeout:3000});return row.value;}catch(error){return failure(error);}
}
export async function editStructured(headers:Headers,id:string,value:Record<string,unknown>){
 postIdentifier(id);const actor=await currentIdentity(headers),validated=validateStructuredEdit(value),key=validateRequestId(headers.get('idempotency-key')),target=authSettings(process.env).target;
 const {roomSlug,...input}=validated.input;void roomSlug;
 let result:{applied_revision:number;current_revision:number;changed:boolean;replayed:boolean}|undefined;
 try{const db=await getWriterDatabase(target);[result]=await db.$transaction(async tx=>{
  await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;await tx.$executeRaw`SET LOCAL lock_timeout='2000ms'`;
  return tx.$queryRaw<{applied_revision:number;current_revision:number;changed:boolean;replayed:boolean}[]>`SELECT * FROM community.edit_structured(${actor.sessionId}::uuid,${id}::uuid,${JSON.stringify(input)}::jsonb,${validated.expectedVersion}::integer,${key}::uuid)`;
 },{maxWait:2000,timeout:6000});}catch(error){failure(error);}
 if(!result)throw new CommunityError(503,'The save could not be confirmed.');
 const post=await getPublicPost(id,target);if(!post?.structured)throw new CommunityError(410,'That post is no longer available.');
 return {post,appliedVersion:result.applied_revision,currentVersion:result.current_revision,changed:result.changed,replayed:result.replayed};
}
