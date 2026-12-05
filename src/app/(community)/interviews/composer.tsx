"use client";
import Link from "next/link";
import {useCallback,useEffect,useRef,useState,useSyncExternalStore,type FormEvent} from "react";
import {useRouter} from "next/navigation";
import {EXPERIENCE_TYPES,INTERVIEW_STAGES,INTERVIEW_FORMATS,INTERVIEW_OUTCOMES,validateInterviewInput,InterviewInputError,type InterviewEditContext} from "@/lib/interview-policy";
import {validateDraft,INTERVIEW_DRAFT_KEY,type InterviewDraft,type InterviewDraftFields} from "@/lib/interview-drafts";
import {activePublicProfile,clearInterviewRecovery,maskInterviewOwner,interviewGenerationSnapshot,serverInterviewGeneration,subscribeInterviewOwner,interviewOwnerSnapshot,serverInterviewOwner} from "@/lib/interview-recovery-client";
import type {PublicRoom} from "@/types/public";
import type {Viewer} from "../community-controls";
import {InterviewDraftControls} from "./draft-controls";
import styles from "../community.module.css";
import interviewStyles from "./interviews.module.css";
type Company={slug:string;name:string};
function fieldsFromForm(form:HTMLFormElement,room?:string):InterviewDraftFields{
 const data=new FormData(form),text=(name:string)=>String(data.get(name)??'');
 return {roomSlug:room??text('roomSlug'),roleTitle:text('roleTitle'),companySlug:text('companySlug'),unlistedCompany:text('unlistedCompany'),experienceType:text('experienceType') as InterviewDraftFields['experienceType'],stages:data.getAll('stages').map(String) as InterviewDraftFields['stages'],format:text('format') as InterviewDraftFields['format'],topics:text('topics'),preparation:text('preparation'),narrative:text('narrative'),experienceMonth:text('experienceMonth'),outcome:text('outcome') as InterviewDraftFields['outcome']};
}
function publishFields(fields:InterviewDraftFields){return validateInterviewInput({...fields,companySlug:fields.companySlug||null,unlistedCompany:fields.unlistedCompany||null,topics:fields.topics.split(',').map(t=>t.trim()).filter(Boolean),preparation:fields.preparation||null,experienceMonth:fields.experienceMonth||null});}
export function InterviewComposer({viewer,publicOwner,rooms,initialCompanies,edit}:{viewer:Viewer;publicOwner?:string;rooms:PublicRoom[];initialCompanies:Company[];edit?:InterviewEditContext}){
 const router=useRouter(),formRef=useRef<HTMLFormElement>(null),privacy=useRef<HTMLInputElement>(null),busy=useRef(false),retry=useRef<{input:string;id:string}|null>(null),notice=useRef<HTMLParagraphElement>(null),companySearch=useRef<HTMLInputElement>(null);
 const [pending,setPending]=useState(false),[message,setMessage]=useState(''),[companies,setCompanies]=useState(initialCompanies),[company,setCompany]=useState(edit?.input.companySlug??''),[finding,setFinding]=useState(false),[companyMessage,setCompanyMessage]=useState('');
 const [version,setVersion]=useState(edit?.version??0),[dirty,setDirty]=useState(Boolean(edit?.companyUnavailable)),[conflict,setConflict]=useState(false),[failed,setFailed]=useState(true),[errorField,setErrorField]=useState<string|null>(null),[completed,setCompleted]=useState<string|null>(null);
 const currentGeneration=useSyncExternalStore(subscribeInterviewOwner,interviewGenerationSnapshot,serverInterviewGeneration);
 const initialGeneration=useRef<number|null>(null);const [formGeneration,setFormGeneration]=useState<number|null>(null);
 const checkedPublicOwner=useSyncExternalStore(subscribeInterviewOwner,interviewOwnerSnapshot,serverInterviewOwner);
 const [recovering,setRecovering]=useState(false);
 const [access,setAccess]=useState<'checking'|'ready'|'changed'|'unavailable'>('checking');
 const checkVersion=useRef(0);
 const checking=useRef<Promise<boolean>|null>(null),dirtyRef=useRef(Boolean(edit?.companyUnavailable));
 const [unavailableAssociation,setUnavailableAssociation]=useState(Boolean(edit?.companyUnavailable));
 const baseline=useRef<InterviewDraftFields>({roomSlug:edit?.room.slug??rooms.find(r=>r.slug==='waiting-room')?.slug??rooms[0]?.slug??'',roleTitle:edit?.input.roleTitle??'',companySlug:edit?.input.companySlug??'',unlistedCompany:edit?.input.unlistedCompany??'',experienceType:edit?.input.experienceType??'full_time',stages:edit?.input.stages??[],format:edit?.input.format??'remote',topics:edit?.input.topics.join(', ')??'',preparation:edit?.input.preparation??'',narrative:edit?.input.narrative??'',experienceMonth:edit?.input.experienceMonth??'',outcome:edit?.input.outcome??'prefer_not_to_say'});
 const checkOwner=useCallback(async()=>{
  if(checking.current)return checking.current;
  const sequence=++checkVersion.current;
  const task=(async()=>{try{const owner=await activePublicProfile();if(sequence!==checkVersion.current)return false;const epoch=interviewGenerationSnapshot();if(initialGeneration.current===null){initialGeneration.current=epoch;setFormGeneration(epoch);}else if(initialGeneration.current!==epoch){dirtyRef.current=false;setAccess('changed');return false;}if(!owner||owner!==publicOwner){clearInterviewRecovery();dirtyRef.current=false;setAccess('changed');return false;}setAccess('ready');return true;}catch{if(sequence===checkVersion.current)setAccess('unavailable');return false;}finally{if(sequence===checkVersion.current)checking.current=null;}})();checking.current=task;return task;
 },[publicOwner]);
 useEffect(()=>{if(viewer!=='member')return;const check=()=>{if(document.visibilityState==='visible')void checkOwner();};const changed=()=>{checking.current=null;void checkOwner();};const pageshow=(event:PageTransitionEvent)=>{if(event.persisted){maskInterviewOwner();changed();}else check();};void checkOwner();window.addEventListener('focus',check);window.addEventListener('pageshow',pageshow);window.addEventListener('unlinked:session-changed',changed);document.addEventListener('visibilitychange',check);return()=>{window.removeEventListener('focus',check);window.removeEventListener('pageshow',pageshow);window.removeEventListener('unlinked:session-changed',changed);document.removeEventListener('visibilitychange',check);};},[checkOwner,viewer]);
 useEffect(()=>{if(message)notice.current?.focus();},[message]);
 useEffect(()=>{
  const unload=(event:BeforeUnloadEvent)=>{if(dirtyRef.current){event.preventDefault();event.returnValue='';}};
  const leave=(event:MouseEvent)=>{
   if(!dirtyRef.current||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
   const link=event.target instanceof Element?event.target.closest('a[href]'):null;
   if(!(link instanceof HTMLAnchorElement)||link.target==='_blank'||link.hasAttribute('download')||link.getAttribute('href')?.startsWith('#'))return;
   if(!window.confirm('You have unsaved changes. Leave without saving?')){event.preventDefault();event.stopPropagation();}else dirtyRef.current=false;
  };
  window.addEventListener('beforeunload',unload);document.addEventListener('click',leave,true);
  return()=>{window.removeEventListener('beforeunload',unload);document.removeEventListener('click',leave,true);};
 },[]);
 function trackChanges(form:HTMLFormElement){const fields=fieldsFromForm(form,edit?.room.slug),changed=unavailableAssociation||(Object.keys(fields) as (keyof InterviewDraftFields)[]).some(key=>JSON.stringify(fields[key])!==JSON.stringify(baseline.current[key]));dirtyRef.current=changed;setDirty(changed);}
 function requestFields(fields:InterviewDraftFields,expected=version){const values=publishFields(fields);const{roomSlug:ignored,...mutable}=values;void ignored;return edit?{...mutable,expectedVersion:expected}:values;}
 function snapshot():InterviewDraft{
  const fields=fieldsFromForm(formRef.current!,edit?.room.slug);let operationId:string=crypto.randomUUID();try{const input=JSON.stringify(requestFields(fields));if(retry.current?.input===input)operationId=retry.current.id;else retry.current={input,id:operationId};}catch{/* An incomplete recovery copy is not a valid publication. */}
  return validateDraft({schema:1,owner:publicOwner,postId:edit?.id??null,expectedVersion:edit?version:null,savedAt:Date.now(),operationId,fields});
 }
 async function restore(draft:InterviewDraft):Promise<string>{
  const fields={...draft.fields};let warning='',latestVersion=version;
  if(edit){const response=await fetch(`/api/interviews/${edit.id}`,{cache:'no-store',signal:AbortSignal.timeout(5000)});if(!response.ok)throw new Error('Editing context unavailable');const context:InterviewEditContext=await response.json();latestVersion=context.version;if(fields.roomSlug!==context.room.slug)throw new Error('Room context changed');}
  if(fields.companySlug){const response=await fetch(`/api/companies/${fields.companySlug}`,{cache:'no-store',signal:AbortSignal.timeout(5000)});if(response.status===404){fields.companySlug='';warning=' The saved company listing is unavailable and was not applied; choose an approved company or leave it blank.';}else{if(!response.ok)throw new Error('Company check unavailable');const result=await response.json();if(result.company.status!=='active'){fields.companySlug='';warning=' The saved company listing is inactive and was not applied.';}else setCompanies(previous=>previous.some(c=>c.slug===result.company.slug)?previous:[...previous,{slug:result.company.slug,name:result.company.name}]);}}
  if(!edit&&!rooms.some(r=>r.slug===fields.roomSlug)){fields.roomSlug='';warning+=' The saved Room is unavailable. Choose an open Room before publishing.';}
  const form=formRef.current;if(!form)throw new Error('Form unavailable');
  for(const control of form.elements){if(control instanceof HTMLInputElement&&control.name==='stages')control.checked=fields.stages.includes(control.value as InterviewDraftFields['stages'][number]);else if((control instanceof HTMLInputElement||control instanceof HTMLTextAreaElement||control instanceof HTMLSelectElement)&&Object.hasOwn(fields,control.name)&&control.name!=='companySlug'&&(!edit||control.name!=='roomSlug'))control.value=String(fields[control.name as keyof InterviewDraftFields]);}
  setCompany(fields.companySlug);if(privacy.current)privacy.current.checked=false;setErrorField(null);setMessage('');setDirty(true);dirtyRef.current=true;
  const stale=Boolean(edit&&draft.expectedVersion!==latestVersion);setConflict(stale);if(edit)setVersion(draft.expectedVersion!);
  retry.current=null;try{if(!warning)retry.current={input:JSON.stringify(requestFields(fields,draft.expectedVersion??version)),id:draft.operationId};}catch{/* Incomplete restored fields must still pass publication validation. */}
  return stale?'Draft restored for comparison only. The server has a newer revision. Copy any text you want to keep, then load the latest version and reapply changes explicitly; saving is blocked.':`Draft restored. Review every field and confirm the privacy reminder before submitting.${warning}`;
 }
 function clearCompletedDraft(){try{const raw=window.sessionStorage.getItem(INTERVIEW_DRAFT_KEY);if(!raw)return true;const saved=validateDraft(JSON.parse(raw));if(saved.owner===publicOwner&&saved.postId===(edit?.id??null))return clearInterviewRecovery();return true;}catch{return clearInterviewRecovery();}}
 if(viewer!=='member')return <p className={styles.notice}>{viewer==='guest'?<><Link href="/sign-in">Sign in</Link> to share an experience.</>:viewer==='onboarding'?<><Link href="/onboarding">Choose your public username</Link> before sharing an experience.</>:'Publishing is temporarily unavailable.'}</p>;
 if(!rooms.length)return <p>No Rooms are open for publishing right now.</p>;
 async function findCompanies(){
  if(finding)return;setFinding(true);setCompanyMessage('');
  try{const query=companySearch.current?.value??'';const response=await fetch(`/api/companies?${new URLSearchParams({q:query,limit:'20'})}`,{signal:AbortSignal.timeout(10000)});const result=await response.json();if(!response.ok)throw new Error(typeof result.message==='string'?result.message:'Company lookup is unavailable.');const choices:Company[]=result.companies.filter((c:{status:string})=>c.status==='active').map((c:Company)=>({slug:c.slug,name:c.name}));setCompanies(previous=>[...previous.filter(c=>c.slug===company&&!choices.some(found=>found.slug===company)),...choices]);setCompanyMessage(choices.length?'Choose an available company below.':'No approved active companies matched. You can leave this blank or use a self-reported name.');}
  catch(error){setCompanyMessage(error instanceof Error?error.message:'Company lookup is unavailable.');}finally{setFinding(false);}
 }
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy.current||recovering||completed)return;setMessage('');setFailed(true);setErrorField(null);
  const raw=fieldsFromForm(event.currentTarget,edit?.room.slug);let input;
  try{input=requestFields(raw);if(!privacy.current?.checked){setErrorField('privacy');throw new Error('Review the privacy reminder and confirm that you understand this experience will be public.');}}
  catch(error){if(error instanceof InterviewInputError)setErrorField(error.field);setMessage(error instanceof Error?error.message:'Check your experience.');notice.current?.focus();return;}
  const payload=JSON.stringify(input);if(!retry.current||retry.current.input!==payload)retry.current={input:payload,id:crypto.randomUUID()};
  busy.current=true;setPending(true);
  try{if(!await checkOwner())return;const response=await fetch(edit?`/api/interviews/${edit.id}`:'/api/interviews',{method:edit?'PATCH':'POST',headers:{'Content-Type':'application/json','Idempotency-Key':retry.current.id,'X-Unlinked-Profile':publicOwner!},body:payload,signal:AbortSignal.timeout(20000)});const result=await response.json();if(!response.ok){if(response.status===403&&!await checkOwner())return;if(edit&&response.status===409)setConflict(true);throw new Error(typeof result.message==='string'?result.message:'The save was not confirmed. Retry the same submission safely.');}
   retry.current=null;const cleared=clearCompletedDraft();dirtyRef.current=false;setDirty(false);setFailed(false);
   if(edit){setUnavailableAssociation(false);setVersion(result.appliedVersion);baseline.current=raw;if(result.currentVersion!==result.appliedVersion){setConflict(true);setMessage('An earlier save succeeded, but a newer version now exists. Load the latest version before editing again.');}else setMessage((result.changed?'Changes saved. Your experience has been updated.':'No content changes were needed.')+(cleared?'':' Recovery storage could not be cleared. Clear site data on a shared device.'));}
   else if(!cleared){setCompleted(result.post.id);setMessage('Your experience was published, but recovery storage could not be cleared. Clear site data on a shared device.');}else{router.push(`/posts/${result.post.id}`);router.refresh();}
  }catch(error){setMessage(error instanceof TypeError||error instanceof Error&&['TimeoutError','AbortError'].includes(error.name)?'The save could not be confirmed. Keep this form and retry the same submission safely.':error instanceof Error?error.message:'The save was not confirmed. Retry safely.');}
  finally{busy.current=false;setPending(false);}
 }
 const changed=access==='changed'||formGeneration!==null&&formGeneration!==currentGeneration||checkedPublicOwner!==undefined&&checkedPublicOwner!==publicOwner;
 const ready=access==='ready'&&checkedPublicOwner===publicOwner;
 const accessNotice=<div role="status"><p>{access==='checking'?'Checking your account before showing the form…':changed?'Your account changed or signed out. This form and its recovery copy are no longer available. Reload to continue with the current account.':'Account services are unavailable. Recovery and publishing are paused; a saved copy is not applied.'}</p>{access==='unavailable'?<button type="button" className={styles.button} onClick={()=>void checkOwner()}>Retry account check</button>:changed?<a href={edit?`/interviews/${edit.id}/edit`:'/interviews/new'}>Reload this form</a>:null}</div>;
 if(changed)return accessNotice;
 const invalid=(field:string)=>errorField===field;
 return <>{!ready&&accessNotice}<form method="post" hidden={!ready} ref={formRef} noValidate autoComplete="off" className={interviewStyles.form} onSubmit={submit} onChange={event=>trackChanges(event.currentTarget)} aria-busy={pending}>
  <p id="interview-privacy" className={styles.notice}>This will be public under your pseudonym and is not independently verified. Specific dates, teams, interviewers and unusual events can reveal who you are. Leave out names, contacts, exact dates, confidential questions and identifying workplace details. Criticism is welcome under the community rules.</p>
  <p className={interviewStyles.feedback} id="interview-error" ref={notice} tabIndex={-1} role={failed?'alert':'status'}>{message}</p>
  {errorField&&message&&<p><a href={`#${errorField==='privacy'?'interview-privacy-confirm':errorField==='narrative'?'interview-narrative':errorField==='preparation'?'interview-preparation':`interview-${errorField}`}`} onClick={event=>{event.preventDefault();document.getElementById(errorField==='privacy'?'interview-privacy-confirm':`interview-${errorField}`)?.focus();}}>Review this field</a></p>}
  {edit&&<p><Link href={`/posts/${edit.id}`}>View your updated experience</Link>{conflict&&<> · <a href={`/interviews/${edit.id}/edit`}>Load latest version</a></>}</p>}
  {completed&&<p><Link href={`/posts/${completed}`}>View your published experience</Link></p>}
  {edit&&<p className={styles.notice}>Edits do not erase reported versions. Report evidence may remain privately for up to 90 days, and is removed earlier by post/account deletion under the privacy policy. Backups and prior copies may remain.</p>}
  {edit?.companyUnavailable&&unavailableAssociation&&<p role="status">The previous company listing is unavailable. Select an approved company or leave the association blank; it will not become a self-reported name automatically. Saving with no listed company explicitly removes the previous association.</p>}
  <fieldset disabled={pending||recovering}><legend>Role and context</legend>
   <label>Target role/title<input id="interview-roleTitle" name="roleTitle" aria-invalid={invalid("roleTitle")} aria-errormessage={invalid("roleTitle")?"interview-error":undefined} defaultValue={edit?.input.roleTitle} minLength={2} maxLength={200} required autoComplete="off"/></label>
   <label htmlFor="interview-experienceType">Experience type</label><select id="interview-experienceType" name="experienceType" aria-invalid={invalid("experienceType")} aria-errormessage={invalid("experienceType")?"interview-error":undefined} defaultValue={edit?.input.experienceType??"full_time"}>{Object.entries(EXPERIENCE_TYPES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
   {edit?<p>Room: {edit.room.name} (unchanged)</p>:<><label htmlFor="interview-roomSlug">Room</label><select id="interview-roomSlug" name="roomSlug" aria-invalid={invalid("roomSlug")} aria-errormessage={invalid("roomSlug")?"interview-error":undefined} defaultValue={rooms.find(r=>r.slug==='waiting-room')?.slug??rooms[0].slug}><option value="">Choose an open Room</option>{rooms.map(r=><option key={r.id} value={r.slug}>{r.name}</option>)}</select></>}
   <label>Find a listed company<input ref={companySearch} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void findCompanies();}}} maxLength={80} autoComplete="off"/></label><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={finding} onClick={findCompanies}>{finding?'Finding…':'Find company'}</button><p role="status">{companyMessage}</p>
   <label htmlFor="interview-companySlug">Listed company (optional)</label><select id="interview-companySlug" name="companySlug" aria-invalid={invalid("companySlug")} aria-errormessage={invalid("companySlug")?"interview-error":undefined} value={company} onChange={event=>setCompany(event.target.value)}><option value="">No listed company</option>{companies.map(c=><option key={c.slug} value={c.slug}>{c.name}</option>)}</select>
   <label>Company name (self-reported, optional)<input id="interview-unlistedCompany" name="unlistedCompany" aria-invalid={invalid("unlistedCompany")} aria-errormessage={invalid("unlistedCompany")?"interview-error":undefined} defaultValue={edit?.input.unlistedCompany??""} minLength={2} maxLength={240} disabled={Boolean(company)} autoComplete="off" aria-describedby="unlisted-help"/></label><small id="unlisted-help">An unlisted name is your own account, not a sourced company fact. It creates no directory entry or employment claim.</small>
   <label>Approximate month (optional)<input type="month" id="interview-experienceMonth" name="experienceMonth" aria-invalid={invalid("experienceMonth")} aria-errormessage={invalid("experienceMonth")?"interview-error":undefined} defaultValue={edit?.input.experienceMonth??""} min="2000-01" max={new Date().toISOString().slice(0,7)}/></label>
  </fieldset>
  <fieldset disabled={pending||recovering}><legend>Interview process</legend><fieldset className={interviewStyles.stageGroup} id="interview-stages" tabIndex={-1} aria-invalid={invalid("stages")} aria-errormessage={invalid("stages")?"interview-error":undefined}><legend>Interview stages (choose at least one)</legend><div className={interviewStyles.stageOptions}>{Object.entries(INTERVIEW_STAGES).map(([key,label])=><label key={key} className={interviewStyles.checkLabel}><input type="checkbox" name="stages" value={key} defaultChecked={edit?.input.stages.includes(key as keyof typeof INTERVIEW_STAGES)??false} />{label}</label>)}</div></fieldset>
   <label htmlFor="interview-format">Interview format</label><select id="interview-format" name="format" aria-invalid={invalid("format")} aria-errormessage={invalid("format")?"interview-error":undefined} defaultValue={edit?.input.format??"remote"}>{Object.entries(INTERVIEW_FORMATS).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
   <label>Topics and skills (optional)<input id="interview-topics" name="topics" aria-invalid={invalid("topics")} aria-errormessage={invalid("topics")?"interview-error":undefined} defaultValue={edit?.input.topics.join(", ")??""} maxLength={1000} aria-describedby="topics-help" autoComplete="off"/></label><small id="topics-help">Up to ten comma-separated topics, 40 characters each. Share general subjects, not confidential interview materials.</small>
  </fieldset>
  <fieldset disabled={pending||recovering}><legend>Your experience</legend>
   <label htmlFor="interview-narrative">Personal narrative</label><textarea id="interview-narrative" name="narrative" aria-invalid={invalid("narrative")} aria-errormessage={invalid("narrative")?"interview-error":undefined} defaultValue={edit?.input.narrative} maxLength={10000} required aria-describedby="narrative-help"/><small id="narrative-help">Up to 5,000 characters. Plain text, in your own words.</small>
   <label htmlFor="interview-preparation">Preparation and advice (optional)</label><textarea id="interview-preparation" name="preparation" aria-invalid={invalid("preparation")} aria-errormessage={invalid("preparation")?"interview-error":undefined} defaultValue={edit?.input.preparation??""} maxLength={4000} aria-describedby="preparation-help"/><small id="preparation-help">Up to 2,000 characters. Share what helped you prepare.</small>
   <label htmlFor="interview-outcome">Self-reported outcome</label><select id="interview-outcome" name="outcome" aria-invalid={invalid("outcome")} aria-errormessage={invalid("outcome")?"interview-error":undefined} defaultValue={edit?.input.outcome??"prefer_not_to_say"}>{Object.entries(INTERVIEW_OUTCOMES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
   <label className={interviewStyles.checkLabel}><input ref={privacy} id="interview-privacy-confirm" type="checkbox" required aria-invalid={invalid("privacy")} aria-errormessage={invalid("privacy")?"interview-error":undefined} aria-describedby="interview-privacy" />I have reviewed this for personal and confidential information and understand it will be public.</label>
  </fieldset>
  <p role="status">{dirty?'Unsaved changes. Link navigation and closing the page warn before leaving. Back/Forward may discard text; use Save Draft and Restore for explicit recovery.':'No unsaved changes.'}</p>
  {publicOwner&&ready&&<InterviewDraftControls owner={publicOwner} postId={edit?.id??null} snapshot={snapshot} restore={restore} checkOwner={checkOwner} onWorking={setRecovering} disabled={pending||Boolean(completed)}/>}

  <button className={styles.button} type="submit" disabled={pending||recovering||Boolean(completed)||Boolean(edit&&(!dirty||conflict))}>{pending?edit?'Saving…':'Publishing…':edit?'Save changes':'Publish interview experience'}</button>
 </form></>;
}
