import "server-only";
import {authSettings} from "@/lib/auth-policy";
import {issueFieldContext,validFieldContext,followingCursor,followingQuery} from "@/lib/field-context";
import {fieldSelection} from "@/lib/private-fields-policy";
import {FIELD_CONTEXT_HEADER,type OwnFields,type FollowingRooms} from "@/types/private-fields";
import {currentIdentity} from "../auth/identity";
import {json} from "../auth/http";
import {getSafetyDatabase,getWriterDatabase} from "../db/clients";
import {CommunityError,communityFailure} from "./errors";
class FieldContextError extends Error {}
async function identity(headers:Headers,required=false){
 const user=await currentIdentity(headers),settings=authSettings(process.env),previous=headers.get(FIELD_CONTEXT_HEADER);
 if(required&&!previous||previous!==null&&!validFieldContext(previous,user.sessionId,settings.secret))throw new FieldContextError();
 return {...user,...settings,context:previous??issueFieldContext(user.sessionId,settings.secret)};
}
export function privateFieldsResponse(response:Response){response.headers.set("Cache-Control","private, no-store");response.headers.append("Vary","Cookie");response.headers.set("X-Robots-Tag","noindex, nofollow");return response;}
export function fieldsFailure(error:unknown){return privateFieldsResponse(error instanceof FieldContextError?json({message:"Your sign-in changed. Reload before changing interests.",contextChanged:true},409):communityFailure(error));}
function failure(error:unknown):never{
 const pg=error as {meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};const code=pg.meta?.driverAdapterError?.cause?.originalCode??pg.meta?.code;
 const errors:Record<string,[number,string]>={"28000":[401,"Sign in with a confirmed email to continue."],UL409:[409,"Your interests changed in another view. Reload saved interests before trying again."],UL429:[429,"Too many changes. Wait one minute and retry."],"22023":[400,"Choose existing active fields, at most 30. Remove unavailable selections before saving."],"40P01":[409,"Another change conflicted. Reload saved interests before trying again."]};
 if(code&&errors[code])throw new CommunityError(...errors[code]);throw new CommunityError(503,"Interests could not be confirmed. Retry the same choices safely.");
}
export async function ownFields(headers:Headers){const actor=await identity(headers);try{const db=await getSafetyDatabase(actor.target);const [row]=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<{value:OwnFields}[]>`SELECT community.own_fields(${actor.sessionId}::uuid) AS value`;},{maxWait:2000,timeout:3000});return {data:row.value,context:actor.context};}catch(error){return failure(error);}}
export async function setFields(headers:Headers,value:Record<string,unknown>){
 const actor=await identity(headers,true),input=fieldSelection(value);
 try{const db=await getWriterDatabase(actor.target);const[row]=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<{value:OwnFields}[]>`SELECT community.set_fields(${actor.sessionId}::uuid,${input.fieldIds}::uuid[],${input.version}::integer) AS value`;},{maxWait:2000,timeout:3000});return {data:row.value,context:actor.context};}catch(error){return failure(error);}
}
export async function followingRooms(headers:Headers,query:URLSearchParams){
 const actor=await identity(headers),options=followingQuery(query,actor.sessionId,actor.secret);
 try{const db=await getSafetyDatabase(actor.target);const[row]=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<{value:Omit<FollowingRooms,"nextCursor">}[]>`SELECT community.following_rooms(${actor.sessionId}::uuid,${options.tsquery}::text,${options.cursor?.key??null}::text,${options.cursor?.id??null}::uuid,${options.limit+1}::integer,${options.cursor?.version??null}::integer) AS value`;},{maxWait:2000,timeout:3000});const data=row.value,more=data.items.length>options.limit;if(more)data.items.pop();const last=data.items.at(-1);return {data:{...data,nextCursor:more&&last?followingCursor({version:data.version,key:last.slug,id:last.id},options.q,actor.sessionId,actor.secret):null},context:actor.context};}catch(error){return failure(error);}
}
export function fieldsResponse(value:{data:object;context:string}){return privateFieldsResponse(json(value.data,200,new Headers({[FIELD_CONTEXT_HEADER]:value.context})));}
