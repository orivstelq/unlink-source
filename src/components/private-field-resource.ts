"use client";
import {useLayoutEffect,useMemo,useSyncExternalStore} from "react";
import {FIELD_CONTEXT_HEADER} from "@/types/private-fields";
type Snapshot<T>={data?:T;context?:string;error?:string;loading?:boolean;contextChanged?:boolean};
function resource<T>(url:string,header:string){
 let snapshot:Snapshot<T>={},context:string|undefined,controller:AbortController|undefined,focus:HTMLElement|null=null;
 const listeners=new Set<()=>void>(),emit=()=>listeners.forEach(listener=>listener());
 async function load(clear=false):Promise<T|undefined>{
  if(clear)focus=null;else if(!snapshot.loading){const node=document.activeElement;focus=node instanceof HTMLElement&&node.closest("#app-main")?node:null;}
  controller?.abort();controller=new AbortController();const current=controller;
  snapshot={...(clear?{}:snapshot),loading:true,error:undefined};emit();
  try{const response=await fetch(url,{cache:"no-store",headers:context?{[header]:context}:{},signal:AbortSignal.any([current.signal,AbortSignal.timeout(15000)])}),value=await response.json();if(current.signal.aborted)return;
   if(!response.ok){snapshot={error:value.message??"Private discovery is unavailable.",contextChanged:value.contextChanged===true};focus=null;emit();return;}
   const received=response.headers.get(header);if(!received)throw new Error();context=received;snapshot={data:value as T,context};emit();return value as T;
  }catch{if(!current.signal.aborted){focus=null;snapshot={error:"Private discovery could not be loaded. Check your connection and retry."};emit();}}
 }
 const refresh=()=>{if(snapshot.contextChanged)context=undefined;return load(snapshot.contextChanged);};
 const changed=()=>{context=undefined;void load(true);};
 const mask=()=>{controller?.abort();snapshot={};focus=null;emit();};
 const subscribe=(listener:()=>void)=>{
  listeners.add(listener);void refresh();const visible=()=>{if(document.visibilityState==="visible")void refresh();else mask();};
  const focused=()=>{void refresh();};let channel:BroadcastChannel|undefined;
  try{channel=new BroadcastChannel("unlinked:interview-recovery");channel.addEventListener("message",changed);}catch{/* Live context checks remain mandatory without messaging. */}
  window.addEventListener("unlinked:session-changed",changed);window.addEventListener("focus",focused);window.addEventListener("pageshow",focused);window.addEventListener("pagehide",mask);document.addEventListener("visibilitychange",visible);
  return()=>{listeners.delete(listener);controller?.abort();snapshot={};context=undefined;focus=null;channel?.close();window.removeEventListener("unlinked:session-changed",changed);window.removeEventListener("focus",focused);window.removeEventListener("pageshow",focused);window.removeEventListener("pagehide",mask);document.removeEventListener("visibilitychange",visible);};
 };
 const restoreFocus=()=>{if(snapshot.loading||!snapshot.data||!focus)return;const node=focus;focus=null;if(document.hasFocus()&&document.activeElement===document.body&&node.isConnected&&node.getClientRects().length)node.focus({preventScroll:true});};
 return {subscribe,getSnapshot:()=>snapshot,refresh,restoreFocus};
}
const empty={};
export function usePrivateFields<T>(url:string,header=FIELD_CONTEXT_HEADER){const store=useMemo(()=>resource<T>(url,header),[url,header]);const snapshot=useSyncExternalStore(store.subscribe,store.getSnapshot,()=>empty as Snapshot<T>);useLayoutEffect(()=>store.restoreFocus(),[snapshot,store]);return {...snapshot,refresh:store.refresh};}
