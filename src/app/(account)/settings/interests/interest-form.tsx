"use client";
import Link from "next/link";
import {useRef,useState} from "react";
import {usePrivateFields} from "@/components/private-field-resource";
import {FIELD_CONTEXT_HEADER,type OwnFields} from "@/types/private-fields";
import type {PublicField} from "@/types/fields";
import {fieldSelection,MAX_FIELD_SELECTIONS} from "@/lib/private-fields-policy";
import styles from "../../account.module.css";
import local from "./interests.module.css";
type Choices={items:PublicField[];nextCursor:string|null};
export function InterestSettings({initial}:{initial:Choices}){
 const state=usePrivateFields<OwnFields>("/api/me/fields");
 return <>{state.loading&&<p role="status">Loading interests…</p>}{state.error&&<div role="alert"><p>{state.error}</p><button className={styles.button} onClick={()=>void state.refresh()}>Reload interests</button><p><Link href="/sign-in">Sign in</Link></p></div>}
 {state.data&&state.context&&<div hidden={state.loading}><Editor key={state.context} initial={initial} saved={state.data} context={state.context} reload={state.refresh}/></div>}</>;
}
function Editor({initial,saved,context,reload}:{initial:Choices;saved:OwnFields;context:string;reload:()=>Promise<OwnFields|undefined>}){
 const [current,setCurrent]=useState(saved),[selected,setSelected]=useState(saved.fields);
 const [choices,setChoices]=useState<PublicField[]>(initial.items),[cursor,setCursor]=useState<string|null>(initial.nextCursor),[searched,setSearched]=useState("");
 const [saving,setSaving]=useState(false),[pending,setPending]=useState(false),[message,setMessage]=useState(""),[failed,setFailed]=useState(false);
 const search=useRef<HTMLInputElement>(null),notice=useRef<HTMLParagraphElement>(null),busy=useRef(false),generation=useRef(0);
 const stale=saved.version!==current.version;
 const visible=new Map([...choices.map(field=>[field.id,{...field,active:true}] as const),...selected.map(field=>[field.id,field] as const),...saved.fields.map(field=>[field.id,field] as const)]);
 async function find(after?:string){const run=++generation.current;setMessage("");setPending(true);try{const q=after?searched:search.current?.value??"",params=new URLSearchParams({q,limit:"50"});if(after)params.set("cursor",after);const response=await fetch(`/api/fields?${params}`,{cache:"no-store",signal:AbortSignal.timeout(15000)}),value=await response.json();if(run!==generation.current)return;if(!response.ok)throw new Error(value.message??"Fields could not be loaded.");setChoices(after?[...choices,...value.items]:value.items);setCursor(value.nextCursor);setSearched(q);setFailed(false);}catch(error){if(run===generation.current){setFailed(true);setMessage(error instanceof Error?error.message:"Fields could not be loaded.");}}finally{if(run===generation.current)setPending(false);}}
 async function save(event:React.FormEvent){event.preventDefault();if(busy.current||pending||stale)return;busy.current=true;setSaving(true);setPending(true);setMessage("");setFailed(false);
  try{const input=fieldSelection({fieldIds:selected.map(field=>field.id),version:current.version}),response=await fetch("/api/me/fields",{method:"PUT",cache:"no-store",headers:{"Content-Type":"application/json",[FIELD_CONTEXT_HEADER]:context},body:JSON.stringify(input),signal:AbortSignal.timeout(20000)}),value=await response.json();if(!response.ok){if(value.contextChanged)window.dispatchEvent(new Event("unlinked:session-changed"));throw new Error(value.message??"Interests could not be saved. Retry the same choices safely.");}setCurrent(value);setSelected(value.fields);setMessage("Interests saved.");await reload();}
  catch(error){setFailed(true);setMessage(error instanceof Error?error.message:"Interests could not be saved. Retry safely.");}
  finally{busy.current=false;setSaving(false);setPending(false);requestAnimationFrame(()=>notice.current?.focus());}
 }
 return <><div className={local.search}><label>Find fields<input ref={search} disabled={pending} type="search" maxLength={80} onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();void find();}}}/></label><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={pending} onClick={()=>void find()}>{pending&&!saving?"Finding…":"Find fields"}</button><p className={styles.small}>Search or leave blank to browse all fields. Choose up to 30.</p></div>
 <form onSubmit={save} aria-busy={pending}><fieldset className={local.options} disabled={pending}><legend>Fields of interest</legend>{[...visible.values()].map(field=><label key={field.id} className={local.choice}><input type="checkbox" checked={selected.some(item=>item.id===field.id)} disabled={!selected.some(item=>item.id===field.id)&&(!field.active||selected.length>=MAX_FIELD_SELECTIONS)} onChange={event=>setSelected(event.target.checked?[...selected,field]:selected.filter(item=>item.id!==field.id))}/><span>{field.name}{!field.active&&<span className={local.unavailable}> (unavailable; remove before saving)</span>}</span></label>)}</fieldset>
 {!visible.size&&<p>Find fields to choose your interests. No selection is required.</p>}{cursor&&<button type="button" className={`${styles.button} ${styles.secondary}`} disabled={pending} onClick={()=>void find(cursor)}>More fields</button>}
 <p className={styles.small}>{selected.length} selected. Your choices are not shown on your profile or used for Insider.</p>
 {stale&&<p role="alert">Saved interests changed in another view. Your unsaved choices are kept here. Reload before saving.</p>}
 <div className={local.controls}><button className={styles.button} disabled={pending||stale}>{saving?"Saving…":"Save interests"}</button><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={pending||!selected.length} onClick={()=>setSelected([])}>Clear selections</button><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={pending} onClick={async()=>{const data=await reload();if(data){setCurrent(data);setSelected(data.fields);setMessage("Saved interests loaded.");setFailed(false);requestAnimationFrame(()=>notice.current?.focus());}}}>Reload saved interests</button></div></form>
 <p role={failed?"alert":"status"} ref={notice} tabIndex={-1}>{message}</p><p><Link href="/rooms?view=following" prefetch={false}>Browse Following Rooms</Link></p></>;
}
