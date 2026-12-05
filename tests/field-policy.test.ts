import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { directoryCursor,directoryQuery,fieldSlug } from "../src/lib/field-policy";
import { discoveryQuery } from "../src/lib/discovery-policy";
import { encodeFeedCursor } from "../src/lib/feed-policy";
test("field and Room directory inputs are bounded, neutral and reject ownership",()=>{
 assert.equal(fieldSlug("healthcare-medicine"),"healthcare-medicine");
 for(const value of ["ab","Arts","a--b","a-","../identity","x".repeat(65)," x "])assert.throws(()=>fieldSlug(value));
 const options=directoryQuery(new URLSearchParams({q:"  Care   work ",field:"education",limit:"2"}),"rooms");
 assert.equal(options.q,"Care work");assert.equal(options.tsquery,"'Care':* & 'work':*");
 for(const query of ["limit=51","limit=0","field=a","field=education&field=arts-performance","accountId=forged","q=a","q=x&q=y","q="+("a".repeat(81)),"q=one+two+three+four+five+six+seven+eight+nine"])assert.throws(()=>directoryQuery(new URLSearchParams(query),"rooms"));
 assert.throws(()=>directoryQuery(new URLSearchParams({field:"education"}),"fields"));
});
test("directory cursors bind search, field and order without private identifiers",()=>{
 for(const kind of ["rooms","fields"] as const){
  const query=new URLSearchParams(kind==="rooms"?{q:"work",field:"education"}:{q:"work"}),options=directoryQuery(query,kind);
  const position={id:randomUUID(),key:kind==="rooms"?"waiting-room":30};
  query.set("cursor",directoryCursor(position,options.scope));assert.deepEqual(directoryQuery(query,kind).cursor,position);
  query.set("q","other");assert.throws(()=>directoryQuery(query,kind));
  query.set("q","work");if(kind==="rooms"){query.set("field","arts-performance");assert.throws(()=>directoryQuery(query,kind));}
  for(const cursor of ["broken","x".repeat(257),Buffer.from(JSON.stringify([1,options.scope,position.key,"private-account"])).toString("base64url")])assert.throws(()=>directoryQuery(new URLSearchParams({cursor}),kind));
 }
});
test("Explore includes fields, scopes Room/post filtering and rejects unsupported combinations",()=>{
 assert.equal(discoveryQuery(new URLSearchParams({q:"care",type:"fields"})).type,"fields");
 const options=discoveryQuery(new URLSearchParams({q:"care",type:"posts",field:"healthcare-medicine"}));
 const cursor=encodeFeedCursor({id:randomUUID(),createdAt:"2026-01-01T00:00:00.000Z"},options.scope);
 assert.ok(discoveryQuery(new URLSearchParams({q:"care",field:"healthcare-medicine",cursor})).cursor);
 assert.throws(()=>discoveryQuery(new URLSearchParams({q:"care",field:"education",cursor})));
 assert.throws(()=>discoveryQuery(new URLSearchParams({q:"care",cursor})));
 for(const type of ["profiles","companies","fields"])assert.throws(()=>discoveryQuery(new URLSearchParams({q:"care",type,field:"education"})));
});
