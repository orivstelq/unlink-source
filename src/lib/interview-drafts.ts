import { EXPERIENCE_TYPES, INTERVIEW_FORMATS, INTERVIEW_OUTCOMES, INTERVIEW_STAGES } from './interview-policy';
import { ROOM_SLUG_PATTERN, UUID_PATTERN } from './post-policy';

export const INTERVIEW_DRAFT_KEY = 'unlinked:interview-draft:v1';
export const INTERVIEW_DRAFT_AGE_MS = 2 * 60 * 60 * 1000;
export const INTERVIEW_DRAFT_MAX_BYTES = 48 * 1024;
export type InterviewDraftFields = {
  roomSlug:string; roleTitle:string; companySlug:string; unlistedCompany:string;
  experienceType:keyof typeof EXPERIENCE_TYPES; stages:(keyof typeof INTERVIEW_STAGES)[];
  format:keyof typeof INTERVIEW_FORMATS; topics:string; preparation:string; narrative:string;
  experienceMonth:string; outcome:keyof typeof INTERVIEW_OUTCOMES;
};
export type InterviewDraft = {
  schema:1; owner:string; postId:string|null; expectedVersion:number|null;
  savedAt:number; operationId:string; fields:InterviewDraftFields;
};
type DraftStorage = Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export type DraftResult = {kind:'saved';draft:InterviewDraft}|{kind:'empty'|'removed'|'unavailable'};
function exact(value:unknown,keys:string[]):value is Record<string,unknown> {
  return !!value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).sort().join(',')===keys.sort().join(',');
}
function bounded(value:unknown,max:number):value is string {
  return typeof value==='string' && value.isWellFormed() && !value.includes('\0') && [...value].length<=max;
}
// Incomplete drafts are allowed; publishing always uses the stricter existing validator.
export function validateDraft(value:unknown,now=Date.now()):InterviewDraft {
  if(!Number.isSafeInteger(now))throw new Error('Invalid draft clock');
  if(!exact(value,['schema','owner','postId','expectedVersion','savedAt','operationId','fields']) || value.schema!==1 || typeof value.owner!=='string' || !UUID_PATTERN.test(value.owner) || typeof value.operationId!=='string' || !UUID_PATTERN.test(value.operationId) || !Number.isSafeInteger(value.savedAt) || Number(value.savedAt)>now || Number(value.savedAt)<=now-INTERVIEW_DRAFT_AGE_MS)throw new Error('Invalid or expired draft');
  if(value.postId===null ? value.expectedVersion!==null : typeof value.postId!=='string'||!UUID_PATTERN.test(value.postId)||!Number.isInteger(value.expectedVersion)||Number(value.expectedVersion)<0||Number(value.expectedVersion)>2147483646)throw new Error('Invalid draft context');
  const f=value.fields;
  if(!exact(f,['roomSlug','roleTitle','companySlug','unlistedCompany','experienceType','stages','format','topics','preparation','narrative','experienceMonth','outcome']) || !bounded(f.roleTitle,100) || !bounded(f.unlistedCompany,120) || !bounded(f.topics,1000) || !bounded(f.preparation,2000) || !bounded(f.narrative,5000) || !bounded(f.roomSlug,40) || f.roomSlug!==''&&!ROOM_SLUG_PATTERN.test(f.roomSlug) || !bounded(f.companySlug,80) || f.companySlug!==''&&!ROOM_SLUG_PATTERN.test(f.companySlug) || Boolean(f.companySlug&&f.unlistedCompany))throw new Error('Invalid draft fields');
  if(typeof f.experienceType!=='string'||!Object.hasOwn(EXPERIENCE_TYPES,f.experienceType)||typeof f.format!=='string'||!Object.hasOwn(INTERVIEW_FORMATS,f.format)||typeof f.outcome!=='string'||!Object.hasOwn(INTERVIEW_OUTCOMES,f.outcome)||!Array.isArray(f.stages)||f.stages.length>9||new Set(f.stages).size!==f.stages.length||f.stages.some(s=>typeof s!=='string'||!Object.hasOwn(INTERVIEW_STAGES,s))||!bounded(f.experienceMonth,7)||f.experienceMonth!==''&&(!/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(f.experienceMonth)||f.experienceMonth>new Date(now).toISOString().slice(0,7)))throw new Error('Invalid draft choices');
  if(new TextEncoder().encode(JSON.stringify(value)).byteLength>INTERVIEW_DRAFT_MAX_BYTES)throw new Error('Draft too large');
  return value as unknown as InterviewDraft;
}
export function discardDraft(storage:DraftStorage):boolean {
  try{storage.removeItem(INTERVIEW_DRAFT_KEY);return true;}catch{return false;}
}
export function readDraft(storage:DraftStorage,publicOwner:string,now=Date.now()):DraftResult {
  let raw:string|null;try{raw=storage.getItem(INTERVIEW_DRAFT_KEY);}catch{return {kind:'unavailable'};}
  if(raw===null)return {kind:'empty'};
  try{
    if(new TextEncoder().encode(raw).byteLength>INTERVIEW_DRAFT_MAX_BYTES)throw new Error('Draft too large');
    const draft=validateDraft(JSON.parse(raw),now);
    if(draft.owner!==publicOwner)throw new Error('Different public profile');
    return {kind:'saved',draft};
  }catch{return {kind:discardDraft(storage)?'removed':'unavailable'};}
}
export function writeDraft(storage:DraftStorage,draft:InterviewDraft,now=Date.now()):boolean {
  try{const raw=JSON.stringify(validateDraft(draft,now));storage.setItem(INTERVIEW_DRAFT_KEY,raw);return storage.getItem(INTERVIEW_DRAFT_KEY)===raw;}catch{return false;}
}
