'use client';
import Link from 'next/link';
import {useEffect,useRef,useState,useSyncExternalStore,type FormEvent} from 'react';
import {FOLLOW_UP_OUTCOMES,CAREER_STAGES,validateStructuredInput,type StructuredKind,type StructuredEditContext} from '@/lib/structured-post-policy';
import {activePublicProfile,subscribeInterviewOwner,interviewOwnerSnapshot,serverInterviewOwner,interviewGenerationSnapshot,serverInterviewGeneration} from '@/lib/interview-recovery-client';
import type {PublicRoom} from '@/types/public';
import type {PublicField} from '@/types/fields';
import styles from './interviews/interviews.module.css';
import common from './community.module.css';
import structuredStyles from './structured-posts.module.css';
export function StructuredComposer({rooms,fields,owner,username,edit,selected,kind='field-note'}:{kind?:StructuredKind;rooms:PublicRoom[];fields:PublicField[];owner:string;username:string;edit?:StructuredEditContext;selected?:string}){
 const form=useRef<HTMLFormElement>(null),notice=useRef<HTMLParagraphElement>(null),busy=useRef(false),dirty=useRef(false),retry=useRef<{input:string;key:string}|null>(null);
 const [access,setAccess]=useState<'checking'|'ready'|'changed'|'unavailable'>('checking'),[pending,setPending]=useState(false),[message,setMessage]=useState(''),[conflict,setConflict]=useState(false),[saved,setSaved]=useState<string|null>(null),[epoch,setEpoch]=useState<number|null>(null);
 const observed=useSyncExternalStore(subscribeInterviewOwner,interviewOwnerSnapshot,serverInterviewOwner),generation=useSyncExternalStore(subscribeInterviewOwner,interviewGenerationSnapshot,serverInterviewGeneration),initial=useRef<number|null>(null);
 const data=edit?.input,format=data?.kind??kind,isNote=format==='field-note',label=isNote?'Field Note':'Crossroads';
 const note=data?.kind==='field-note'?data.fieldNote:undefined,decision=data?.kind==='crossroads'?data.crossroads:undefined,meta=note??decision;
 const [includeFollowUp,setIncludeFollowUp]=useState(Boolean(decision?.followUp));
 const [choices,setChoices]=useState(decision?.choices??[{name:'',tradeoffs:''},{name:'',tradeoffs:''}]);
 const changed=access==='changed'||observed!==undefined&&observed!==owner||epoch!==null&&epoch!==generation;
 async function check(){try{const current=await activePublicProfile();if(current!==owner){dirty.current=false;setAccess('changed');return false;}if(initial.current===null){initial.current=interviewGenerationSnapshot();setEpoch(initial.current);}if(initial.current!==interviewGenerationSnapshot()){dirty.current=false;setAccess('changed');return false;}setAccess('ready');return true;}catch{setAccess('unavailable');return false;}}
 useEffect(()=>{
  let active=true;
  const verify=async()=>{try{const current=await activePublicProfile();if(!active)return;if(initial.current===null){initial.current=interviewGenerationSnapshot();setEpoch(initial.current);}if(current!==owner||initial.current!==interviewGenerationSnapshot()){dirty.current=false;setAccess('changed');}else setAccess('ready');}catch{if(active)setAccess('unavailable');}};
  const focus=()=>{if(document.visibilityState==='visible')void verify();};void verify();
  window.addEventListener('focus',focus);window.addEventListener('pageshow',focus);window.addEventListener('unlinked:session-changed',focus);document.addEventListener('visibilitychange',focus);
  const unload=(event:BeforeUnloadEvent)=>{if(dirty.current){event.preventDefault();event.returnValue='';}};
  const leave=(event:MouseEvent)=>{if(!dirty.current||event.defaultPrevented||!(event.target instanceof Element))return;const link=event.target.closest('a[href]');if(link&&!link.getAttribute('href')?.startsWith('#')&&!window.confirm('You have unsaved changes. Leave without saving?')){event.preventDefault();event.stopPropagation();}};
  window.addEventListener('beforeunload',unload);document.addEventListener('click',leave,true);
  return()=>{active=false;window.removeEventListener('focus',focus);window.removeEventListener('pageshow',focus);window.removeEventListener('unlinked:session-changed',focus);document.removeEventListener('visibilitychange',focus);window.removeEventListener('beforeunload',unload);document.removeEventListener('click',leave,true);};
 },[owner]);
 useEffect(()=>{if(message&&!pending)notice.current?.focus();},[message,pending]);
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy.current||changed)return;const values=new FormData(event.currentTarget);busy.current=true;setPending(true);setMessage('');setConflict(false);
  try{
   if(!await check())return;
   const text=(key:string)=>String(values.get(key)??''),optional=(key:string)=>text(key)||null;
   const fields=isNote?{fieldId:optional('fieldId'),context:optional('context'),careerStage:optional('careerStage'),surprise:optional('surprise'),misconceptions:optional('misconceptions'),wishKnown:optional('wishKnown'),advice:optional('advice')}:{fieldId:optional('fieldId'),choices:choices.map((_,index)=>({name:text(`choice${index}Name`),tradeoffs:text(`choice${index}Tradeoffs`)})),question:optional('question'),...(edit&&(values.has('hasFollowUp')||Object.hasOwn(decision??{},'followUp'))?{followUp:values.has('hasFollowUp')?{outcome:optional('followUpOutcome'),narrative:text('followUpNarrative')}:null}:{})};
   const input=validateStructuredInput({kind:format,roomSlug:edit?data!.roomSlug:text('roomSlug'),title:text('title'),body:text('body'),[isNote?'fieldNote':'crossroads']:fields});
   if(!values.has('privacy'))throw Error('Review the privacy reminder before publishing.');
   const {roomSlug,...mutable}=input;void roomSlug;
   const body=JSON.stringify(edit?{...mutable,expectedVersion:edit.version}:input);
   if(retry.current?.input!==body)retry.current={input:body,key:crypto.randomUUID()};
   const response=await fetch(edit?`/api/posts/${edit.id}`:'/api/posts',{method:edit?'PUT':'POST',headers:{'content-type':'application/json','idempotency-key':retry.current.key},body,signal:AbortSignal.timeout(20000)});
   const result=await response.json();if(!response.ok){setConflict(response.status===409);throw Error(result.message??'The save could not be confirmed. Keep this form and retry.');}
   dirty.current=false;setSaved(result.post.id);setMessage(edit?(result.currentVersion!==result.appliedVersion?'This save was recorded earlier; newer changes exist. Open the latest post.':result.changed?'Changes saved.':'No changes to save.'):`${label} published.`);
  }catch(error){setMessage(error instanceof TypeError||error instanceof Error&&['AbortError','TimeoutError'].includes(error.name)?'The save could not be confirmed. Keep this form and retry the same submission.':error instanceof Error?error.message:'The save could not be confirmed. Keep this form and retry.');}
  finally{busy.current=false;setPending(false);}
 }
 if(changed)return <p role="status">Your account changed or signed out. This form is no longer available. <a href={edit?`/posts/${edit.id}/edit`:`/posts/new?kind=${format}`}>Reload to continue</a></p>;
 if(access!=='ready')return <div role="status"><p>{access==='checking'?'Checking your account…':'Account services are unavailable. Your form is paused.'}</p>{access==='unavailable'&&<button type="button" className={common.button} onClick={()=>void check()}>Retry account check</button>}</div>;
 return <form ref={form} method="post" noValidate autoComplete="off" className={`${styles.form} ${structuredStyles.form}`} aria-busy={pending} onChange={()=>{dirty.current=true;}} onSubmit={submit}>
 <p>Posting publicly as @{username}. This is separate from private Insider conversations.</p>
 <p ref={notice} tabIndex={-1} role={saved?'status':'alert'}>{message}</p>
 {saved?<p><Link href={`/posts/${saved}`}>Open your {label}</Link></p>:<>
 <fieldset disabled={pending}><legend>{edit?`Edit ${label}`:label}</legend>
 {edit?<p>Room: {rooms.find(room=>room.slug===data!.roomSlug)?.name??data!.roomSlug}</p>:<><label htmlFor="structured-room">Room</label><select id="structured-room" name="roomSlug" defaultValue={selected??rooms.find(room=>room.slug==='waiting-room')?.slug??rooms[0]?.slug}>{rooms.map(room=><option key={room.id} value={room.slug}>{room.name}</option>)}</select></>}
 <label htmlFor="structured-title">{isNote?'Title':'Decision title'}</label><input id="structured-title" name="title" maxLength={300} required defaultValue={data?.title}/>
 <label htmlFor="structured-body">{isNote?'What the work is like':'Context and priorities'}</label><textarea id="structured-body" name="body" rows={7} required defaultValue={data?.body}/>
 <p>Up to 150 characters for the title and 3,000 for the narrative.</p>
 {!isNote&&<section aria-label="Decision choices" className={structuredStyles.choices}>
 <h2>Choices and trade-offs</h2><p>Include two to four choices. Names: up to 80 characters. Trade-offs: up to 600 each.</p>
 {choices.map((choice,index)=><div key={index}>
  <label htmlFor={`choice${index}Name`}>Choice {index+1} name</label><input id={`choice${index}Name`} name={`choice${index}Name`} required defaultValue={choice.name}/>
  <label htmlFor={`choice${index}Tradeoffs`}>Choice {index+1} trade-offs</label><textarea id={`choice${index}Tradeoffs`} name={`choice${index}Tradeoffs`} rows={3} required defaultValue={choice.tradeoffs}/>
 </div>)}
 <div className={structuredStyles.actions}><button type="button" className={`${common.button} ${common.secondary}`} disabled={choices.length>=4} onClick={()=>{dirty.current=true;setChoices([...choices,{name:'',tradeoffs:''}]);}}>Add choice</button><button type="button" className={`${common.button} ${common.secondary}`} disabled={choices.length<=2} onClick={()=>{const values=new FormData(form.current!),index=choices.length-1;if((values.get(`choice${index}Name`)||values.get(`choice${index}Tradeoffs`))&&!window.confirm('Remove the last choice? Its unsaved text will be discarded.'))return;dirty.current=true;setChoices(choices.slice(0,-1));}}>Remove last choice</button></div>
 </section>}
 {!isNote&&edit&&<section aria-label="Author Follow-Up" id="follow-up" tabIndex={-1}><h2>Update from the original author</h2><p>Optional and public. Share what happened without personal or confidential details. Uncheck and save to retract your current update. Reported versions may remain as private moderation evidence.</p><label className={styles.checkLabel}><input type="checkbox" name="hasFollowUp" checked={includeFollowUp} onChange={event=>setIncludeFollowUp(event.target.checked)}/>Include a public Follow-Up</label>
 <div hidden={!includeFollowUp}><label htmlFor="follow-up-outcome">Self-reported update</label><select id="follow-up-outcome" name="followUpOutcome" defaultValue={decision?.followUp?.outcome??''}><option value="">No outcome specified</option>{Object.entries(FOLLOW_UP_OUTCOMES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select><label htmlFor="follow-up-narrative">Update context (optional)</label><textarea id="follow-up-narrative" name="followUpNarrative" rows={4} defaultValue={decision?.followUp?.narrative??''} aria-describedby="follow-up-limit"/><small id="follow-up-limit">Up to 1,000 characters. An outcome or some context is required. This is your experience, not verified evidence.</small></div>
 </section>}
 <details className={structuredStyles.reflections} open={Boolean(edit)}><summary>{isNote?'Optional context and reflections':'Optional field tag and question'}</summary>
 <label htmlFor="structured-field">Public field tag</label><select id="structured-field" name="fieldId" defaultValue={meta?.fieldId??''}><option value="">No field tag</option>{meta?.fieldId&&!fields.some(field=>field.id===meta.fieldId)&&<option value={meta.fieldId}>Previous tag unavailable: choose another or remove</option>}{fields.map(field=><option key={field.id} value={field.id}>{field.name}</option>)}</select><p>A tag describes this contribution, not your profession. It must fit the selected Room.</p>
 {isNote?<>
 <label htmlFor="structured-context">Work context</label><input id="structured-context" name="context" defaultValue={note?.context??''}/><small>Up to 80 characters. An employer is not required.</small>
 <label htmlFor="structured-stage">Career stage</label><select id="structured-stage" name="careerStage" defaultValue={note?.careerStage??''}><option value="">Not specified</option>{Object.entries(CAREER_STAGES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
 {([['surprise','What surprised you'],['misconceptions','Common misconceptions'],['wishKnown','What you wish you knew'],['advice','Advice for newcomers']] as const).map(([key,label])=><div key={key}><label htmlFor={`structured-${key}`}>{label}</label><textarea id={`structured-${key}`} name={key} rows={3} aria-describedby={`${key}-hint`} defaultValue={note?.[key]??''}/><small id={`${key}-hint`}>Optional, up to 600 characters.</small></div>)}
 </>:<><label htmlFor="crossroads-question">Constraints or question</label><textarea id="crossroads-question" name="question" rows={3} defaultValue={decision?.question??''}/><small>Optional, up to 800 characters. Ask for experience, not a guaranteed outcome.</small></>}
 </details></fieldset>
 <p id="structured-privacy">Your username and this {isNote?'self-reported experience':'personal decision'} will be public. Writing and context can identify you. Avoid real names, private contacts, precise incidents, patient/client details and confidential information.</p>
 <label className={styles.checkLabel}><input name="privacy" type="checkbox" required aria-describedby="structured-privacy"/>I reviewed this for personal and confidential information and understand it will be public.</label>
 <p>No draft is stored. Link navigation and closing this page warn about unsaved changes. Back/Forward may discard text.</p>
 <div className={structuredStyles.actions}><button className={common.button} disabled={pending||conflict}>{pending?'Saving…':edit?'Save changes':`Publish ${label}`}</button><Link href={edit?`/posts/${edit.id}`:'/feed'}>Cancel</Link></div>
 {conflict&&<p role="status">Your text remains here. Open <a href={edit?`/posts/${edit.id}/edit`:`/posts/new?kind=${format}`} target="_blank" rel="noopener noreferrer">the latest saved version in another tab</a> to compare. Reload this form only after preserving any text you need.</p>}
 </>}
 </form>;
}
