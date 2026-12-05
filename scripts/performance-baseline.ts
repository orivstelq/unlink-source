import {interviewPage} from "../src/server/db/interviews";
import {cleanupCompanyReviewFixtures} from '../tests/company-fixtures';
import {publicCompany,companyFeed,companyDirectory} from '../src/server/db/companies';
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir,writeFile } from "node:fs/promises";
import { resolve,dirname } from "node:path";
import { Client } from "pg";
import { databaseUrl } from "./database-env";
import { getPublicFeed } from "../src/server/db/content";
import { getContentDatabase,getWriterDatabase,closeDatabaseConnections } from "../src/server/db/clients";
import { profilePage,discover,discoveryInnerStatement } from "../src/server/db/discovery";
import { discoveryQuery } from "../src/lib/discovery-policy";
import { latencyDistribution } from "./performance-stats";
const size={interviewExperiences:200,companies:200,profiles:32,rootPosts:1000,replies:4000,likes:8000,hotThreadReplies:1000,iterations:24,concurrency:4,warmups:3};
const owner=new Client({connectionString:databaseUrl("test","owner"),statement_timeout:60000});const reader=new Client({connectionString:databaseUrl("test","content"),statement_timeout:10000});
const run=randomUUID().replaceAll("-","").slice(0,8);let ready=false;let stage="validation";const companies:string[]=[];const companySlugs:string[]=[];const accounts:string[]=[];const profiles:string[]=[];const sessions:string[]=[];const usernames:string[]=[];const metrics:Record<string,unknown>={};
function planSummary(plan:Record<string,unknown>):unknown{
 const node=plan as {"Node Type":string;"Index Name"?:string;"Actual Rows"?:number;"Actual Loops"?:number;"Shared Hit Blocks"?:number;Plans?:Record<string,unknown>[]};
 return {node:node["Node Type"],index:node["Index Name"],rows:node["Actual Rows"],loops:node["Actual Loops"],sharedHits:node["Shared Hit Blocks"],children:node.Plans?.map(planSummary)};
}
async function measure(name:string,operation:(index:number)=>Promise<unknown>,writes=false){
 for(let i=0;i<size.warmups;i++)await operation(writes?size.iterations+i:i);
 const samples:number[]=[];let next=0;const began=performance.now();
 await Promise.all(Array.from({length:size.concurrency},async()=>{while(next<size.iterations){const index=next++;const start=performance.now();await operation(index);samples.push(performance.now()-start);}}));
 const durationMs=performance.now()-began;metrics[name]={...latencyDistribution(samples),concurrency:size.concurrency,durationMs:Number(durationMs.toFixed(3)),operationsPerSecond:Number((samples.length*1000/durationMs).toFixed(2))};
}
try{
 const args=process.argv.slice(2);if(args.length>1||args.some(arg=>!arg.startsWith("--output=.tmp/")))throw new Error("Only an optional ignored output path is accepted");
 await owner.connect();await reader.connect();assert.deepEqual((await owner.query("SELECT current_database() AS database,current_user AS role,pg_try_advisory_lock(1936617316,1701737590) AS locked")).rows[0],{database:"unlinked_test",role:"unlinked_test_owner",locked:true});
 for(const table of ["identity.company_reviews","identity.company_corrections","identity.company_review_events","community.companies","identity.accounts","community.profiles","community.posts","identity.item_likes","identity.saved_posts","identity.deletion_ledger","identity.retired_emails","identity.retired_usernames","identity.moderation_events","identity.moderator_access_events","identity.post_reports"])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,0,"Empty isolated test fixtures required");
 ready=true;stage="synthetic fixture setup";
 for(let i=0;i<size.profiles;i++){
  const account=(await owner.query("INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id",[`performance_${run}_${i}@unlinked.example`])).rows[0].id;accounts.push(account);
  const session=(await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING id",[account,randomUUID()])).rows[0].id;sessions.push(session);
  const username=`perf_${run}_${i}`;usernames.push(username);const profile=(await owner.query("SELECT * FROM identity.complete_onboarding($1,$2)",[session,username])).rows[0].id;profiles.push(profile);
  await owner.query("UPDATE community.profiles SET display_name='Synthetic benchmark profile',bio=$2 WHERE id=$1",[profile,i===0?"needleprofile engineering benchmark":"Synthetic engineering benchmark"]);
 }
 const directoryRows=await owner.query("INSERT INTO community.companies(slug,name,website,source_type,source_url,reviewed_at) SELECT 'synthetic-perf-'||$1||'-'||i,CASE WHEN i=0 THEN 'Synthetic needlecompany fixture' ELSE 'Synthetic company '||i END,'https://synthetic-'||i||'.example/','official_site','https://synthetic-'||i||'.example/about',now() FROM generate_series(0,$2-1) i RETURNING id,slug",[run,size.companies]);
 // Owner-only synthetic benchmark setup; no real source approvals or live records.
 await owner.query("UPDATE community.companies SET review_state='approved',review_expires_at=now()+interval '180 days',published_at=now()");
 for(const row of directoryRows.rows){companies.push(row.id);companySlugs.push(row.slug);}
 const room=(await owner.query("SELECT id FROM community.rooms WHERE slug='dev-room'")).rows[0].id;
 const roots=(await owner.query("INSERT INTO community.posts(profile_id,room_id,title,body,hidden_at) SELECT ($1::uuid[])[(i%32)+1],$2,'Synthetic baseline item '||i,CASE WHEN i%20=0 THEN 'needleprefix engineering benchmark' ELSE 'Synthetic engineering benchmark' END,CASE WHEN i%10=1 THEN clock_timestamp() END FROM generate_series(0,$3-1) i RETURNING id",[profiles,room,size.rootPosts])).rows.map(row=>row.id);
 await owner.query("UPDATE community.posts p SET company_id=($2::uuid[])[((x.n-1)%10)+1] FROM unnest($1::uuid[]) WITH ORDINALITY x(id,n) WHERE p.id=x.id",[roots,companies]);
 await owner.query("UPDATE community.posts SET created_at=clock_timestamp() WHERE id=$1",[roots[0]]);
 await owner.query("INSERT INTO community.posts(profile_id,room_id,title,body,is_reply,root_post_id,depth) SELECT ($1::uuid[])[(i%32)+1],$2,'Reply','Synthetic benchmark reply',true,CASE WHEN i<$4 THEN ($3::uuid[])[1] ELSE ($3::uuid[])[(i%1000)+1] END,1 FROM generate_series(0,$5-1) i",[profiles,room,roots,size.hotThreadReplies,size.replies]);
 await owner.query("INSERT INTO identity.item_likes(account_id,post_id) SELECT ($1::uuid[])[(i%32)+1],($2::uuid[])[(i%999)+2] FROM generate_series(0,$3-1) i ON CONFLICT DO NOTHING",[accounts,roots,size.likes]);
 await owner.query("INSERT INTO community.interview_experiences(post_id,role_title,unlisted_company,experience_type,stages,format,topics,preparation,outcome) SELECT id,'Synthetic benchmark engineer',NULL,'full_time',ARRAY['recruiter','technical'],'remote',CASE WHEN n%20=0 THEN ARRAY['needleinterview'] ELSE ARRAY['Testing'] END,'Synthetic benchmark preparation; not genuine interview activity',CASE WHEN n%3=0 THEN 'rejected' ELSE 'offer' END FROM unnest($1::uuid[]) WITH ORDINALITY x(id,n)",[roots.slice(0,size.interviewExperiences)]);
 await owner.query("ANALYZE community.interview_experiences; ANALYZE community.companies; ANALYZE community.posts; ANALYZE community.profiles; ANALYZE identity.item_likes");
 const db=await getContentDatabase("test");const writer=await getWriterDatabase("test");
 const cursor=(await reader.query("SELECT * FROM community.reply_page($1,NULL,NULL,20)",[roots[0]])).rows.at(-1);
 stage="timed reads";
 await measure("feed",()=>getPublicFeed({limit:20},"test"));
 await measure("paginatedReplies",()=>db.$queryRaw`SELECT * FROM community.reply_page(${roots[0]}::uuid,${cursor.created_at.toISOString()}::timestamptz,${cursor.id}::uuid,21)`);
 await measure("likeReplyCounts",()=>db.$queryRaw`SELECT * FROM community.item_totals(${roots.slice(0,20)}::uuid[])`);
 await measure("publicProfile",()=>profilePage(usernames[0],new URLSearchParams({limit:"20"}),"test"));
 await measure("searchSelective",()=>discover(new URLSearchParams({q:"needleprefix",type:"posts",limit:"20"}),"test"));
 await measure("searchBroad",()=>discover(new URLSearchParams({q:"synthetic",type:"posts",limit:"20"}),"test"));
 await measure("companyLookup",()=>publicCompany(companySlugs[0],"test"));
 await measure("companyFeed",()=>companyFeed(companySlugs[0],new URLSearchParams({limit:"20"}),"test"));
 await measure("companySearch",()=>companyDirectory(new URLSearchParams({q:"needlecompany"}),"test"));
 await measure("interviewDirectory",()=>interviewPage(new URLSearchParams({limit:"20"}),"test"));
 await measure("interviewSearch",()=>interviewPage(new URLSearchParams({q:"needleinterview",limit:"20"}),"test"));
 await measure("interviewFilters",()=>interviewPage(new URLSearchParams({role:"engineer",stage:"technical",outcome:"rejected",limit:"20"}),"test"));
 stage="query plans";
 const interviewPlan=(await owner.query("EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT e.post_id,e.created_at FROM community.interview_experiences e JOIN community.posts p ON p.id=e.post_id WHERE e.search_document@@to_tsquery('simple',$1) AND community.public_item_visible(e.post_id) ORDER BY e.created_at DESC,e.post_id DESC LIMIT 21",["'needleinterview':*"])).rows[0]["QUERY PLAN"][0];
 const interviewFilterPlan=(await owner.query("EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT e.post_id,e.created_at FROM community.interview_experiences e JOIN community.posts p ON p.id=e.post_id WHERE to_tsvector('simple',e.role_title)@@to_tsquery('simple',$1) AND e.stages@>ARRAY['technical'] AND e.outcome='rejected' AND community.public_item_visible(e.post_id) ORDER BY e.created_at DESC,e.post_id DESC LIMIT 21",["'engineer':*"])).rows[0]["QUERY PLAN"][0];
 const companyPlan=(await owner.query("EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT id FROM community.companies WHERE status<>'withdrawn' AND review_state='approved' AND review_expires_at>clock_timestamp() AND community.company_document(name,industry,description,aliases)@@to_tsquery('simple',$1) ORDER BY created_at DESC,id DESC LIMIT 21",["'needlecompany':*"])).rows[0]["QUERY PLAN"][0];
 const companyFeedPlan=(await reader.query("EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT id FROM community.posts WHERE company_id=$1 AND NOT is_reply AND hidden_at IS NULL AND deleted_at IS NULL AND purged_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 21",[companies[0]])).rows[0]["QUERY PLAN"][0];
 const searchSql=discoveryInnerStatement(discoveryQuery(new URLSearchParams({q:"needleprefix",type:"posts",limit:"20"})));
 const searchPlan=(await owner.query(`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${searchSql.text}`,searchSql.values)).rows[0]["QUERY PLAN"][0];
 const countSql="SELECT p.id,(SELECT count(*) FROM identity.item_likes l WHERE l.post_id=p.id),(CASE WHEN p.is_reply THEN (SELECT count(*) FROM community.posts q WHERE q.is_reply AND q.parent_id=p.id AND community.public_item_visible(q.id)) ELSE (SELECT count(*) FROM community.posts q WHERE q.is_reply AND q.root_post_id=p.id AND community.public_item_visible(q.id)) END) FROM community.posts p WHERE p.id=ANY($1::uuid[]) AND community.public_item_visible(p.id)";
 const countPlan=(await owner.query(`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${countSql}`,[roots.slice(0,20)])).rows[0]["QUERY PLAN"][0];
 stage="concurrent authorized writes";
 await measure("concurrentLikesAndPosts",async i=>Promise.all([
 writer.$queryRaw`SELECT community.set_like(${sessions[i]}::uuid,${roots[0]}::uuid,true)`,
 writer.$queryRaw`SELECT * FROM community.publish_post(${sessions[i]}::uuid,'dev-room','Synthetic timed post','Disposable performance fixture',${randomUUID()}::uuid)`,
 ]),true);
 const result={status:"completed",scope:"Local PostgreSQL/DAL; excludes HTTP, browser and Better Auth cookie validation",recordedAt:new Date().toISOString(),node:process.version,postgres:(await owner.query("SHOW server_version")).rows[0].server_version,dataset:size,metrics,plans:{interviewSearch:{executionRole:"trusted reader-function-owner inspection",executionMs:interviewPlan["Execution Time"],plan:planSummary(interviewPlan.Plan)},interviewFilters:{executionRole:"trusted reader-function-owner inspection",executionMs:interviewFilterPlan["Execution Time"],plan:planSummary(interviewFilterPlan.Plan)},companySearch:{executionRole:"trusted function-owner inspection",executionMs:companyPlan["Execution Time"],plan:planSummary(companyPlan.Plan)},companyFeed:{executionRole:"content",executionMs:companyFeedPlan["Execution Time"],plan:planSummary(companyFeedPlan.Plan)},search:{executionRole:"trusted search-function-owner inspection",planningMs:searchPlan["Planning Time"],executionMs:searchPlan["Execution Time"],plan:planSummary(searchPlan.Plan)},countInner:{planningMs:countPlan["Planning Time"],executionMs:countPlan["Execution Time"],executionRole:"trusted function-owner inspection",plan:planSummary(countPlan.Plan)}}};
 if(args[0]){const output=resolve(args[0].slice(9));if(!output.startsWith(resolve(".tmp")+"/"))throw new Error("Private ignored output only");await mkdir(dirname(output),{recursive:true,mode:0o700});await writeFile(output,JSON.stringify(result,null,2)+"\n",{flag:"wx",mode:0o600});}
 console.log(JSON.stringify(result));
}catch{console.error(JSON.stringify({status:"failed",stage,message:"Performance baseline failed. Use only empty migrated unlinked_test with exclusive access. No production-scale claim is made."}));process.exitCode=1;}
finally{
 try{if(ready){assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.accounts WHERE id<>ALL($1::uuid[])",[accounts])).rows[0].n,0);for(const account of accounts)await owner.query("SELECT identity.purge_account($1,clock_timestamp())",[account]);await owner.query("DELETE FROM community.companies WHERE id=ANY($1::uuid[])",[companies]);await cleanupCompanyReviewFixtures(owner);await owner.query("DELETE FROM identity.retired_usernames;DELETE FROM identity.retired_emails");}}
 catch{console.error(JSON.stringify({status:"cleanup-failed",message:"Inspect only synthetic unlinked_test fixtures before retrying."}));process.exitCode=1;}
 await closeDatabaseConnections();await owner.end();await reader.end();
}
