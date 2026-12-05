import Link from "next/link";
import { RoomFilters } from "../filters";
import {FollowingRoomList,RoomViews} from "../following";
import { notFound } from "next/navigation";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { fieldDirectory,roomDirectory } from "@/server/db/fields";
import { directoryQuery } from "@/lib/field-policy";
import { PostInputError } from "@/lib/post-policy";
import { CommunityError } from "@/server/community/errors";
import { RefreshFeed } from "../../community-controls";
import type { Search } from "../../feed-view";
import reading from "../../reading.module.css";
import styles from "../../discovery.module.css";
export async function generateMetadata({searchParams}:{searchParams:Search}){return (await searchParams).view==="following"?{robots:{index:false,follow:false}}:{};}
export default async function Rooms({searchParams}:{searchParams:Search}) {
 const query=new URLSearchParams();for(const[key,value]of Object.entries(await searchParams)){if(Array.isArray(value))for(const item of value)query.append(key,item);else if(value!==undefined)query.set(key,value);}
 if(query.get("view")==="following"&&query.getAll("view").length===1){query.delete("view");return <div className={`${reading.roomDirectory} ${styles.page}`}><h1 className={reading.pageTitle}>Rooms</h1><RoomViews following/><FollowingRoomList key={query.toString()} query={query.toString()}/></div>;}
 const target=runtimeDatabaseTarget();let options,result,fields;
 try{options=directoryQuery(query,"rooms");[result,fields]=await Promise.all([roomDirectory(query,target),fieldDirectory(new URLSearchParams({limit:"50"}),target)]);}
 catch(error){if(error instanceof CommunityError&&error.status===404)notFound();if(error instanceof PostInputError)return <div className={styles.page}><h1>Rooms</h1><p role="alert">{error.message}</p><Link href="/rooms">Browse all Rooms</Link></div>;throw error;}
 const choices=fields.items;if(result.field&&!choices.some(field=>field.id===result.field!.id))choices.unshift(result.field);
 const next=new URLSearchParams({q:options.q,limit:String(options.limit)});if(options.field)next.set("field",options.field);if(result.nextCursor)next.set("cursor",result.nextCursor);
 return <div className={`${reading.roomDirectory} ${styles.page}`}><div className={reading.heading}><h1 className={reading.pageTitle}>Rooms</h1><RefreshFeed/></div><p className={reading.description}>Find discussions by profession or topic.</p>
 <RoomViews/>
 <RoomFilters key={JSON.stringify([options.q,options.field])} q={options.q} field={options.field} fields={choices}/>
 {result.field&&<section aria-label="Selected field"><h2>{result.field.name}</h2><p className={styles.summary}>{result.field.description}</p>{!options.q&&!options.cursor&&!result.nextCursor&&result.items.length>0&&result.items.every(room=>room.shared)&&<p className={styles.help}>No field-specific Rooms are open in this field yet. You can browse the shared Rooms below.</p>}</section>}
 <ul className={reading.rooms} aria-label="Open Rooms">{result.items.map(room=><li key={room.id}><h2><Link href={`/rooms/${room.slug}`}>{room.name}</Link></h2><p>{room.description}</p>{room.shared&&<p className={styles.metadata}>Shared across fields</p>}</li>)}</ul>
 {!result.items.length&&<div className={reading.empty}><p role="status">{options.q || options.field ? "No Rooms match these filters." : "No Rooms are open yet."}</p>{(options.q || options.field) && <Link href="/rooms">Clear filters</Link>}</div>}
 <div className={styles.actions}>{result.nextCursor&&<Link rel="next" href={`/rooms?${next}`}>More Rooms</Link>}{result.items.length>0&&(options.field||options.q||options.cursor)&&<Link href="/rooms">Browse all Rooms</Link>}<Link href="/feed">All public posts</Link></div></div>;
}
