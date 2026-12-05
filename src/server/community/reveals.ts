import "server-only";
import { authSettings } from "@/lib/auth-policy";
import { revealInput, revealVisitInput, type Reveal, type RevealDraft, type RevealItem, type RevealSelection } from "@/lib/reveal-policy";
import { assertExpectedPublicProfile, currentIdentity } from "../auth/identity";
import { getModerationDatabase, getSafetyDatabase, getWriterDatabase } from "../db/clients";
import { CommunityError } from "./errors";

type Metrics = {
  volunteers: number | null;
  return_share: number | null;
  participants: number | null;
  meaningful_discussions: number | null;
  resolved_outcomes: number | null;
};
type PageOptions = { week?: string | null; before?: string | null; latest?: boolean };

function revealFailure(error: unknown): never {
  const pg = error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  const code = pg.meta?.driverAdapterError?.cause?.originalCode ?? pg.meta?.code;
  if (code === "UL403" || code === "UL428") throw new CommunityError(403, "This reveal action is unavailable.");
  if (code === "28000") throw new CommunityError(401, "Sign in to continue.");
  if (code === "UL404") throw new CommunityError(404, "This reveal or its visit window is unavailable.");
  if (code === "22023") throw new CommunityError(400, "Check the coverage week, release date and sources.");
  if (code === "UL409") throw new CommunityError(409, "The reveal or its sources changed, or the action is no longer available. Review the current preview.");
  throw new CommunityError(503, "Weekly Reveal is temporarily unavailable.");
}

function page<T extends Reveal>(rows: T[]) {
  const items = rows.slice(0, 8);
  return { items, next: rows.length > 8 ? items.at(-1)?.week : undefined };
}

export async function memberReveals(headers: Headers, { week = null, before = null, latest = false }: PageOptions = {}) {
  const { sessionId } = await currentIdentity(headers);
  const db = await getSafetyDatabase(authSettings(process.env).target);
  try {
    const rows = await db.$queryRaw<Reveal[]>`
      SELECT week::text,release_day::text AS "releaseDay",items
      FROM community.weekly_reveal_members(${sessionId}::uuid,${week}::date,${before}::date) LIMIT ${latest ? 1 : 9}
    `;
    return page(rows);
  } catch (error) { return revealFailure(error); }
}

export async function moderatorReveals(headers: Headers, { week = null, before = null }: PageOptions = {}) {
  const { sessionId } = await currentIdentity(headers);
  const db = await getModerationDatabase(authSettings(process.env).target);
  try {
    const rows = await db.$queryRaw<RevealDraft[]>`
      SELECT week::text,release_day::text AS "releaseDay",status,version,source_count AS "sourceCount",selections,items
      FROM community.weekly_reveal_preview(${sessionId}::uuid,${week}::date,${before}::date)
    `;
    return page(rows);
  } catch (error) { return revealFailure(error); }
}

export async function moderatorRevealSources(headers: Headers, week: string) {
  const { sessionId } = await currentIdentity(headers);
  const db = await getModerationDatabase(authSettings(process.env).target);
  try {
    return await db.$queryRaw<(RevealSelection & Pick<RevealItem, "title">)[]>`
      SELECT * FROM community.weekly_reveal_candidates(${sessionId}::uuid,${week}::date)
    `;
  } catch (error) { return revealFailure(error); }
}

export async function moderatorRevealMetrics(headers: Headers, week: string) {
  const { sessionId } = await currentIdentity(headers);
  const db = await getModerationDatabase(authSettings(process.env).target);
  try {
    const [metrics] = await db.$queryRaw<Metrics[]>`
      SELECT * FROM community.weekly_reveal_metrics(${sessionId}::uuid,${week}::date)
    `;
    return metrics;
  } catch (error) { return revealFailure(error); }
}

export async function manageReveal(headers: Headers, body: Record<string, unknown>) {
  const { action, week, version, releaseDay, selections } = revealInput(body);
  const { sessionId } = await currentIdentity(headers);
  await assertExpectedPublicProfile(headers);
  const db = await getModerationDatabase(authSettings(process.env).target);
  try {
    await db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL statement_timeout='4s'`;
      await tx.$executeRaw`SET LOCAL lock_timeout='2s'`;
      await tx.$executeRaw`
        SELECT community.weekly_reveal_manage(${sessionId}::uuid,${action}::text,${week}::date,${version}::integer,
          ${releaseDay}::date,${selections.map(item => item.kind)}::text[],${selections.map(item => item.source)}::uuid[])
      `;
    });
  } catch (error) { revealFailure(error); }
}

export async function recordRevealVisit(headers: Headers, body: Record<string, unknown>) {
  const { week, remove } = revealVisitInput(body);
  const { sessionId } = await currentIdentity(headers);
  await assertExpectedPublicProfile(headers);
  const db = await getWriterDatabase(authSettings(process.env).target);
  try {
    await db.$executeRaw`SELECT community.weekly_reveal_visit(${sessionId}::uuid,${week}::date,${remove}::boolean)`;
  } catch (error) { revealFailure(error); }
}
