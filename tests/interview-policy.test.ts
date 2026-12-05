import assert from 'node:assert/strict';
import test from 'node:test';
import { validateInterviewInput } from '../src/lib/interview-policy';
import { interviewQuery } from '../src/lib/interview-discovery-policy';
import { encodeFeedCursor } from '../src/lib/feed-policy';
const input={roomSlug:'waiting-room',roleTitle:'Software engineer',companySlug:null,unlistedCompany:'Synthetic unlisted company',experienceType:'full_time',stages:['recruiter','technical'],format:'remote',topics:['TypeScript','Testing'],preparation:'Synthetic preparation advice.',narrative:'Synthetic experience, not real interview activity.',experienceMonth:'2026-10',outcome:'rejected'};
test('interview input is exact, bounded, Unicode-safe and distinguishes unlisted names from sourced facts',()=>{
 const now=new Date('2026-11-13T00:00:00Z');assert.deepEqual(validateInterviewInput(input,now),input);
 assert.equal(validateInterviewInput({...input,roleTitle:'  Software engineer  ',unlistedCompany:'',topics:[],preparation:null,experienceMonth:null},now).unlistedCompany,null);
 for(const key of ['accountId','authorId','id','isVerified','moderationStatus','companyId'])assert.throws(()=>validateInterviewInput({...input,[key]:'forged'},now));
 for(const bad of [{roleTitle:'x'},{roleTitle:'x'.repeat(101)},{narrative:' '},{narrative:'x'.repeat(5001)},{narrative:'\0'},{narrative:'\ud800'},{preparation:'x'.repeat(2001)},{companySlug:'microsoft'},{unlistedCompany:'x'.repeat(121)},{experienceMonth:'2026-10-01'},{experienceMonth:'2026-12'},{experienceMonth:'1999-12'},{outcome:'hired'},{experienceType:'verified_employee'},{format:'livestream'},{stages:[]},{stages:['technical','technical']},{stages:['confidential']},{topics:['sql','SQL']},{topics:Array(11).fill('topic')},{topics:['x'.repeat(41)]}])assert.throws(()=>validateInterviewInput({...input,...bad},now));
 assert.equal(validateInterviewInput({...input,narrative:'🙂'.repeat(5000),companySlug:'synthetic-listed',unlistedCompany:null},now).narrative.length,10000);
});
test('interview search scopes every filter, rejects forged selectors and bounds query cost and pagination',()=>{
 const query=new URLSearchParams({q:'testing advice',role:'engineer',stage:'technical',outcome:'rejected'});const first=interviewQuery(query);
 const cursor=encodeFeedCursor({id:'00000000-0000-4000-8000-000000000001',createdAt:'2026-11-13T00:00:00.000Z'},first.scope);
 query.set('cursor',cursor);assert.ok(interviewQuery(query).cursor);query.set('outcome','offer');assert.throws(()=>interviewQuery(query));
 for(const bad of ['q=a','q='+('x'.repeat(81)),'limit=51','stage=forged','outcome=hired','role=a','q=a&q=b','company=../../identity','accountId=forged','q=one two three four five six seven eight nine'])assert.throws(()=>interviewQuery(new URLSearchParams(bad)));
 const injection=interviewQuery(new URLSearchParams({q:"engineer'; DROP TABLE identity.accounts; --"}));assert.ok(!injection.tsquery?.includes(';'));
 assert.equal(interviewQuery(new URLSearchParams()).q,'');
});

test('interview edits reuse creation validation and accept only mutable fields plus a saved version',async()=>{
 const {validateInterviewEditInput}=await import('../src/lib/interview-policy');
 const {roomSlug,...fields}=input;void roomSlug;
 assert.equal(validateInterviewEditInput({...fields,expectedVersion:0},new Date('2026-11-13T00:00:00Z')).expectedVersion,0);
 for(const change of [{expectedVersion:-1},{expectedVersion:1.5},{expectedVersion:'0'},{roomSlug:'dev-room'},{id:'forged'},{accountId:'forged'},{authorId:'forged'},{moderationStatus:'visible'},{verified:true},{stages:[]},{narrative:''}])assert.throws(()=>validateInterviewEditInput({...fields,expectedVersion:0,...change},new Date('2026-11-13T00:00:00Z')));
});

test('contributor errors identify a field while preserving the publishing bounds',async()=>{
 const {InterviewInputError}=await import('../src/lib/interview-policy');
 for(const [field,value] of Object.entries({roleTitle:'',narrative:'',stages:[],topics:['x'.repeat(41)],companySlug:'../../forged',preparation:'x'.repeat(2001),experienceType:'invalid',experienceMonth:'2026-11-01'}))assert.throws(()=>validateInterviewInput({...input,[field]:value},new Date('2026-11-13T00:00:00Z')),error=>error instanceof InterviewInputError&&error.field===field);
});
