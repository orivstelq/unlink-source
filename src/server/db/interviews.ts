import "server-only";
import { interviewQuery } from "../../lib/interview-discovery-policy";
import { encodeFeedCursor } from "../../lib/feed-policy";
import { getContentDatabase } from "./clients";
import { listPublicPosts } from "./content";
import type { DatabaseTarget } from "../../../scripts/database-env";
export async function interviewPage(query: URLSearchParams, target: DatabaseTarget) {
 const options = interviewQuery(query), db = await getContentDatabase(target);
 const rows = await db.$transaction(async tx => {
  await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;
  return tx.$queryRaw<{id:string;created_at:Date}[]>`SELECT * FROM community.interview_page(${options.tsquery}::text,${options.roleQuery}::text,${options.stage}::text,${options.outcome}::text,${options.company}::text,${options.cursor?.createdAt??null}::timestamptz,${options.cursor?.id??null}::uuid,${options.limit+1}::integer)`;
 }, { maxWait: 2000, timeout: 3000 });
 const more = rows.length > options.limit; if (more) rows.pop();
 const posts = rows.length ? await listPublicPosts({ids:rows.map(row=>row.id),limit:options.limit},target) : [];
 // Advance by the bounded SQL page even if moderation removes an item before hydration.
 const last = rows.at(-1);
 return {posts,nextCursor:more&&last?encodeFeedCursor({id:last.id,createdAt:last.created_at.toISOString()},options.scope):null};
}
