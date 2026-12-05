import Link from "next/link";
import { notFound } from "next/navigation";
import { fieldDirectory,activeField } from "@/server/db/fields";
import { CommunityError } from "@/server/community/errors";
import { DiscoveryFilters } from "./filters";
import { discover } from "@/server/db/discovery";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { discoveryQuery } from "@/lib/discovery-policy";
import { PostInputError } from "@/lib/post-policy";
import { loopDiscoveryView } from "@/lib/discussion-policy";
import { OpenLoopHighlights } from "./open-loops";
import type { Search } from "../feed-view";
import styles from "../discovery.module.css";
export default async function Explore({searchParams}:{searchParams:Search}){
 const query=new URLSearchParams();for(const[key,value]of Object.entries(await searchParams)){if(Array.isArray(value))for(const item of value)query.append(key,item);else if(value!==undefined)query.set(key,value);}
 let options;let page;let view;try{
  if(query.getAll("view").length>1)throw new PostInputError("Choose one discovery view.");
  view=loopDiscoveryView(query.get("view"));query.delete("view");
  options=discoveryQuery(query);
  if(view&&query.size)throw new PostInputError("Open Loops views are separate from search results.");
  page=await discover(query,runtimeDatabaseTarget());
 }catch(error){if(error instanceof CommunityError&&error.status===404)notFound();if(error instanceof PostInputError)return <div className={styles.page}><h1 className={styles.title}>Explore</h1><p role="alert">{error.message}</p><Link href="/explore">Start a new search</Link></div>;throw error;}
 const fields=(await fieldDirectory(new URLSearchParams({limit:"50"}),runtimeDatabaseTarget())).items;
 if(options.field&&!fields.some(field=>field.slug===options.field)){const selected=await activeField(options.field,runtimeDatabaseTarget());if(selected)fields.unshift(selected);}
 const next=new URLSearchParams({q:options.q,type:options.type,limit:String(options.limit)});if(options.format)next.set("format",options.format);if(options.field)next.set("field",options.field);if(page.nextCursor)next.set("cursor",page.nextCursor);
 return <div className={styles.page}><h1 className={styles.title}>Explore</h1><p className={styles.intro}>Search discussions, profiles, Rooms, fields, and companies.</p><form action="/explore" method="get" className={styles.searchForm}><div className={styles.searchRow}><label>Search public conversations<input type="search" name="q" defaultValue={options.q} maxLength={80} aria-describedby="search-help"/></label><DiscoveryFilters key={`${options.type}:${options.field??""}`} initial={options.type} format={options.format} field={options.field} fields={fields}/><button className={styles.button}>Search</button></div><p id="search-help" className={styles.help}>Search up to eight words. Avoid entering private information.</p></form>
 {!options.q?<p className={styles.empty}>Enter a few words to search.</p>:!page.results.length?<p className={styles.empty} role="status">No public {options.type} matched “{options.q}”. Try fewer or different terms.</p>:<><h2 className={styles.resultHeading}>Matching {options.type}</h2><ol className={styles.results} aria-label="Search results">{page.results.map(result=><li key={result.id}><p className={styles.metadata}>{{posts:"Post",profiles:"Profile",rooms:"Room",companies:"Company",fields:"Field"}[result.type]}</p><h2><Link href={result.url}>{result.type==="profiles"?`@${result.title}`:result.title}</Link></h2><p className={styles.summary}>{result.summary}</p></li>)}</ol></>}
 {options.q&&options.type==="posts"&&!page.results.length&&<nav aria-label="Search alternatives" className={styles.actions}><Link href={`/explore?${new URLSearchParams({q:options.q,type:"fields"})}`}>Search fields for “{options.q}”</Link><Link href="/rooms">Browse Rooms</Link></nav>}
 {page.nextCursor&&<Link rel="next" href={`/explore?${next}`}>More results</Link>}
 {!options.q && <OpenLoopHighlights view={view ?? "pending"}/>}
 </div>;
}
