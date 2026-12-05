import Link from "next/link";
import {StructuredContent} from "../../../structured-content";
import {PostAttachments} from '../../../post-attachments';
import {PostImages} from "../../../post-images";
import { InterviewContent } from "../../../interviews/experience";
import { notFound } from "next/navigation";
import { UUID_PATTERN } from "@/lib/post-policy";
import { REPORT_REASONS } from "@/lib/moderation-policy";
import { CommunityError } from "@/server/community/errors";
import { moderationReview } from "@/server/community/safety";
import { reviewOpenLoop } from "@/server/community/discussions";
import { LOOP_LABELS } from "@/lib/discussion-policy";
import { moderatorHeaders } from "../../access";
import { ReviewDecisions } from "../../decision";
import { RefreshFeed } from "../../../community-controls";
import styles from "../../../sensitive.module.css";
import discussion from "../../../discussion.module.css";
export const metadata = { robots: { index: false, follow: false } };
export default async function Review({ params }: { params: Promise<{ id: string }> }) {
  const headers = await moderatorHeaders(); const { id } = await params;
  if (!UUID_PATTERN.test(id)) notFound();
  let review;
  try { review = await moderationReview(headers, id); }
  catch (error) { if (error instanceof CommunityError && error.status === 404) notFound(); throw error; }
  const post = review.post;
  const followUp = post.isReply ? null : await reviewOpenLoop(headers, id);
  return <div className={styles.page}><p><Link href="/moderation">Back to moderation</Link></p><h1>{post.title}</h1><p>@{post.username} / {post.roomName} / {post.deletedAt ? "Deleted by author" : post.purgedAt ? "Text purged" : post.hiddenAt ? "Hidden" : "Public in open Rooms"}</p>{post.structured?<StructuredContent content={{...post.structured,field:null,editedAt:null}} body={post.body}/>:post.interview?<InterviewContent experience={post.interview} narrative={post.body}/>:<p className={styles.body}>{post.body}</p>}{review.attachments&&<><p>Reports apply to the entire post. Review all images, video and transcript privately. Do not copy harmful material.</p><PostAttachments attachments={review.attachments} moderation/></>}{review.images&&<><p>Image reports apply to this whole post. Review every attachment; do not download or copy harmful material. Hidden media is private to authorized moderators.</p><PostImages images={review.images} moderation/></>}<RefreshFeed/>
    {followUp && <section className={discussion.panel} aria-labelledby="review-follow-up"><h2 id="review-follow-up">Current discussion follow-up</h2>
      <p>{LOOP_LABELS[followUp.state]}</p>{followUp.note && <p className={discussion.note}>{followUp.note}</p>}</section>}
    <p>{post.isReply ? "Reviewing a reply." : "Reviewing a post."} {post.rootPostId && <Link href={`/posts/${post.rootPostId}`}>Open the parent conversation</Link>}</p>
    <h2>Reports (latest 50)</h2>{post.interviewRevision!==undefined&&<p>Current interview revision: {post.interviewRevision??"removed"}. Decisions apply to the current whole post; review reported versions before deciding.</p>}{review.reports.map((r) => <div key={r.id} className={styles.notice}><p><strong>{REPORT_REASONS[r.reason]}</strong> / {r.status} / {r.id.slice(0, 8)}</p>{r.interviewRevision!==undefined&&<p>{r.interviewRevision===null?"Original reported revision unknown; this report predates revision capture.":`Reported interview revision: ${r.interviewRevision}.`} {r.evidenceAvailable?"Protected evidence is listed below.":"Historical evidence has expired, was removed, or was not captured. Do not assume current text matches the report."}</p>}{r.structuredRevision!==null&&r.structuredRevision!==undefined&&<p>Reported revision: {r.structuredRevision}. {r.structuredEvidenceAvailable?'Protected evidence is below.':'Evidence expired or was removed; do not assume the current content matches the report.'}</p>}{r.explanation && <p className={styles.body}>{r.explanation}</p>}</div>)}
    {!review.reports.length && <p>No retained reports.</p>}
    {review.evidence&&<section aria-label="Protected reported versions"><h2>Protected reported versions (latest 50)</h2><p>Private moderation evidence. Do not copy it into public responses. Expiry does not renew when content is edited.</p>{review.evidence.map(e=><details id={`revision-${e.revision}`} key={e.revision}><summary>Review interview revision {e.revision}{e.source==='legacy_current'?' — legacy current capture, original unknown':''}</summary><p>Captured <time dateTime={e.capturedAt}>{new Date(e.capturedAt).toLocaleString('en-GB',{timeZone:'UTC'})} UTC</time>; expires <time dateTime={e.expiresAt}>{new Date(e.expiresAt).toLocaleString('en-GB',{timeZone:'UTC'})} UTC</time>.</p><h3>{e.title}</h3>{e.companyId&&<p>A listed-company association was recorded. Directory facts are not part of this snapshot.</p>}<InterviewContent experience={e.interview} narrative={e.narrative}/></details>)}{!review.evidence.length&&<p>No unexpired historical text is available.</p>}</section>}
    {review.structuredEvidence&&review.structuredEvidence.length>0&&<section aria-label="Protected structured versions"><h2>Protected reported versions</h2><p>Private evidence expires 90 days after capture. Do not copy it into public responses.</p>{review.structuredEvidence.map(e=><details key={e.revision}><summary>Review reported revision {e.revision}</summary><p>Captured {e.capturedAt}; expires {e.expiresAt}.</p><h3>{e.title}</h3><StructuredContent content={{...e,field:null,editedAt:null}} body={e.body}/></details>)}</section>}
    <ReviewDecisions {...review}/>
    <h2>Action history (latest 50)</h2><ol>{review.history.map((e) => <li key={e.id}><p>{e.action} / {e.actorUsername ? `@${e.actorUsername}` : "operator or former member"} / <time dateTime={e.createdAt}>{new Date(e.createdAt).toLocaleString("en-GB", { timeZone: "UTC" })} UTC</time></p></li>)}</ol>
  </div>;
}
