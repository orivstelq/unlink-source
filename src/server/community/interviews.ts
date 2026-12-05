import "server-only";
import { authSettings } from "../../lib/auth-policy";
import { validateInterviewInput } from "../../lib/interview-policy";
import { validateRequestId } from "../../lib/post-policy";
import { currentIdentity } from "../auth/identity";
import { getWriterDatabase } from "../db/clients";
import { getPublicPost } from "../db/content";
import { CommunityError } from "./errors";
export async function publishInterview(headers: Headers, value: Record<string, unknown>) {
 const identity = await currentIdentity(headers);
 const input = validateInterviewInput(value), key = validateRequestId(headers.get("idempotency-key"));
 const target = authSettings(process.env).target;
 let result: {id:string;created:boolean} | undefined;
 try {
  const db = await getWriterDatabase(target);
  [result] = await db.$transaction(async tx => {
   await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;
   await tx.$executeRaw`SET LOCAL lock_timeout='2000ms'`;
   return tx.$queryRaw<{id:string;created:boolean}[]>`SELECT * FROM community.publish_interview(${identity.sessionId}::uuid,${JSON.stringify(input)}::jsonb,${key}::uuid)`;
  }, {maxWait:2000,timeout:6000});
 } catch (error) {
  const pg = error as {meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
  const code = pg.meta?.driverAdapterError?.cause?.originalCode ?? pg.meta?.code;
  const errors:Record<string,[number,string]> = {
   '28000':[401,'Sign in with a confirmed email to continue.'],UL428:[403,'Choose your public username at /onboarding before publishing.'],
   UL403:[403,'This Room or company is not open for new experiences.'],UL404:[404,'That Room or company is unavailable.'],
   UL409:[409,'This submission key was used for different content. Inspect your post before retrying.'],UL410:[410,'That experience is no longer available.'],
   UL429:[429,'You can publish five posts or experiences per minute. Wait before trying again.'],
   '22023':[400,'Check the interview fields, Room and company selection.'],'23514':[400,'Check the bounded interview fields.'],'22001':[400,'One of the interview fields is too long.'],
  };
  if (code && errors[code]) throw new CommunityError(...errors[code]);
  throw new CommunityError(503,'Your experience could not be confirmed. Retry the same submission safely.');
 }
 if (!result) throw new CommunityError(503,'Your experience could not be confirmed.');
 const post = await getPublicPost(result.id,target);
 if (!post?.interview) throw new CommunityError(410,'That experience is no longer available.');
 return {post,replayed:!result.created};
}
