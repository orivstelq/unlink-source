import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { discoveryQuery } from "../src/lib/discovery-policy";
import { profileInput,publicUsername } from "../src/lib/profile-policy";
import { encodeFeedCursor } from "../src/lib/feed-policy";
import { latencyDistribution } from "../scripts/performance-stats";
test("public fields are bounded plain text and never accept identity, usernames, avatars or permissions",()=>{
 assert.deepEqual(profileInput({displayName:"  A pseudonym  ",bio:" \n ",version:0}),{displayName:"A pseudonym",bio:null,version:0});
 for(const field of ["accountId","profileId","username","email","image","avatarUrl","isModerator"])assert.throws(()=>profileInput({displayName:"Name",bio:"Bio",version:0,[field]:"forged"}));
 for(const input of [{displayName:"x".repeat(81),bio:"",version:0},{displayName:"",bio:"x".repeat(501),version:0},{displayName:"bad\nname",bio:"",version:0},{displayName:"bad\0",bio:"",version:0},{displayName:"",bio:"\ud800",version:0},{displayName:"",bio:"",version:-1},{displayName:"",bio:"",version:2147483647}])assert.throws(()=>profileInput(input));
 assert.equal(publicUsername("Public_Name"),"public_name");for(const name of ["a","../private","email@example.test"," x "])assert.throws(()=>publicUsername(name));
});
test("search terms, result types, limits and cursors remain bounded and parameter-ready",()=>{
 const options=discoveryQuery(new URLSearchParams({q:"  Build   teams ",type:"posts"}));assert.equal(options.q,"Build teams");assert.equal(options.tsquery,"'Build':* & 'teams':*");
 assert.equal(discoveryQuery(new URLSearchParams()).q,"");
 const invalidQueries:Record<string,string>[]=[{q:"a"},{q:"* | !!"},{q:"x".repeat(81)},{q:"one two three four five six seven eight nine"},{q:"valid",type:"employers"},{q:"valid",accountId:"forged"},{q:"valid",limit:"51"}];
 for(const query of invalidQueries)assert.throws(()=>discoveryQuery(new URLSearchParams(query)));
 const cursor=encodeFeedCursor({id:randomUUID(),createdAt:"2026-01-01T00:00:00.000Z"},options.scope);
 assert.ok(discoveryQuery(new URLSearchParams({q:"Build teams",cursor})).cursor);
 assert.throws(()=>discoveryQuery(new URLSearchParams({q:"other",cursor})));assert.throws(()=>discoveryQuery(new URLSearchParams({q:"Build teams",type:"profiles",cursor})));
 assert.throws(()=>discoveryQuery(new URLSearchParams("q=build&q=other")));
 assert.ok(!discoveryQuery(new URLSearchParams({q:"'; SELECT"})).tsquery.includes(";"));
});
test("performance percentiles use nearest-rank samples without mutating input",()=>{
 const samples=[5,1,3,2,4];assert.deepEqual(latencyDistribution(samples),{samples:5,minMs:1,p50Ms:3,p95Ms:5,p99Ms:5,maxMs:5});assert.deepEqual(samples,[5,1,3,2,4]);assert.throws(()=>latencyDistribution([]));assert.throws(()=>latencyDistribution([NaN]));
});
