import Link from "next/link";
import { headers } from "next/headers";
import { AccountAccessError, currentPublicProfile } from "@/server/auth/identity";
import { discoverDiscussions } from "@/server/community/discussions";
import { withViewer } from "@/server/community/social";
import type { PublicProfile } from "@/types/public";
import type { Viewer } from "../community-controls";
import { FeedView, type Search } from "../feed-view";
import { PostCard } from "../post-card";
import { RevealTeaser } from "../weekly-reveal/teaser";
import reading from "../reading.module.css";

export default async function Feed({ searchParams }: { searchParams: Search }) {
  const search = await searchParams;
  if (search.view !== "discover" || Object.keys(search).length !== 1) return <FeedView searchParams={searchParams}/>;
  const requestHeaders = await headers();
  let profile: PublicProfile | null = null;
  let viewer: Viewer = "unavailable";
  try { profile = await currentPublicProfile(requestHeaders); viewer = profile ? "member" : "onboarding"; }
  catch (error) { if (error instanceof AccountAccessError && error.status === 401) viewer = "guest"; }
  const posts = await withViewer(requestHeaders, await discoverDiscussions("ranked", profile ? requestHeaders : undefined));
  return <div className={reading.feed}>
    <div className={reading.heading}><h1 className={reading.pageTitle} id="feed-heading" tabIndex={-1}>Discover</h1></div>
    <nav className={reading.formatFilters} aria-label="Feed view">
      <Link href="/feed">Chronological</Link><Link href="/feed?view=discover" aria-current="page">Discover</Link>
    </nav>
    <p className={reading.description}>{profile ? "Recent conversations across fields, with a boost for the topics you follow." : "Recent conversations across fields."}
      {profile && <> <Link href="/settings/interests" prefetch={false}>Edit private interests</Link>.</>}</p>
    {profile && <RevealTeaser requestHeaders={requestHeaders}/>}
    {posts.length ? <ol className={reading.feedList} aria-label="Discovered discussions">
      {posts.map(post => <li key={post.id}><PostCard post={post} profileId={profile?.id} viewer={viewer}/></li>)}
    </ol> : <div className={reading.empty}><p>No recent discussions yet.</p><Link href="/explore">Explore topics</Link></div>}
  </div>;
}
