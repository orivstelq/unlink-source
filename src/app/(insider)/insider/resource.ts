'use client';
import {useLayoutEffect,useMemo,useSyncExternalStore} from 'react';
const header='X-Unlinked-Insider-Context';
type Snapshot<T>={data?:T;context?:string;error?:string;loading?:boolean;contextChanged?:boolean};
function resource<T>(url:string){
 let snapshot:Snapshot<T>={},context:string|undefined;const listeners=new Set<()=>void>();let controller:AbortController|undefined;let focusTarget:HTMLElement|null=null;
 const emit=()=>listeners.forEach(listener=>listener());
 const load=(clear=false)=>{
  if(clear)focusTarget=null;else if(snapshot.data&&!snapshot.loading){const active=document.activeElement;focusTarget=active instanceof HTMLElement&&active.closest('#app-main')?active:null;}
  controller?.abort();controller=new AbortController();const current=controller;
  snapshot={...(clear?{}:snapshot),error:undefined,loading:true};emit();
  fetch(url,{cache:'no-store',headers:context?{[header]:context}:{},signal:AbortSignal.any([current.signal,AbortSignal.timeout(15000)])}).then(async response=>{
   const value=await response.json();if(current.signal.aborted)return;
   if(!response.ok){focusTarget=null;snapshot={error:typeof value.message==='string'?value.message:'Insider is unavailable.',contextChanged:value.contextChanged===true};emit();return;}
   const received=response.headers.get(header);if(!received)throw new Error('Your sign-in context could not be confirmed. Reload Insider.');
   context=received;snapshot={data:value as T,context};emit();
  }).catch(()=>{if(!current.signal.aborted){focusTarget=null;snapshot={error:'Insider could not be loaded. Check your connection and try again.'};emit();}});
 };
 const refresh=()=>{if(snapshot.contextChanged)context=undefined;load(snapshot.contextChanged);};
 const changed=()=>{context=undefined;load(true);};
 const subscribe=(listener:()=>void)=>{
  listeners.add(listener);refresh();const visible=()=>{if(document.visibilityState==='visible')refresh();};
  let channel:BroadcastChannel|null=null;try{channel=new BroadcastChannel('unlinked:interview-recovery');channel.addEventListener('message',changed);}catch{/* Context preconditions also protect browsers without messaging. */}
  window.addEventListener('unlinked:session-changed',changed);window.addEventListener('focus',refresh);window.addEventListener('pageshow',refresh);document.addEventListener('visibilitychange',visible);
  return()=>{listeners.delete(listener);controller?.abort();snapshot={};context=undefined;focusTarget=null;channel?.close();window.removeEventListener('unlinked:session-changed',changed);window.removeEventListener('focus',refresh);window.removeEventListener('pageshow',refresh);document.removeEventListener('visibilitychange',visible);};
 };
 const restoreFocus=()=>{if(snapshot.loading||!snapshot.data||!focusTarget)return;const target=focusTarget;focusTarget=null;if(document.hasFocus()&&document.activeElement===document.body&&target.isConnected&&target.getClientRects().length)target.focus({preventScroll:true});};
 return {subscribe,getSnapshot:()=>snapshot,refresh,restoreFocus};
}
const empty={};
export function useInsider<T>(url:string){const store=useMemo(()=>resource<T>(url),[url]);const snapshot=useSyncExternalStore(store.subscribe,store.getSnapshot,()=>empty as Snapshot<T>);useLayoutEffect(()=>store.restoreFocus(),[snapshot,store]);return {...snapshot,refresh:store.refresh};}
