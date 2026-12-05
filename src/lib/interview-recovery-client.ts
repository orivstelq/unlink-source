import { discardDraft,INTERVIEW_DRAFT_KEY } from './interview-drafts';
import { UUID_PATTERN } from './post-policy';
export const RECOVERY_SAVED_EVENT='unlinked:interview-recovery-saved';
export const RECOVERY_CLEARED_EVENT='unlinked:interview-recovery-cleared';
export const RECOVERY_CHANNEL='unlinked:interview-recovery';
let publicOwner:string|null|undefined;
let generation=0;let sessionGeneration=0;
const listeners=new Set<()=>void>();
export const interviewGenerationSnapshot=()=>sessionGeneration;
export const serverInterviewGeneration=()=>0;
export const interviewOwnerSnapshot=()=>publicOwner;
export const serverInterviewOwner=()=>undefined;
export function subscribeInterviewOwner(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};}
function publishOwner(owner:string|null|undefined){if(publicOwner===owner)return;publicOwner=owner;for(const listener of listeners)listener();}
export function maskInterviewOwner(){generation++;publicOwner=undefined;for(const listener of listeners)listener();}
export function invalidateInterviewOwner(){sessionGeneration++;maskInterviewOwner();}
export function clearInterviewRecovery(broadcast=false):boolean {
  if(broadcast)invalidateInterviewOwner();
  let cleared=false;try{cleared=discardDraft(window.sessionStorage);}catch{/* Browser storage can be unavailable. */}
  window.dispatchEvent(new Event(RECOVERY_CLEARED_EVENT));
  if(broadcast&&typeof BroadcastChannel!=='undefined'){
    try{const channel=new BroadcastChannel(RECOVERY_CHANNEL);channel.postMessage('clear');channel.close();}catch{/* Clearing this tab must not depend on cross-tab messaging. */}
  }
  return cleared;
}
export async function activePublicProfile():Promise<string|null> {
  const requestedGeneration=generation;
  const response=await fetch('/api/me',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(5000)});
  if(requestedGeneration!==generation)throw new Error('Account changed during check');
  if(response.status===401||response.status===403){publishOwner(null);return null;}
  if(!response.ok)throw new Error('Account check unavailable');
  const data:unknown=await response.json();
  if(requestedGeneration!==generation)throw new Error('Account changed during check');
  const owner=data&&typeof data==='object'&&'id'in data&&typeof data.id==='string'&&UUID_PATTERN.test(data.id)?data.id:null;publishOwner(owner);return owner;
}
export function hasInterviewRecovery():boolean {
  try{return window.sessionStorage.getItem(INTERVIEW_DRAFT_KEY)!==null;}catch{return false;}
}
