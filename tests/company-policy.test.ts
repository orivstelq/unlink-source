import assert from 'node:assert/strict';
import test from 'node:test';
import {companyRecordInput,companySlug} from '../src/lib/company-policy';
import {validatePostInput} from '../src/lib/post-policy';
import {companyFields} from './company-fixtures';
test('company facts require exact reviewed fields, safe HTTPS attribution and distinct bounded aliases',()=>{
 const input={id:null,version:0,...companyFields('synthetic-unit')};assert.equal(companyRecordInput(input).fields.slug,'synthetic-unit');
 for(const bad of [{...input,email:'forged'},{...input,name:'x'.repeat(121)},{...input,aliases:['Former',' former ']},{...input,aliases:Array(11).fill('x')},{...input,sourceType:'scraped'},{...input,sourceUrl:'javascript:alert(1)'},{...input,website:'https://localhost/'},{...input,sourceUrl:'https://company.example/?token=secret'},{...input,website:'https://user:pass@company.example/'},{...input,status:'verified'},{...input,reviewedAt:'bad'}])assert.throws(()=>companyRecordInput(bad));
 for(const slug of ['../private','Bad_slug','x'.repeat(81),''])assert.throws(()=>companySlug(slug));
});
test('company discussion accepts only an existing slug selector alongside Room/text, never facts or authorship',()=>{
 const post={roomSlug:'dev-room',title:'A discussion',body:'A synthetic experience',companySlug:'synthetic-unit'};assert.equal(validatePostInput(post).companySlug,'synthetic-unit');
 for(const key of ['companyId','companyName','companyWebsite','authorId','accountId','verifiedEmployee'])assert.throws(()=>validatePostInput({...post,[key]:'forged'}));
 assert.throws(()=>validatePostInput({...post,companySlug:null}));assert.throws(()=>validatePostInput({...post,companySlug:'../company'}));
});
