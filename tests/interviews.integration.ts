import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { databaseName, databaseUrl } from '../scripts/database-env';
import { interviewFields } from './interview-fixtures';
import { companyFields,approveSyntheticCompany,cleanupCompanyReviewFixtures } from './company-fixtures';
import { interviewPage } from '../src/server/db/interviews';
import { getPublicPost } from '../src/server/db/content';
import { closeDatabaseConnections } from '../src/server/db/clients';
const code=(...codes:string[])=>(error:unknown)=>{assert.ok(error instanceof Error&&'code'in error);assert.ok(codes.includes(String(error.code)),`Expected ${codes.join('/')} but received ${error.code}`);return true;};
test('structured interview ownership, discovery, moderation, lifecycle and privileges',{timeout:90000},async t=>{
 const owner=new Client({connectionString:databaseUrl('test','owner')}),writer=new Client({connectionString:databaseUrl('test','writer')}),other=new Client({connectionString:databaseUrl('test','writer')}),content=new Client({connectionString:databaseUrl('test','content')}),safety=new Client({connectionString:databaseUrl('test','safety')}),mod=new Client({connectionString:databaseUrl('test','moderation')}),dev=new Client({connectionString:databaseUrl('development','content')});
 const clients=[owner,writer,other,content,safety,mod,dev];const actors:{id:string;session:string;profile:string}[]=[];let ready=false;let companyId:string|undefined;
 await Promise.all(clients.map(db=>db.connect()));
 const snapshot=(await dev.query('SELECT (SELECT count(*) FROM community.posts) AS posts,(SELECT count(*) FROM community.profiles) AS profiles,(SELECT count(*) FROM community.companies) AS companies')).rows;
 t.after(async()=>{try{if(ready){
  await owner.query('DROP TRIGGER IF EXISTS fail_interview_deletion ON identity.accounts; DROP FUNCTION IF EXISTS identity.fail_interview_deletion()');
  for(const actor of actors)await owner.query('SELECT identity.purge_account($1,clock_timestamp())',[actor.id]);
  if(companyId)await owner.query('DELETE FROM community.companies WHERE id=$1',[companyId]);
  await cleanupCompanyReviewFixtures(owner);
  await owner.query('ALTER TABLE identity.moderation_events DISABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events DISABLE TRIGGER audit_immutable');
  try{await owner.query('DELETE FROM identity.post_reports;DELETE FROM identity.moderation_events;DELETE FROM identity.moderator_access_events;DELETE FROM identity.retired_emails;DELETE FROM identity.retired_usernames;DELETE FROM identity.deletion_ledger');}finally{await owner.query('ALTER TABLE identity.moderation_events ENABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events ENABLE TRIGGER audit_immutable');}
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.interview_experiences')).rows[0].n,0);
  assert.deepEqual((await dev.query('SELECT (SELECT count(*) FROM community.posts) AS posts,(SELECT count(*) FROM community.profiles) AS profiles,(SELECT count(*) FROM community.companies) AS companies')).rows,snapshot);
 }}finally{await closeDatabaseConnections();await Promise.all(clients.map(db=>db.end()));}});
 assert.deepEqual((await owner.query('SELECT current_database() AS database,current_user AS role,pg_try_advisory_lock(1936617316,1701737590) AS locked')).rows[0],{database:`${databaseName("test")}`,role:`${databaseName("test")}_owner`,locked:true});
 for(const table of ['identity.accounts','community.posts','community.companies','identity.moderation_events','identity.company_review_events'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,0,'Empty isolated fixtures required');ready=true;
 for(let i=0;i<4;i++){
  const id=(await owner.query('INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id',[`interview_fixture_${randomUUID()}@unlinked.example`])).rows[0].id;
  const session=(await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour') RETURNING id",[id,randomUUID()])).rows[0].id;
  const actor={id,session,profile:''};actors.push(actor);if(i<3)actor.profile=(await owner.query('SELECT * FROM identity.complete_onboarding($1,$2)',[session,`iv_${randomUUID().replaceAll('-','').slice(0,15)}`])).rows[0].id;
 }
 const[a,b,m,pending]=actors;await owner.query("SELECT identity.set_moderator($1,true,'SYNTHETIC-INTERVIEWS')",[m.profile]);
 const publish=async(actor:typeof a,input:object=interviewFields(),key=randomUUID(),db=writer)=>(await db.query('SELECT * FROM community.publish_interview($1,$2,$3)',[actor.session,JSON.stringify(input),key])).rows[0] as {id:string;created:boolean};
 const reset=()=>owner.query('DELETE FROM identity.posting_limits');let first:string;
 const mutable=(input=interviewFields())=>{const{roomSlug,...fields}=input;void roomSlug;return fields;};
 const edit=async(actor:typeof a,id:string,input:object=mutable(),version=0,key=randomUUID(),db=writer)=>(await db.query('SELECT * FROM community.edit_interview($1,$2,$3,$4,$5)',[actor.session,id,JSON.stringify(input),version,key])).rows[0] as {id:string;applied_revision:number;current_revision:number;changed:boolean;replayed:boolean};
 const context=async(actor:typeof a,id:string)=>(await safety.query('SELECT community.own_interview($1,$2) AS value',[actor.session,id])).rows[0].value;

 await t.test('creation is atomic and concurrent identical retries share one post, author and quota',async()=>{
  const key=randomUUID(),input=interviewFields();const pair=await Promise.all([publish(a,input,key),publish(a,input,key,other)]);assert.equal(pair[0].id,pair[1].id);assert.equal(pair.filter(row=>row.created).length,1);first=pair[0].id;
  const post=await getPublicPost(first,'test');assert.ok(post?.interview);assert.equal(post.author.id,a.profile);assert.equal(post.room.slug,'waiting-room');assert.equal(post.interview.unlistedCompany,input.unlistedCompany);
  assert.equal((await owner.query('SELECT count FROM identity.posting_limits WHERE account_id=$1',[a.id])).rows[0].count,1);
  const row=(await owner.query('SELECT e.created_at=p.created_at AS same,e.updated_at=p.updated_at AS updated FROM community.interview_experiences e JOIN community.posts p ON p.id=e.post_id WHERE p.id=$1',[first])).rows[0];assert.deepEqual(row,{same:true,updated:true});
  await assert.rejects(publish(a,{...input,preparation:'Changed synthetic advice'},key),code('UL409'));
  const serialized=JSON.stringify(post);for(const secret of [a.id,a.session,'interview_hash','search_document','email','password','accountId'])assert.ok(!serialized.includes(secret));assert.equal(Object.keys(post.interview).length,9);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.companies')).rows[0].n,0);
  const ordinaryKey=randomUUID();const ordinary=(await writer.query('SELECT * FROM community.publish_post($1,$2,$3,$4,$5)',[a.session,input.roomSlug,`${input.roleTitle} · Interview experience`,input.narrative,ordinaryKey])).rows[0];await assert.rejects(publish(a,input,ordinaryKey),code('UL409'));assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1',[ordinary.id])).rows[0].n,0);
 });
 await t.test('untrusted fields and SQL constraints reject invalid metadata without a post, receipt or quota increment',async()=>{
  const before=(await owner.query('SELECT (SELECT count(*) FROM community.posts) AS posts,(SELECT count(*) FROM identity.post_submissions) AS receipts,(SELECT count FROM identity.posting_limits WHERE account_id=$1) AS quota',[a.id])).rows;
  for(const changes of [{accountId:b.id},{authorId:b.profile},{verified:true},{id:first},{narrative:''},{narrative:'x'.repeat(5001)},{roleTitle:'x'.repeat(101)},{stages:[]},{stages:['invalid']},{stages:['technical','technical']},{topics:[3]},{topics:['sql','SQL']},{format:'invalid'},{experienceType:'invalid'},{preparation:'x'.repeat(2001)},{experienceMonth:'2026-01-01'},{experienceMonth:'2099-12'},{outcome:'hired'},{companySlug:'unpublished',unlistedCompany:'Synthetic name'}])await assert.rejects(publish(a,{...interviewFields(),...changes}),code('22023','23514','22001'));
  assert.deepEqual((await owner.query('SELECT (SELECT count(*) FROM community.posts) AS posts,(SELECT count(*) FROM identity.post_submissions) AS receipts,(SELECT count FROM identity.posting_limits WHERE account_id=$1) AS quota',[a.id])).rows,before);
  const key=randomUUID();await assert.rejects(publish(a,{...interviewFields(),stages:[]},key),code('23514'));assert.equal((await publish(a,interviewFields(),key)).created,true);
 });
 await t.test('session, onboarding and Room policy are checked again inside PostgreSQL',async()=>{
  await assert.rejects(publish({...a,session:randomUUID()}),code('28000'));await assert.rejects(publish(pending),code('UL428'));
  await owner.query('UPDATE identity.accounts SET email_verified=false WHERE id=$1',[b.id]);await assert.rejects(publish(b),code('28000'));await owner.query('UPDATE identity.accounts SET email_verified=true WHERE id=$1',[b.id]);
  await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[b.session]);await assert.rejects(publish(b),code('28000'));await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()+interval '1 hour' WHERE id=$1",[b.session]);
  await owner.query("UPDATE community.rooms SET is_open=false WHERE slug='breakroom'");try{await assert.rejects(publish(a,interviewFields({roomSlug:'breakroom'})),code('UL403'));}finally{await owner.query("UPDATE community.rooms SET is_open=true WHERE slug='breakroom'");}
 });
 await t.test('interviews share the existing per-account posting rate limit',async()=>{
  await reset();for(let i=0;i<5;i++)await publish(b,interviewFields({roleTitle:`Synthetic rate role ${i}`}));await assert.rejects(publish(b),code('UL429'));
  await assert.rejects(writer.query("SELECT * FROM community.publish_post($1,'waiting-room','Synthetic regular post','Synthetic rate test',$2)",[b.session,randomUUID()]),code('UL429'));await reset();
 });
 await t.test('only current approved companies can be associated; unlisted names never create directory records',async()=>{
  const fields=companyFields('synthetic-interview-company');companyId=(await owner.query('SELECT * FROM community.curate_company(NULL,$1,0)',[JSON.stringify(fields)])).rows[0].id;
  const input=interviewFields({companySlug:fields.slug,unlistedCompany:null});await assert.rejects(publish(a,input),code('UL403'));
  await approveSyntheticCompany(owner,fields.slug);const item=await publish(a,input);assert.equal((await getPublicPost(item.id,'test'))?.company?.id,companyId);
  await owner.query('UPDATE community.companies SET review_expires_at=clock_timestamp() WHERE id=$1',[companyId]);await assert.rejects(publish(a,input),code('UL403'));
  assert.equal((await getPublicPost(item.id,'test'))?.company,null);assert.equal((await interviewPage(new URLSearchParams({company:fields.slug}),'test')).posts.length,0);
  assert.equal((await getPublicPost(first,'test'))?.interview?.unlistedCompany,'Synthetic unlisted company');await reset();
 });
 await t.test('indexed discovery searches structured fields, scopes filters and paginates deterministically',async()=>{
  const ids:string[]=[];for(let i=0;i<3;i++)ids.push((await publish(a,interviewFields({roleTitle:'Synthetic beacon engineer',topics:['NeedleSkill'],preparation:'Synthetic needleadvice',outcome:'rejected'}))).id);
  await owner.query('UPDATE community.posts SET created_at=$1 WHERE id=ANY($2::uuid[])',[new Date(),ids]);await owner.query('UPDATE community.interview_experiences SET updated_at=updated_at WHERE post_id=ANY($1::uuid[])',[ids]);
  const q=new URLSearchParams({q:'needle',role:'beacon',stage:'technical',outcome:'rejected',limit:'2'});const page=await interviewPage(q,'test');assert.equal(page.posts.length,2);assert.ok(page.nextCursor);assert.deepEqual(page.posts.map(p=>p.id),[...ids].sort().reverse().slice(0,2));
  q.set('cursor',page.nextCursor);const next=await interviewPage(q,'test');assert.equal(next.posts.length,1);assert.equal(next.posts[0].id,[...ids].sort().reverse()[2]);q.set('outcome','offer');await assert.rejects(interviewPage(q,'test'));
  assert.equal((await interviewPage(new URLSearchParams({q:'needleadvice'}),'test')).posts.length,3);assert.equal((await interviewPage(new URLSearchParams({q:'noresults'}),'test')).posts.length,0);
  const anchor=page.posts.at(-1)!.id;await safety.query('SELECT community.delete_own_post($1,$2)',[a.session,anchor]);
  const afterRemoval=await interviewPage(new URLSearchParams({q:'needle',role:'beacon',stage:'technical',outcome:'rejected',limit:'2',cursor:page.nextCursor}),'test');assert.deepEqual(afterRemoval.posts.map(p=>p.id),next.posts.map(p=>p.id));await reset();
 });
 await t.test('reporting and moderation cover structured text; author deletion redacts metadata and search tokens',async()=>{
  await safety.query("SELECT community.report_post($1,$2,'privacy','Synthetic private reporter context')",[b.session,first]);
  const review=(await mod.query('SELECT community.moderation_review($1,$2) AS result',[m.session,first])).rows[0].result;assert.ok(review.post.interview.preparation);assert.ok(!JSON.stringify(review).includes(b.id));
  await writer.query('SELECT community.set_like($1,$2,true),community.set_saved($1,$2,true)',[b.session,first]);
  await mod.query("SELECT community.moderate_post($1,$2,'hide',0,NULL)",[m.session,first]);assert.equal(await getPublicPost(first,'test'),null);assert.equal((await content.query('SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1',[first])).rows[0].n,0);
  assert.ok(!(await interviewPage(new URLSearchParams(),'test')).posts.some(p=>p.id===first));assert.ok((await mod.query('SELECT community.moderation_review($1,$2) AS result',[m.session,first])).rows[0].result.post.interview);
  await mod.query("SELECT community.moderate_post($1,$2,'restore',1,NULL)",[m.session,first]);assert.ok((await getPublicPost(first,'test'))?.interview);
  await assert.rejects(safety.query('SELECT community.delete_own_post($1,$2)',[b.session,first]),code('UL404'));await safety.query('SELECT community.delete_own_post($1,$2)',[a.session,first]);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1',[first])).rows[0].n,0);assert.equal(await getPublicPost(first,'test'),null);await assert.rejects(mod.query("SELECT community.moderate_post($1,$2,'restore',2,NULL)",[m.session,first]),code('UL409'));await assert.rejects(mod.query("SELECT community.moderate_post($1,$2,'restore',3,NULL)",[m.session,first]),code('UL410'));
 });
 await t.test('90-day hidden-content retention removes structured fields only in apply mode',async()=>{
  const item=await publish(a,interviewFields({roleTitle:'Synthetic retentionmarker engineer'}));await mod.query("SELECT community.moderate_post($1,$2,'hide',0,NULL)",[m.session,item.id]);const now=(await owner.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;await owner.query("UPDATE community.posts SET hidden_at=$1::timestamptz-interval '90 days' WHERE id=$2",[now,item.id]);
  await owner.query("SELECT identity.retention_batch(10,true,$1,'community')",[now]);assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1',[item.id])).rows[0].n,1);
  await owner.query("SELECT identity.retention_batch(10,false,$1,'community')",[now]);assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1',[item.id])).rows[0].n,0);assert.equal((await interviewPage(new URLSearchParams({q:'retentionmarker'}),'test')).posts.length,0);
 });

 await t.test('editing uses active verified ownership and rejects identity, Room, stale and restricted-state changes',async()=>{
  await reset();const root=await publish(a);const fields=mutable();assert.equal((await context(a,root.id)).version,0);
  await assert.rejects(context(b,root.id),code('UL404'));await assert.rejects(edit(b,root.id),code('UL404'));
  await assert.rejects(edit({...a,session:randomUUID()},root.id),code('28000'));await assert.rejects(edit(pending,root.id),code('UL428'));
  for(const extra of [{accountId:b.id},{authorId:b.profile},{postId:root.id},{roomSlug:'dev-room'},{moderationStatus:'visible'},{verified:true}])await assert.rejects(edit(a,root.id,{...fields,...extra}),code('22023'));
  await assert.rejects(edit(a,root.id,fields,-1),code('22023'));await assert.rejects(edit(a,root.id,fields,99),code('UL409'));
  await owner.query('UPDATE identity.accounts SET email_verified=false WHERE id=$1',[a.id]);await assert.rejects(edit(a,root.id),code('28000'));await owner.query('UPDATE identity.accounts SET email_verified=true WHERE id=$1',[a.id]);
  await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[a.session]);await assert.rejects(edit(a,root.id),code('28000'));await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()+interval '1 hour' WHERE id=$1",[a.session]);
  await owner.query("UPDATE community.rooms SET is_open=false WHERE slug='waiting-room'");try{await assert.rejects(edit(a,root.id),code('UL403'));await assert.rejects(context(a,root.id),code('UL403'));}finally{await owner.query("UPDATE community.rooms SET is_open=true WHERE slug='waiting-room'");}
 });
 await t.test('reported revisions survive concurrent edits; retries never overwrite newer content or reset social state',async()=>{
  await reset();const original=interviewFields({roleTitle:'Synthetic originalrolemarker',narrative:'Synthetic originalreportneedle narrative',preparation:'Synthetic originaladviceneedle',topics:['OriginalSkillToken']});const root=await publish(a,original);
  await writer.query('SELECT community.set_like($1,$2,true),community.set_saved($1,$2,true)',[b.session,root.id]);
  const reply=(await writer.query("SELECT * FROM community.publish_reply($1,$2,NULL,'Synthetic revision reply',$3)",[b.session,root.id,randomUUID()])).rows[0].id;
  await safety.query("SELECT community.report_post($1,$2,'privacy','Synthetic revision report')",[b.session,root.id]);
  const created=(await owner.query('SELECT created_at FROM community.posts WHERE id=$1',[root.id])).rows[0].created_at;
  const fields=mutable(interviewFields({roleTitle:'Synthetic currentrolemarker',narrative:'Synthetic currentrevisionneedle narrative',preparation:'Synthetic current advice',topics:['EditedSkillToken'],outcome:'offer'}));
  const key1=randomUUID(),key2=randomUUID();const race=await Promise.allSettled([edit(a,root.id,fields,0,key1),edit(a,root.id,{...fields,preparation:'Synthetic competing advice'},0,key2,other)]);assert.equal(race.filter(r=>r.status==='fulfilled').length,1);assert.equal((race.find(r=>r.status==='rejected') as PromiseRejectedResult).reason.code,'UL409');
  const firstWon=race[0].status==='fulfilled',winning=firstWon?fields:{...fields,preparation:'Synthetic competing advice'},key=firstWon?key1:key2;
  const replay=await edit(a,root.id,winning,0,key);assert.equal(replay.replayed,true);assert.equal(replay.applied_revision,1);
  await assert.rejects(edit(a,root.id,{...winning,narrative:'Changed retry'},0,key),code('UL409'));
  const newer={...winning,narrative:'Synthetic latestrevisionneedle narrative'};await edit(a,root.id,newer,1);const staleReplay=await edit(a,root.id,winning,0,key);assert.equal(staleReplay.applied_revision,1);assert.equal(staleReplay.current_revision,2);
  const before=(await owner.query('SELECT p.updated_at,p.moderation_version,e.edited_at FROM community.posts p JOIN community.interview_experiences e ON e.post_id=p.id WHERE p.id=$1',[root.id])).rows[0];const noOp=await edit(a,root.id,newer,2);assert.equal(noOp.changed,false);assert.equal(noOp.applied_revision,2);assert.deepEqual((await owner.query('SELECT p.updated_at,p.moderation_version,e.edited_at FROM community.posts p JOIN community.interview_experiences e ON e.post_id=p.id WHERE p.id=$1',[root.id])).rows[0],before);
  await safety.query("SELECT community.report_post($1,$2,'other','Synthetic duplicate after editing')",[b.session,root.id]);assert.equal((await owner.query('SELECT interview_revision FROM identity.post_reports WHERE post_id=$1 AND account_id=$2',[root.id,b.id])).rows[0].interview_revision,0);
  const evidence=(await owner.query('SELECT * FROM identity.interview_report_evidence WHERE post_id=$1',[root.id])).rows;assert.equal(evidence.length,1);assert.equal(evidence[0].revision,0);assert.equal(evidence[0].narrative,original.narrative);assert.equal(evidence[0].metadata.preparation,original.preparation);
  const post=await getPublicPost(root.id,'test');assert.ok(post?.editedAt);assert.equal(post.id,root.id);assert.equal(post.createdAt,created.toISOString());assert.equal(post.likeCount,1);assert.equal(post.replyCount,1);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.saved_posts WHERE post_id=$1',[root.id])).rows[0].n,1);assert.equal((await owner.query('SELECT root_post_id FROM community.posts WHERE id=$1',[reply])).rows[0].root_post_id,root.id);
  assert.ok(!JSON.stringify(post).includes('originalreportneedle'));assert.equal((await interviewPage(new URLSearchParams({q:'originalreportneedle'}),'test')).posts.length,0);assert.ok((await interviewPage(new URLSearchParams({q:'latestrevisionneedle'}),'test')).posts.some(p=>p.id===root.id));
  await assert.rejects(mod.query("SELECT community.moderate_post($1,$2,'hide',0,NULL)",[m.session,root.id]),code('UL409'));
  const reportRace=await Promise.all([edit(a,root.id,{...newer,narrative:'Synthetic concurrentreportneedle narrative'},2),safety.query("SELECT community.report_post($1,$2,'other','Synthetic concurrent report')",[m.session,root.id])]);assert.equal(reportRace.length,2);
  await assert.rejects(edit(a,root.id,{...newer,narrative:'Synthetic rate-limited edit'},3),code('UL429'));
  const reportRevision=(await owner.query('SELECT interview_revision,status FROM identity.post_reports WHERE post_id=$1 AND account_id=$2',[root.id,m.id])).rows[0];assert.ok([2,3].includes(reportRevision.interview_revision));assert.equal(reportRevision.status,'pending');
  const captured=(await owner.query('SELECT narrative FROM identity.interview_report_evidence WHERE post_id=$1 AND revision=$2',[root.id,reportRevision.interview_revision])).rows[0].narrative;assert.equal(captured,reportRevision.interview_revision===2?newer.narrative:'Synthetic concurrentreportneedle narrative');
  const review=(await mod.query('SELECT community.moderation_review($1,$2) AS value',[m.session,root.id])).rows[0].value;assert.equal(review.post.interviewRevision,3);assert.ok(review.evidence.some((e:{revision:number})=>e.revision===0));assert.equal(review.reports.find((r:{interviewRevision:number})=>r.interviewRevision===0).evidenceAvailable,true);
  await mod.query("SELECT community.moderate_post($1,$2,'hide',3,NULL)",[m.session,root.id]);await assert.rejects(edit(a,root.id,newer,3),code('UL403'));await assert.rejects(edit(a,root.id,winning,0,key),code('UL403'));
  await mod.query("SELECT community.moderate_post($1,$2,'restore',4,NULL)",[m.session,root.id]);await reset();await edit(a,root.id,newer,3);
  await safety.query('SELECT community.delete_own_post($1,$2)',[a.session,root.id]);for(const table of ['interview_report_evidence','interview_edit_requests'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM identity.${table} WHERE post_id=$1`,[root.id])).rows[0].n,0);await assert.rejects(edit(a,root.id,newer,4),code('UL403'));
 });
 await t.test('edit failures roll back root, indexes, version, evidence, quota and receipt; the same key can recover',async()=>{
  await reset();const root=await publish(a);const original=await context(a,root.id),key=randomUUID();
  const before=(await owner.query('SELECT to_jsonb(p) AS p,to_jsonb(e) AS e FROM community.posts p JOIN community.interview_experiences e ON e.post_id=p.id WHERE p.id=$1',[root.id])).rows;
  await owner.query('ALTER TABLE identity.post_reports DISABLE TRIGGER capture_report_interview');try{await owner.query("INSERT INTO identity.post_reports(account_id,post_id,reason) VALUES($1,$2,'privacy')",[b.id,root.id]);}finally{await owner.query('ALTER TABLE identity.post_reports ENABLE TRIGGER capture_report_interview');}
  await owner.query("CREATE FUNCTION community.fail_revision_fixture() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Synthetic interrupted edit';END;$$;CREATE TRIGGER fail_revision_fixture BEFORE UPDATE ON community.interview_experiences FOR EACH ROW EXECUTE FUNCTION community.fail_revision_fixture()");
  try{await assert.rejects(edit(a,root.id,{...original.input,narrative:'Synthetic recovered edit'},0,key),code('23514'));assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.interview_report_evidence WHERE post_id=$1',[root.id])).rows[0].n,0);assert.deepEqual((await owner.query('SELECT to_jsonb(p) AS p,to_jsonb(e) AS e FROM community.posts p JOIN community.interview_experiences e ON e.post_id=p.id WHERE p.id=$1',[root.id])).rows,before);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.interview_edit_requests WHERE request_id=$1',[key])).rows[0].n,0);assert.equal((await owner.query('SELECT count FROM identity.posting_limits WHERE account_id=$1',[a.id])).rows[0].count,1);}finally{await owner.query('DROP TRIGGER fail_revision_fixture ON community.interview_experiences;DROP FUNCTION community.fail_revision_fixture()');}
  assert.equal((await edit(a,root.id,{...original.input,narrative:'Synthetic recovered edit'},0,key)).applied_revision,1);
 });
 await t.test('public and moderator reads keep narrative, metadata and revision from one committed edit',async()=>{
  await reset();const input=interviewFields({roleTitle:'Synthetic consistent 0',narrative:'Synthetic consistent 0',preparation:'Synthetic consistent 0'}),id=(await publish(a,input)).id;
  const reads=async()=>{for(let n=0;n<12;n++){
   const publicPost=await getPublicPost(id,'test');assert.ok(publicPost?.interview);assert.equal(publicPost.body,publicPost.interview.roleTitle);assert.equal(publicPost.interview.preparation,publicPost.body);assert.equal(publicPost.title,`${publicPost.body} · Interview experience`);
   const review=(await mod.query('SELECT community.moderation_review($1,$2) AS value',[m.session,id])).rows[0].value;assert.equal(review.post.body,review.post.interview.roleTitle);assert.equal(review.post.interviewRevision,review.post.version);assert.equal(review.post.body,`Synthetic consistent ${review.post.interviewRevision}`);
  }};
  await Promise.all([reads(),(async()=>{for(let version=0;version<3;version++){const marker=`Synthetic consistent ${version+1}`;await edit(a,id,{...mutable(input),roleTitle:marker,narrative:marker,preparation:marker},version);}})()]);
 });
 await t.test('company eligibility is revalidated and an unavailable association is never converted to an unlisted name',async()=>{
  await reset();await approveSyntheticCompany(owner,'synthetic-interview-company');const root=await publish(a,interviewFields({companySlug:'synthetic-interview-company',unlistedCompany:null}));
  await owner.query('UPDATE community.companies SET review_expires_at=clock_timestamp() WHERE id=$1',[companyId]);const current=await context(a,root.id);assert.equal(current.companyUnavailable,true);assert.equal(current.input.companySlug,null);assert.equal(current.input.unlistedCompany,null);
  await assert.rejects(edit(a,root.id,{...current.input,companySlug:'synthetic-interview-company'},0),code('UL403'));await edit(a,root.id,{...current.input,preparation:'Synthetic association removed'},0);assert.equal((await getPublicPost(root.id,'test'))?.company,null);
 });
 await t.test('private evidence is immutable, expires without deadline renewal and cleanup is bounded/dry/idempotent',async()=>{
  await reset();const root=await publish(b);await safety.query("SELECT community.report_post($1,$2,'privacy','Synthetic evidence retention')",[m.session,root.id]);
  const original=(await owner.query('SELECT expires_at FROM identity.interview_report_evidence WHERE post_id=$1 AND revision=0',[root.id])).rows[0].expires_at;
  const editKey=randomUUID(),editFields={...mutable(),preparation:'Synthetic evidence-retention edit'};await edit(b,root.id,editFields,0,editKey);assert.equal((await owner.query('SELECT expires_at FROM identity.interview_report_evidence WHERE post_id=$1 AND revision=0',[root.id])).rows[0].expires_at.toISOString(),original.toISOString());
  await assert.rejects(owner.query("UPDATE identity.interview_report_evidence SET narrative='forged' WHERE post_id=$1",[root.id]),code('42501'));await assert.rejects(owner.query('DELETE FROM identity.interview_report_evidence WHERE post_id=$1',[root.id]),code('42501'));
  const now=(await owner.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;await owner.query("INSERT INTO identity.interview_report_evidence(post_id,revision,source,title,narrative,metadata,created_at,expires_at) VALUES($1,99,'report_capture','Synthetic expired evidence','Synthetic expired history',$2,$3::timestamptz-interval '90 days',$3)",[root.id,JSON.stringify(mutable()),now]);
  const review=(await mod.query('SELECT community.moderation_review($1,$2) AS v',[m.session,root.id])).rows[0].v;assert.ok(!JSON.stringify(review).includes('Synthetic expired history'));
  const preview=(await owner.query("SELECT identity.retention_batch(1,true,$1,'community') AS v",[now])).rows[0].v;assert.equal(preview.counts.expiredInterviewEvidence,1);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.interview_report_evidence WHERE post_id=$1',[root.id])).rows[0].n,2);
  assert.equal((await owner.query("SELECT identity.retention_batch(1,false,$1,'community') AS v",[now])).rows[0].v.counts.expiredInterviewEvidence,1);assert.equal((await owner.query("SELECT identity.retention_batch(1,false,$1,'community') AS v",[now])).rows[0].v.counts.expiredInterviewEvidence,0);
  await owner.query("UPDATE identity.interview_edit_requests SET expires_at=$1 WHERE post_id=$2",[now,root.id]);assert.equal((await owner.query("SELECT identity.retention_batch(1,true,$1,'receipts') AS v",[now])).rows[0].v.counts.expiredInterviewEditReceipts,1);assert.equal((await owner.query("SELECT identity.retention_batch(1,false,$1,'receipts') AS v",[now])).rows[0].v.counts.expiredInterviewEditReceipts,1);await assert.rejects(edit(b,root.id,editFields,0,editKey),code('UL409'));
 });
 await t.test('legacy report captures are explicitly current/unknown, not invented original evidence',async()=>{
  await reset();const root=await publish(b);await owner.query('ALTER TABLE identity.post_reports DISABLE TRIGGER capture_report_interview');try{await owner.query("INSERT INTO identity.post_reports(account_id,post_id,reason) VALUES($1,$2,'other')",[m.id,root.id]);}finally{await owner.query('ALTER TABLE identity.post_reports ENABLE TRIGGER capture_report_interview');}
  await edit(b,root.id,{...mutable(),narrative:'Synthetic changed legacy content'},0);const review=(await mod.query('SELECT community.moderation_review($1,$2) AS v',[m.session,root.id])).rows[0].v;assert.equal(review.reports[0].interviewRevision,null);assert.equal(review.reports[0].evidenceAvailable,false);assert.equal(review.evidence[0].source,'legacy_current');
 });
 await t.test('account deletion rolls back safely, cascades metadata and preserves other authors and audit integrity',async()=>{
  await reset();const own=await publish(a,interviewFields()),survivor=await publish(b,interviewFields({roleTitle:'Synthetic survivor'}));
  const reply=(await writer.query("SELECT * FROM community.publish_reply($1,$2,NULL,'Synthetic surviving reply',$3)",[b.session,own.id,randomUUID()])).rows[0].id;
  await safety.query("SELECT community.report_post($1,$2,'privacy','Synthetic account evidence')",[b.session,own.id]);await edit(a,own.id,{...mutable(),preparation:'Synthetic account edit'},0);
  await owner.query("CREATE FUNCTION identity.fail_interview_deletion() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Synthetic interrupted deletion';END;$$; CREATE TRIGGER fail_interview_deletion BEFORE DELETE ON identity.accounts FOR EACH ROW EXECUTE FUNCTION identity.fail_interview_deletion()");
  try{await assert.rejects(owner.query('SELECT identity.purge_account($1,clock_timestamp())',[a.id]),code('23514'));assert.ok((await getPublicPost(own.id,'test'))?.interview);for(const table of ['interview_report_evidence','interview_edit_requests'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM identity.${table} WHERE post_id=$1`,[own.id])).rows[0].n,1);}finally{await owner.query('DROP TRIGGER fail_interview_deletion ON identity.accounts; DROP FUNCTION identity.fail_interview_deletion()');}
  await owner.query('SELECT identity.purge_account($1,clock_timestamp())',[a.id]);assert.equal(await getPublicPost(own.id,'test'),null);for(const table of ['interview_report_evidence','interview_edit_requests'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM identity.${table} WHERE post_id=$1`,[own.id])).rows[0].n,0);assert.ok((await getPublicPost(survivor.id,'test'))?.interview);
  const retained=(await owner.query('SELECT root_post_id,thread_removed_at FROM community.posts WHERE id=$1',[reply])).rows[0];assert.equal(retained.root_post_id,null);assert.ok(retained.thread_removed_at);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.interview_experiences e JOIN community.posts p ON p.id=e.post_id WHERE p.profile_id=$1',[a.profile])).rows[0].n,0);
 });
 await t.test('runtime roles cannot bypass author, metadata, search or private identity boundaries',async()=>{
  for(const sql of ['SELECT * FROM identity.interview_report_evidence','SELECT * FROM identity.interview_edit_requests',"SELECT identity.capture_interview_evidence(NULL,'report_capture')",'SELECT * FROM identity.accounts','SELECT * FROM verification.metadata','INSERT INTO community.interview_experiences DEFAULT VALUES','DELETE FROM community.interview_experiences',"UPDATE community.interview_experiences SET role_title='forged'",`SET ROLE ${databaseName("test")}_owner`])await assert.rejects(writer.query(sql),code('42501'));
  await assert.rejects(content.query('DELETE FROM community.interview_experiences'),code('42501'));await assert.rejects(content.query('SELECT * FROM community.interview_page(NULL,NULL,NULL,NULL,NULL,NULL,NULL,52)'),code('22023'));
  const editing=(await owner.query("SELECT 'community.edit_interview(uuid,uuid,jsonb,integer,uuid)'::regprocedure::oid AS edit,'community.own_interview(uuid,uuid)'::regprocedure::oid AS context,'identity.capture_interview_evidence(uuid,text)'::regprocedure::oid AS capture,'community.moderation_review_before_revisions(uuid,uuid)'::regprocedure::oid AS legacy")).rows[0];
  for(const access of ['owner','content','identity','auth','onboarding','writer','safety','moderation','lifecycle','retention','curator']){
   const role=`${databaseName("test")}_${access}`;const privileges=(await owner.query("SELECT has_function_privilege($1,$2::oid,'EXECUTE') AS edit,has_function_privilege($1,$3::oid,'EXECUTE') AS context,has_function_privilege($1,$4::oid,'EXECUTE') AS capture,has_function_privilege($1,$5::oid,'EXECUTE') AS legacy,has_table_privilege($1,'identity.interview_report_evidence','SELECT,INSERT,UPDATE,DELETE') AS evidence,has_table_privilege($1,'identity.interview_edit_requests','SELECT,INSERT,UPDATE,DELETE') AS receipts",[role,editing.edit,editing.context,editing.capture,editing.legacy])).rows[0];
   assert.deepEqual(privileges,{edit:['owner','writer'].includes(access),context:['owner','safety'].includes(access),capture:access==='owner',legacy:access==='owner',evidence:access==='owner',receipts:access==='owner'});
  }
  const oids=(await owner.query("SELECT 'community.publish_interview(uuid,jsonb,uuid)'::regprocedure::oid AS publisher,'community.interview_page(text,text,text,text,text,timestamptz,uuid,integer)'::regprocedure::oid AS reader")).rows[0];
  for(const access of ['owner','content','identity','auth','onboarding','writer','safety','moderation','lifecycle','retention','curator']){const row=(await owner.query("SELECT has_function_privilege($1,$2::oid,'EXECUTE') AS writes,has_function_privilege($1,$3::oid,'EXECUTE') AS reads",[`${databaseName("test")}_${access}`,oids.publisher,oids.reader])).rows[0];assert.deepEqual(row,{writes:['owner','writer'].includes(access),reads:['owner','content'].includes(access)});}
 });
});
