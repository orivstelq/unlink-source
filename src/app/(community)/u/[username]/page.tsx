import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { profilePage } from "@/server/db/discovery";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { withViewer } from "@/server/community/social";
import { currentPublicProfile,AccountAccessError } from "@/server/auth/identity";
import { PostInputError } from "@/lib/post-policy";
import { PostCard } from "../../post-card";
import { RefreshFeed,type Viewer } from "../../community-controls";
import type { Search } from "../../feed-view";
import styles from "./profile.module.css";
import reading from "../../reading.module.css";
export default async function UserProfile({params,searchParams}:{params:Promise<{username:string}>;searchParams:Search}){
 const {username}=await params;const query=new URLSearchParams();for(const[key,value]of Object.entries(await searchParams)){if(Array.isArray(value))for(const item of value)query.append(key,item);else if(value!==undefined)query.set(key,value);}
 let page;try{page=await profilePage(username,query,runtimeDatabaseTarget());}catch(error){if(error instanceof PostInputError)return <><h1>Refresh this profile.</h1><p>{error.message}</p><Link href={`/u/${encodeURIComponent(username)}`}>Public profile</Link></>;throw error;}if(!page)notFound();
 const requestHeaders=await headers();let viewer:Viewer="unavailable";let self=null;try{self=await currentPublicProfile(requestHeaders);viewer=self?"member":"onboarding";}catch(error){if(error instanceof AccountAccessError&&error.status===401)viewer="guest";}
 const profile=page.profile;
 return <><header className={styles.identity}><h1 id="feed-heading" tabIndex={-1}>@{profile.username}</h1>{profile.displayName&&<h2 className={styles.displayName}>{profile.displayName}</h2>}{profile.bio&&<p className={styles.body}>{profile.bio}</p>}<p>Joined <time dateTime={profile.joinedAt}>{new Date(profile.joinedAt).toLocaleDateString("en-GB",{timeZone:"UTC"})}</time> · {profile.postCount} publicly available {profile.postCount===1?"post":"posts"}</p><p className={styles.note}>A public pseudonymous profile. Email confirmation does not verify professional identity.</p>{self?.id===profile.id&&<p><Link href="/settings/profile">Edit public profile</Link></p>}</header><div className={reading.heading}><h2>Public posts</h2><RefreshFeed/></div>
 <ol className={reading.feedList}>{(await withViewer(requestHeaders,page.posts)).map(post=><li key={post.id}><PostCard post={post} viewer={viewer} profileId={self?.id}/></li>)}</ol>{!page.posts.length&&<p>No public posts in this view.</p>}{page.nextCursor&&<Link rel="next" href={`/u/${profile.username.toLowerCase()}?limit=${query.get("limit")??"20"}&cursor=${page.nextCursor}`}>Older public posts</Link>}</>;
}
