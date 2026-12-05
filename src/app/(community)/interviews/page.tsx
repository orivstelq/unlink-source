import Link from "next/link";
import { headers } from "next/headers";
import { interviewPage } from "@/server/db/interviews";
import { interviewQuery } from "@/lib/interview-discovery-policy";
import { INTERVIEW_STAGES, INTERVIEW_OUTCOMES } from "@/lib/interview-policy";
import { PostInputError } from "@/lib/post-policy";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { companyDirectory, publicCompany } from "@/server/db/companies";
import { currentPublicProfile, AccountAccessError } from "@/server/auth/identity";
import { withViewer } from "@/server/community/social";
import { RefreshFeed, type Viewer } from "../community-controls";
import { PostCard } from "../post-card";
import type { Search } from "../feed-view";
import styles from "../discovery.module.css";
import reading from "../reading.module.css";
export const metadata={title:'Interview Vault · Unlink'};
export default async function Interviews({searchParams}:{searchParams:Search}){
 const query=new URLSearchParams();for(const[key,value]of Object.entries(await searchParams)){if(Array.isArray(value))for(const item of value)query.append(key,item);else if(value!==undefined)query.set(key,value);}
 let options;try{options=interviewQuery(query);}catch(error){if(error instanceof PostInputError)return <div className={styles.page}><h1 className={styles.title}>Interview Vault</h1><p role="alert">{error.message}</p><Link href="/interviews">Reset filters</Link></div>;throw error;}
 const target=runtimeDatabaseTarget();const [page,directory,selected]=await Promise.all([interviewPage(query,target),companyDirectory(new URLSearchParams({limit:'50'}),target),options.company?publicCompany(options.company,target):null]);
 const companies=[...directory.companies];if(selected&&!companies.some(c=>c.slug===selected.slug))companies.unshift(selected);
 let viewer:Viewer='unavailable',profile=null;const requestHeaders=await headers();try{profile=await currentPublicProfile(requestHeaders);viewer=profile?'member':'onboarding';}catch(error){if(error instanceof AccountAccessError&&error.status===401)viewer='guest';}
 const next=new URLSearchParams(query);if(page.nextCursor)next.set('cursor',page.nextCursor);
 return <div className={styles.page}><div className={styles.heading}><h1 className={styles.title} id="feed-heading" tabIndex={-1}>Interview Vault</h1><Link href="/interviews/new">Share an interview experience</Link></div><p className={styles.intro}>Interview experiences and outcomes are self-reported.</p>

  <form action="/interviews" method="get" className={styles.searchForm}><div className={styles.filterGrid}>
   <label className={styles.wide}>Search experiences<input type="search" name="q" defaultValue={options.q} maxLength={80}/></label><label>Filter by role<input name="role" defaultValue={options.role} maxLength={80}/></label>
   <label>Interview stage<select name="stage" defaultValue={options.stage??''}><option value="">All stages</option>{Object.entries(INTERVIEW_STAGES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label>Outcome<select name="outcome" defaultValue={options.outcome??''}><option value="">All outcomes</option>{Object.entries(INTERVIEW_OUTCOMES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label>Listed company<select name="company" defaultValue={options.company??''}><option value="">All companies and unlisted</option>{options.company&&!selected&&<option value={options.company}>Unavailable company selection</option>}{companies.map(c=><option key={c.id} value={c.slug}>{c.name}</option>)}</select></label>
   </div><p className={styles.help}>Newest results first. <Link href="/companies">Browse reviewed company facts</Link>.</p><div className={styles.actions}><button className={styles.button}>Find experiences</button><Link href="/interviews">Reset filters</Link><RefreshFeed/></div>
  </form>
  {page.posts.length?<ol className={reading.feedList} aria-label="Interview experiences">{(await withViewer(requestHeaders,page.posts)).map(post=><li key={post.id}><PostCard post={post} viewer={viewer} profileId={profile?.id}/></li>)}</ol>:<p className={styles.empty} role="status">No public interview experiences in this view. Try different filters or share your experience.</p>}
  {page.nextCursor&&<Link rel="next" href={`/interviews?${next}`}>Older experiences</Link>}
 </div>;
}
