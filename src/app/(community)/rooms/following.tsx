"use client";
import Link from "next/link";
import {usePrivateFields} from "@/components/private-field-resource";
import type {FollowingRooms} from "@/types/private-fields";
import {RoomFilters} from "./filters";
import reading from "../reading.module.css";
import styles from "../discovery.module.css";
export function RoomViews({following=false}:{following?:boolean}){return <nav aria-label="Room discovery" className={`${styles.actions} ${styles.viewNavigation}`}><Link href="/rooms" aria-current={!following?"page":undefined}>All</Link><Link href="/rooms?view=following" prefetch={false} aria-current={following?"page":undefined}>Following</Link><Link href="/settings/interests" prefetch={false}>Private interests</Link></nav>;}
export function FollowingRoomList({query}:{query:string}){
 const state=usePrivateFields<FollowingRooms>(`/api/me/rooms${query?"?"+query:""}`),params=new URLSearchParams(query),next=new URLSearchParams(params);next.set("view","following");if(state.data?.nextCursor)next.set("cursor",state.data.nextCursor);
 return <><RoomFilters q={params.get("q")??""} field={null} fields={[]} following/>
 {state.loading&&<p role="status">Loading Following Rooms…</p>}{state.error&&<div role="alert"><p>{state.error}</p><button className={styles.button} onClick={()=>void state.refresh()}>Reload Following</button><p><Link href="/rooms?view=following">Start from the first page</Link> · <Link href="/sign-in">Sign in</Link></p></div>}
 {state.data&&<div hidden={state.loading}>{!state.data.hasFields?<p>No active interests selected. <Link href="/settings/interests" prefetch={false}>Choose fields</Link> or <Link href="/rooms">browse all Rooms</Link>.</p>:<><p className={styles.help}>Open Rooms from your private interests, including shared Rooms. No automatic Room subscriptions.</p><ul className={reading.rooms} aria-label="Following Rooms">{state.data.items.map(room=><li key={room.id}><h2><Link href={`/rooms/${room.slug}`}>{room.name}</Link></h2><p>{room.description}</p>{room.shared&&<p className={styles.metadata}>Shared across fields</p>}</li>)}</ul>{!state.data.items.length&&<p role="status">No Rooms match this search. Try fewer terms or browse All.</p>}{state.data.nextCursor&&<Link rel="next" href={`/rooms?${next}`} prefetch={false}>More Following Rooms</Link>}</>}</div>}</>;
}
