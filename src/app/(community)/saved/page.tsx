import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { currentPublicProfile, AccountAccessError } from "@/server/auth/identity";
import {ownShelves} from "@/server/community/shelves";
import {ShelfBoundary,ShelfManager,ShelfItem} from "./shelf-controls";
import { savedPage } from "@/server/community/social";
import { CommunityError } from "@/server/community/errors";
import { PostInputError } from "@/lib/post-policy";
import { PostCard } from "../post-card";
import { InteractionControls } from "../interaction-controls";
import { RefreshFeed } from "../community-controls";
import type { Search } from "../feed-view";
import styles from "../community.module.css";
import shelfStyles from "./shelves.module.css";
export const metadata = { robots: { index: false, follow: false } };
export default async function Saved({ searchParams }: { searchParams: Search }) {
 const requestHeaders = await headers(); const query = new URLSearchParams();
 for(const [key,value] of Object.entries(await searchParams)) { if(Array.isArray(value)) for(const item of value) query.append(key,item); else if(value!==undefined) query.set(key,value); }
 let result; let profile; let shelves;
 try { profile = await currentPublicProfile(requestHeaders); if(!profile) redirect("/onboarding"); result = await savedPage(requestHeaders,query); shelves=await ownShelves(requestHeaders); }
 catch(error) {
  if((error instanceof AccountAccessError || error instanceof CommunityError) && error.status === 401) redirect("/sign-in");
  if(error instanceof CommunityError && error.status === 403) redirect("/onboarding");
  if(error instanceof CommunityError && error.status === 404) return <><h1>Shelf unavailable</h1><p>Return to your private saved collection.</p><Link href="/saved">All Saved</Link></>;
  if(error instanceof PostInputError) return <><h1>Refresh your saved posts.</h1><Link href="/saved">Latest saved posts</Link></>; throw error;
 }
 return <ShelfBoundary owner={profile.id}><div className={shelfStyles.workspace}><h1 id="feed-heading" tabIndex={-1}>Saved, just for you.</h1><p>This private collection is separate from your browser-local preview saves. Removed posts can be unsaved here.</p><RefreshFeed/><nav className={styles.tools} aria-label="Saved collections"><Link href="/saved" aria-current={!query.has("shelf")?"page":undefined}>All Saved</Link>{shelves.map(shelf=><Link key={shelf.id} href={`/saved?shelf=${shelf.id}`} aria-current={query.get("shelf")===shelf.id?"page":undefined}>{shelf.name}</Link>)}</nav><ShelfManager owner={profile.id} shelves={shelves}/>
 <ol className={styles.posts} aria-label="Saved posts">{result.entries.map((entry)=><li key={entry.id} className={styles.post}>{entry.post ? <PostCard post={entry.post} viewer="member" profileId={profile.id}/> : <><h2>Post unavailable</h2><p>The post was removed or its Room is unavailable.</p><InteractionControls id={entry.id} viewer="member" liked={null} saved={true} likeCount={0} unavailable/></>}<ShelfItem key={`${profile.id}:${entry.id}`} owner={profile.id} entry={entry} shelves={shelves}/></li>)}</ol>
 {!result.entries.length && <p>No saved posts yet.</p>}{result.nextCursor && <Link rel="next" href={`/saved?limit=${query.get("limit") ?? "20"}&cursor=${encodeURIComponent(result.nextCursor)}${query.has("shelf")?`&shelf=${query.get("shelf")}`:""}`}>Earlier saves</Link>}
 </div></ShelfBoundary>;
}
