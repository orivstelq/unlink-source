'use client';
import Image from 'next/image';
import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import type {PostImageInput} from '@/lib/media-policy';
import {IMAGE_LIMITS} from '@/lib/media-policy';
import styles from './community.module.css';
const subscribeReady=()=>()=>{};
type Item={localId:string;file:File;key:string;id?:string;width?:number;height?:number;alt:string;progress:number;pending:boolean;error?:string};
export function ImageAttachments({profileId,onState,onAccountChanged,maxImages=4}:{profileId:string;maxImages?:number;onState:(images:PostImageInput[],busy:boolean)=>void;onAccountChanged:()=>void}){
 const interactive=useSyncExternalStore(subscribeReady,()=>true,()=>false);
 const [items,setItems]=useState<Item[]>([]),[checking,setChecking]=useState(false),[invalid,setInvalid]=useState(false),[selectionError,setSelectionError]=useState('');
 const scope=useRef<HTMLElement>(null),restoreFocus=useRef<HTMLElement|null>(null);
 useLayoutEffect(()=>{if(!checking&&!invalid&&restoreFocus.current){const target=restoreFocus.current;restoreFocus.current=null;if(document.hasFocus()&&document.activeElement===document.body&&target.isConnected&&target.getClientRects().length)target.focus({preventScroll:true});}},[checking,invalid]);
 const imageHeading=useRef<HTMLHeadingElement>(null),removalFocus=useRef(false);
 useLayoutEffect(()=>{if(removalFocus.current){removalFocus.current=false;if(document.hasFocus()&&document.activeElement===document.body)imageHeading.current?.focus();}},[items]);
 const requests=useRef(new Map<string,XMLHttpRequest>()),generation=useRef({value:0,active:false}),removed=useRef(new Set<string>());
 useEffect(()=>{onState(items.filter(i=>i.id).map(i=>({id:i.id!,alt:i.alt})),checking||invalid||items.some(i=>i.pending||!!i.error));},[items,checking,invalid,onState]);
 useEffect(()=>{
  const token=generation.current;token.active=true;
  let alive=true;let controller:AbortController|undefined;
  const clear=()=>{if(!alive)return;token.active=false;token.value++;for(const xhr of requests.current.values())xhr.abort();requests.current.clear();setItems([]);setInvalid(true);onAccountChanged();};
  const check=async()=>{if(document.visibilityState!=='visible')return;const focused=document.activeElement;restoreFocus.current=focused instanceof HTMLElement&&scope.current?.contains(focused)?focused:null;controller?.abort();const current=new AbortController();controller=current;setChecking(true);try{const r=await fetch('/api/me',{cache:'no-store',signal:AbortSignal.any([current.signal,AbortSignal.timeout(10000)])});const value=await r.json();if(alive&&!current.signal.aborted&&(!r.ok||value.id!==profileId))clear();}catch{if(alive&&!current.signal.aborted)clear();}finally{if(alive&&!current.signal.aborted)setChecking(false);}};
  let channel:BroadcastChannel|null=null;try{channel=new BroadcastChannel('unlinked:interview-recovery');channel.addEventListener('message',clear);}catch{/* Every upload/publish also checks the expected profile on the server. */}
  window.addEventListener('unlinked:session-changed',clear);window.addEventListener('focus',check);document.addEventListener('visibilitychange',check);
  const activeRequests=requests.current;
  return()=>{alive=false;token.active=false;token.value++;controller?.abort();for(const xhr of activeRequests.values())xhr.abort();activeRequests.clear();channel?.close();window.removeEventListener('unlinked:session-changed',clear);window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',check);};
 },[profileId,onAccountChanged]);
 function update(id:string,patch:Partial<Item>){setItems(current=>current.map(item=>item.localId===id?{...item,...patch}:item));}
 async function send(item:Item){
  if(!generation.current.active||removed.current.has(item.localId))return;
  const epoch=generation.current.value;update(item.localId,{pending:true,error:undefined});
  try{
   const result=await new Promise<{id:string;width:number;height:number}>((accept,reject)=>{
    const xhr=new XMLHttpRequest();requests.current.set(item.localId,xhr);xhr.open('POST','/api/media');xhr.timeout=30000;xhr.setRequestHeader('Content-Type',item.file.type||'application/octet-stream');xhr.setRequestHeader('Idempotency-Key',item.key);xhr.setRequestHeader('X-Unlinked-Profile',profileId);
    xhr.upload.onprogress=event=>{if(epoch===generation.current.value&&event.lengthComputable)update(item.localId,{progress:Math.round(event.loaded/event.total*100)});};
    xhr.onerror=()=>reject(new Error('Upload could not be confirmed. Retry the same image.'));xhr.ontimeout=xhr.onerror;xhr.onabort=()=>reject(new Error('Upload interrupted.'));
    xhr.onload=()=>{let value;try{value=JSON.parse(xhr.responseText);}catch{reject(new Error('Upload could not be confirmed. Retry safely.'));return;}if(xhr.status<200||xhr.status>=300){if(xhr.status===401||xhr.status===409&&typeof value.message==='string'&&value.message.startsWith('Your sign-in changed'))onAccountChanged();reject(new Error(typeof value.message==='string'?value.message:'This image could not be uploaded.'));}else accept(value);};xhr.send(item.file);
   });
   if(epoch===generation.current.value)update(item.localId,{...result,progress:100,error:undefined});
  }catch(error){if(epoch===generation.current.value)update(item.localId,{error:error instanceof Error?error.message:'Upload failed.'});}
  finally{requests.current.delete(item.localId);if(epoch===generation.current.value)update(item.localId,{pending:false});}
 }
 async function remove(item:Item){removed.current.add(item.localId);removalFocus.current=true;requests.current.get(item.localId)?.abort();setItems(current=>current.filter(i=>i.localId!==item.localId));if(item.id)await fetch(`/api/media/${item.id}`,{method:'DELETE',headers:{'Content-Type':'application/json','X-Unlinked-Profile':profileId},body:'{}'}).catch(()=>undefined);}
 return <section ref={scope} aria-labelledby="images-label"><h3 id="images-label" ref={imageHeading} tabIndex={-1}>Images (optional)</h3><p>Up to {maxImages} JPEG, PNG or WebP images, 5 MiB each. Unused uploads expire after an hour. Images are public under your username. Metadata is removed, but visible people, text and places can reveal identity. Avoid private or confidential material.</p>
 {checking&&<p role="status">Checking your sign-in before showing uploads…</p>}{invalid&&<p role="alert">Your sign-in changed or could not be confirmed. Reload before uploading.</p>}
 <div hidden={checking||invalid}><label>Add images<input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!interactive||items.length>=maxImages||items.some(i=>i.pending)} onChange={async event=>{
  const files=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';setSelectionError('');
  if(items.length+files.length>maxImages){setSelectionError(`Choose at most ${maxImages} images in total.`);return;}
  if(files.some(file=>!file.size||file.size>IMAGE_LIMITS.bytes)){setSelectionError('Each image must contain at most 5 MiB.');return;}
  const additions=files.map(file=>({file,localId:crypto.randomUUID(),key:crypto.randomUUID(),alt:'',progress:0,pending:true}));setItems(current=>[...current,...additions]);const epoch=generation.current.value;for(const item of additions){if(epoch!==generation.current.value||!generation.current.active)break;await send(item);}
 }}/></label><p role="alert">{selectionError}</p><ol className={styles.uploads}>{items.map((item,index)=><li key={item.localId}><p>Image {index+1}</p>{item.id&&<Image src={`/api/media/${item.id}/preview`} alt={`Preview of image ${index+1}`} width={item.width!} height={item.height!} unoptimized/>}
 <label>Description for image {index+1}<input value={item.alt} maxLength={300} onChange={event=>update(item.localId,{alt:event.target.value})} disabled={item.pending} aria-describedby="image-alt-help"/></label>
 {item.pending?<><progress value={item.progress} max={100} aria-label={`Upload progress for image ${index+1}`}/><p role="status">{item.progress===100?'Processing image…':`Uploading image ${index+1}… ${item.progress}%`}</p></>:item.error?<><p role="alert">{item.error}</p><button type="button" className={`${styles.button} ${styles.secondary}`} onClick={()=>void send(item)}>Retry image {index+1}</button></>:<p role="status">Image {index+1} ready.</p>}
 <button type="button" className={`${styles.button} ${styles.secondary}`} onClick={()=>void remove(item)}>Remove image {index+1}</button></li>)}</ol><small id="image-alt-help">Describe what matters in each image in 1–300 characters for readers who cannot see it. Descriptions are public too.</small></div></section>;
}
