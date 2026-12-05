import "server-only";
import { authSettings } from "@/lib/auth-policy";
import { DISCUSSION_CONTEXT, discussionInput, type DiscoveryView, type DiscussionNotice, type LoopState, type OpenLoop } from "@/lib/discussion-policy";
import { issueFieldContext, validFieldContext } from "@/lib/field-context";
import { postIdentifier } from "@/lib/moderation-policy";
import { assertExpectedPublicProfile, currentIdentity } from "../auth/identity";
import { getContentDatabase, getModerationDatabase, getSafetyDatabase, getWriterDatabase, runtimeDatabaseTarget } from "../db/clients";
import { listPublicPosts } from "../db/content";
import { CommunityError } from "./errors";
import { socialFailure } from "./social";

type LoopRow = { state: LoopState; note: string | null; version: number; updated_at: Date };
function loopDto(row: LoopRow | undefined): OpenLoop | null {
  return row ? { state: row.state, note: row.note, version: row.version, updatedAt: row.updated_at.toISOString() } : null;
}

export async function readOpenLoop(id: string) {
  const db = await getContentDatabase(runtimeDatabaseTarget());
  const [row] = await db.$queryRaw<LoopRow[]>`SELECT * FROM community.read_loop(${id}::uuid)`;
  return loopDto(row);
}

export async function reviewOpenLoop(headers: Headers, id: string) {
  const { sessionId } = await currentIdentity(headers);
  const db = await getModerationDatabase(authSettings(process.env).target);
  const [row] = await db.$queryRaw<LoopRow[]>`SELECT * FROM community.review_loop(${sessionId}::uuid,${id}::uuid)`;
  return loopDto(row);
}

export async function discussionFollowing(headers: Headers, id: string) {
  const { sessionId } = await currentIdentity(headers);
  const db = await getSafetyDatabase(authSettings(process.env).target);
  const [row] = await db.$queryRaw<{ following: boolean }[]>`SELECT community.discussion_following(${sessionId}::uuid,${id}::uuid) AS following`;
  return row.following;
}

export class DiscussionContextError extends Error {}
const inboxPurpose = "unlinked-discussion-inbox-v1";

export async function discussionInbox(headers: Headers): Promise<{items: DiscussionNotice[]; context: string}> {
  const { sessionId } = await currentIdentity(headers);
  const settings = authSettings(process.env);
  const previous = headers.get(DISCUSSION_CONTEXT);
  if (previous !== null && !validFieldContext(previous, sessionId, settings.secret, inboxPurpose)) throw new DiscussionContextError();
  const db = await getSafetyDatabase(settings.target);
  try {
    const rows = await db.$queryRaw<{
      post_id: string; title: string; state: LoopState; version: number; updated_at: Date; unread: boolean;
    }[]>`SELECT * FROM community.discussion_inbox(${sessionId}::uuid)`;
    return {
      context: previous ?? issueFieldContext(sessionId, settings.secret, inboxPurpose),
      items: rows.map(row => ({ postId: row.post_id, title: row.title, state: row.state, version: row.version, updatedAt: row.updated_at.toISOString(), unread: row.unread })),
    };
  } catch (error) { return socialFailure(error); }
}

export async function discussionMutation(headers: Headers, id: string, body: Record<string, unknown>) {
  postIdentifier(id);
  const input = discussionInput(body);
  const { sessionId } = await currentIdentity(headers);
  await assertExpectedPublicProfile(headers);
  const db = await getWriterDatabase(authSettings(process.env).target);
  try {
    if (input.action === "follow") {
      const [row] = await db.$queryRaw<{ following: boolean }[]>`SELECT community.set_discussion_follow(${sessionId}::uuid,${id}::uuid,${input.following}::boolean) AS following`;
      return row;
    }
    if (input.action === "read") {
      await db.$executeRaw`SELECT community.read_discussion_notice(${sessionId}::uuid,${id}::uuid,${input.version}::integer)`;
      return { ok: true };
    }
    const [row] = await db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout='2s'`;
      return tx.$queryRaw<{ version: number }[]>`
        SELECT community.update_loop(${sessionId}::uuid,${id}::uuid,${input.state}::text,${input.note}::text,${input.version}::integer) AS version
      `;
    }, { maxWait: 2000, timeout: 6000 });
    return row;
  } catch (error) {
    const pg = error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
    const code = pg.meta?.driverAdapterError?.cause?.originalCode ?? pg.meta?.code;
    if (code === "22023") throw new CommunityError(400, "Check the discussion status and follow-up text.");
    if (code === "UL409") throw new CommunityError(409, input.action === "follow"
      ? "You can follow up to 200 discussions." : "The update changed or the discussion is under review. Reload before editing.");
    return socialFailure(error);
  }
}

export async function discoverDiscussions(view: DiscoveryView, memberHeaders?: Headers) {
  const target = runtimeDatabaseTarget();
  const viewer = view === "ranked" && memberHeaders ? await currentIdentity(memberHeaders) : null;
  const db = viewer ? await getSafetyDatabase(target) : await getContentDatabase(target);
  const rows = await db.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;
    type Row = { id: string; state: LoopState | null; updated_at: Date | null };
    return viewer
      ? tx.$queryRaw<Row[]>`SELECT * FROM community.member_discussion_discovery(${viewer.sessionId}::uuid)`
      : tx.$queryRaw<Row[]>`SELECT * FROM community.public_discussion_discovery(${view}::text)`;
  }, { maxWait: 2000, timeout: 3000 });
  if (!rows.length) return [];
  // Re-read canonical content and visibility, then preserve PostgreSQL's ordering.
  const posts = await listPublicPosts({ ids: rows.map(row => row.id), limit: rows.length }, target);
  const postsById = new Map(posts.map(post => [post.id, post]));
  return rows.flatMap(row => {
    const post = postsById.get(row.id);
    return post ? [{ ...post, loopState: row.state, loopUpdatedAt: row.updated_at?.toISOString() ?? null }] : [];
  });
}
