"use client";
import Link from "next/link";
import { useEffect,useRef } from "react";
import type { PublicField } from "@/types/fields";
import styles from "../discovery.module.css";
export function RoomFilters({q,field,fields,following=false}:{q:string;field:string|null;fields:PublicField[];following?:boolean}){
 const form=useRef<HTMLFormElement>(null);
 useEffect(()=>{
  // History restores native selections after popstate; reset on the next frame.
  let frame=0;const restore=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>form.current?.reset());};
  const navigation=performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming|undefined;
  if(navigation?.type==="back_forward")restore();
  let locationKey=location.pathname+location.search;
  const historyChanged=()=>{const next=location.pathname+location.search;if(next!==locationKey){locationKey=next;restore();}};
  const pageRestored=(event:PageTransitionEvent)=>{if(event.persisted)restore();};
  window.addEventListener("pageshow",pageRestored);window.addEventListener("popstate",historyChanged);
  return()=>{cancelAnimationFrame(frame);window.removeEventListener("pageshow",pageRestored);window.removeEventListener("popstate",historyChanged);};
 },[]);
 return <form ref={form} action="/rooms" method="get" className={styles.searchForm}>{following&&<input type="hidden" name="view" value="following"/>}<div className={styles.searchRow}><label>{following?"Search Following Rooms":"Search Rooms"}<input name="q" type="search" maxLength={80} defaultValue={q}/></label>{!following&&<label>Field<span className={styles.selectControl}><select className={styles.fieldControl} name="field" defaultValue={field??""}><option value="">All fields</option>{fields.map(item=><option key={item.id} value={item.slug}>{item.name}</option>)}</select></span></label>}<button className={styles.button}>Find Rooms</button></div>{!following&&<p className={styles.help}>Shared Rooms are available across fields. <Link href="/explore?type=fields">Search field names</Link></p>}</form>;
}
