import "server-only";
import { authSettings } from "../../lib/auth-policy";
import { validateInterviewEditInput, type InterviewEditContext } from "../../lib/interview-policy";
import { postIdentifier } from "../../lib/moderation-policy";
import { validateRequestId } from "../../lib/post-policy";
import { currentIdentity } from "../auth/identity";
import { getSafetyDatabase,getWriterDatabase } from "../db/clients";
import { getPublicPost } from "../db/content";
import { CommunityError } from "./errors";
function failure(error:unknown):never {
 const pg=error as {meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
 const code=pg.meta?.driverAdapterError?.cause?.originalCode??pg.meta?.code;
 const errors:Record<string,[number,string]>={
  '28000':[401,'Sign in with a confirmed email to continue.'],UL428:[403,'Choose your public username before editing.'],
  UL404:[404,'That editable experience is unavailable.'],UL403:[403,'This experience, Room or company is not open for editing.'],UL410:[410,'This experience was removed and cannot be edited.'],
  UL409:[409,'This save conflicts with the latest content or submission key. Your form is retained; load the latest version before trying again.'],
  UL429:[429,'You can make five content changes per minute. Wait before trying again.'],
  '22023':[400,'Check the editable interview fields.'],'23514':[400,'Check the bounded interview fields.'],'22001':[400,'One of the interview fields is too long.'],
 };
 if(code&&errors[code])throw new CommunityError(...errors[code]);
 throw new CommunityError(503,'The save could not be confirmed. Keep this form and retry the same submission safely.');
}
export async function ownInterview(headers:Headers,id:string):Promise<InterviewEditContext> {
 postIdentifier(id);const identity=await currentIdentity(headers);
 try{const db=await getSafetyDatabase(authSettings(process.env).target);const [row]=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<{value:InterviewEditContext}[]>`SELECT community.own_interview(${identity.sessionId}::uuid,${id}::uuid) AS value`;},{maxWait:2000,timeout:3000});return row.value;}catch(error){return failure(error);}
}
export async function editInterview(headers:Headers,id:string,value:Record<string,unknown>){
 postIdentifier(id);const identity=await currentIdentity(headers),{input,expectedVersion}=validateInterviewEditInput(value),key=validateRequestId(headers.get('idempotency-key')),target=authSettings(process.env).target;
 let result:{applied_revision:number;current_revision:number;changed:boolean;replayed:boolean}|undefined;
 try{const db=await getWriterDatabase(target);[result]=await db.$transaction(async tx=>{
  await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;await tx.$executeRaw`SET LOCAL lock_timeout='2000ms'`;
  return tx.$queryRaw<{applied_revision:number;current_revision:number;changed:boolean;replayed:boolean}[]>`SELECT * FROM community.edit_interview(${identity.sessionId}::uuid,${id}::uuid,${JSON.stringify(input)}::jsonb,${expectedVersion}::integer,${key}::uuid)`;
 },{maxWait:2000,timeout:6000});}catch(error){return failure(error);}
 if(!result)throw new CommunityError(503,'The save could not be confirmed.');
 const post=await getPublicPost(id,target);if(!post?.interview)throw new CommunityError(410,'That experience is no longer publicly available.');
 return {post,appliedVersion:result.applied_revision,currentVersion:result.current_revision,changed:result.changed,replayed:result.replayed};
}
