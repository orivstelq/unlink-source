'use client';
import {useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {useRouter} from 'next/navigation';
import {INSIDER_CATEGORIES,insiderInput} from '@/lib/insider-policy';
import {InsiderPrivacy} from './privacy';
import styles from '../../(community)/sensitive.module.css';
export function InsiderComposer({context,conversationId,parentId,onPublished}:{context:string;conversationId?:string;parentId?:string;onPublished?:()=>void}){
 const categoryId=useId(),bodyId=useId(),privacyId=useId();const router=useRouter(),form=useRef<HTMLFormElement>(null),notice=useRef<HTMLDivElement>(null),flight=useRef(false),request=useRef<AbortController|null>(null),receipt=useRef<{payload:string;key:string}|null>(null);
 const[pending,setPending]=useState(false),[message,setMessage]=useState(''),[failed,setFailed]=useState(false);
 useEffect(()=>()=>request.current?.abort(),[]);
 useEffect(()=>{const warn=(event:BeforeUnloadEvent)=>{if(form.current?.querySelector<HTMLTextAreaElement>('textarea')?.value){event.preventDefault();}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[]);
 useEffect(()=>{if(failed&&message)notice.current?.focus();},[failed,message]);
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(flight.current)return;setMessage('');setFailed(false);const values=new FormData(event.currentTarget),body=String(values.get('body')??'');let payload:string;
  try{payload=JSON.stringify(insiderInput(conversationId?'reply':'create',conversationId?{body,parentId:parentId??conversationId,privacyAcknowledged:values.get('privacy')==='on'}:{title:values.get('title'),category:values.get('category'),body,privacyAcknowledged:values.get('privacy')==='on'}));}
  catch(error){setFailed(true);setMessage(error instanceof Error?error.message:'Check the discussion fields.');return;}
  if(receipt.current?.payload!==payload)receipt.current={payload,key:crypto.randomUUID()};flight.current=true;setPending(true);request.current=new AbortController();
  try{
   const response=await fetch(conversationId?`/api/insider/${conversationId}/replies`:'/api/insider',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':receipt.current.key,'X-Unlinked-Insider-Context':context},body:payload,signal:AbortSignal.any([request.current.signal,AbortSignal.timeout(30000)])});
   const data=await response.json();if(!response.ok){if(data.contextChanged){form.current?.reset();window.dispatchEvent(new Event('unlinked:session-changed'));}throw new Error(data.message??'Your contribution could not be confirmed.');}
   form.current?.reset();receipt.current=null;if(conversationId){setMessage('Reply published.');onPublished?.();}else router.push(`/insider/${data.conversationId}`);
  }catch(error){if(!request.current?.signal.aborted){setFailed(true);setMessage(error instanceof Error&&error.name!=='TimeoutError'?error.message:'Your contribution could not be confirmed. Keep this form and retry the same submission.');}}
  finally{flight.current=false;setPending(false);}
 }
 return <form method="post" ref={form} onSubmit={submit} className={styles.composer} aria-busy={pending}><InsiderPrivacy/> <div ref={notice} tabIndex={-1} role={failed?'alert':'status'}>{message&&<><p>{message}</p>{failed&&<a href={`#${bodyId}`} onClick={event=>{event.preventDefault();document.getElementById(bodyId)?.focus();}}>Review discussion text</a>}</>}</div>{!conversationId&&<><label>Discussion title<input name="title" required maxLength={150}/></label><label htmlFor={categoryId}>Category</label><select id={categoryId} name="category">{Object.entries(INSIDER_CATEGORIES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></>}
 <label htmlFor={bodyId}>{conversationId?'Your reply':'Your discussion'}</label><textarea id={bodyId} name="body" required maxLength={conversationId?2000:5000} aria-describedby={`${bodyId}-help`}/><small id={`${bodyId}-help`}>Plain text, up to {conversationId?'2,000':'5,000'} characters. Unsent text is not saved. Navigation, signing out or changing accounts may clear it.</small>
 <label className={styles.consent} htmlFor={privacyId}><input id={privacyId} type="checkbox" name="privacy" required/>I understand the privacy risks and have removed identifying and confidential details.</label>
 <button className={styles.button} disabled={pending}>{pending?'Publishing…':conversationId?'Publish reply':'Publish discussion'}</button>
</form>;
}
