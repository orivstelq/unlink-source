import "server-only";
import {publishStructured} from "./structured-posts";
import {mediaIdentity,mediaAvailable} from "../media/uploads";
import {videosAvailable} from '../media/videos';
import { authSettings } from "../../lib/auth-policy";
import { validatePostInput, validateRequestId } from "../../lib/post-policy";
import { currentIdentity } from "../auth/identity";
import { getWriterDatabase } from "../db/clients";
import { getPublicPost } from "../db/content";
import { CommunityError } from "./errors";

// No author/account argument exists at either the HTTP or database boundary.
export async function publishPost(headers: Headers, input: Record<string, unknown>) {
  if (Object.hasOwn(input,"kind")) return publishStructured(headers,input);
  const identity = await currentIdentity(headers);
  const post = validatePostInput(input);
  const requestId = validateRequestId(headers.get("idempotency-key"));
  const target = authSettings(process.env).target;
  if(post.images){if(!mediaAvailable())throw new CommunityError(503,"Image publishing is unavailable in this environment.");await mediaIdentity(headers);}
  if(post.attachments){if(!videosAvailable())throw new CommunityError(503,'Mixed-media publishing is unavailable in this environment.');await mediaIdentity(headers);}
  let result: { id: string; created: boolean } | undefined;
  try {
    const db = await getWriterDatabase(target);
    if(post.attachments)[result]=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;await tx.$executeRaw`SET LOCAL lock_timeout='2000ms'`;return tx.$queryRaw<{id:string;created:boolean}[]>`SELECT * FROM community.publish_media_post(${identity.sessionId}::uuid,${post.roomSlug}::text,${post.title}::text,${post.body}::text,${requestId}::uuid,${post.companySlug??null}::text,${JSON.stringify(post.attachments)}::jsonb)`;},{maxWait:2000,timeout:6000});
    else if(post.images)[result]=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='5000ms'`;await tx.$executeRaw`SET LOCAL lock_timeout='2000ms'`;return tx.$queryRaw<{id:string;created:boolean}[]>`SELECT * FROM community.publish_image_post(${identity.sessionId}::uuid,${post.roomSlug}::text,${post.title}::text,${post.body}::text,${requestId}::uuid,${post.companySlug??null}::text,${JSON.stringify(post.images)}::jsonb)`;},{maxWait:2000,timeout:6000});
    else [result] = await db.$queryRaw<{ id: string; created: boolean }[]>`
      SELECT id, created FROM community.publish_post(${identity.sessionId}::uuid, ${post.roomSlug}::text, ${post.title}::text, ${post.body}::text, ${requestId}::uuid, ${post.companySlug??null}::text)
    `;
  } catch (error) {
    const databaseError = error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
    const code = databaseError.meta?.driverAdapterError?.cause?.originalCode ?? databaseError.meta?.code;
    const failures: Record<string, [number, string]> = {
      "28000": [401, "Sign in with a confirmed email to continue."],
      UL428: [403, "Complete your public username at /onboarding before posting."],
      UL403: [403, "This Room or company is not open for new posts."],
      UL404: [404, "That Room or company is unavailable."],
      UL409: [409, "This submission key was already used for different content."],
      UL410: [410, "That post is no longer available."],
      UL429: [429, "You can publish five posts per minute. Please wait before posting again."],
      "22023": [400, "Enter a valid Room, title, and post text."],
    };
    const failure = code ? failures[code] : undefined;
    if(code==="UL403"&&(post.images||post.attachments))throw new CommunityError(403,"This Room, company, or attachment is unavailable for publishing. Check the selection and replace expired uploads.");
    if (failure) throw new CommunityError(...failure);
    throw new CommunityError(503, "Your post could not be confirmed. Retry the same submission safely.");
  }
  if (!result) throw new CommunityError(503, "Your post could not be confirmed. Please retry.");
  const saved = await getPublicPost(result.id, target);
  if (!saved) throw new CommunityError(410, "That post is no longer available.");
  return { post: saved, replayed: !result.created };
}
