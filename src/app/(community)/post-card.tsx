import Link from "next/link";
import {StructuredContent} from "./structured-content";
import {PostImages} from "./post-images";
import {PostAttachments} from './post-attachments';
import { InterviewContent } from "./interviews/experience";
import { INTERVIEW_OUTCOMES } from "@/lib/interview-policy";
import type { PublicPost } from "@/types/public";
import type { InteractionState } from "@/types/social";
import { InteractionControls } from "./interaction-controls";
import { PostActions } from "./post-actions";
import type { Viewer } from "./community-controls";
import styles from "./reading.module.css";
import { MessageCircle } from "lucide-react";
import { LocalTime } from "@/components/local-time";
export function PostCard({ post, viewer, profileId, detail = false, canEdit = false }: { post: PublicPost & InteractionState; viewer: Viewer; profileId?: string; detail?: boolean; canEdit?:boolean }) {
 return <article className={styles.card} aria-labelledby={`title-${post.id}`}>
  <div className={styles.metadata}><Link href={`/u/${post.author.username.toLowerCase()}`}>@{post.author.username}</Link><Link href={`/rooms/${post.room.slug}`}>{post.room.name}</Link><LocalTime value={post.createdAt}/></div>
  {detail ? <h1 className={`${styles.title} ${styles.detailTitle}`} id="feed-heading" tabIndex={-1}><span id={`title-${post.id}`}>{post.title}</span></h1> : <h2 className={styles.title} id={`title-${post.id}`}><Link href={`/posts/${post.id}`}>{post.title}</Link></h2>}
  {!post.interview&&post.company&&<p><Link href={`/companies/${post.company.slug}`}>{post.company.name}</Link> · Community discussion, not verified company facts or employment.</p>}
  {post.structured ? detail ? <StructuredContent content={post.structured} body={post.body}/> : <><p className={styles.context}>{post.structured.kind==='field-note'?'Field Note · Self-reported experience':'Crossroads · Personal decision'}{post.structured.field?` · ${post.structured.field.name}`:''}</p><p className={styles.body}>{post.body.length>320?post.body.slice(0,320)+'…':post.body}</p></> : post.interview ? detail ? <InterviewContent experience={post.interview} narrative={post.body} company={post.company}/> : <><p className={styles.context}><Link href="/interviews">Interview experience</Link> · Self-reported · {post.interview.roleTitle} · {INTERVIEW_OUTCOMES[post.interview.outcome]}</p><p className={styles.body}>{post.body.length>280?post.body.slice(0,280)+'…':post.body}</p></> : <p className={styles.body}>{post.body}</p>}{post.attachments?<PostAttachments attachments={post.attachments}/>:post.images&&<PostImages images={post.images}/>}
  <div className={styles.actions}><Link href={`/posts/${post.id}#replies`}><MessageCircle size={16} aria-hidden="true"/>{post.replyCount} {post.replyCount === 1 ? "reply" : "replies"}</Link><InteractionControls id={post.id} likeCount={post.likeCount} liked={post.liked} saved={post.saved} viewer={viewer} compact/><PostActions compact hasImages={!!post.images?.length} hasVideo={post.attachments?.some(m=>m.kind==='video')} postId={post.id} canDelete={profileId === post.author.id} viewer={viewer}/></div>
  {post.editedAt&&<p className={styles.metadata}>Edited <LocalTime value={post.editedAt}/></p>}
  {detail&&canEdit&&<p><Link href={post.structured?`/posts/${post.id}/edit`:`/interviews/${post.id}/edit`}>{post.structured?(post.structured.kind==='field-note'?'Edit your Field Note':'Edit your Crossroads'):'Edit your experience'}</Link>{post.structured?.kind==='crossroads'&&<> · <Link href={`/posts/${post.id}/edit#follow-up`}>{post.structured.crossroads.followUp?'Edit or retract your Follow-Up':'Add a Follow-Up'}</Link></>}</p>}
 </article>;
}
