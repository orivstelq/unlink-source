import Link from "next/link";
import { headers } from "next/headers";
import { STORY_CATEGORIES } from "@/lib/engagement-policy";
import { PostInputError } from "@/lib/post-policy";
import { AccountAccessError, currentPublicProfile } from "@/server/auth/identity";
import { storyPage } from "@/server/community/engagement";
import { withViewer } from "@/server/community/social";
import type { PublicProfile } from "@/types/public";
import type { Viewer } from "../community-controls";
import type { Search } from "../feed-view";
import { InteractionControls } from "../interaction-controls";
import { PostActions } from "../post-actions";
import styles from "../engagement.module.css";
import { StoryDeck } from "./story-deck";

export const metadata = { title: "Stories · Unlink" };

export default async function Stories({ searchParams }: { searchParams: Search }) {
  let page;
  try { page = await storyPage(await searchParams); }
  catch (error) {
    if (!(error instanceof PostInputError)) throw error;
    return <><h1>Stories</h1><p>{error.message} <Link href="/stories">Start with the latest stories</Link>.</p></>;
  }
  const requestHeaders = await headers();
  let profile: PublicProfile | null = null;
  let viewer: Viewer = "unavailable";
  try { profile = await currentPublicProfile(requestHeaders); viewer = profile ? "member" : "onboarding"; }
  catch (error) { if (error instanceof AccountAccessError && error.status === 401) viewer = "guest"; }
  const posts = await withViewer(requestHeaders, page.posts);
  const filters = page.category ? `category=${page.category}&` : "";
  return <div className={styles.page}>
    <div className={styles.header}>
      <h1 id="feed-heading" tabIndex={-1}>Stories</h1>
      {viewer === "member" && <Link className={styles.button} href="/stories/new" prefetch={false}>Write a story</Link>}
    </div>
    <nav className={styles.tabs} aria-label="Story categories">
      <Link href="/stories" aria-current={!page.category ? "page" : undefined}>All</Link>
      {Object.entries(STORY_CATEGORIES).map(([key, label]) =>
        <Link key={key} href={`/stories?category=${key}`} aria-current={page.category === key ? "page" : undefined}>{label}</Link>
      )}
    </nav>
    {posts.length ? <>
      <StoryDeck key={`${page.category}:${posts.map(story => story.id).join(",")}`}>
        {posts.map(post => <article key={post.id} aria-labelledby={`story-${post.id}`}>
          <p className={styles.label}>{STORY_CATEGORIES[post.storyCategory]}</p>
          <h2 id={`story-${post.id}`} tabIndex={-1}>{post.title}</h2>
          <p className={styles.label}><Link href={`/u/${post.author.username.toLowerCase()}`}>@{post.author.username}</Link> · <Link href={`/rooms/${post.room.slug}`}>{post.room.name}</Link></p>
          <p className={styles.storyBody}>{post.body}</p>
          <div className={styles.storyActions}>
            <Link href={`/posts/${post.id}#replies`}>{post.replyCount ? `${post.replyCount} ${post.replyCount === 1 ? "reply" : "replies"}` : "Discuss"}</Link>
            <InteractionControls id={post.id} viewer={viewer} likeCount={post.likeCount} liked={post.liked} saved={post.saved} compact/>
            <PostActions postId={post.id} viewer={viewer} canDelete={profile?.id === post.author.id} compact/>
          </div>
        </article>)}
      </StoryDeck>
      <div className={styles.more}>
        {page.next ? <Link className={styles.button} href={`/stories?${filters}cursor=${encodeURIComponent(page.next)}`}>Older stories</Link> : <p className={styles.muted}>You’ve reached the end of this collection.</p>}
        {viewer === "guest" && <Link href="/sign-in">Sign in to contribute</Link>}
      </div>
    </> : <p>{page.category ? "No stories in this category yet." : "No stories have been shared yet."} {page.category ? <Link href="/stories"> See all Stories</Link> : viewer === "guest" && <Link href="/sign-in">Sign in to contribute</Link>}</p>}
  </div>;
}
