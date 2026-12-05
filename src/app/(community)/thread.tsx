"use client";
import Link from "next/link";
import { useLayoutEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { replyInput } from "@/lib/social-policy";
import {communityTime} from '@/lib/community-time';
import type { Reply } from "@/types/social";
import type { Viewer } from "./community-controls";
import { PostActions } from "./post-actions";
import { InteractionControls } from "./interaction-controls";
import styles from "./community.module.css";
import reading from './reading.module.css';
export function Thread({rootId,replies,viewer,profileId}:{rootId:string;replies:Reply[];viewer:Viewer;profileId?:string}){
 const router=useRouter();const text=useRef<HTMLTextAreaElement>(null),busy=useRef(false),retry=useRef<{payload:string;id:string}|null>(null),notice=useRef<HTMLParagraphElement>(null);
 const[parent,setParent]=useState<Reply|null>(null),[pending,setPending]=useState(false),[refreshing,refresh]=useTransition(),[message,setMessage]=useState('');
 const visibleIds=new Set(replies.map(reply=>reply.id));
 useLayoutEffect(()=>{if(message)notice.current?.focus();},[message]);
 async function submit(event:React.FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy.current)return;const form=event.currentTarget;let input;
  try{input=replyInput({body:new FormData(form).get('body'),...(parent?{parentId:parent.id}:{})});}
  catch(error){setMessage(error instanceof Error?error.message:'Check your reply.');return;}
  const payload=JSON.stringify({body:input.body,...(input.parentId?{parentId:input.parentId}:{})});
  if(!retry.current||retry.current.payload!==payload)retry.current={payload,id:crypto.randomUUID()};
  busy.current=true;setPending(true);setMessage('');
  try{
   const response=await fetch(`/api/posts/${rootId}/replies`,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':retry.current.id},body:payload,signal:AbortSignal.timeout(20000)});
   const result=await response.json();if(!response.ok)throw new Error(result.message??'Reply could not be confirmed. Retry the same text safely.');
   retry.current=null;form.reset();setParent(null);setMessage('Reply published.');refresh(()=>router.refresh());
  }catch(error){setMessage(error instanceof Error?error.message:'Reply could not be confirmed. Retry safely.');}
  finally{busy.current=false;setPending(false);}
 }
 return <section className={reading.thread} aria-labelledby="replies-heading" id="replies"><h2 id="replies-heading">Replies</h2>
  {viewer==='member'?<form className={reading.replyForm} onSubmit={submit} aria-busy={pending||refreshing}>
   <label>{parent?`Reply to @${parent.author?.username}`:'Reply to this post'}<textarea ref={text} name="body" required disabled={pending||refreshing} aria-describedby="reply-limit"/></label>
   <div className={reading.replyFooter}><small id="reply-limit">Up to 2,000 characters.</small><div>{parent&&<button type="button" className={reading.flatButton} disabled={pending||refreshing} onClick={()=>{setParent(null);text.current?.focus();}}>Reply to the post instead</button>}<button className={styles.button} disabled={pending||refreshing}>{pending||refreshing?'Publishing…':'Publish reply'}</button></div></div>
  </form>:<p>{viewer==='guest'?<Link href="/sign-in">Sign in to reply</Link>:viewer==='onboarding'?<Link href="/onboarding">Choose a username to reply</Link>:'Replies are temporarily unavailable.'}</p>}
  <p className={reading.publishStatus} ref={notice} tabIndex={-1} role="status">{message}</p>
  <ol className={reading.replies} aria-label="Thread replies">{replies.map(reply=><li key={reply.id} style={{marginInlineStart:`${(Math.min(3,Math.max(1,reply.depth))-1)*12}px`}}>
   <article id={`reply-${reply.id}`} tabIndex={-1} aria-label={reply.author?`Reply by @${reply.author.username}`:'Unavailable reply'}>
    <div className={reading.metadata}>{reply.author?<Link href={`/u/${reply.author.username.toLowerCase()}`}>@{reply.author.username}</Link>:<span>Reply unavailable</span>}<time dateTime={reply.createdAt}>{communityTime(reply.createdAt)}</time></div>
    {reply.parentId&&<p className={reading.parent}>{visibleIds.has(reply.parentId)?<a href={`#reply-${reply.parentId}`}>Parent reply</a>:<>Reply to an earlier message. <Link href={`/posts/${rootId}#replies`}>First replies</Link></>}</p>}
    <p className={reading.body}>{reply.body}</p>
    {!reply.unavailable&&<div className={reading.actions}><InteractionControls id={reply.id} likeCount={reply.likeCount} liked={reply.liked} saved={reply.saved} viewer={viewer} reply compact/>{viewer==='member'&&<button className={reading.flatButton} aria-label={`Reply to @${reply.author?.username}`} onClick={()=>{setParent(reply);text.current?.focus();}}>Reply</button>}<PostActions postId={reply.id} kind="reply" viewer={viewer} canDelete={profileId===reply.author?.id} compact/></div>}
   </article>
  </li>)}</ol>{!replies.length&&<p>No replies yet.</p>}
 </section>;
}
