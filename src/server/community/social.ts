import "server-only";
import { authSettings } from "@/lib/auth-policy";
import { encodeFeedCursor, parseFeedQuery } from "@/lib/feed-policy";
import { postIdentifier } from "@/lib/moderation-policy";
import {UUID_PATTERN,PostInputError} from "@/lib/post-policy";
import { validateRequestId } from "@/lib/post-policy";
import { replyInput } from "@/lib/social-policy";
import type { InteractionState, Reply, SavedEntry } from "@/types/social";
import { currentIdentity } from "../auth/identity";
import { getContentDatabase, getSafetyDatabase, getWriterDatabase, runtimeDatabaseTarget } from "../db/clients";
import { addTotals,addImages } from "../db/content";
import { CommunityError } from "./errors";

export function socialFailure(error: unknown): never {
  if (error instanceof CommunityError) throw error;
  const pg = error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  const code = pg.meta?.driverAdapterError?.cause?.originalCode ?? pg.meta?.code;
  const errors: Record<string, [number, string]> = {
    "28000": [401, "Sign in with a confirmed email to continue."], UL428: [403, "Choose your public username before continuing."],
    UL404: [404, "That content or thread is unavailable."], UL409: [409, "That submission key has different content."],
    UL410: [410, "That reply is no longer available."], UL429: [429, "Too many interactions. Wait one minute and retry."],
    "22023": [400, "Check your reply text and parent."], "40P01": [409, "Another operation conflicted. Retry the same desired state or submission key."],
  };
  if (code && errors[code]) throw new CommunityError(...errors[code]);
  throw new CommunityError(503, "Community interactions are temporarily unavailable. Retry safely.");
}
export async function publishReply(headers: Headers, rootId: string, value: Record<string, unknown>) {
  postIdentifier(rootId); const input = replyInput(value); const key = validateRequestId(headers.get("idempotency-key"));
  const identity = await currentIdentity(headers);
  try {
    const db = await getWriterDatabase(authSettings(process.env).target);
    const [row] = await db.$queryRaw<{ id: string; created: boolean }[]>`SELECT * FROM community.publish_reply(${identity.sessionId}::uuid,${rootId}::uuid,${input.parentId}::uuid,${input.body}::text,${key}::uuid)`;
    return { reply: { id: row.id }, replayed: !row.created };
  } catch (error) { return socialFailure(error); }
}
export async function setInteraction(headers: Headers, id: string, kind: "like" | "saved", desired: boolean) {
  postIdentifier(id); const identity = await currentIdentity(headers);
  try {
    const db = await getWriterDatabase(authSettings(process.env).target);
    const [row] = kind === "like"
      ? await db.$queryRaw<{ result: { liked: boolean; likeCount: number } }[]>`SELECT community.set_like(${identity.sessionId}::uuid,${id}::uuid,${desired}::boolean) AS result`
      : await db.$queryRaw<{ result: { saved: boolean } }[]>`SELECT community.set_saved(${identity.sessionId}::uuid,${id}::uuid,${desired}::boolean) AS result`;
    return row.result;
  } catch (error) { return socialFailure(error); }
}
export async function withViewer<T extends { id: string }>(headers: Headers, items: T[]): Promise<(T & InteractionState)[]> {
  if (!items.length) return [];
  let rows: { id: string; liked: boolean; saved: boolean }[] = [];
  try {
    const identity = await currentIdentity(headers);
    const db = await getSafetyDatabase(authSettings(process.env).target);
    rows = await db.$queryRaw`SELECT * FROM community.viewer_interactions(${identity.sessionId}::uuid,${items.map((item) => item.id)}::uuid[])`;
  } catch { /* Unknown state stays null; public browsing remains available without account services. */ }
  const states = new Map(rows.map((row) => [row.id, { liked: row.liked, saved: row.saved }]));
  return items.map((item) => ({ ...item, liked: null, saved: null, ...states.get(item.id) }));
}
export async function replyPage(rootId: string, query: URLSearchParams, headers: Headers) {
  postIdentifier(rootId); const { limit, cursor } = parseFeedQuery(query, `replies:${rootId.toLowerCase()}`);
  const target = runtimeDatabaseTarget();
  try {
    const db = await getContentDatabase(target);
    const rows = await db.$queryRaw<{ id: string; body: string; created_at: Date; author_id: string | null; username: string | null; parent_id: string | null; depth: number; unavailable: boolean }[]>`
     SELECT * FROM community.reply_page(${rootId}::uuid,${cursor?.createdAt ?? null}::timestamptz,${cursor?.id ?? null}::uuid,${limit + 1}::integer)`;
    const more = rows.length > limit; if (more) rows.pop();
    const replies: Reply[] = rows.map((r) => ({ id: r.id, body: r.body, createdAt: r.created_at.toISOString(), author: r.author_id && r.username ? { id: r.author_id, username: r.username } : null, parentId: r.parent_id, depth: r.depth, unavailable: r.unavailable, likeCount: 0, replyCount: 0, liked: null, saved: null }));
    const result = await withViewer(headers, await addTotals(replies, target)); const last = replies.at(-1);
    return { replies: result, nextCursor: more && last ? encodeFeedCursor(last, `replies:${rootId.toLowerCase()}`) : null };
  } catch (error) { return socialFailure(error); }
}
export async function savedPage(headers: Headers, query: URLSearchParams) {
  const shelf=query.get('shelf');if(query.getAll('shelf').length>1||(shelf!==null&&!UUID_PATTERN.test(shelf)))throw new PostInputError('Choose an available shelf.');const pageQuery=new URLSearchParams(query);pageQuery.delete('shelf');const scope=shelf?`saved:${shelf}`:'saved';
  const { limit, cursor } = parseFeedQuery(pageQuery, scope); const identity = await currentIdentity(headers);
  const target = authSettings(process.env).target;
  try {
    const db = await getSafetyDatabase(target);
    const rows = await db.$queryRaw<{ id: string; created_at: Date; post: SavedEntry["post"];shelf_id:string|null;note:string;version:number;item_token:string }[]>`SELECT * FROM community.career_saved_page(${identity.sessionId}::uuid,${shelf}::uuid,${cursor?.createdAt ?? null}::timestamptz,${cursor?.id ?? null}::uuid,${limit + 1}::integer)`;
    const more = rows.length > limit; if (more) rows.pop();
    const publicItems = rows.flatMap((row) => row.post ? [{ ...row.post, createdAt: new Date(row.post.createdAt).toISOString(), updatedAt: new Date(row.post.updatedAt).toISOString(), likeCount: 0, replyCount: 0 }] : []);
    const enriched = new Map((await withViewer(headers, await addImages(await addTotals(publicItems, target),target))).map((post) => [post.id, post]));
    const entries: SavedEntry[] = rows.map((row) => ({ id: row.id, createdAt: row.created_at.toISOString(), post: enriched.get(row.id) ?? null,token:row.item_token,shelfId:row.shelf_id,note:row.note,version:row.version }));
    const last = entries.at(-1);
    return { entries, nextCursor: more && last ? encodeFeedCursor(last, scope) : null };
  } catch (error) { return socialFailure(error); }
}
