'use client';
import {useEffect,useRef,useState,useSyncExternalStore,type FormEvent,type ReactNode} from 'react';
import {useRouter} from 'next/navigation';
import {activePublicProfile,subscribeInterviewOwner,interviewOwnerSnapshot,serverInterviewOwner} from '@/lib/interview-recovery-client';
import type {Shelf,ShelfCommand} from '@/lib/shelf-policy';
import type {SavedEntry} from '@/types/social';
import styles from '../community.module.css';
import formStyles from '../interviews/interviews.module.css';
export function ShelfBoundary({owner,children}:{owner:string;children:ReactNode}){
 const observed=useSyncExternalStore(subscribeInterviewOwner,interviewOwnerSnapshot,serverInterviewOwner),[ready,setReady]=useState(false);
 useEffect(()=>{let active=true,sequence=0;const check=()=>{const request=++sequence;setReady(false);void activePublicProfile().then(value=>{if(active&&request===sequence)setReady(value===owner);}).catch(()=>{});};check();window.addEventListener('focus',check);window.addEventListener('pageshow',check);window.addEventListener('unlinked:session-changed',check);return()=>{active=false;window.removeEventListener('focus',check);window.removeEventListener('pageshow',check);window.removeEventListener('unlinked:session-changed',check);};},[owner]);
 if(!ready||observed!==owner)return <p role="status">Checking your private collection. <a href="/saved">Reload Saved</a></p>;
 return children;
}
function useShelfMutation(owner:string){
 const router=useRouter(),busy=useRef(false),retry=useRef<{body:string;key:string}|null>(null),notice=useRef<HTMLParagraphElement>(null);
 const [pending,setPending]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{if(message&&!pending)notice.current?.focus();},[message,pending]);
 async function save(command:ShelfCommand){if(busy.current)return;busy.current=true;setPending(true);setMessage('');try{
  if(await activePublicProfile()!==owner)throw Error('Your account changed. Reload Saved.');
  const body=JSON.stringify(command);if(retry.current?.body!==body)retry.current={body,key:crypto.randomUUID()};
  const r=await fetch('/api/me/shelves',{method:'POST',headers:{'content-type':'application/json','idempotency-key':retry.current.key,'x-unlinked-profile':owner},body,signal:AbortSignal.timeout(15000)});const result=await r.json();if(!r.ok)throw Error(result.message??'Your change could not be confirmed. Keep this form and retry.');
  retry.current=null;setMessage('Saved.');if(command.action==='delete'&&new URL(location.href).searchParams.get('shelf')===command.target)router.replace('/saved');else router.refresh();
 }catch(error){setMessage(error instanceof Error?error.message:'Your change could not be confirmed. Retry the same operation.');}finally{busy.current=false;setPending(false);}}
 return {save,pending,feedback:<p ref={notice} tabIndex={-1} role="status">{pending?'Saving…':message}</p>};
}
export function ShelfManager({owner,shelves}:{owner:string;shelves:Shelf[]}){
 const {save,pending,feedback}=useShelfMutation(owner);
 function create(event:FormEvent<HTMLFormElement>){event.preventDefault();const data=new FormData(event.currentTarget);void save({action:'create',target:null,expectedVersion:0,input:{name:String(data.get('name')??''),description:String(data.get('description')??'')}});}
 return <section aria-label="Career Shelves"><h2>Career Shelves</h2><p>Private collections. Deleting a shelf keeps its saved posts.</p>
 <details><summary>Create a shelf</summary><form className={formStyles.form} onSubmit={create}><label htmlFor="shelf-name">Shelf name</label><input id="shelf-name" name="name" required maxLength={80}/><label htmlFor="shelf-description">Description (optional)</label><input id="shelf-description" name="description" maxLength={240}/><button className={styles.button} disabled={pending}>Create shelf</button></form></details>
 {shelves.map(shelf=><details key={shelf.id}><summary>Manage {shelf.name}</summary><form key={shelf.version} className={formStyles.form} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void save({action:'update',target:shelf.id,expectedVersion:shelf.version,input:{name:String(data.get('name')??''),description:String(data.get('description')??'')}});}}><label htmlFor={`shelf-${shelf.id}`}>Shelf name</label><input id={`shelf-${shelf.id}`} name="name" required maxLength={80} defaultValue={shelf.name}/><label htmlFor={`description-${shelf.id}`}>Description (optional)</label><input id={`description-${shelf.id}`} name="description" maxLength={240} defaultValue={shelf.description}/><div className={styles.tools}><button className={styles.button} disabled={pending}>Save shelf</button><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={pending} onClick={()=>{if(window.confirm('Delete this shelf? Its posts will stay saved.'))void save({action:'delete',target:shelf.id,expectedVersion:shelf.version,input:{}});}}>Delete shelf</button></div></form></details>)}{feedback}</section>;
}
export function ShelfItem({owner,entry,shelves}:{owner:string;entry:SavedEntry;shelves:Shelf[]}){
 const {save,pending,feedback}=useShelfMutation(owner);
 return <details><summary>Organize saved item</summary><form key={`${entry.token}:${entry.version}`} className={formStyles.form} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void save({action:'item',target:entry.id,expectedVersion:entry.version??0,input:{token:entry.token,shelfId:data.get('shelf')||null,note:String(data.get('note')??'')}});}}><label htmlFor={`item-shelf-${entry.id}`}>Shelf</label><select id={`item-shelf-${entry.id}`} name="shelf" defaultValue={entry.shelfId??''}><option value="">No shelf</option>{shelves.map(shelf=><option key={shelf.id} value={shelf.id}>{shelf.name}</option>)}</select><label htmlFor={`note-${entry.id}`}>Private note</label><textarea id={`note-${entry.id}`} name="note" rows={3} maxLength={1000} defaultValue={entry.note??''} aria-describedby={`note-hint-${entry.id}`}/><small id={`note-hint-${entry.id}`}>Private to your account. Up to 1,000 characters. Clear it and save to remove.</small><button className={styles.button} disabled={pending}>Save organization</button></form>{feedback}</details>;
}
