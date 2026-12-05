'use client';
import {useEffect} from 'react';
import {activePublicProfile,invalidateInterviewOwner,maskInterviewOwner,clearInterviewRecovery,hasInterviewRecovery,RECOVERY_SAVED_EVENT,RECOVERY_CLEARED_EVENT,RECOVERY_CHANNEL} from '@/lib/interview-recovery-client';
import {readDraft,INTERVIEW_DRAFT_AGE_MS,INTERVIEW_DRAFT_KEY} from '@/lib/interview-drafts';
// This never authorizes a request. It only removes stale browser-local recovery data.
export function InterviewDraftBoundary(){
 useEffect(()=>{
  let active=true,busy=false;let expiry:ReturnType<typeof setTimeout>|undefined;
  async function check(){
   if(busy||!hasInterviewRecovery())return;busy=true;
   try{const owner=await activePublicProfile();if(active){if(owner){
     const result=readDraft(window.sessionStorage,owner);clearTimeout(expiry);
     if(result.kind==='saved'){const raw=JSON.stringify(result.draft);expiry=setTimeout(()=>{try{if(sessionStorage.getItem(INTERVIEW_DRAFT_KEY)===raw)clearInterviewRecovery();}catch{/* Do not claim physical removal when storage is blocked. */}},Math.max(0,result.draft.savedAt+INTERVIEW_DRAFT_AGE_MS-Date.now()));}
    }else clearInterviewRecovery();}}
   catch{/* Offline/unknown identity never enables restoration; the form checks again. */}
   finally{busy=false;}
  }
  const visible=()=>{if(document.visibilityState==='visible')void check();};
  const pageshow=(event:PageTransitionEvent)=>{if(event.persisted)maskInterviewOwner();void check();};
  const cleared=()=>{invalidateInterviewOwner();clearInterviewRecovery();window.dispatchEvent(new Event('unlinked:session-changed'));};
  let channel:BroadcastChannel|undefined;try{channel=new BroadcastChannel(RECOVERY_CHANNEL);channel.onmessage=event=>{if(event.data==='clear')cleared();};}catch{/* Checks still run on focus and restore. */}
  const saved=()=>{void check();};const removed=()=>clearTimeout(expiry);window.addEventListener(RECOVERY_SAVED_EVENT,saved);window.addEventListener(RECOVERY_CLEARED_EVENT,removed);void check();window.addEventListener('focus',visible);window.addEventListener('pageshow',pageshow);document.addEventListener('visibilitychange',visible);
  return()=>{active=false;clearTimeout(expiry);window.removeEventListener(RECOVERY_SAVED_EVENT,saved);window.removeEventListener(RECOVERY_CLEARED_EVENT,removed);channel?.close();window.removeEventListener('focus',visible);window.removeEventListener('pageshow',pageshow);document.removeEventListener('visibilitychange',visible);};
 },[]);
 return null;
}
