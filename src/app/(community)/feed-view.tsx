import {videosAvailable} from '@/server/media/videos';
import {mediaAvailable} from "@/server/media/uploads";
import Link from "next/link";
import { headers } from "next/headers";
import { PostInputError } from "@/lib/post-policy";
import { parsePostFeedQuery } from "@/lib/feed-policy";
import { AccountAccessError, currentPublicProfile } from "@/server/auth/identity";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { getPublicFeed, listPublicRooms } from "@/server/db/content";
import { PostCard } from "./post-card";
import { RevealTeaser } from "./weekly-reveal/teaser";
import { withViewer } from "@/server/community/social";
import type { PublicRoom, PublicProfile } from "@/types/public";
import { PostComposer, RefreshFeed, type Viewer } from "./community-controls";
import styles from "./community.module.css";
import reading from "./reading.module.css";
export type Search = Promise<Record<string, string | string[] | undefined>>;
export async function FeedView({ searchParams, room }: { searchParams: Search; room?: PublicRoom }) {
  const basePath = room ? `/rooms/${room.slug}` : "/feed";
  const search = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (Array.isArray(value)) for (const item of value) query.append(key, item);
    else if (value !== undefined) query.set(key, value);
  }
  let options;
  try { options = parsePostFeedQuery(query, room?.slug ?? "all"); }
  catch (error) {
    if (!(error instanceof PostInputError)) throw error;
    return <><h1>Start with a fresh feed.</h1><p>{error.message}</p><Link href={basePath}>Back to the latest posts</Link></>;
  }
  const target = runtimeDatabaseTarget();
  const [feed, rooms] = await Promise.all([getPublicFeed(options, target, room?.slug), listPublicRooms(target)]);
  let viewer: Viewer = "unavailable";
  let profile: PublicProfile | null = null;
  const requestHeaders = await headers();
  try { profile = await currentPublicProfile(requestHeaders); viewer = profile ? "member" : "onboarding"; }
  catch (error) { if (error instanceof AccountAccessError && error.status === 401) viewer = "guest"; }
  return <div className={reading.feed}>
    {room&&<nav className={reading.breadcrumb} aria-label="Room navigation"><Link href="/rooms">Rooms</Link><span aria-hidden="true">/</span><span>{room.name}</span></nav>}
    <div className={reading.heading}><h1 className={reading.pageTitle} id="feed-heading" tabIndex={-1}>{room?.name ?? "Feed"}</h1></div><p className={reading.description}>{room?.description ?? "Public conversations across all open Rooms."}</p>
    {!room && <nav className={reading.formatFilters} aria-label="Feed view">
      <Link href="/feed" aria-current="page">Chronological</Link><Link href="/feed?view=discover" prefetch={false}>Discover</Link>
    </nav>}
    {!room && !options.cursor && !options.format && profile && <RevealTeaser requestHeaders={requestHeaders}/>}
    {room?.rules&&<details><summary>Room rules</summary><p className={reading.description} style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxWidth:"70ch"}}>{room.rules}</p></details>}
    <div className={reading.toolbar}><span>Latest posts</span><RefreshFeed/>{options.cursor && <Link href={basePath}>Latest posts</Link>}</div>
    <div className={reading.feedNavigation}>
      <nav className={reading.formatFilters} aria-label="Post format">
        <Link href={basePath} aria-current={!options.format ? "page" : undefined}>All posts</Link>
        <Link href={`${basePath}?format=field-note`} aria-current={options.format === "field-note" ? "page" : undefined}>Field Notes</Link>
        <Link href={`${basePath}?format=crossroads`} aria-current={options.format === "crossroads" ? "page" : undefined}>Crossroads</Link>
      </nav>
      <div className={reading.creationLinks}>
        <Link href={`/posts/new?kind=field-note${room ? `&room=${room.slug}` : ""}`}>Write a Field Note</Link>
        <Link href={`/posts/new?kind=crossroads${room ? `&room=${room.slug}` : ""}`}>Start a Crossroads discussion</Link>
      </div>
    </div>
    <PostComposer key={`${basePath}:${profile?.id??viewer}`} videoEnabled={videosAvailable()} mediaEnabled={mediaAvailable()} profileId={profile?.id} rooms={rooms} selected={room?.slug} viewer={viewer} basePath={basePath}/>
    {feed.posts.length ? <ol className={reading.feedList} aria-label="Community posts">{(await withViewer(requestHeaders, feed.posts)).map((post) => <li key={post.id} id={`post-${post.id}`}><PostCard post={post} viewer={viewer} profileId={profile?.id}/></li>)}</ol> : <div className={reading.empty}><p>{options.cursor ? "You’ve reached the end." : "No posts yet."}</p>{!options.cursor && !room && <Link href="/rooms">Browse Rooms</Link>}</div>}
    {feed.nextCursor && <div className={styles.tools}><Link rel="next" href={`${basePath}?limit=${options.limit}&cursor=${encodeURIComponent(feed.nextCursor)}${options.format?`&format=${options.format}`:''}`}>Older posts</Link></div>}
  </div>;
}
