import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {INTERVIEW_DRAFT_KEY,INTERVIEW_DRAFT_AGE_MS,readDraft,writeDraft,discardDraft,validateDraft,type InterviewDraft} from '../src/lib/interview-drafts';
const now=Date.parse('2026-11-13T12:00:00Z');
function fixture():InterviewDraft{return {schema:1,owner:randomUUID(),postId:null,expectedVersion:null,savedAt:now,operationId:randomUUID(),fields:{roomSlug:'waiting-room',roleTitle:'',companySlug:'',unlistedCompany:'',experienceType:'full_time',stages:[],format:'remote',topics:'',preparation:'',narrative:'Synthetic partial draft',experienceMonth:'',outcome:'prefer_not_to_say'}};}
function storage(){const values=new Map<string,string>();return {values,getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};}
test('draft recovery stores nothing until explicit save and accepts bounded incomplete fields',()=>{
 const db=storage(),draft=fixture();assert.deepEqual(readDraft(db,draft.owner,now),{kind:'empty'});assert.equal(db.values.size,0);
 assert.equal(writeDraft(db,draft,now),true);assert.deepEqual(readDraft(db,draft.owner,now),{kind:'saved',draft});assert.equal(discardDraft(db),true);assert.equal(db.values.size,0);
});
test('drafts have exact fields, no authority claims, valid choices and strict age/size limits',()=>{
 const draft=fixture();assert.deepEqual(validateDraft(draft,now),draft);
 for(const changed of [{accountId:randomUUID()},{password:'forbidden'},{savedAt:now+1},{savedAt:now-INTERVIEW_DRAFT_AGE_MS},{operationId:'invalid'},{expectedVersion:0},{postId:randomUUID(),expectedVersion:-1},{fields:{...draft.fields,verified:true}},{fields:{...draft.fields,narrative:'x'.repeat(5001)}},{fields:{...draft.fields,preparation:'x'.repeat(2001)}},{fields:{...draft.fields,roleTitle:'x'.repeat(101)}},{fields:{...draft.fields,narrative:'\ud800'}},{fields:{...draft.fields,stages:['forged']}},{fields:{...draft.fields,outcome:'guaranteed'}},{fields:{...draft.fields,companySlug:'canonical',unlistedCompany:'Unlisted'}},{fields:{...draft.fields,experienceMonth:'2026-11-01'}}])assert.throws(()=>validateDraft({...draft,...changed},now));
 const edit={...draft,postId:randomUUID(),expectedVersion:4};assert.equal(validateDraft(edit,now).expectedVersion,4);assert.equal(validateDraft({...draft,savedAt:now-INTERVIEW_DRAFT_AGE_MS+1},now).savedAt,now-INTERVIEW_DRAFT_AGE_MS+1);
});
test('corruption, expiration, oversize and account switching remove recovery data without touching other storage',()=>{
 const db=storage(),draft=fixture();db.setItem('unrelated','preserved');
 for(const raw of ['{broken','x'.repeat(50000),JSON.stringify({...draft,savedAt:now-INTERVIEW_DRAFT_AGE_MS}),JSON.stringify({...draft,owner:randomUUID()}),JSON.stringify({...draft,fields:{...draft.fields,stages:['technical','technical']}})]){
  db.setItem(INTERVIEW_DRAFT_KEY,raw);assert.deepEqual(readDraft(db,draft.owner,now),{kind:'removed'});assert.equal(db.getItem(INTERVIEW_DRAFT_KEY),null);assert.equal(db.getItem('unrelated'),'preserved');
 }
});
test('unavailable storage fails safely and never reports a successful save or discard',()=>{
 const db={getItem:()=>{throw new Error('blocked');},setItem:()=>{throw new Error('quota');},removeItem:()=>{throw new Error('blocked');}};
 assert.deepEqual(readDraft(db,fixture().owner,now),{kind:'unavailable'});assert.equal(writeDraft(db,fixture(),now),false);assert.equal(discardDraft(db),false);
});

test('a stale account check cannot re-enable cached contributor forms after a session change',async()=>{
 const {activePublicProfile,invalidateInterviewOwner,interviewOwnerSnapshot,subscribeInterviewOwner}=await import('../src/lib/interview-recovery-client');
 const original=globalThis.fetch;let resolve!:(value:Response)=>void;let notifications=0;const stop=subscribeInterviewOwner(()=>{notifications++;});
 try{
  invalidateInterviewOwner();globalThis.fetch=()=>new Promise<Response>(accept=>{resolve=accept;});const pending=activePublicProfile();invalidateInterviewOwner();resolve(Response.json({id:randomUUID(),username:'synthetic_public'}));await assert.rejects(pending);assert.equal(interviewOwnerSnapshot(),undefined);
  const publicId=randomUUID();globalThis.fetch=async()=>Response.json({id:publicId,username:'synthetic_public'});assert.equal(await activePublicProfile(),publicId);assert.equal(interviewOwnerSnapshot(),publicId);invalidateInterviewOwner();assert.equal(interviewOwnerSnapshot(),undefined);assert.ok(notifications>=2);
 }finally{globalThis.fetch=original;stop();invalidateInterviewOwner();}
});
