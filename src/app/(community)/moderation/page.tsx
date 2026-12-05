import Link from "next/link";
import { PostInputError } from "@/lib/post-policy";
import { moderationQuery, REPORT_REASONS } from "@/lib/moderation-policy";
import { moderationPage } from "@/server/community/safety";
import { RefreshFeed } from "../community-controls";
import type { Search } from "../feed-view";
import { moderatorHeaders } from "./access";
import styles from "../sensitive.module.css";
export const metadata = { robots: { index: false, follow: false } };
export default async function Moderation({ searchParams }: { searchParams: Search }) {
  const headers = await moderatorHeaders();
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (Array.isArray(value)) for (const item of value) query.append(key, item);
    else if (value !== undefined) query.set(key, value);
  }
  let options;
  try { options = moderationQuery(query); }
  catch (error) { if (!(error instanceof PostInputError)) throw error; return <><h1>Refresh the queue.</h1><p>{error.message}</p><Link href="/moderation">Pending reports</Link></>; }
  const queue = await moderationPage(headers, query);
  return <div className={styles.page}><h1>Moderation</h1><p>Reports raise concerns; they do not establish facts. Reporter account identities are excluded.</p>
    <p><Link href="/moderation/pulse" prefetch={false}>Manage Daily Pulse</Link> · <Link href="/moderation/weekly-reveal" prefetch={false}>Manage Weekly Reveal</Link></p>
    <nav className={styles.tools} aria-label="Moderation views"><Link href="/moderation" aria-current={options.view==="pending"?"page":undefined}>Pending reports</Link><Link href="/moderation?view=hidden" aria-current={options.view==="hidden"?"page":undefined}>Hidden posts</Link><Link href="/moderation?view=history" aria-current={options.view==="history"?"page":undefined}>Action history</Link><RefreshFeed/></nav>
    <h2>{options.view === "pending" ? "Pending reports" : options.view === "hidden" ? "Hidden posts" : "Action history"}</h2>
    <ol className={styles.posts}>{queue.items.map((entry) => <li key={entry.id} className={styles.post}><p className={styles.metadata}>@{entry.username} / {entry.roomName} / <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString("en-GB", { timeZone: "UTC" })} UTC</time></p><h2>{entry.postId ? <Link href={`/moderation/posts/${entry.postId}`}>{entry.title}</Link> : entry.title}</h2>
      {entry.reason && <p><strong>{REPORT_REASONS[entry.reason]}</strong></p>}{entry.explanation && <p className={styles.body}>{entry.explanation}</p>}{entry.body && <p className={styles.body}>{entry.body}</p>}{entry.action && <p>{entry.action} / {entry.actorUsername ? `@${entry.actorUsername}` : "operator or former member"}</p>}
    </li>)}</ol>
    {!queue.items.length && <p className={styles.notice}>Nothing in this view right now.</p>}
    {queue.nextCursor && <Link href={`/moderation?view=${options.view}&limit=${options.limit}&cursor=${queue.nextCursor}`}>Older entries</Link>}
  </div>;
}
