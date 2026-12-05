import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,randomBytes} from 'node:crypto';
import {Client} from 'pg';
import {databaseName,databaseUrl} from '../scripts/database-env';
import {getPublicPost} from '../src/server/db/content';
import {closeDatabaseConnections} from '../src/server/db/clients';
const code=(wanted:string)=>(error:unknown)=>{assert.equal((error as {code?:string}).code,wanted);return true;};
test('community image permissions, publishing, lifecycle and retry boundaries',async t=>{
 const owner=new Client({connectionString:databaseUrl('test','owner')}),writer=new Client({connectionString:databaseUrl('test','writer')}),content=new Client({connectionString:databaseUrl('test','content')}),moderation=new Client({connectionString:databaseUrl('test','moderation')}),retention=new Client({connectionString:databaseUrl('test','retention')}),insider=new Client({connectionString:databaseUrl('test','insider')});
 const clients=[owner,writer,content,moderation,retention,insider];for(const db of clients)await db.connect();
 assert.deepEqual((await owner.query('SELECT current_database() AS database,current_user AS role')).rows[0],{database:`${databaseName("test")}`,role:`${databaseName("test")}_owner`});
 assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.accounts')).rows[0].n,0);
 assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.media_uploads')).rows[0].n,0);
 const accounts:{id:string;session:string;profile:string}[]=[];
 t.after(async()=>{try{for(const account of accounts)await owner.query('SELECT identity.purge_account($1,clock_timestamp())',[account.id]);await owner.query('ALTER TABLE identity.moderation_events DISABLE TRIGGER audit_immutable;ALTER TABLE identity.moderator_access_events DISABLE TRIGGER audit_immutable;DELETE FROM identity.moderation_events;DELETE FROM identity.moderator_access_events;ALTER TABLE identity.moderation_events ENABLE TRIGGER audit_immutable;ALTER TABLE identity.moderator_access_events ENABLE TRIGGER audit_immutable;DELETE FROM identity.media_uploads;DELETE FROM identity.post_reports;DELETE FROM identity.retired_usernames;DELETE FROM identity.retired_emails');}finally{await closeDatabaseConnections();for(const db of clients)await db.end();}});
 async function member(){const id=(await owner.query("INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id",[`image_${randomUUID()}@unlinked.example`])).rows[0].id;const session=(await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day') RETURNING id",[id,randomBytes(32).toString('hex')])).rows[0].id;const profile=(await owner.query('SELECT * FROM identity.complete_onboarding($1,$2)',[session,`image_${randomBytes(5).toString('hex')}`])).rows[0].id;const result={id,session,profile};accounts.push(result);return result;}
 const a=await member(),b=await member(),m=await member();await owner.query("SELECT identity.set_moderator($1,true,'IMAGE-SYNTHETIC-TEST')",[m.profile]);
 const begin=async(account=a,key=randomUUID())=>(await writer.query('SELECT community.begin_image($1,$2,$3) AS v',[account.session,key,'a'.repeat(64)])).rows[0].v;
 const ready=async(account=a)=>{const image=await begin(account);await writer.query('SELECT community.finish_image($1,$2,12,8,200)',[account.session,image.id]);return image;};
 const publish=async(account:typeof a,images:{id:string;alt:string}[],key=randomUUID(),body='')=>(await writer.query("SELECT * FROM community.publish_image_post($1,'dev-room','Synthetic image post',$2,$3,NULL,$4)",[account.session,body,key,JSON.stringify(images)])).rows[0];
 let first:string,second:string,post:string;
 await t.test('runtime roles cannot read upload ownership, forge rows or invoke cleanup/moderation',async()=>{
  for(const db of [writer,content,moderation,retention,insider]){await assert.rejects(db.query('SELECT * FROM identity.media_uploads'),code('42501'));await assert.rejects(db.query('SELECT * FROM verification.metadata'),code('42501'));}
  await assert.rejects(content.query('SELECT community.begin_image(NULL,NULL,NULL)'),code('42501'));await assert.rejects(writer.query('SELECT identity.image_cleanup(10,true,NULL)'),code('42501'));await assert.rejects(writer.query('SELECT community.review_image(NULL,NULL)'),code('42501'));await assert.rejects(insider.query('SELECT community.public_image(NULL)'),code('42501'));await assert.rejects(writer.query('SELECT community.begin_image_before_expiry(NULL,NULL,NULL)'),code('42501'));await assert.rejects(retention.query('SELECT identity.image_cleanup_before_expiry(10,true,NULL)'),code('42501'));await assert.rejects(writer.query(`SET ROLE ${databaseName("test")}_owner`),code('42501'));
 });
 await t.test('upload processing, previews, failed finalization and retry are owner scoped',async()=>{
  const key=randomUUID(),image=await begin(a,key);first=image.id;assert.equal((await content.query('SELECT community.public_image($1) AS v',[first])).rows[0].v,null);
  await assert.rejects(writer.query('SELECT community.finish_image($1,$2,12,8,200)',[b.session,first]),code('UL410'));
  await writer.query('SELECT community.finish_image($1,$2,12,8,200)',[a.session,first]);await writer.query('SELECT community.fail_image($1,$2)',[a.session,first]);
  assert.equal((await writer.query('SELECT community.own_image($1,$2) AS v',[b.session,first])).rows[0].v,null);assert.ok((await writer.query('SELECT community.own_image($1,$2) AS v',[a.session,first])).rows[0].v.key);
  assert.equal((await begin(a,key)).id,first);await assert.rejects(writer.query('SELECT community.begin_image($1,$2,$3)',[a.session,key,'b'.repeat(64)]),code('UL409'));second=(await ready()).id;
 });
 await t.test('post and ordered attachments commit atomically; foreign references, duplicates and invalid alt are rejected',async()=>{
  await assert.rejects(publish(b,[{id:first,alt:'Foreign'}]),code('UL403'));
  await assert.rejects(publish(a,[{id:first,alt:''}]),code('22023'));await assert.rejects(publish(a,[{id:first,alt:'One'},{id:first,alt:'Again'}]),code('22023'));
  await owner.query("CREATE FUNCTION community.synthetic_image_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic';END;$$;CREATE TRIGGER synthetic_image_failure AFTER INSERT ON community.posts FOR EACH ROW EXECUTE FUNCTION community.synthetic_image_failure()");
  try{await assert.rejects(publish(a,[{id:first,alt:'One'}]),code('P0001'));assert.equal((await owner.query('SELECT state FROM identity.media_uploads WHERE id=$1',[first])).rows[0].state,'ready');}finally{await owner.query('DROP TRIGGER synthetic_image_failure ON community.posts;DROP FUNCTION community.synthetic_image_failure()');}
  const key=randomUUID(),images=[{id:first,alt:'First synthetic image'},{id:second,alt:'Second synthetic image'}];const result=await publish(a,images,key);post=result.id;assert.equal(result.created,true);assert.equal((await publish(a,images,key)).created,false);await assert.rejects(publish(a,[{id:first,alt:'Changed'}],key),code('UL409'));
  const publicPost=await getPublicPost(post,'test');assert.equal(publicPost?.body,'');assert.deepEqual(publicPost?.images?.map(i=>i.id),[first,second]);for(const image of publicPost?.images??[])assert.deepEqual(Object.keys(image).sort(),['id','width','height','alt'].sort());assert.ok(!JSON.stringify(publicPost).includes(a.id));assert.ok(!JSON.stringify(publicPost).includes('object_key'));
 });
 await t.test('whole-post report hide/restore and author deletion deny known image IDs; private review stays moderator-only',async()=>{
  await writer.query('SELECT community.finish_image($1,$2,12,8,200)',[b.session,(await begin(b)).id]);
  await assert.rejects(moderation.query('SELECT community.review_image($1,$2)',[b.session,first]),code('UL403'));
  await owner.query("SELECT community.moderate_post($1,$2,'hide',0,NULL)",[m.session,post]);assert.equal((await content.query('SELECT community.public_image($1) AS v',[first])).rows[0].v,null);assert.ok((await moderation.query('SELECT community.review_image($1,$2) AS v',[m.session,first])).rows[0].v.key);
  await owner.query("SELECT community.moderate_post($1,$2,'restore',1,NULL)",[m.session,post]);assert.ok((await content.query('SELECT community.public_image($1) AS v',[first])).rows[0].v.key);
  await assert.rejects(owner.query('SELECT community.delete_own_post($1,$2)',[b.session,post]),code('UL404'));await owner.query('SELECT community.delete_own_post($1,$2)',[a.session,post]);assert.equal((await content.query('SELECT community.public_image($1) AS v',[first])).rows[0].v,null);assert.equal((await moderation.query('SELECT community.review_image($1,$2) AS v',[m.session,first])).rows[0].v,null);
 });
 await t.test('cleanup skips a locked ready image and foreign references never acquire another owner image lock',async()=>{
  const protectedImage=await ready(a);await owner.query('BEGIN');try{await owner.query('SELECT id FROM identity.media_uploads WHERE id=$1 FOR UPDATE',[protectedImage.id]);await writer.query("SET lock_timeout='500ms'");await assert.rejects(publish(b,[{id:protectedImage.id,alt:'Foreign locked image'}]),code('UL403'));}finally{await owner.query('ROLLBACK');}
  const expired=await ready(b);await owner.query("UPDATE identity.media_uploads SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[expired.id]);await owner.query('BEGIN');try{await owner.query('SELECT id FROM identity.media_uploads WHERE id=$1 FOR UPDATE',[expired.id]);const work=(await retention.query('SELECT identity.image_cleanup(100,false,NULL) AS v')).rows[0].v.items;assert.ok(!work.some((item:{id:string})=>item.id===expired.id));assert.equal((await owner.query('SELECT state FROM identity.media_uploads WHERE id=$1',[expired.id])).rows[0].state,'ready');}finally{await owner.query('ROLLBACK');}
 });
 await t.test('upload attempts are rate bounded independently of outstanding capacity',async()=>{
  const limited=await member();for(let i=0;i<20;i++){const item=await begin(limited);await writer.query('SELECT community.discard_image($1,$2)',[limited.session,item.id]);}await assert.rejects(begin(limited),code('UL429'));
 });
 await t.test('receipt keys expire after their horizon without releasing an attached object or preserving its old digest',async()=>{
  const key=randomUUID(),old=await begin(b,key);await writer.query('SELECT community.finish_image($1,$2,12,8,200)',[b.session,old.id]);await owner.query("UPDATE identity.media_uploads SET created_at=clock_timestamp()-interval '2 days' WHERE id=$1",[old.id]);
  const fresh=await begin(b,key);assert.notEqual(fresh.id,old.id);assert.deepEqual((await owner.query('SELECT request_id,input_hash FROM identity.media_uploads WHERE id=$1',[old.id])).rows[0],{request_id:null,input_hash:null});
 });
 await t.test('orphan expiry is read-only in preview and account deletion removes private mappings while preserving another owner',async()=>{
  const orphan=await ready(b);await owner.query("UPDATE identity.media_uploads SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[orphan.id]);await retention.query('BEGIN READ ONLY');const dry=(await retention.query('SELECT identity.image_cleanup(100,true,NULL) AS v')).rows[0].v;await retention.query('ROLLBACK');assert.ok(dry.items.some((i:{id:string})=>i.id===orphan.id));assert.equal((await owner.query('SELECT state FROM identity.media_uploads WHERE id=$1',[orphan.id])).rows[0].state,'ready');await retention.query('SELECT identity.image_cleanup(100,false,NULL)');assert.equal((await owner.query('SELECT state FROM identity.media_uploads WHERE id=$1',[orphan.id])).rows[0].state,'deleted');
  const owned=await ready(a),unrelated=await ready(b);await owner.query("CREATE FUNCTION identity.synthetic_media_rollback() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic';END;$$;CREATE TRIGGER synthetic_media_rollback AFTER DELETE ON identity.accounts FOR EACH ROW EXECUTE FUNCTION identity.synthetic_media_rollback()");try{await assert.rejects(owner.query('SELECT identity.purge_account($1,clock_timestamp())',[a.id]),code('P0001'));assert.equal((await owner.query('SELECT state FROM identity.media_uploads WHERE id=$1',[owned.id])).rows[0].state,'ready');}finally{await owner.query('DROP TRIGGER synthetic_media_rollback ON identity.accounts;DROP FUNCTION identity.synthetic_media_rollback()');}await owner.query('SELECT identity.purge_account($1,clock_timestamp())',[a.id]);const after=(await owner.query('SELECT account_id,request_id,input_hash,alt_text,state FROM identity.media_uploads WHERE id=$1',[owned.id])).rows[0];assert.deepEqual(after,{account_id:null,request_id:null,input_hash:null,alt_text:'',state:'deleted'});assert.equal((await owner.query('SELECT state FROM identity.media_uploads WHERE id=$1',[unrelated.id])).rows[0].state,'ready');await assert.rejects(writer.query('SELECT community.own_image($1,$2)',[a.session,unrelated.id]),code('28000'));
 });
});
