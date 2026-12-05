import {videosAvailable} from '@/server/media/videos';
import {mediaAvailable} from "@/server/media/uploads";
import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { companyFeed } from '@/server/db/companies';
import { listPublicRooms } from '@/server/db/content';
import { runtimeDatabaseTarget } from '@/server/db/clients';
import { currentPublicProfile,AccountAccessError } from '@/server/auth/identity';
import { withViewer } from '@/server/community/social';
import { PostInputError } from '@/lib/post-policy';
import { PostCard } from '../../post-card';
import { PostComposer,RefreshFeed,type Viewer } from '../../community-controls';
import type { Search } from '../../feed-view';
import styles from '../../discovery.module.css';
import reading from '../../reading.module.css';
export default async function CompanyDetail({params,searchParams}:{params:Promise<{slug:string}>;searchParams:Search}){
 const{slug}=await params;const query=new URLSearchParams();for(const[k,v]of Object.entries(await searchParams)){if(Array.isArray(v))for(const x of v)query.append(k,x);else if(v!==undefined)query.set(k,v);}let page;
 try{page=await companyFeed(slug,query,runtimeDatabaseTarget());}catch(error){if(error instanceof PostInputError)return <><h1>Refresh this company.</h1><p>{error.message}</p><Link href='/companies'>Company directory</Link></>;throw error;}if(!page)notFound();
 const {company}=page;const requestHeaders=await headers();let viewer:Viewer='unavailable';let profile=null;try{profile=await currentPublicProfile(requestHeaders);viewer=profile?'member':'onboarding';}catch(e){if(e instanceof AccountAccessError&&e.status===401)viewer='guest';}
 const rooms=await listPublicRooms(runtimeDatabaseTarget());const base=`/companies/${company.slug}`;const next=new URLSearchParams(query);if(page.nextCursor)next.set('cursor',page.nextCursor);
 return <div className={styles.page}><Link className={styles.breadcrumb} href='/companies'>Company directory</Link><h1 className={styles.title} id='feed-heading' tabIndex={-1}>{company.name}</h1><p className={styles.intro}>This is an unofficial directory entry. The company does not endorse or operate Unlink. Contributors are not represented as verified employees.</p>
 {company.mergedInto&&<p>Successor entry: <Link href={`/companies/${company.mergedInto.slug}`}>{company.mergedInto.name}</Link>. Historical discussions stay with this entry.</p>}
 {company.status!=='active'&&<p role='status'>This entry is {company.status}. Existing discussions remain available; new associations are closed.</p>}{company.description&&<p className={styles.summary}>{company.description}</p>}{company.aliases.length>0&&<p>Also known as: {company.aliases.join(', ')}</p>}<dl className={styles.facts}>{company.industry&&<><dt>Category</dt><dd>{company.industry}</dd></>}{company.website&&<><dt>Website</dt><dd><a href={company.website} rel='noreferrer noopener'>Official website</a> · {new URL(company.website).hostname}</dd></>}<dt>Factual source</dt><dd><a href={company.sourceUrl} rel='noreferrer noopener'>{company.sourceType==='official_site'?'Official company source':'Public registry source'}</a></dd><dt>Source reviewed</dt><dd><time dateTime={company.reviewedAt}>{company.reviewedAt.slice(0,10)}</time></dd><dt>Directory review valid until</dt><dd><time dateTime={company.reviewExpiresAt}>{company.reviewExpiresAt.slice(0,10)}</time></dd></dl>
 <p className={styles.help}>Public correction intake is not open. No request is collected here and no response time is promised.</p>{company.reviewDue&&<p>Source review is due. Facts may have changed.</p>}
 <details className={styles.sources}><summary>Sources for available facts</summary><ul>{company.sources.map(source=><li key={source.field}>{{name:"Company name",website:"Website",industry:"Category",description:"Description",aliases:"Former or alternative names"}[source.field]??source.field}: <a href={source.url} rel='noreferrer noopener'>Source</a> · reviewed <time dateTime={source.checkedAt}>{source.checkedAt.slice(0,10)}</time></li>)}</ul></details>
 <h2>Discussion categories</h2><nav className={styles.roomFilters} aria-label="Company Rooms"><Link href={base} aria-current={!query.has('room')?'page':undefined}>All open Rooms</Link>{rooms.map(r=><Link key={r.id} href={`${base}?room=${r.slug}`} aria-current={query.get('room')===r.slug?'page':undefined}>{r.name}</Link>)}</nav>
 <p><Link href={`/interviews?company=${company.slug}`}>Interview experiences about this company</Link></p><div className={styles.heading}><h2>Community experiences and discussions</h2><RefreshFeed/></div><p className={styles.help}>Posts are user submissions, not verified company facts. Avoid identifying colleagues or sharing workplace confidences. Criticism is welcome under the community rules; report privacy violations or abuse.</p>
 {company.status==='active'&&<PostComposer videoEnabled={videosAvailable()} mediaEnabled={mediaAvailable()} profileId={profile?.id} company={{slug:company.slug,name:company.name}} rooms={rooms} selected={query.get('room')??undefined} viewer={viewer} basePath={query.has('room')?`${base}?room=${query.get('room')}`:base}/>}
 <ol className={reading.feedList}>{(await withViewer(requestHeaders,page.posts)).map(post=><li key={post.id} id={`post-${post.id}`}><PostCard post={post} viewer={viewer} profileId={profile?.id}/></li>)}</ol>{!page.posts.length&&<p>No public discussions in this view.</p>}{page.nextCursor&&<Link rel='next' href={`${base}?${next}`}>Older discussions</Link>}</div>;
}
