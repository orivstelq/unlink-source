import Link from "next/link";
import { discoverDiscussions } from "@/server/community/discussions";
import { LOOP_LABELS } from "@/lib/discussion-policy";
import { communityTime } from "@/lib/community-time";
import styles from "../discussion.module.css";
import reading from "../reading.module.css";

export async function OpenLoopHighlights({ view }: { view: "pending" | "updates" }) {
  const posts = await discoverDiscussions(view);
  return <section className={styles.panel} aria-labelledby="explore-outcomes">
    <h2 id="explore-outcomes">Open Loops</h2>
    <nav className={reading.formatFilters} aria-label="Open Loops views">
      <Link href="/explore?view=pending" aria-current={view === "pending" ? "page" : undefined}>Pending</Link>
      <Link href="/explore?view=updates" aria-current={view === "updates" ? "page" : undefined}>Recent updates</Link>
    </nav>
    {posts.length ? <ul className={styles.list} aria-label={view === "pending" ? "Pending discussions" : "Recently updated discussions"}>
      {posts.map(post => <li key={post.id}>
        <h3><Link href={`/posts/${post.id}#outcome`}>{post.title}</Link></h3>
        <p className={styles.meta}>{post.room.name}{post.loopState ? ` · ${LOOP_LABELS[post.loopState]}` : ""}{" "}
          {post.loopUpdatedAt && <>· <time dateTime={post.loopUpdatedAt}>{communityTime(post.loopUpdatedAt)}</time></>}</p>
      </li>)}
    </ul> : <p>{view === "pending" ? "No discussions are marked pending yet." : "No outcomes have been published yet."}</p>}
    <p><Link href="/feed?view=discover" prefetch={false}>Discover conversations in Feed</Link></p>
  </section>;
}
