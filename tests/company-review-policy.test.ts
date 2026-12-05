import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {reviewEnvelope} from '../src/lib/company-review-policy';
test('review commands reject forged authority and require exact publication confirmation and operation keys',()=>{
 const payload={id:randomUUID(),version:1,confirmation:'APPROVE',operatorRef:'TEST-REVIEW',reason:'Synthetic decision'};assert.equal(reviewEnvelope({action:'approve',requestId:randomUUID(),payload}).action,'approve');
 for(const value of [{action:'approve',requestId:randomUUID(),payload:{...payload,approvedAt:new Date().toISOString()}},{action:'publish',requestId:randomUUID(),payload},{action:'publish',requestId:null,payload:{...payload,confirmation:'PUBLISH'}},{action:'approve',requestId:randomUUID(),payload:{...payload,isCurator:true}},{action:'status',requestId:randomUUID(),payload:{companyId:payload.id,version:0,status:'active',operatorRef:'TEST-REVIEW',reason:'Bypass source review'}}])assert.throws(()=>reviewEnvelope(value));
});
test('real company candidates contain minimal source-backed drafts with no approval or usage authorization claimed',()=>{
 for(const name of ['microsoft','adobe','nvidia']){const value=JSON.parse(readFileSync(`data/company-review-candidates/${name}.json`,'utf8'));assert.equal(reviewEnvelope(value).action,'save');assert.equal(value.payload.rights.status,'pending');assert.equal(value.payload.id,null);assert.equal(value.payload.proposed.description,null);assert.equal(value.payload.proposed.industry,null);assert.deepEqual(Object.keys(value.payload.provenance).sort(),['name','website']);
 const bad=structuredClone(value);delete bad.payload.provenance.website;assert.throws(()=>reviewEnvelope(bad));const forged=structuredClone(value);forged.payload.submitterEmail='private@example.test';assert.throws(()=>reviewEnvelope(forged));}
});
test('private queues and correction intake are bounded and accept no submitter identity',()=>{
 assert.equal(reviewEnvelope({action:'read',requestId:null,payload:{kind:'corrections',id:null,limit:20,cursor:null}}).action,'read');
 assert.throws(()=>reviewEnvelope({action:'read',requestId:null,payload:{kind:'corrections',id:null,limit:51,cursor:null}}));
 const payload={companyId:randomUUID(),category:'website',sourceUrl:'https://source.example/about',operatorRef:'TEST-INTAKE',reason:'Synthetic correction'};
 assert.equal(reviewEnvelope({action:'correction',requestId:randomUUID(),payload}).action,'correction');for(const key of ['accountId','email','submitter','isModerator'])assert.throws(()=>reviewEnvelope({action:'correction',requestId:randomUUID(),payload:{...payload,[key]:'forged'}}));
});

test('privacy redaction accepts only a fixed target, never replacement text or permission claims',()=>{
 const value={action:'redact',requestId:randomUUID(),payload:{kind:'review',id:randomUUID(),version:2}};
 assert.equal(reviewEnvelope(value).action,'redact');
 for(const payload of [{...value.payload,replacement:'Rewrite approval'},{...value.payload,operatorId:randomUUID()},{...value.payload,kind:'account'},{...value.payload,version:-1}])assert.throws(()=>reviewEnvelope({...value,payload}));
 const approval={action:'approve',requestId:randomUUID(),payload:{id:randomUUID(),version:1,operatorRef:'SYNTHETIC',reason:'Synthetic explicit approval'}};
 assert.throws(()=>reviewEnvelope(approval));assert.equal(reviewEnvelope({...approval,payload:{...approval.payload,confirmation:'APPROVE'}}).action,'approve');
});
