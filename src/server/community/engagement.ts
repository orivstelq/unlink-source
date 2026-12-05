import "server-only";
import { authSettings } from "@/lib/auth-policy";
import { pulseAdminInput, pulseVoteInput, storyCategory, storyInput, type PulsePoll, type PulseSchedule, type StoryCategory } from "@/lib/engagement-policy";
import { encodeFeedCursor, parseFeedQuery } from "@/lib/feed-policy";
import { PostInputError, validateRequestId } from "@/lib/post-policy";
import { assertExpectedPublicProfile, currentIdentity } from "../auth/identity";
import { getContentDatabase, getModerationDatabase, getSafetyDatabase, getWriterDatabase, runtimeDatabaseTarget } from "../db/clients";
import { listPublicPosts } from "../db/content";
import { CommunityError } from "./errors";

function engagementFailure(error: unknown): never {
  const pg = error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  const code = pg.meta?.driverAdapterError?.cause?.originalCode ?? pg.meta?.code;
  const failures: Record<string, [number, string]> = {
    "28000": [401, "Sign in with a confirmed email to continue."],
    UL428: [403, "Choose a public username to continue."],
    UL403: [403, "This action is unavailable."],
    UL404: [404, "This poll or Room is unavailable."],
    UL409: [409, "The poll, vote or submission has changed. Reload and try again."],
    UL410: [410, "This story is no longer available."],
    UL429: [429, "You can publish five posts per minute. Try again shortly."],
    "22023": [400, "Check the fields and the available dates or choices."],
  };
  const failure = code ? failures[code] : undefined;
  throw failure ? new CommunityError(...failure) : new CommunityError(503, "This action could not be confirmed. Try again.");
}

export async function pulsePolls(headers: Headers, todayOnly: boolean, before: string | null) {
  const { sessionId } = await currentIdentity(headers);
  const target = authSettings(process.env).target;
  try {
    const db = await getSafetyDatabase(target);
    const rows = await db.$queryRaw<PulsePoll[]>`
      SELECT id,day::text,question,options,active,voted,results FROM community.pulse_read(${sessionId}::uuid,${before}::date,${todayOnly}::boolean)
    `;
    const polls = rows.slice(0, 14);
    return { polls, next: rows.length > 14 ? polls.at(-1)?.day : undefined };
  } catch (error) { return engagementFailure(error); }
}

export async function voteInPulse(headers: Headers, body: Record<string, unknown>) {
  const { pollId, choice } = pulseVoteInput(body);
  const { sessionId } = await currentIdentity(headers);
  await assertExpectedPublicProfile(headers);
  const db = await getWriterDatabase(authSettings(process.env).target);
  try {
    await db.$executeRaw`SELECT community.pulse_vote(${sessionId}::uuid,${pollId}::uuid,${choice}::integer)`;
  } catch (error) { engagementFailure(error); }
}

export async function pulseSchedule(headers: Headers, before: string | null) {
  const { sessionId } = await currentIdentity(headers);
  const db = await getModerationDatabase(authSettings(process.env).target);
  try {
    const rows = await db.$queryRaw<PulseSchedule[]>`
      SELECT day::text,question,options,version,withdrawn,editable FROM community.pulse_admin_list(${sessionId}::uuid,${before}::date)
    `;
    const polls = rows.slice(0, 14);
    return { polls, next: rows.length > 14 ? polls.at(-1)?.day : undefined };
  } catch (error) { return engagementFailure(error); }
}

export async function managePulse(headers: Headers, body: Record<string, unknown>) {
  const { day, version, question, options } = pulseAdminInput(body);
  const { sessionId } = await currentIdentity(headers);
  await assertExpectedPublicProfile(headers);
  const db = await getModerationDatabase(authSettings(process.env).target);
  try {
    await db.$executeRaw`SELECT community.pulse_manage(${sessionId}::uuid,${day}::date,${version}::integer,${question}::text,${options}::text[])`;
  } catch (error) { engagementFailure(error); }
}

export async function publishStory(headers: Headers, body: Record<string, unknown>) {
  const { roomSlug, title, body: story, category } = storyInput(body);
  const requestId = validateRequestId(headers.get("idempotency-key"));
  const { sessionId } = await currentIdentity(headers);
  await assertExpectedPublicProfile(headers);
  const db = await getWriterDatabase(authSettings(process.env).target);
  try {
    const [result] = await db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL statement_timeout='5s';`;
      await tx.$executeRaw`SET LOCAL lock_timeout='2s';`;
      return tx.$queryRaw<{ id: string; created: boolean }[]>`
        SELECT * FROM community.publish_story(${sessionId}::uuid,${roomSlug}::text,${title}::text,${story}::text,${category}::text,${requestId}::uuid)
      `;
    }, {maxWait: 2000, timeout: 6000});
    return { id: result.id, replayed: !result.created };
  } catch (error) { return engagementFailure(error); }
}

export async function storyPage(search: Record<string, string | string[] | undefined>) {
  if (Object.entries(search).some(([key, value]) => !["category", "cursor"].includes(key) || typeof value !== "string")) {
    throw new PostInputError("Choose a story category or start a new batch.");
  }
  const category = search.category ? storyCategory(search.category) : null;
  const scope = `stories:${category ?? "all"}`;
  const query = new URLSearchParams({ limit: "6" });
  if (typeof search.cursor === "string") query.set("cursor", search.cursor);
  const { limit, cursor } = parseFeedQuery(query, scope);
  const target = runtimeDatabaseTarget();
  const db = await getContentDatabase(target);
  const rows = await db.$queryRaw<{ id: string; created_at: Date; category: StoryCategory }[]>`
    SELECT * FROM community.story_page(${category}::text,${cursor?.createdAt ?? null}::timestamptz,${cursor?.id ?? null}::uuid,${limit + 1}::integer)
  `;
  const batch = rows.slice(0, limit);
  const posts = batch.length ? await listPublicPosts({ ids: batch.map(row => row.id), limit }, target) : [];
  const categories = new Map(batch.map(row => [row.id, row.category]));
  const last = batch.at(-1);
  return {
    category, posts: posts.map(post => ({ ...post, storyCategory: categories.get(post.id)! })),
    next: rows.length > limit && last ? encodeFeedCursor({ id: last.id, createdAt: last.created_at.toISOString() }, scope) : undefined,
  };
}
