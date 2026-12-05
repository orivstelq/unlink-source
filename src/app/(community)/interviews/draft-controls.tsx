'use client';
import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {readDraft,writeDraft,type InterviewDraft} from '@/lib/interview-drafts';
import {clearInterviewRecovery,RECOVERY_SAVED_EVENT,RECOVERY_CLEARED_EVENT} from '@/lib/interview-recovery-client';
import styles from '../community.module.css';
import interviewStyles from './interviews.module.css';
export function InterviewDraftControls({owner,postId,snapshot,restore,checkOwner,disabled,onWorking}:{owner:string;postId:string|null;snapshot:()=>InterviewDraft;restore:(draft:InterviewDraft)=>Promise<string>;checkOwner:()=>Promise<boolean>;disabled:boolean;onWorking:(working:boolean)=>void}){
 const [enabled,setEnabled]=useState(false),[saved,setSaved]=useState<InterviewDraft|null>(null),[message,setMessage]=useState(''),[working,setWorking]=useState(false);
 const notice=useRef<HTMLParagraphElement>(null);
 useEffect(()=>{
  let active=true;
  async function load(){
   if(!await checkOwner()||!active)return;
   try{const result=readDraft(window.sessionStorage,owner);if(result.kind==='saved')setSaved(result.draft);else if(result.kind==='removed'||result.kind==='unavailable')setMessage(result.kind==='removed'?'An expired, invalid or different-account draft was removed.':'Browser storage is unavailable. Recovery is off.');}catch{setMessage('Browser storage is unavailable. Recovery is off.');}
  }
  void load();const clear=()=>{setSaved(null);setEnabled(false);};window.addEventListener(RECOVERY_CLEARED_EVENT,clear);
  return()=>{active=false;window.removeEventListener(RECOVERY_CLEARED_EVENT,clear);};
 },[owner,checkOwner]);
 function announce(value:string){setMessage(value);notice.current?.focus();}
 function discard(){const cleared=clearInterviewRecovery();setSaved(null);setEnabled(false);announce(cleared?'Saved draft discarded. Current form text is unchanged.':'Recovery is off, but browser storage could not be cleared. Clear site data on a shared device.');}
 async function save(){
  if(working||!enabled)return;setWorking(true);onWorking(true);
  try{const draft=snapshot();if(!await checkOwner())return;if(!writeDraft(window.sessionStorage,draft))throw new Error();setSaved(draft);window.dispatchEvent(new Event(RECOVERY_SAVED_EVENT));announce('Draft saved for up to two hours in this tab. Later changes are not saved automatically.');}
  catch{announce('The draft could not be saved. Storage may be unavailable, full, or the text exceeds the draft limits. A previous saved copy may remain.');}
  finally{setWorking(false);onWorking(false);}
 }
 async function recover(){
  if(working||!enabled)return;setWorking(true);onWorking(true);
  try{if(!await checkOwner())return;const result=readDraft(window.sessionStorage,owner);if(result.kind!=='saved'){setSaved(null);announce('The saved draft expired, became unavailable, or was removed. Nothing was applied.');return;}if(result.draft.postId!==postId){announce('Open the saved draft’s own form to restore it.');return;}announce(await restore(result.draft));}
  catch{announce('Recovery could not be confirmed. Nothing is submitted; keep the saved copy and retry when account services are available.');}
  finally{setWorking(false);onWorking(false);}
 }
 const other=saved&&saved.postId!==postId;
 return <fieldset className={interviewStyles.recovery} disabled={disabled||working} aria-describedby="draft-privacy"><legend>Optional draft recovery</legend>
  <p id="draft-privacy">Off by default. One manually saved copy per tab, for up to two hours. This uses sessionStorage, accessible to scripts on this origin. It is not encrypted and may remain on a shared device or in a restored browser session. It stores only the form, its public profile ID and a submission retry key, never credentials or private account IDs. It does not sync across devices. Signing in, signing out, switching accounts or deleting your account clears recovery when this browser can run and storage is available. Otherwise clear site data.</p>
  <label className={interviewStyles.checkLabel}><input type="checkbox" checked={enabled} onChange={event=>{if(event.target.checked)setEnabled(true);else discard();}} />Allow saving a recovery copy in this tab</label>
  {saved&&<p>A saved copy is available from <time dateTime={new Date(saved.savedAt).toISOString()}>{new Date(saved.savedAt).toLocaleString('en-GB',{timeZone:'UTC'})} UTC</time>. It is never applied automatically.{other&&<> <Link href={saved.postId?`/interviews/${saved.postId}/edit`:'/interviews/new'}>Open saved draft’s form</Link> or discard it before saving another experience.</>}</p>}
  <div className={interviewStyles.draftActions}><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={!enabled||Boolean(other)} onClick={()=>void save()}>Save Draft</button><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={!enabled||!saved||Boolean(other)} onClick={()=>void recover()}>Restore saved draft</button><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={!saved&&!enabled} onClick={discard}>Discard saved draft</button></div>
  <p ref={notice} tabIndex={-1} role="status" aria-live="polite">{working?'Checking recovery…':message}</p>
 </fieldset>;
}
