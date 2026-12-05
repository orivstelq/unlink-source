import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID} from "node:crypto";
import {fieldSelection} from "../src/lib/private-fields-policy";
import {issueFieldContext,validFieldContext,followingQuery,followingCursor} from "../src/lib/field-context";
import {issueInsiderContext} from "../src/lib/insider-context";
test("private field selections reject ownership, duplicates and unbounded or invalid choices",()=>{
 const id=randomUUID();assert.deepEqual(fieldSelection({version:0,fieldIds:[]}),{version:0,fieldIds:[]});assert.equal(fieldSelection({version:2,fieldIds:[id.toUpperCase()]}).fieldIds[0],id);
 for(const value of [{fieldIds:[id],version:0,accountId:randomUUID()},{fieldIds:[id,id.toUpperCase()],version:0},{fieldIds:Array.from({length:31},()=>randomUUID()),version:0},{fieldIds:["invalid"],version:0},{fieldIds:[],version:-1},{fieldIds:[],version:1.5},{fieldIds:[],version:"0"},{fieldIds:null,version:0}])assert.throws(()=>fieldSelection(value));
});
test("private field view preconditions are random, session-bound and separated from Insider",()=>{
 const secret="synthetic-test-secret-".repeat(3),session=randomUUID(),context=issueFieldContext(session,secret);
 assert.ok(validFieldContext(context,session,secret));assert.notEqual(issueFieldContext(session,secret),context);assert.ok(!context.includes(session));
 for(const [value,actor,key]of [[context,randomUUID(),secret],[context,session,secret+"x"],["invalid",session,secret],[issueInsiderContext(session,secret),session,secret]])assert.equal(validFieldContext(value,actor,key),false);
});
test("Following cursor integrity binds session, normalized search, version and public Room position",()=>{
 const session=randomUUID(),secret="synthetic-cursor-key-".repeat(3),position={version:2,key:"breakroom",id:randomUUID()},cursor=followingCursor(position,"care work",session,secret);
 assert.deepEqual(followingQuery(new URLSearchParams({q:" Care  work ",cursor,limit:"1"}),session,secret).cursor,position);
 assert.throws(()=>followingQuery(new URLSearchParams({q:"care work",cursor}),randomUUID(),secret));
 assert.throws(()=>followingQuery(new URLSearchParams({q:"other",cursor}),session,secret));
 const data=JSON.parse(Buffer.from(cursor,"base64url").toString());data[1]++;assert.throws(()=>followingQuery(new URLSearchParams({q:"care work",cursor:Buffer.from(JSON.stringify(data)).toString("base64url")}),session,secret));
 assert.ok(!Buffer.from(cursor,"base64url").toString().includes(session));
});
test("Following queries are bounded and accept no field or account selectors",()=>{
 const session=randomUUID(),secret="synthetic-key".repeat(4);
 for(const q of ["accountId=forged","field=education","view=all","q=x&q=y","limit=51","cursor=invalid","q="+"a".repeat(81)])assert.throws(()=>followingQuery(new URLSearchParams(q),session,secret));
 assert.equal(followingQuery(new URLSearchParams(),session,secret).limit,20);
});
