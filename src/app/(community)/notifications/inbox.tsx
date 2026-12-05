"use client";

import Link from "next/link";
import { usePrivateFields } from "@/components/private-field-resource";
import { DISCUSSION_CONTEXT, LOOP_LABELS, type DiscussionNotice } from "@/lib/discussion-policy";
import { communityTime } from "@/lib/community-time";
import { MarkDiscussionRead } from "../discussion-controls";
import styles from "../discussion.module.css";
import controls from "../engagement.module.css";

export function Inbox({ profileId }: { profileId: string }) {
  const inbox = usePrivateFields<{items: DiscussionNotice[]}>("/api/me/notifications", DISCUSSION_CONTEXT);
  if (inbox.error) return <div role="alert">
    <p>{inbox.error}</p><button className={controls.button} onClick={() => void inbox.refresh()}>Reload notifications</button>
  </div>;
  if (!inbox.data) return <p role="status">Loading notifications…</p>;
  if (!inbox.data.items.length) return <p>No new discussion updates. Follow a conversation to see its next published outcome here. <Link href="/explore?view=pending">Find open discussions</Link>.</p>;
  return <ol className={styles.list} aria-label="Discussion updates" aria-busy={inbox.loading}>
    {inbox.data.items.map(item => <li key={item.postId}>
      <h2><Link href={`/posts/${item.postId}#outcome`}>{item.title}</Link></h2>
      <p className={styles.meta}>{item.unread ? "Unread · " : ""}{LOOP_LABELS[item.state]} · <time dateTime={item.updatedAt}>{communityTime(item.updatedAt)}</time></p>
      <MarkDiscussionRead key={`${profileId}:${item.version}`} id={item.postId} profileId={profileId} version={item.version} unread={item.unread} onRead={inbox.refresh}/>
    </li>)}
  </ol>;
}
