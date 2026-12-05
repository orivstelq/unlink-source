import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {readFile,rm,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {homedir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from 'pg';
import {databaseName,databaseUrl} from '../scripts/database-env';
import {videoStore} from '../scripts/video-store';
import {syntheticVideos,processSyntheticVideoJobs,videoWorkerEnvironment} from './video-fixtures';
import {getPublicPost} from '../src/server/db/content';
import {closeDatabaseConnections} from '../src/server/db/clients';
import {cleanupVideos} from '../scripts/process-videos';
const code=(expected:string)=>(error:unknown)=>{assert.equal((error as {code:string}).code,expected);return true;};
test('video ownership, real isolated processing, mixed publication, lease fencing and lifecycle',{timeout:180000},async t=>{
 const connections=['owner','writer','content','moderation','retention','mediaworker','insider'].map(access=>new Client({connectionString:databaseUrl('test',access as Parameters<typeof databaseUrl>[1])}));
 const [owner,writer,content,moderation,retention,worker,insider]=connections;
 for(const db of connections)await db.connect();
 try{
 assert.deepEqual((await owner.query('SELECT current_database() AS database,current_user AS role')).rows[0],{database:`${databaseName("test")}`,role:`${databaseName("test")}_owner`});
 assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.accounts')).rows[0].n,0);
 assert.equal((await owner.query('SELECT pg_try_advisory_lock(1936617316,1701737590) AS ok')).rows[0].ok,true);
 for(const table of ['identity.video_jobs','identity.video_objects','identity.media_uploads','identity.post_reports','identity.moderation_events','identity.moderator_access_events','identity.deletion_ledger','identity.retired_usernames','identity.retired_emails','community.posts','community.profiles'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,0,'Dedicated synthetic fixtures must be empty');
 }catch(error){for(const db of connections)await db.end();throw error;}
 const directory=`.tmp/media-test-${randomUUID()}`;await mkdir(directory,{mode:0o700});
 const resources:{fixtures?:string;invalidFixtures?:string}={};
 const members:{id:string;session:string;profile:string}[]=[],mediaIds:string[]=[];
 t.after(async()=>{try{await owner.query('DROP TRIGGER IF EXISTS synthetic_video_finish_failure ON identity.video_jobs;DROP FUNCTION IF EXISTS identity.synthetic_video_finish_failure()');for(const m of members)await owner.query('SELECT identity.purge_account($1,clock_timestamp())',[m.id]);
  const prior={...process.env};Object.assign(process.env,videoWorkerEnvironment(directory));try{await cleanupVideos(retention,'test',1000,false);}finally{for(const key of Object.keys(process.env))if(!(key in prior))delete process.env[key];Object.assign(process.env,prior);}
  await owner.query('ALTER TABLE identity.moderation_events DISABLE TRIGGER audit_immutable;ALTER TABLE identity.moderator_access_events DISABLE TRIGGER audit_immutable;DELETE FROM identity.moderation_events;DELETE FROM identity.moderator_access_events;ALTER TABLE identity.moderation_events ENABLE TRIGGER audit_immutable;ALTER TABLE identity.moderator_access_events ENABLE TRIGGER audit_immutable');
  await owner.query('DELETE FROM identity.media_uploads WHERE id=ANY($1::uuid[])',[mediaIds]);await owner.query('DELETE FROM identity.post_reports;DELETE FROM identity.retired_usernames;DELETE FROM identity.retired_emails');
 }finally{await closeDatabaseConnections();for(const db of connections)await db.end();await rm(directory,{recursive:true,force:true});if(resources.fixtures)await rm(resources.fixtures,{recursive:true,force:true});if(resources.invalidFixtures)await rm(resources.invalidFixtures,{recursive:true,force:true});}});
 resources.fixtures=syntheticVideos(true);const input=await readFile(join(resources.fixtures,'brief.mp4')),hash=createHash('sha256').update(input).digest('hex');
 assert.ok(input.includes(Buffer.from('unlinked-synthetic-private-metadata')));
 const store=await videoStore('test',videoWorkerEnvironment(directory));
 async function member(verified=true,onboarded=true){const id=(await owner.query('INSERT INTO identity.accounts(email,email_verified) VALUES($1,$2) RETURNING id',[`video_${randomUUID()}@unlinked.example`,verified])).rows[0].id;const session=(await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day') RETURNING id",[id,randomBytes(32).toString('hex')])).rows[0].id;const profile=onboarded?(await owner.query('SELECT * FROM identity.complete_onboarding($1,$2)',[session,`video_${randomBytes(5).toString('hex')}`])).rows[0].id:'';const m={id,session,profile};members.push(m);return m;}
 const a=await member(),b=await member(),mod=await member();await owner.query("SELECT identity.set_moderator($1,true,'SYNTHETIC-VIDEO-TEST')",[mod.profile]);
 const begin=async(m=a,key=randomUUID())=>{const v=(await writer.query("SELECT community.begin_video($1,$2,$3,$4,$3,'') AS v",[m.session,key,hash,input.length])).rows[0].v;mediaIds.push(v.id);return v as {id:string;key:string;created:boolean};};
 const queue=async(m=a)=>{const v=await begin(m);await store.put(v.key,'source',input);await writer.query('SELECT community.queue_video($1,$2)',[m.session,v.id]);return v;};
 const publish=async(m:typeof a,attachments:unknown[],request=randomUUID())=>(await writer.query("SELECT * FROM community.publish_media_post($1,'dev-room','Synthetic mixed post','',$2,NULL,$3)",[m.session,request,JSON.stringify(attachments)])).rows[0];
 let video:{id:string;key:string},postId:string;
 await t.test('worker cannot read private identities or tables; ordinary roles cannot claim or finalize jobs',async()=>{
  for(const db of [writer,content,moderation,retention,worker,insider])for(const table of ['identity.video_jobs','identity.video_objects','verification.metadata'])await assert.rejects(db.query(`SELECT * FROM ${table}`),code('42501'));
  await assert.rejects(worker.query('SELECT email FROM identity.accounts'),code('42501'));await assert.rejects(worker.query(`SET ROLE ${databaseName("test")}_owner`),code('42501'));
  for(const db of [writer,content,insider,moderation])await assert.rejects(db.query('SELECT community.claim_video()'),code('42501'));
  await assert.rejects(writer.query('SELECT community.finish_image_before_video(NULL,NULL,1,1,1)'),code('42501'));
 });
 await t.test('unverified, expired, revoked and incomplete accounts cannot queue media',async()=>{
  const unverified=await member(false,false),incomplete=await member(true,false);await assert.rejects(begin(unverified),code('28000'));await assert.rejects(begin(incomplete),code('UL428'));
  const expired=await member();await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[expired.session]);await assert.rejects(begin(expired),code('28000'));
  await assert.rejects(writer.query('SELECT community.begin_video($1,$2,$3,1,$3,\'\')',[randomUUID(),randomUUID(),hash]),code('28000'));
 });
 await t.test('upload retries are idempotent and unfinished or foreign attachments cannot publish',async()=>{
  const request=randomUUID();video=await begin(a,request);const replay=await begin(a,request);assert.equal(replay.id,video.id);assert.equal(replay.created,false);
  await assert.rejects(publish(a,[{kind:'video',id:video.id,alt:'Synthetic',transcript:'Synthetic tone'}]),code('UL403'));
  await assert.rejects(writer.query('SELECT community.finish_image($1,$2,20,12,100)',[a.session,video.id]),code('UL404'));
  await store.put(video.key,'source',input);await writer.query('SELECT community.queue_video($1,$2)',[a.session,video.id]);
  const result=processSyntheticVideoJobs(directory);assert.equal(result.status,'completed');assert.equal(result.processed,1);
  assert.equal((await writer.query('SELECT community.video_status($1,$2) AS v',[a.session,video.id])).rows[0].v.state,'ready');
  assert.equal((await writer.query('SELECT community.video_status($1,$2) AS v',[b.session,video.id])).rows[0].v,null);
  await assert.rejects(publish(b,[{kind:'video',id:video.id,alt:'Forged',transcript:'x'}]),code('UL403'));
 });
 await t.test('real outputs remove source metadata and originals are never public',async()=>{
  const rows=(await owner.query('SELECT variant,object_key,deleted_at FROM identity.video_objects WHERE media_id=$1',[video.id])).rows;
  const output=await store.get(rows.find(r=>r.variant==='video').object_key,'video');assert.ok(!output.includes(Buffer.from('unlinked-synthetic-private-metadata')));assert.ok(!output.includes(Buffer.from('x264 - core')));
  assert.ok(rows.find(r=>r.variant==='source').deleted_at);await assert.rejects(store.get(video.key,'source'));
  assert.equal((await content.query("SELECT community.public_video($1,'source') AS v",[video.id])).rows[0].v,null);
 });
 await t.test('invalid duration, dimensions, frame rate, streams and codecs fail closed with bounded terminal retries',async()=>{
  resources.invalidFixtures=syntheticVideos();const user=await member();
  for(const name of ['target','high-fps','dimensions','streams','codec']){
   const bytes:Buffer=await readFile(join(resources.invalidFixtures,`${name}.mp4`));
   const digest:string=createHash('sha256').update(bytes).digest('hex');
   const item:{id:string;key:string}=(await writer.query("SELECT community.begin_video($1,$2,$3,$4,$3,'') AS v",[user.session,randomUUID(),digest,bytes.length])).rows[0].v;mediaIds.push(item.id);await store.put(item.key,'source',bytes);await writer.query('SELECT community.queue_video($1,$2)',[user.session,item.id]);
   for(let attempt=0;attempt<3;attempt++)assert.throws(()=>processSyntheticVideoJobs(directory));
   const row:{state:string;attempts:number}=(await owner.query('SELECT state,attempts FROM identity.video_jobs WHERE media_id=$1',[item.id])).rows[0];assert.deepEqual(row,{state:'failed',attempts:3});assert.equal((await content.query("SELECT community.public_video($1,'video') AS v",[item.id])).rows[0].v,null);await assert.rejects(store.get(item.key,'source'));
  }
 });
 await t.test('ten-second silent and portrait inputs complete within unchanged processing bounds',async()=>{
  const user=await member();for(const name of ['small-silent','portrait']){
   const bytes:Buffer=await readFile(join(resources.invalidFixtures!,`${name}.mp4`)),digest:string=createHash('sha256').update(bytes).digest('hex');
   const item:{id:string;key:string}=(await writer.query("SELECT community.begin_video($1,$2,$3,$4,$3,'') AS v",[user.session,randomUUID(),digest,bytes.length])).rows[0].v;mediaIds.push(item.id);await store.put(item.key,'source',bytes);await writer.query('SELECT community.queue_video($1,$2)',[user.session,item.id]);
   const result=processSyntheticVideoJobs(directory);assert.equal(result.processed,1);assert.equal(result.failed,0);const job=(await owner.query('SELECT state,duration_ms,has_audio FROM identity.video_jobs WHERE media_id=$1',[item.id])).rows[0];assert.equal(job.state,'ready');assert.ok(job.duration_ms<=10100);assert.equal(job.has_audio,name==='portrait');
  }
 });
 await t.test('output registration rolls back atomically after filesystem export and retries use fresh variants',async()=>{
  const user=await member(),v=await queue(user);
  await owner.query("CREATE FUNCTION identity.synthetic_video_finish_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic output registration failure';END;$$;CREATE TRIGGER synthetic_video_finish_failure BEFORE UPDATE ON identity.video_jobs FOR EACH ROW WHEN(NEW.state='ready') EXECUTE FUNCTION identity.synthetic_video_finish_failure()");
  try{assert.throws(()=>processSyntheticVideoJobs(directory));assert.equal((await owner.query('SELECT state FROM identity.media_uploads WHERE id=$1',[v.id])).rows[0].state,'processing');assert.equal((await content.query("SELECT community.public_video($1,'video') AS v",[v.id])).rows[0].v,null);}finally{await owner.query('DROP TRIGGER synthetic_video_finish_failure ON identity.video_jobs;DROP FUNCTION identity.synthetic_video_finish_failure()');}
  assert.equal(processSyntheticVideoJobs(directory).processed,1);assert.deepEqual((await owner.query('SELECT state,attempts FROM identity.video_jobs WHERE media_id=$1',[v.id])).rows[0],{state:'ready',attempts:2});
 });
 await t.test('mixed publication keeps order, receipts, public DTO privacy and audio transcript requirements',async()=>{
  const image=(await writer.query('SELECT community.begin_image($1,$2,$3) AS v',[a.session,randomUUID(),'c'.repeat(64)])).rows[0].v;mediaIds.push(image.id);await writer.query('SELECT community.finish_image($1,$2,20,12,100)',[a.session,image.id]);
  await assert.rejects(publish(a,[{kind:'video',id:video.id,alt:'Synthetic',transcript:''}]),code('22023'));
  const attachments=[{kind:'image',id:image.id,alt:'Synthetic image'},{kind:'video',id:video.id,alt:'Synthetic video',transcript:'A synthetic tone. No speech.'}],key=randomUUID();const created=await publish(a,attachments,key);postId=created.id;assert.equal((await publish(a,attachments,key)).created,false);
  const dto=await getPublicPost(postId,'test');assert.deepEqual(dto?.attachments?.map(v=>v.id),[image.id,video.id]);assert.equal(dto?.images?.length,1);assert.ok(!JSON.stringify(dto).includes(a.id));assert.ok(!/object_key|lease_token|input_hash|password/.test(JSON.stringify(dto)));
  assert.ok((await content.query("SELECT community.public_video($1,'video') AS v",[video.id])).rows[0].v.key);
 });
 await t.test('reports, hide/restore, protected review and author deletion retain their existing boundaries',async()=>{
  await owner.query("SELECT community.report_post($1,$2,'privacy','Synthetic video concern')",[b.session,postId]);
  await assert.rejects(moderation.query("SELECT community.review_video($1,$2,'video')",[b.session,video.id]),code('UL403'));
  await moderation.query("SELECT community.moderate_post($1,$2,'hide',0,NULL)",[mod.session,postId]);assert.equal((await content.query("SELECT community.public_video($1,'video') AS v",[video.id])).rows[0].v,null);assert.ok((await moderation.query("SELECT community.review_video($1,$2,'video') AS v",[mod.session,video.id])).rows[0].v.key);
  await moderation.query("SELECT community.moderate_post($1,$2,'restore',1,NULL)",[mod.session,postId]);await assert.rejects(owner.query('SELECT community.delete_own_post($1,$2)',[b.session,postId]),code('UL404'));
 });
 await t.test('concurrent claims, lease expiry and stale finalization cannot accept an old attempt',async()=>{
  const v=await queue(b),other=new Client({connectionString:databaseUrl('test','mediaworker')});await other.connect();
  try{const results=await Promise.all([worker.query('SELECT community.claim_video() AS v'),other.query('SELECT community.claim_video() AS v')]);const claims=results.map(r=>r.rows[0].v).filter(Boolean);assert.equal(claims.length,1);assert.equal(claims[0].id,v.id);const claim=claims[0];await owner.query("UPDATE identity.video_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE media_id=$1",[v.id]);assert.equal((await worker.query('SELECT community.recover_videos(10) AS n')).rows[0].n,1);assert.equal((await worker.query('SELECT community.finish_video($1,$2,$3) AS v',[v.id,claim.lease,{}])).rows[0].v,false);
   processSyntheticVideoJobs(directory);assert.equal((await owner.query('SELECT state,attempts FROM identity.video_jobs WHERE media_id=$1',[v.id])).rows[0].attempts,2);
  }finally{await other.end();}
 });
 await t.test('an interrupted controller is explicitly recovered before a new attempt can finalize',async()=>{
  const v=await queue(b),child=spawn(process.execPath,['--import','tsx','scripts/process-videos.ts','test'],{env:videoWorkerEnvironment(directory),stdio:'ignore'});
  const exited=new Promise<void>(accept=>child.once('exit',()=>accept()));let interrupted=false;
  try{
   const deadline=Date.now()+15000;
   while(Date.now()<deadline){
    try{const journal=JSON.parse(await readFile('.tmp/video-processing.lock','utf8'));if(journal.job?.id===v.id&&journal.root){const run=String(journal.root).split('video-worker-').at(-1);const env={...process.env};delete env.DOCKER_HOST;delete env.DOCKER_CONTEXT;delete env.DOCKER_CONFIG;
     const running=execFileSync(join(homedir(),'.docker/bin/docker'),['--context','desktop-linux','ps','--filter',`label=com.unlinked.video.verification=${run}`,'--format','{{.State}}'],{env,encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']});
     if(running.includes('running')){child.kill('SIGKILL');await exited;interrupted=true;break;}}
    }catch{/* A private journal can appear while its parent starts the container. */}
    await delay(50);
   }
   assert.equal(interrupted,true,'The real isolated processor must be observed before interruption');
  }finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}}
  let recovered=false;const deadline=Date.now()+25000;
  while(Date.now()<deadline){try{execFileSync(process.execPath,['--import','tsx','scripts/process-videos.ts','test','--recover'],{env:videoWorkerEnvironment(directory),timeout:10000,maxBuffer:262144,stdio:['ignore','pipe','pipe']});recovered=true;break;}catch{await delay(200);}}
  assert.equal(recovered,true);assert.equal((await owner.query('SELECT state FROM identity.video_jobs WHERE media_id=$1',[v.id])).rows[0].state,'queued');
  assert.equal(processSyntheticVideoJobs(directory).processed,1);assert.equal((await owner.query('SELECT state,attempts FROM identity.video_jobs WHERE media_id=$1',[v.id])).rows[0].attempts,2);
 });
 await t.test('interrupted initialization removes only owned empty work and refuses unknown files',async()=>{
  const pid=Number(execFileSync(process.execPath,['-e','process.stdout.write(String(process.pid))'],{encoding:'utf8'}));
  const root=join(process.cwd(),'.tmp',`video-worker-${randomUUID()}`),guard='.tmp/video-processing.lock';
  await assert.rejects(readFile(guard));await mkdir(root,{mode:0o700});await mkdir(join(root,'input'),{mode:0o700});await writeFile(join(root,'manifest.json'),'{',{mode:0o600});await writeFile(guard,JSON.stringify({pid,target:'test',root}),{mode:0o600,flag:'wx'});
  const recover=()=>execFileSync(process.execPath,['--import','tsx','scripts/process-videos.ts','test','--recover'],{env:videoWorkerEnvironment(directory),timeout:15000,maxBuffer:262144,stdio:['ignore','pipe','pipe']});
  try{recover();await assert.rejects(readFile(guard));await assert.rejects(readFile(join(root,'manifest.json')));
   await mkdir(root,{mode:0o700});await writeFile(join(root,'unknown'),'preserve',{mode:0o600});await writeFile(guard,JSON.stringify({pid,target:'test',root}),{mode:0o600,flag:'wx'});assert.throws(recover);assert.equal(await readFile(join(root,'unknown'),'utf8'),'preserve');
  }finally{await rm(guard,{force:true});await rm(root,{recursive:true,force:true});}
 });
 await t.test('a writer lease prevents deletion from forgetting a late filesystem write even without its database connection',async()=>{
  const transient=await member(),release=await store.lease();let original:{id:string;key:string};
  try{original=await begin(transient);await owner.query('SELECT identity.purge_account($1,clock_timestamp())',[transient.id]);
   const prior={...process.env};Object.assign(process.env,videoWorkerEnvironment(directory));try{await assert.rejects(cleanupVideos(retention,'test',100,false));}finally{for(const key of Object.keys(process.env))if(!(key in prior))delete process.env[key];Object.assign(process.env,prior);}
   await store.put(original.key,'source',input);
  }finally{await release();}
  const prior={...process.env};Object.assign(process.env,videoWorkerEnvironment(directory));try{await cleanupVideos(retention,'test',100,false);}finally{for(const key of Object.keys(process.env))if(!(key in prior))delete process.env[key];Object.assign(process.env,prior);}
  await assert.rejects(store.get(original!.key,'source'));assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.media_uploads WHERE id=$1',[original!.id])).rows[0].n,0);
 });
 await t.test('author deletion immediately denies video, poster and transcript while protecting other authors',async()=>{
  const v=await queue(b);assert.equal(processSyntheticVideoJobs(directory).processed,1);const post=await publish(b,[{kind:'video',id:v.id,alt:'Synthetic removable video',transcript:'Synthetic tone'}]);
  await assert.rejects(owner.query('SELECT community.delete_own_post($1,$2)',[a.session,post.id]),code('UL404'));
  await owner.query('SELECT community.delete_own_post($1,$2)',[b.session,post.id]);assert.equal(await getPublicPost(post.id,'test'),null);
  for(const variant of ['video','poster'])assert.equal((await content.query('SELECT community.public_video($1,$2) AS v',[v.id,variant])).rows[0].v,null);
  assert.equal((await owner.query('SELECT transcript FROM identity.video_jobs WHERE media_id=$1',[v.id])).rows[0].transcript,'');
 });
 await t.test('hidden-video retention respects the ninety-day boundary, clears transcripts and expires erased receipts',async()=>{
  const user=await member(),v=await queue(user);assert.equal(processSyntheticVideoJobs(directory).processed,1);const post=await publish(user,[{kind:'video',id:v.id,alt:'Synthetic retained video',transcript:'Synthetic tone'}]);
  await moderation.query("SELECT community.moderate_post($1,$2,'hide',0,NULL)",[mod.session,post.id]);const instant:Date=(await owner.query('SELECT clock_timestamp() AS now')).rows[0].now;
  await owner.query("UPDATE community.posts SET hidden_at=$2::timestamptz-interval '90 days' WHERE id=$1",[post.id,instant]);
  await owner.query("SELECT identity.retention_batch(100,false,$1::timestamptz-interval '1 millisecond','community')",[instant]);assert.equal((await owner.query('SELECT state FROM identity.video_jobs WHERE media_id=$1',[v.id])).rows[0].state,'ready');
  await owner.query("SELECT identity.retention_batch(100,false,$1,'community')",[instant]);assert.deepEqual((await owner.query('SELECT state,transcript FROM identity.video_jobs WHERE media_id=$1',[v.id])).rows[0],{state:'deleted',transcript:''});
  for(const variant of ['video','poster'])assert.equal((await moderation.query('SELECT community.review_video($1,$2,$3) AS v',[mod.session,v.id,variant])).rows[0].v,null);
  await owner.query("UPDATE identity.media_uploads SET created_at=clock_timestamp()-interval '25 hours' WHERE id=$1",[v.id]);
  const prior={...process.env};Object.assign(process.env,videoWorkerEnvironment(directory));try{await cleanupVideos(retention,'test',100,false);}finally{for(const key of Object.keys(process.env))if(!(key in prior))delete process.env[key];Object.assign(process.env,prior);}
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.media_uploads WHERE id=$1',[v.id])).rows[0].n,0);
 });
 await t.test('account deletion removes ownership and transcripts, preserves unrelated replies and queues all variants',async()=>{
  const reply=(await owner.query('SELECT * FROM community.publish_reply($1,$2,NULL,$3,$4)',[b.session,postId,'Synthetic surviving reply',randomUUID()])).rows[0].id;
  await owner.query('SELECT identity.purge_account($1,clock_timestamp())',[a.id]);assert.equal(await getPublicPost(postId,'test'),null);assert.equal((await owner.query('SELECT account_id FROM identity.media_uploads WHERE id=$1',[video.id])).rows[0].account_id,null);assert.equal((await owner.query('SELECT transcript,state FROM identity.video_jobs WHERE media_id=$1',[video.id])).rows[0].transcript,'');assert.equal((await owner.query('SELECT body FROM community.posts WHERE id=$1',[reply])).rows[0].body,'Synthetic surviving reply');
  await retention.query('BEGIN READ ONLY');const dry=(await retention.query('SELECT identity.video_cleanup(100,true,NULL) AS v')).rows[0].v;await retention.query('ROLLBACK');assert.ok(dry.items.length>=2);
 });
});
