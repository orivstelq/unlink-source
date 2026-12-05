"use client";
import { useEffect,useRef,useState } from "react";
import { SEARCH_TYPES,type SearchType } from "@/types/discovery";
import type { PublicField } from "@/types/fields";
import styles from "../discovery.module.css";
export function DiscoveryFilters({initial,field,fields,format}:{initial:SearchType;field:string|null;fields:PublicField[];format:string|null}){
 const[type,setType]=useState(initial);
 const selector=useRef<HTMLSelectElement>(null);
 useEffect(()=>{
  let frame=0;const restore=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{selector.current?.form?.reset();setType(initial);});};
  const navigation=performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming|undefined;
  if(navigation?.type==="back_forward")restore();
  let locationKey=location.pathname+location.search;
  const historyChanged=()=>{const next=location.pathname+location.search;if(next!==locationKey){locationKey=next;restore();}};
  const pageRestored=(event:PageTransitionEvent)=>{if(event.persisted)restore();};
  window.addEventListener("pageshow",pageRestored);window.addEventListener("popstate",historyChanged);
  return()=>{cancelAnimationFrame(frame);window.removeEventListener("pageshow",pageRestored);window.removeEventListener("popstate",historyChanged);};
 },[initial]);
 return <>{type==='posts'&&<label>Post format<select name="format" defaultValue={format??''}><option value="">All posts</option><option value="field-note">Field Notes</option><option value="crossroads">Crossroads</option></select></label>}<label>Result type<span className={styles.selectControl}><select className={styles.fieldControl} ref={selector} name="type" value={type} onChange={event=>setType(event.target.value as SearchType)}>{SEARCH_TYPES.map(type=><option key={type} value={type}>{type[0].toUpperCase()+type.slice(1)}</option>)}</select></span></label>{(type==="posts"||type==="rooms")&&<label>Field<span className={styles.selectControl}><select className={styles.fieldControl} name="field" defaultValue={field??""}><option value="">All fields</option>{fields.map(item=><option key={item.id} value={item.slug}>{item.name}</option>)}</select></span></label>}</>;
}
