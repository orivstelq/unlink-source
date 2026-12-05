import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccountAccessError } from "@/server/auth/identity";
import { CommunityError } from "@/server/community/errors";
import { ownPosts } from "@/server/community/safety";
import { PostInputError } from "@/lib/post-policy";
import { PostActions } from "../post-actions";
import { RefreshFeed } from "../community-controls";
import type { Search } from "../feed-view";
import styles from "../community.module.css";
export const metadata = { robots: { index: false, follow: false } };
export default async function MyPosts({ searchParams }: { searchParams: Search }) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (Array.isArray(value)) for (const item of value) query.append(key, item);
    else if (value !== undefined) query.set(key, value);
  }
  let result;
  try { result = await ownPosts(await headers(), query); }
  catch (error) {
    if ((error instanceof AccountAccessError || error instanceof CommunityError) && error.status === 401) redirect("/sign-in");
    if (error instanceof CommunityError && error.status === 403) redirect("/onboarding");
    if (error instanceof PostInputError) return <><h1>Refresh your posts.</h1><Link href="/my-posts">Your latest posts</Link></>;
    throw error;
  }
  return <><h1 id="feed-heading" tabIndex={-1}>Your posts and replies.</h1><p>This private list includes your hidden posts and replies, so you can still delete them. Other people’s retained posts are not accessible here.</p><div className={styles.tools}><RefreshFeed/><Link href="/me">Your space</Link></div>
    <ol className={styles.posts}>{result.posts.map((post) => <li key={post.id} className={styles.post}><h2>{!post.isReply&&!post.hiddenAt&&!post.purgedAt?<Link href={`/posts/${post.id}`}>{post.title}</Link>:post.title}</h2>{post.rootPostId && <Link href={`/posts/${post.rootPostId}`}>Parent conversation</Link>}{post.isReply && !post.rootPostId && <p>The parent conversation was removed.</p>}<p>{post.roomName} / {post.purgedAt ? "Text purged" : post.hiddenAt ? "Hidden" : "Published"}</p><p className={styles.body}>{post.body}</p><PostActions kind={post.isReply ? "reply" : "post"} postId={post.id} viewer="member" canDelete reportable={false}/></li>)}</ol>
    {!result.posts.length && <p>No posts in this view.</p>}{result.nextCursor && <Link href={`/my-posts?limit=${query.get("limit") ?? "20"}&cursor=${result.nextCursor}`}>Older posts</Link>}</>;
}
