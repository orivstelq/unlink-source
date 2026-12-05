import test from 'node:test';import assert from 'node:assert/strict';
import {validateStructuredInput,validateStructuredEdit} from '../src/lib/structured-post-policy';
import {parsePostFeedQuery,encodeFeedCursor} from '../src/lib/feed-policy';
import {discoveryQuery} from '../src/lib/discovery-policy';
import {randomUUID} from 'node:crypto';
const input=()=>({kind:'field-note',roomSlug:'waiting-room',title:'Synthetic Field Note',body:'Synthetic firsthand narrative, not a real account.',fieldNote:{fieldId:null,context:null,careerStage:null,surprise:null,misconceptions:null,wishKnown:null,advice:null}});
test('Field Notes validate bounded exact fields without implying professional verification',()=>{
 assert.deepEqual(validateStructuredInput(input()),input());
 const valid=validateStructuredInput({...input(),title:'  A note  ',fieldNote:{...input().fieldNote,context:'Photography',careerStage:'learning',advice:'Ask about expectations.'}});assert.ok(valid.kind==='field-note');assert.equal(valid.title,'A note');assert.equal(valid.fieldNote.context,'Photography');
 for(const patch of [{accountId:randomUUID()},{authorId:randomUUID()},{verified:true},{kind:'crossroads'},{kind:null},{title:''},{title:'x'.repeat(151)},{body:'x'.repeat(3001)},{body:'\ud800'},{body:'\0'},{companySlug:'unapproved'},{attachments:[]}])assert.throws(()=>validateStructuredInput({...input(),...patch}));
 for(const patch of [{fieldId:'invalid'},{context:'x'.repeat(81)},{careerStage:'doctor'},{surprise:'x'.repeat(601)},{advice:{}},{email:'private@example.test'},{wishKnown:1}])assert.throws(()=>validateStructuredInput({...input(),fieldNote:{...input().fieldNote,...patch}}));
 assert.equal(validateStructuredInput({...input(),body:'😀'.repeat(3000)}).body.length,6000);
});
test('structured editing does not accept Room/identity changes and requires an expected version',()=>{
 const {roomSlug,...mutable}=input();void roomSlug;
 assert.equal(validateStructuredEdit({...mutable,expectedVersion:0}).expectedVersion,0);
 for(const changes of [{expectedVersion:-1},{expectedVersion:1.1},{expectedVersion:'0'},{expectedVersion:null},{roomSlug:'waiting-room'},{postId:randomUUID()}])assert.throws(()=>validateStructuredEdit({...mutable,expectedVersion:0,...changes}));
});
test('format and search cursors cannot cross discovery scopes',()=>{
 const cursor=encodeFeedCursor({id:randomUUID(),createdAt:'2026-11-17T12:00:00.000Z'},'all:field-note');
 assert.equal(parsePostFeedQuery(new URLSearchParams({format:'field-note',cursor}),'all').format,'field-note');
 assert.throws(()=>parsePostFeedQuery(new URLSearchParams({cursor}),'all'));
 for(const query of ['format=insider','format=field-note&format=field-note','authorId=forged'])assert.throws(()=>parsePostFeedQuery(new URLSearchParams(query),'all'));
 assert.notEqual(discoveryQuery(new URLSearchParams({q:'photo',format:'field-note'})).scope,discoveryQuery(new URLSearchParams({q:'photo'})).scope);
 assert.throws(()=>discoveryQuery(new URLSearchParams({q:'photo',type:'profiles',format:'field-note'})));
});

test('Crossroads require two to four exact, bounded, distinctly named choices',()=>{
 const decision={kind:'crossroads',roomSlug:'waiting-room',title:'A decision',body:'Synthetic decision context.',crossroads:{fieldId:null,choices:[{name:'Study',tradeoffs:'Time to learn.'},{name:'Work',tradeoffs:'Practical experience.'}],question:null}};
 const valid=validateStructuredInput(decision);assert.ok(valid.kind==='crossroads');assert.equal(valid.crossroads.choices[1].name,'Work');
 for(const choices of [[],decision.crossroads.choices.slice(0,1),Array(5).fill(decision.crossroads.choices[0]),[{name:'Study',tradeoffs:''},decision.crossroads.choices[1]],[{name:'Study',tradeoffs:'A'},{name:' study ',tradeoffs:'B'}],[{name:'x'.repeat(81),tradeoffs:'A'},decision.crossroads.choices[1]],[{name:'A',tradeoffs:'x'.repeat(601)},decision.crossroads.choices[1]],[{name:'A',tradeoffs:'A',votes:10},decision.crossroads.choices[1]]])assert.throws(()=>validateStructuredInput({...decision,crossroads:{...decision.crossroads,choices}}));
 for(const patch of [{followUp:'An outcome'},{verified:true},{fieldNote:{}},{companySlug:'unapproved'}])assert.throws(()=>validateStructuredInput({...decision,...patch}));
 assert.throws(()=>validateStructuredInput({...decision,crossroads:{...decision.crossroads,question:'x'.repeat(801)}}));
 assert.equal(parsePostFeedQuery(new URLSearchParams({format:'crossroads'}),'all').format,'crossroads');
 assert.notEqual(discoveryQuery(new URLSearchParams({q:'learn',format:'crossroads'})).scope,discoveryQuery(new URLSearchParams({q:'learn',format:'field-note'})).scope);
});


test('Follow-Ups are optional Crossroads metadata with bounded self-reported context',()=>{
 const decision={kind:'crossroads',roomSlug:'waiting-room',title:'A decision',body:'Synthetic context.',crossroads:{fieldId:null,choices:[{name:'A',tradeoffs:'A'},{name:'B',tradeoffs:'B'}],question:null}};
 const valid=validateStructuredInput({...decision,crossroads:{...decision.crossroads,followUp:{outcome:'learned',narrative:'Synthetic update context.'}}});assert.ok(valid.kind==='crossroads');assert.equal(valid.crossroads.followUp?.outcome,'learned');
 assert.ok(validateStructuredInput({...decision,crossroads:{...decision.crossroads,followUp:null}}));
 for(const followUp of [{outcome:'verified_success',narrative:''},{outcome:null,narrative:''},{outcome:'learned',narrative:'x'.repeat(1001)},{outcome:'learned',narrative:'ok',authorId:randomUUID()},{outcome:'learned',narrative:'ok',createdAt:'2026-11-18'}])assert.throws(()=>validateStructuredInput({...decision,crossroads:{...decision.crossroads,followUp}}));
 assert.throws(()=>validateStructuredInput({...input(),fieldNote:{...input().fieldNote,followUp:{outcome:'learned',narrative:'Not a decision'}}}));
});
