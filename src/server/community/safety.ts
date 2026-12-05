import "server-only";
import type { PrismaClient } from "../../generated/prisma/client";
import { authSettings } from "../../lib/auth-policy";
import { encodeFeedCursor, parseFeedQuery } from "../../lib/feed-policy";
import { moderationInput, moderationQuery, postIdentifier, reportInput } from "../../lib/moderation-policy";
import type { ModerationEntry, ModerationReview } from "../../types/moderation";
import { currentIdentity } from "../auth/identity";
import { getModerationDatabase, getSafetyDatabase } from "../db/clients";
import { CommunityError } from "./errors";

async function authorized<T>(headers: Headers, moderator: boolean, operation: (db: PrismaClient, sessionId: string) => Promise<T>): Promise<T> {
  const identity = await currentIdentity(headers);
  try {
    const target = authSettings(process.env).target;
    const db = await (moderator ? getModerationDatabase(target) : getSafetyDatabase(target));
    return await operation(db, identity.sessionId);
  } catch (error) {
    if (error instanceof CommunityError) throw error;
    const pg = error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
    const code = pg.meta?.driverAdapterError?.cause?.originalCode ?? pg.meta?.code;
    const errors: Record<string, [number, string]> = {
      "28000": [401, "Sign in with a confirmed email to continue."], UL428: [403, "Complete your public username before continuing."],
      UL403: [403, "Moderator access is required."], UL404: [404, "That post is unavailable."],
      UL409: [409, "This review changed. Refresh before deciding again."], UL410: [410, "The post text has been removed and cannot be restored."],
      UL429: [429, "You can submit ten new reports per hour. Please wait before reporting again."], "22023": [400, "Invalid moderation request."],
    };
    if (code && Object.hasOwn(errors, code)) throw new CommunityError(...errors[code], code === "UL429" ? 3600 : 60);
    throw new CommunityError(503, "Community safety services are temporarily unavailable. Please retry.");
  }
}
export async function submitReport(headers: Headers, postId: string, body: Record<string, unknown>) {
  postIdentifier(postId);
  const input = reportInput(body);
  return authorized(headers, false, async (db, sessionId) => {
    const [result] = await db.$queryRaw<{ created: boolean }[]>`SELECT community.report_post(${sessionId}::uuid,${postId}::uuid,${input.reason}::text,${input.explanation}::text) AS created`;
    return { received: true, duplicate: !result.created };
  });
}
export async function deleteOwnPost(headers: Headers, postId: string) {
  postIdentifier(postId);
  return authorized(headers, false, async (db, sessionId) => {
    await db.$executeRaw`SELECT community.delete_own_post(${sessionId}::uuid,${postId}::uuid)`;
    return { deleted: true };
  });
}
export async function requireModerator(headers: Headers) {
  await authorized(headers, true, async (db, sessionId) => {
    await db.$queryRaw`SELECT community.moderation_access(${sessionId}::uuid)`;
  });
}
export async function moderatePost(headers: Headers, postId: string, body: Record<string, unknown>) {
  postIdentifier(postId);
  const input = moderationInput(body);
  return authorized(headers, true, async (db, sessionId) => {
    await db.$executeRaw`SELECT community.moderate_post(${sessionId}::uuid,${postId}::uuid,${input.action}::text,${input.version}::integer,${input.reportId ?? null}::uuid)`;
    return { saved: true };
  });
}
export async function moderationPage(headers: Headers, query: URLSearchParams) {
  const { view, limit, cursor } = moderationQuery(query);
  return authorized(headers, true, async (db, sessionId) => {
    const rows = await db.$queryRaw<{
      id: string; created_at: Date; post_id: string | null; title: string; body: string; username: string; room_name: string;
      reason: ModerationEntry["reason"]; explanation: string | null; action: string | null; actor_username: string | null; version: number;
    }[]>`SELECT * FROM community.moderation_page(${sessionId}::uuid,${view}::text,${cursor?.createdAt ?? null}::timestamptz,${cursor?.id ?? null}::uuid,${limit + 1}::integer)`;
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const items: ModerationEntry[] = rows.map((r) => ({ id: r.id, createdAt: r.created_at.toISOString(), postId: r.post_id, title: r.title, body: r.body, username: r.username, roomName: r.room_name, reason: r.reason, explanation: r.explanation, action: r.action, actorUsername: r.actor_username, version: r.version }));
    const last = items.at(-1);
    return { items, nextCursor: hasMore && last ? encodeFeedCursor(last, `moderation:${view}`) : null };
  });
}
export async function moderationReview(headers: Headers, postId: string) {
  postIdentifier(postId);
  return authorized(headers, true, async (db, sessionId) => {
    const [result] = await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<{ value: ModerationReview }[]>`SELECT community.moderation_review(${sessionId}::uuid,${postId}::uuid) AS value`;},{maxWait:2000,timeout:3000});
    const [images]=await db.$queryRaw<{value:import("../../lib/video-policy").PublicAttachment[]}[]>`SELECT community.review_attachments(${sessionId}::uuid,${postId}::uuid) AS value`;
    return {...result.value,...(images.value.some(m=>m.kind==='video')?{attachments:images.value}:images.value.length?{images:images.value.map(({id,width,height,alt})=>({id,width,height,alt}))}:{})};
  });
}

export async function ownPosts(headers: Headers, query: URLSearchParams) {
  const { limit, cursor } = parseFeedQuery(query, "own-posts");
  return authorized(headers, false, async (db, sessionId) => {
    const rows = await db.$queryRaw<{ id: string; title: string; body: string; created_at: Date; room_name: string; hidden_at: Date | null; purged_at: Date | null; is_reply: boolean; root_post_id: string | null }[]>`
      SELECT * FROM community.own_posts(${sessionId}::uuid,${cursor?.createdAt ?? null}::timestamptz,${cursor?.id ?? null}::uuid,${limit + 1}::integer)
    `;
    const hasMore = rows.length > limit; if (hasMore) rows.pop();
    const posts = rows.map((r) => ({ isReply: r.is_reply, rootPostId: r.root_post_id, id: r.id, title: r.title, body: r.body, createdAt: r.created_at.toISOString(), roomName: r.room_name, hiddenAt: r.hidden_at?.toISOString() ?? null, purgedAt: r.purged_at?.toISOString() ?? null }));
    const last = posts.at(-1);
    return { posts, nextCursor: hasMore && last ? encodeFeedCursor(last, "own-posts") : null };
  });
}
