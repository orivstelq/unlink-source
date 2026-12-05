import Link from 'next/link';
import { companyDirectory } from '@/server/db/companies';
import { runtimeDatabaseTarget } from '@/server/db/clients';
import { PostInputError } from '@/lib/post-policy';
import type { Search } from '../feed-view';
import styles from '../discovery.module.css';
export default async function Companies({searchParams}:{searchParams:Search}){
 const query=new URLSearchParams();for(const[k,v]of Object.entries(await searchParams)){if(Array.isArray(v))for(const x of v)query.append(k,x);else if(v!==undefined)query.set(k,v);}let page;
 try{page=await companyDirectory(query,runtimeDatabaseTarget());}catch(error){if(error instanceof PostInputError)return <div className={styles.page}><h1 className={styles.title}>Companies</h1><p role='alert'>{error.message}</p><Link href='/companies'>Company directory</Link></div>;throw error;}
 const next=new URLSearchParams(query);if(page.nextCursor)next.set('cursor',page.nextCursor);
 return <div className={styles.page}><h1 className={styles.title}>Companies</h1><p className={styles.intro}>An independent, unofficial directory. Listed companies do not endorse, operate or necessarily participate in Unlink.</p><form action='/companies' method='get' className={styles.searchForm}><div className={styles.searchRow}><label>Search companies<input type='search' name='q' defaultValue={query.get('q')??''} maxLength={80}/></label><button className={styles.button}>Search companies</button></div></form>
 {!page.companies.length?<p className={styles.empty} role='status'>{query.get('q')?'No reviewed companies matched. Try different terms.':'No reviewed companies are listed yet.'}</p>:<ol className={styles.results}>{page.companies.map(c=><li key={c.id}><h2><Link href={`/companies/${c.slug}`}>{c.name}</Link></h2>{c.website&&<p>{new URL(c.website).hostname}</p>}{c.industry&&<p>{c.industry}</p>}{c.description&&<p>{c.description}</p>}<p className={styles.metadata}>{c.status==='active'?'Directory entry':c.status} · Source reviewed <time dateTime={c.reviewedAt}>{c.reviewedAt.slice(0,10)}</time></p></li>)}</ol>}
 {page.nextCursor&&<Link rel='next' href={`/companies?${next}`}>More companies</Link>}</div>;
}
