import Link from "next/link";
import reading from "../../reading.module.css";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { UUID_PATTERN, PostInputError } from "@/lib/post-policy";
import { currentPublicProfile, AccountAccessError } from "@/server/auth/identity";
import { ownStructured } from "@/server/community/structured-posts";
import { ownInterview } from "@/server/community/interview-editing";
import { getPublicPost } from "@/server/db/content";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { replyPage, withViewer } from "@/server/community/social";
import { CommunityError } from "@/server/community/errors";
import { discussionFollowing, readOpenLoop } from "@/server/community/discussions";
import { LOOP_LABELS } from "@/lib/discussion-policy";
import { communityTime } from "@/lib/community-time";
import { PostCard } from "../../post-card";
import { Thread } from "../../thread";
import { RefreshFeed, type Viewer } from "../../community-controls";
import { FollowDiscussion, LoopEditor } from "../../discussion-controls";
import discussion from "../../discussion.module.css";
import type { Search } from "../../feed-view";
export default async function PostDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Search }) {
 const { id } = await params; if (!UUID_PATTERN.test(id)) notFound();
 const [post, loop] = await Promise.all([getPublicPost(id, runtimeDatabaseTarget()), readOpenLoop(id)]); if (!post) notFound();
 const requestHeaders = await headers(); let profile = null; let viewer: Viewer = "unavailable";
 try { profile = await currentPublicProfile(requestHeaders); viewer = profile ? "member" : "onboarding"; } catch(error) { if (error instanceof AccountAccessError && error.status === 401) viewer = "guest"; }
 const query = new URLSearchParams(); for (const [key,value] of Object.entries(await searchParams)) { if (Array.isArray(value)) for (const item of value) query.append(key,item); else if(value !== undefined) query.set(key,value); }
 let page;
 try { page = await replyPage(id, query, requestHeaders); } catch(error) {
  if(error instanceof CommunityError && error.status === 404) notFound();
  if(error instanceof PostInputError) return <><h1>Refresh the conversation.</h1><p>{error.message}</p><Link href={`/posts/${id}`}>First replies</Link></>; throw error;
 }
 let canEdit=false;if(post.interview&&profile?.id===post.author.id){try{await ownInterview(requestHeaders,id);canEdit=true;}catch{/* The protected context, not a browser flag, determines edit access. */}}
 if(post.structured&&profile?.id===post.author.id){try{await ownStructured(requestHeaders,id);canEdit=true;}catch{/* SQL owns edit authorization. */}}
 const item = (await withViewer(requestHeaders,[post]))[0];
 const owner = profile?.id === post.author.id;
 const crossroads = post.structured?.kind === "crossroads";
 const following = profile && !owner ? await discussionFollowing(requestHeaders,id).catch(() => null) : null;
 return <><nav className={reading.breadcrumb} aria-label="Room navigation"><Link href="/rooms">Rooms</Link><span aria-hidden="true">/</span><Link href={`/rooms/${post.room.slug}`}>Back to {post.room.name}</Link><RefreshFeed/></nav><PostCard post={item} viewer={viewer} profileId={profile?.id} detail canEdit={canEdit}/>
 {(loop || profile) && <section className={discussion.panel} id="outcome" aria-labelledby="discussion-outcome">
   <h2 id="discussion-outcome">Discussion follow-up</h2>
   {loop && <><p className={discussion.meta}>{LOOP_LABELS[loop.state]} · <time dateTime={loop.updatedAt}>{communityTime(loop.updatedAt)}</time></p>
     {loop.note && <p className={discussion.note}>{loop.note}</p>}</>}
   {profile && owner && (!crossroads || (!loop && canEdit)) &&
     <LoopEditor key={profile.id} id={id} profileId={profile.id} loop={loop} crossroads={crossroads}/>}
   {profile && !owner && following !== null &&
     <FollowDiscussion key={profile.id} id={id} profileId={profile.id} following={following}/>}
   {!profile && viewer === "guest" && <p><Link href="/sign-in">Sign in</Link> to follow this discussion.</p>}
 </section>}
 <Thread rootId={id} replies={page.replies} viewer={viewer} profileId={profile?.id}/>
 {page.nextCursor && <Link rel="next" href={`/posts/${id}?limit=${query.get("limit") ?? "20"}&cursor=${page.nextCursor}#replies`}>Later replies</Link>}
 {query.has("cursor") && <p><Link href={`/posts/${id}#replies`}>First replies</Link></p>}
 </>;
}
