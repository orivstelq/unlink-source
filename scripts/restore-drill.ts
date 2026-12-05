import {cleanupActivationFixtures,syntheticRoomData,roomCommand} from '../tests/community-activation-fixtures';
import {cleanupInsiderFixtures} from '../tests/insider-fixtures';
import {syntheticVideos,processSyntheticVideoJobs,videoWorkerEnvironment} from '../tests/video-fixtures';
import {videoStore,type VideoVariant} from './video-store';
import {crossroadsFields} from '../tests/structured-fixtures';
import {interviewFields} from "../tests/interview-fixtures";
import {approveSyntheticCompany,cleanupCompanyReviewFixtures} from '../tests/company-fixtures';
import "dotenv/config";
import sharp from "sharp";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { Client } from "pg";
import { setTimeout as delay } from "node:timers/promises";
import { hashPassword } from "better-auth/crypto";
import { databaseName, rehearsalTlsUrl, databaseUrl, type DatabaseAccess } from "./database-env";
import { applyDatabaseGrants } from "./database-grants";
import { restoreDatabaseUrl } from "./restore-target";
import { archiveChecksum, decryptArchive, encryptArchive } from "./backup-archive";

process.umask(0o077);
const database = `unlinked_restore_drill_${randomBytes(6).toString("hex")}`;
const accesses: DatabaseAccess[] = ["owner", "content", "identity", "auth", "onboarding", "writer", "safety", "moderation", "lifecycle", "retention", "curator", "insider", "mediaworker", "activation"];
const sourceUrl = new URL(databaseUrl("test", "owner"));
const local = ["", "localhost", "127.0.0.1", "[::1]"];
const adminUrl = process.env.UNLINKED_ADMIN_URL;
let admin: Client | undefined; let source: Client | undefined; let restored: Client | undefined;
let directory: string | undefined; let keyDirectory: string | undefined; let createdDatabase = false; let fixtures = false;
const createdRoles: string[] = [];
const accounts: { id: string; profile: string; session: string; credential: string }[] = [];
const credentials = new Map<DatabaseAccess, string>();
const activationOperatorIds:string[]=[];let activationProposalId:string|undefined;let activationRoomId:string|undefined;
const elapsed = Date.now(); let recoveryStarted = 0;
let companyId:string|undefined;let insiderRoot:string|undefined;let insiderSurvivor:string|undefined;
const mediaItems:{id:string;key:string;owner:number}[]=[];
let videoMedia:string|undefined,videoFixtures:string|undefined,pendingVideo:string|undefined;
const videoItems:{id:string;key:string;variant:VideoVariant;owner:number;sha256:string}[]=[];
const videoName=(item:{key:string;variant:VideoVariant})=>`video-${item.key}.${item.variant==='source'?'quarantine':item.variant==='video'?'mp4':'poster.webp'}`;
let stage = "validation";
function cli(binary: string, args: string[], connection: string) {
  const url = new URL(connection);
  return execFileSync(binary, args, { env: { ...process.env, PGHOST: url.hostname.replace(/^\[|\]$/g, ""), PGPORT: url.port || "5432", PGDATABASE: url.pathname.slice(1), PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGCONNECT_TIMEOUT: "5", PGOPTIONS: "-c statement_timeout=60000" }, stdio: ["ignore", "pipe", "pipe"], timeout: 90000, maxBuffer: 8 * 1024 * 1024 }).toString();
}
function ledger(action: string, file: string, connection?: string, apply = false) {
  const args = ["--import", "tsx", "scripts/privacy-ledger.ts", connection ? "restore-test" : "test", action, file, ...(connection ? ["--isolated-restore"] : []), ...(apply ? ["--apply"] : [])];
  const output = execFileSync(process.execPath, args, { env: { ...process.env, ...(connection ? { RESTORE_MIGRATION_DATABASE_URL: connection } : {}) }, stdio: ["ignore", "pipe", "pipe"], timeout: 30000 }).toString();
  return JSON.parse(output.trim()) as { matched: number; entries: number };
}
try {
  if (process.argv.slice(2).join(" ") !== "--confirm-disposable-drill" || !adminUrl || !local.includes(sourceUrl.hostname)) throw new Error("Explicit disposable drill confirmation and local administrator required");
  const address = new URL(adminUrl);
  if (!local.includes(address.hostname) || !["postgres:", "postgresql:"].includes(address.protocol) || address.hash || (address.port || "5432") !== (sourceUrl.port || "5432")) throw new Error("Local source/admin mismatch");
  if (process.env.UNLINKED_DATABASE_REHEARSAL !== undefined) { if (!rehearsalTlsUrl(address)) throw new Error("Rehearsal requires verified TLS"); }
  else for (const [key, value] of address.searchParams) if (key !== "host" || !value.startsWith("/")) throw new Error("Local socket only");
  if (!/^pg_dump \(PostgreSQL\) 17\./.test(execFileSync("pg_dump", ["--version"]).toString()) || !/^pg_restore \(PostgreSQL\) 17\./.test(execFileSync("pg_restore", ["--version"]).toString())) throw new Error("PostgreSQL 17 client tools required");
  admin = new Client({ connectionString: adminUrl }); await admin.connect();
  source = new Client({ connectionString: sourceUrl.toString(), statement_timeout: 30000 }); await source.connect();
  assert.deepEqual((await source.query("SELECT current_database() AS database,current_user AS role")).rows[0], { database: databaseName("test"), role: `${databaseName("test")}_owner` });
  for (const table of ["identity.community_operators","identity.room_proposals","identity.room_activation_events","identity.room_activation_receipts","identity.media_uploads", "identity.accounts", "community.profiles", "community.posts", "identity.post_reports", "identity.moderation_events", "identity.moderator_access_events", "identity.deletion_ledger", "identity.retired_usernames", "identity.retired_emails", "community.companies", "identity.company_reviews", "identity.company_corrections", "identity.company_review_events", "insider.messages", "identity.insider_participants", "identity.insider_reports", "identity.insider_actions"]) assert.equal((await source.query(`SELECT count(*)::integer AS n FROM ${table}`)).rows[0].n, 0, "Run only after synthetic test fixture cleanup");
  const instanceSql = `SELECT pg_postmaster_start_time()::text AS started,(SELECT oid::text FROM pg_database WHERE datname='${databaseName("test")}') AS source_oid`;
  assert.deepEqual((await admin.query(instanceSql)).rows[0], (await source.query(instanceSql)).rows[0], "Administrator and source must resolve to the same local cluster");
  assert.equal((await source.query("SELECT pg_try_advisory_lock(1936617316,1701737590) AS locked")).rows[0].locked, true);
  assert.equal((await source.query("SELECT secret=decode($1,'hex') AS matches FROM identity.lifecycle_keys WHERE name='deletion-v1'", [process.env.TEST_DELETION_LEDGER_KEY])).rows[0].matches, true);
  directory = await mkdtemp(resolve(".tmp/restore-drill-")); keyDirectory = await mkdtemp(join(tmpdir(), "unlinked-backup-key-"));
  await mkdir(join(directory, "archives"), { mode: 0o700 });
  const encryptionKey = randomBytes(32); const keyFile = join(keyDirectory, "archive.key"); await writeFile(keyFile, encryptionKey, { flag: "wx", mode: 0o600 });
  assert.equal((await stat(keyFile)).mode & 0o077, 0);
  stage = "synthetic fixtures"; fixtures = true;
  const suffix = randomBytes(5).toString("hex"); const passwordHash = await hashPassword(randomBytes(24).toString("hex"));
  const companySlug=`synthetic-drill-${suffix}`;
  // Synthetic evidence must use database time, not a possibly ahead-of-VM host clock.
  const reviewedAt=(await source.query('SELECT CURRENT_TIMESTAMP AS reviewed_at')).rows[0].reviewed_at.toISOString();
  companyId=(await source.query("SELECT * FROM community.curate_company(NULL,$1,0)",[JSON.stringify({slug:companySlug,name:'Synthetic restore company',website:null,industry:null,description:null,aliases:[],sourceType:'official_site',sourceUrl:'https://synthetic-restore.example/about',reviewedAt,status:'active',mergedIntoId:null})])).rows[0].id;
  const sourceApproval=await approveSyntheticCompany(source,companySlug);
  for (let i = 0; i < 2; i++) {
    const id = (await source.query("INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id", [`drill_${suffix}_${i}@unlinked.example`])).rows[0].id;
    const fixture = { id, profile: "", session: "", credential: "" }; accounts.push(fixture);
    const credential = (await source.query("INSERT INTO identity.auth_credentials(user_id,provider_id,provider_account_id,password) VALUES($1::uuid,'credential',$1::text,$2) RETURNING id", [id, passwordHash])).rows[0].id;
    const session = (await source.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING id", [id, randomBytes(32).toString("hex")])).rows[0].id;
    const profile = (await source.query("SELECT * FROM identity.complete_onboarding($1,$2)", [session, `drill_${suffix}_${i}`])).rows[0].id;
    Object.assign(fixture, { profile, session, credential });
    await source.query("INSERT INTO identity.auth_verification_tokens(identifier,value,expires_at) VALUES($1,$2,now()+interval '1 hour')", [randomUUID(), id]);
  }
  await source.query("SELECT identity.set_company_curator($1,true,'SYNTHETIC-RESTORE-CURATOR')",[accounts[0].profile]);
  const restoredOperator=(await source.query('SELECT id FROM identity.company_curators WHERE account_id=$1',[accounts[0].id])).rows[0].id;
  await source.query("UPDATE community.profiles SET display_name='Synthetic restore public name',bio='Synthetic restore bio' WHERE id=ANY($1::uuid[])",[accounts.map(account=>account.profile)]);
  await source.query("INSERT INTO verification.metadata(account_id,status) VALUES($1,'pending')", [accounts[0].id]);
  await source.query("SELECT identity.set_moderator($1,true,'SYNTHETIC-RESTORE-DRILL')", [accounts[1].profile]);
  const posts: string[] = [];
  for (const account of accounts) posts.push((await source.query("SELECT * FROM community.publish_interview($1,$2,$3)", [account.session,JSON.stringify(interviewFields({roomSlug:"dev-room",companySlug,unlistedCompany:null,roleTitle:"Synthetic restore interview"})),randomUUID()])).rows[0].id);
  assert.equal((await source.query("SELECT count(*)::int AS n FROM community.interview_experiences")).rows[0].n,2);
  const survivingReply=(await source.query("SELECT * FROM community.publish_reply($1,$2,NULL,'Synthetic surviving reply',$3)",[accounts[1].session,posts[0],randomUUID()])).rows[0].id;
  const removedReply=(await source.query("SELECT * FROM community.publish_reply($1,$2,$3,'Synthetic deleted reply',$4)",[accounts[0].session,posts[0],survivingReply,randomUUID()])).rows[0].id;
  await source.query("SELECT community.set_like($1,$2,true),community.set_saved($1,$3,true)",[accounts[0].session,survivingReply,posts[1]]);
  await source.query("SELECT community.set_like($1,$2,true),community.set_saved($1,$2,true)",[accounts[1].session,posts[0]]);
  // Retain one pending report and one hidden post/action for integrity checks.
  await source.query("SELECT community.report_post($1,$2,'spam','Synthetic report context')", [accounts[1].session, posts[0]]);
  await source.query("SELECT community.report_post($1,$2,'other','Synthetic report context')", [accounts[0].session, posts[1]]);
  const {roomSlug:ignoredEditRoom,...editedInput}=interviewFields({roomSlug:"dev-room",companySlug,unlistedCompany:null,roleTitle:"Synthetic edited restore interview",narrative:"Synthetic edited restore narrative"});void ignoredEditRoom;
  await source.query("SELECT * FROM community.edit_interview($1,$2,$3,0,$4)",[accounts[0].session,posts[0],JSON.stringify(editedInput),randomUUID()]);
  assert.equal((await source.query("SELECT count(*)::int AS n FROM identity.interview_report_evidence")).rows[0].n,2);
  assert.equal((await source.query("SELECT count(*)::int AS n FROM identity.interview_edit_requests")).rows[0].n,1);
  await source.query("SELECT community.moderate_post($1,$2,'hide',0,NULL)", [accounts[1].session, posts[1]]);
  insiderRoot=(await source.query("SELECT insider.mutate($1,'create',NULL,$2,$3) AS v",[accounts[0].session,JSON.stringify({title:'Synthetic restored Insider',category:'culture',body:'Synthetic Insider text requiring reconciliation',privacyAcknowledged:true}),randomUUID()])).rows[0].v.id;
  insiderSurvivor=(await source.query("SELECT insider.mutate($1,'reply',$2,$3,$4) AS v",[accounts[1].session,insiderRoot,JSON.stringify({body:'Synthetic surviving Insider reply',parentId:insiderRoot,privacyAcknowledged:true}),randomUUID()])).rows[0].v.id;
  await source.query("SELECT insider.mutate($1,'report',$2,$3,NULL)",[accounts[1].session,insiderRoot,JSON.stringify({reason:'privacy',explanation:'Synthetic report context'})]);
  const syntheticImage=await sharp({create:{width:20,height:12,channels:3,background:'#39281D'}}).webp().toBuffer();
  await mkdir(join(directory,'media-source'),{mode:0o700});
  for(let i=0;i<accounts.length;i++){
    const image=(await source.query('SELECT community.begin_image($1,$2,$3) AS v',[accounts[i].session,randomUUID(),createHash('sha256').update(syntheticImage).digest('hex')])).rows[0].v;
    await writeFile(join(directory,'media-source',`${image.key}.webp`),syntheticImage,{mode:0o600,flag:'wx'});
    await source.query('SELECT community.finish_image($1,$2,20,12,$3)',[accounts[i].session,image.id,syntheticImage.length]);
    await source.query("SELECT * FROM community.publish_image_post($1,'dev-room','Synthetic restore image','',$2,NULL,$3)",[accounts[i].session,randomUUID(),JSON.stringify([{id:image.id,alt:'Synthetic restore rectangle'}])]);
    mediaItems.push({id:image.id,key:image.key,owner:i});
  }
  const mediaPlain=join(directory,'media-snapshot.private'),mediaEncrypted=join(directory,'archives/media.enc');
  await writeFile(mediaPlain,JSON.stringify({version:1,items:mediaItems.map(item=>({key:item.key,data:syntheticImage.toString('base64'),sha256:createHash('sha256').update(syntheticImage).digest('hex')}))}),{mode:0o600});
  await encryptArchive(mediaPlain,mediaEncrypted,encryptionKey);const mediaChecksum=await archiveChecksum(mediaEncrypted);await rm(mediaPlain);
  stage='synthetic video archive';videoMedia=`.tmp/media-test-${randomUUID()}`;await mkdir(videoMedia,{mode:0o700});videoFixtures=syntheticVideos(true);
  const videoInput=await readFile(join(videoFixtures,'brief.mp4')),videoHash=createHash('sha256').update(videoInput).digest('hex');
  const videoStorage=await videoStore('test',videoWorkerEnvironment(videoMedia));
  const videoIds:string[]=[];
  for(let i=0;i<2;i++){
    const item=(await source.query("SELECT community.begin_video($1,$2,$3,$4,$3,'') AS v",[accounts[i].session,randomUUID(),videoHash,videoInput.length])).rows[0].v;
    await videoStorage.put(item.key,'source',videoInput);await source.query('SELECT community.queue_video($1,$2)',[accounts[i].session,item.id]);assert.equal(processSyntheticVideoJobs(videoMedia).processed,1);
    await source.query("SELECT * FROM community.publish_media_post($1,'dev-room','Synthetic restored video','',$2,NULL,$3)",[accounts[i].session,randomUUID(),JSON.stringify([{kind:'video',id:item.id,alt:'Synthetic moving shapes',transcript:'A synthetic tone. No speech.'}])]);videoIds.push(item.id);
    for(const o of (await source.query('SELECT object_key,variant,sha256 FROM identity.video_objects WHERE media_id=$1 AND deleted_at IS NULL',[item.id])).rows)videoItems.push({id:item.id,key:o.object_key,variant:o.variant,owner:i,sha256:o.sha256});
  }
  const pending=(await source.query("SELECT community.begin_video($1,$2,$3,$4,$3,'') AS v",[accounts[0].session,randomUUID(),videoHash,videoInput.length])).rows[0].v;pendingVideo=pending.id;
  await videoStorage.put(pending.key,'source',videoInput);await source.query('SELECT community.queue_video($1,$2)',[accounts[0].session,pending.id]);videoItems.push({id:pending.id,key:pending.key,variant:'source',owner:0,sha256:videoHash});
  const videoPlain=join(directory,'video-snapshot.private'),videoEncrypted=join(directory,'archives/video.enc');
  const videoInventory=[];for(const item of videoItems){const data=await videoStorage.get(item.key,item.variant);assert.equal(createHash('sha256').update(data).digest('hex'),item.sha256);videoInventory.push({key:item.key,variant:item.variant,sha256:item.sha256,data:data.toString('base64')});}
  await writeFile(videoPlain,JSON.stringify({version:1,items:videoInventory}),{mode:0o600,flag:'wx'});await encryptArchive(videoPlain,videoEncrypted,encryptionKey);const videoChecksum=await archiveChecksum(videoEncrypted);await rm(videoPlain);
  const structuredPosts:string[]=[];
  await source.query('DELETE FROM identity.posting_limits');
  for(let i=0;i<accounts.length;i++){
   const input={...crossroadsFields(),title:'Synthetic restore Crossroads'};
   const id=(await source.query('SELECT * FROM community.publish_structured($1,$2,$3)',[accounts[i].session,JSON.stringify(input),randomUUID()])).rows[0].id;structuredPosts.push(id);
   const {roomSlug,...base}=input;void roomSlug;await source.query('SELECT * FROM community.edit_structured($1,$2,$3,0,$4)',[accounts[i].session,id,JSON.stringify({...base,crossroads:{...base.crossroads,followUp:{outcome:'learned',narrative:'Synthetic restored Follow-Up'}}}),randomUUID()]);
   await source.query("SELECT community.report_post($1,$2,'privacy','Synthetic structured restore report')",[accounts[1-i].session,id]);
  }
  const shelfIds:string[]=[];
  for(let i=0;i<accounts.length;i++){
   const shelf=(await source.query("SELECT community.shelf_command($1,'create',NULL,$2,0,$3) v",[accounts[i].session,JSON.stringify({name:'Synthetic restore shelf',description:''}),randomUUID()])).rows[0].v;shelfIds.push(shelf.id);
   await source.query('SELECT community.set_saved($1,$2,true)',[accounts[i].session,structuredPosts[1]]);
   await source.query("SELECT community.shelf_command($1,'item',$2,$3,0,$4)",[accounts[i].session,structuredPosts[1],JSON.stringify({token:(await source.query('SELECT item_token FROM identity.saved_posts WHERE account_id=$1 AND post_id=$2',[accounts[i].id,structuredPosts[1]])).rows[0].item_token,shelfId:shelf.id,note:'Synthetic private restore note'}),randomUUID()]);
  }
  const {roomSlug:structuredRoom,...structuredEdit}=crossroadsFields();void structuredRoom;
  await source.query('SELECT * FROM community.edit_structured($1,$2,$3,1,$4)',[accounts[0].session,structuredPosts[0],JSON.stringify({...structuredEdit,body:'Synthetic restored revision',crossroads:{...structuredEdit.crossroads,followUp:{outcome:'plans_changed',narrative:'Synthetic changed restore update'}}}),randomUUID()]);
  await source.query("UPDATE identity.post_submissions SET created_at=now()-interval '2 days',expires_at=now()-interval '1 second' WHERE account_id=$1", [accounts[0].id]);
  stage='synthetic community activation';
  for(const account of accounts){await source.query("SELECT identity.set_community_operator($1,true,'SYNTHETIC-RESTORE-ACTIVATION')",[account.profile]);activationOperatorIds.push((await source.query('SELECT id FROM identity.community_operators WHERE account_id=$1',[account.id])).rows[0].id);}
  let activationRecord;
  for(const [index,action] of [[0,'create'],[0,'submit'],[1,'approve'],[1,'accept_coverage'],[0,'activate']] as const){const command=roomCommand(action,activationRecord,action==='create'?syntheticRoomData(suffix):undefined);const account=accounts[index];activationRecord=(await source.query('SELECT community.room_operator_command($1,$2,0,$3,$4,$5) AS v',[account.session,account.credential,action,JSON.stringify(command.payload),command.requestId])).rows[0].v.record;activationProposalId=activationRecord.id;activationRoomId=activationRecord.roomId;}
  assert.equal(activationRecord.state,'active');
  const taxonomyQuery="SELECT id,slug,name,description,display_order,status,version FROM community.fields ORDER BY id";
  const mappingQuery="SELECT room_id,field_id FROM community.room_fields ORDER BY room_id,field_id";
  const taxonomy=(await source.query(taxonomyQuery)).rows,fieldMappings=(await source.query(mappingQuery)).rows;
  assert.equal(taxonomy.length,12);assert.equal(fieldMappings.length,3);
  for(const [index,account] of accounts.entries())await source.query('SELECT community.set_fields($1,ARRAY[$2]::uuid[],0)',[account.session,taxonomy.find(field=>field.slug===(index===0?'arts-performance':'photography-creative-media')).id]);
  const migrations = (await source.query("SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name")).rows;
  for (const migration of migrations) assert.equal(createHash("sha256").update(await readFile(resolve("prisma/migrations", migration.migration_name, "migration.sql"))).digest("hex"), migration.checksum);
  stage = "encrypted backup";
  const dump = join(directory, "snapshot.dump"); const encrypted = join(directory, "archives/snapshot.enc");
  cli("pg_dump", ["--format=custom", "--no-owner", "--no-acl", "--file", dump], sourceUrl.toString());
  await encryptArchive(dump, encrypted, encryptionKey); const checksum = await archiveChecksum(encrypted); await rm(dump);
  // Deletion happens AFTER the snapshot. Only an independent later ledger can catch this resurrection.
  stage = "post-snapshot deletion";
  await source.query("SELECT identity.complete_account_deletion($1,$2,0,$3,$4)", [accounts[0].session, accounts[0].credential, randomUUID(), randomBytes(32).toString("hex")]);
  const sourceImageQueue=(await source.query('SELECT identity.image_cleanup(100,false,NULL) AS v')).rows[0].v.items;
  for(const item of sourceImageQueue){assert.ok(mediaItems.some(m=>m.id===item.id&&m.owner===0));await rm(join(directory,'media-source',`${item.key}.webp`));await source.query('SELECT identity.image_cleanup(100,false,$1)',[item.id]);}
  const sourceVideos=(await source.query('SELECT identity.video_cleanup(100,false,NULL) AS v')).rows[0].v.items;assert.equal(sourceVideos.length,3);
  for(const item of sourceVideos){assert.ok(videoItems.some(v=>v.key===item.key&&v.owner===0));await videoStorage.remove(item.key,item.variant);await source.query('SELECT identity.video_cleanup(100,false,$1)',[item.key]);}
  const ledgerFile = join(directory, "deletion-ledger.private"); const ledgerEncrypted = join(directory, "archives/deletion-ledger.enc");
  const exported = ledger("export", ledgerFile); assert.equal(exported.entries, 1);
  await encryptArchive(ledgerFile, ledgerEncrypted, encryptionKey); const ledgerChecksum = await archiveChecksum(ledgerEncrypted); await rm(ledgerFile);
  stage = "isolated restore"; recoveryStarted = Date.now();
  assert.equal((await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [database])).rowCount, 0, "Existing destination refused");
  stage="restore role provisioning";
  for (const access of accesses) {
    const role = `${database}_${access}`; const password = randomBytes(32).toString("hex");
    assert.equal((await admin.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role])).rowCount, 0);
    const sql = (await admin.query("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',$1::text,$2::text) AS sql", [role, password])).rows[0].sql;
    await admin.query(sql); createdRoles.push(role);
    const url = new URL(sourceUrl); url.pathname = `/${database}`; url.username = role; url.password = password; credentials.set(access, url.toString());
  }
  const restoreConnection = credentials.get("owner")!; restoreDatabaseUrl(restoreConnection);
  stage="restore database provisioning";
  await admin.query(`CREATE DATABASE "${database}" OWNER "${database}_owner"`); createdDatabase = true;
  await admin.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
  await admin.query(`GRANT CONNECT ON DATABASE "${database}" TO ${createdRoles.map((role) => `"${role}"`).join(",")}`);
  assert.equal(await archiveChecksum(encrypted), checksum);
  await decryptArchive(encrypted, dump, await readFile(keyFile));
  assert.match(cli("pg_restore", ["--list", dump], restoreConnection), /community.*posts/);
  stage="logical archive restoration";
  cli("pg_restore", ["--exit-on-error", "--no-owner", "--no-acl", "--dbname", database, dump], restoreConnection);
  await rm(dump);
  assert.equal(await archiveChecksum(mediaEncrypted),mediaChecksum);await decryptArchive(mediaEncrypted,mediaPlain,encryptionKey);
  const mediaManifest=JSON.parse(await readFile(mediaPlain,'utf8'));assert.equal(mediaManifest.version,1);assert.equal(mediaManifest.items.length,2);
  await mkdir(join(directory,'media-restored'),{mode:0o700});
  for(const item of mediaManifest.items){assert.ok(mediaItems.some(m=>m.key===item.key));const data=Buffer.from(item.data,'base64');assert.equal(createHash('sha256').update(data).digest('hex'),item.sha256);assert.equal((await sharp(data).metadata()).format,'webp');await writeFile(join(directory,'media-restored',`${item.key}.webp`),data,{mode:0o600,flag:'wx'});}
  await rm(mediaPlain);
  assert.equal(await archiveChecksum(videoEncrypted),videoChecksum);await decryptArchive(videoEncrypted,videoPlain,encryptionKey);const restoredVideoInventory=JSON.parse(await readFile(videoPlain,'utf8'));assert.equal(restoredVideoInventory.version,1);assert.equal(restoredVideoInventory.items.length,5);
  for(const item of restoredVideoInventory.items){assert.ok(videoItems.some(v=>v.key===item.key&&v.variant===item.variant));const data=Buffer.from(item.data,'base64');assert.equal(createHash('sha256').update(data).digest('hex'),item.sha256);await writeFile(join(directory,'media-restored',videoName(item)),data,{mode:0o600,flag:'wx'});}await rm(videoPlain);
  restored = new Client({ connectionString: restoreConnection }); await restored.connect(); stage="restore restricted grants"; await applyDatabaseGrants(restored, database);
  // --no-acl omits the source owner's default ACL. The new restore owner must
  // deny PUBLIC on functions created later, not just on restored objects.
  const defaultProbe='community.restore_default_probe_'+randomBytes(6).toString('hex');
  await restored.query(`CREATE FUNCTION ${defaultProbe}() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS 'SELECT 1'`);
  try{assert.equal((await restored.query(`SELECT EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=$1::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute`,[defaultProbe+'()'])).rows[0].public_execute,false);}finally{await restored.query(`DROP FUNCTION ${defaultProbe}()`);}
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.community_operators WHERE enabled')).rows[0].n,2);
  assert.equal((await restored.query('SELECT state FROM identity.room_proposals WHERE id=$1',[activationProposalId])).rows[0].state,'active');
  assert.equal((await restored.query('SELECT rules FROM community.rooms WHERE id=$1',[activationRoomId])).rows[0].rules,syntheticRoomData(suffix).rules);
  for(const account of accounts)await restored.query("SELECT identity.set_community_operator($1,false,'SYNTHETIC-RESTORE-QUARANTINE')",[account.profile]);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.community_operators WHERE enabled')).rows[0].n,0);
  assert.equal((await restored.query('SELECT state FROM identity.room_proposals WHERE id=$1',[activationProposalId])).rows[0].state,'paused');
  assert.equal((await restored.query('SELECT is_open FROM community.rooms WHERE id=$1',[activationRoomId])).rows[0].is_open,false);
  // Restores remain quarantined; restored operator grants need independent reauthorization.
  assert.equal((await restored.query('SELECT enabled FROM identity.company_curators WHERE id=$1',[restoredOperator])).rows[0].enabled,true);
  await restored.query("SELECT identity.set_company_curator($1,false,'SYNTHETIC-RESTORE-QUARANTINE')",[accounts[0].profile]);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.company_curators WHERE enabled')).rows[0].n,0);
  assert.deepEqual((await restored.query("SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name")).rows, migrations);
  assert.deepEqual((await restored.query(taxonomyQuery)).rows,taxonomy);
  assert.deepEqual((await restored.query(mappingQuery)).rows,fieldMappings);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.field_follows')).rows[0].n,2);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.field_preferences')).rows[0].n,2);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM community.profiles WHERE display_name='Synthetic restore public name' AND bio='Synthetic restore bio'")).rows[0].n,2);
  assert.equal((await restored.query('SELECT state FROM identity.video_jobs WHERE media_id=$1',[pendingVideo])).rows[0].state,'queued');
  for(const id of videoIds)assert.ok((await restored.query("SELECT community.public_video($1,'video') AS v",[id])).rows[0].v);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM community.companies WHERE id=$1 AND review_state='approved' AND review_expires_at>clock_timestamp()",[companyId])).rows[0].n,1);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM identity.company_reviews WHERE id=$1 AND state='approved' AND published_at IS NOT NULL",[sourceApproval.id])).rows[0].n,1);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM identity.company_review_events WHERE entity_id=$1 AND action IN('approve','publish')",[sourceApproval.id])).rows[0].n,2);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM community.posts WHERE company_id=$1",[companyId])).rows[0].n,2);
  assert.equal((await restored.query("SELECT source_url FROM community.companies WHERE id=$1",[companyId])).rows[0].source_url,"https://synthetic-restore.example/about");
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM verification.metadata")).rows[0].n, 1);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM community.posts")).rows[0].n, 10);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.post_reports")).rows[0].n, 4);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.moderation_events WHERE action='hide'")).rows[0].n, 1);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.post_submissions WHERE expires_at<=now()")).rows[0].n, 5);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN('community','identity','verification','insider') AND p.prosecdef AND NOT COALESCE('search_path=pg_catalog'=ANY(p.proconfig),false)")).rows[0].n, 0);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE n.nspname IN('community','identity','verification','insider') AND a.grantee=0 AND a.privilege_type='EXECUTE'")).rows[0].n, 0);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN('community','identity','verification','insider') AND pg_get_userbyid(p.proowner)<>$1", [`${database}_owner`])).rows[0].n, 0);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM community.interview_experiences")).rows[0].n,2);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM identity.interview_report_evidence")).rows[0].n,2);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM identity.interview_edit_requests")).rows[0].n,1);
  assert.equal((await restored.query("SELECT version FROM community.interview_experiences WHERE post_id=$1",[posts[0]])).rows[0].version,1);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM insider.messages')).rows[0].n,2);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.insider_participants')).rows[0].n,2);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.insider_reports')).rows[0].n,1);
  stage="restored privilege verification";
  const curationOid=(await restored.query("SELECT 'community.curate_company(uuid,jsonb,integer)'::regprocedure::oid AS id")).rows[0].id;
  const reviewOid=(await restored.query("SELECT 'community.company_for_review(text)'::regprocedure::oid AS id")).rows[0].id;
  const workflowOids=(await restored.query("SELECT 'community.company_review_command(uuid,uuid,integer,text,jsonb,uuid)'::regprocedure::oid AS command,'community.company_review_read(uuid,text,uuid,integer,timestamptz,uuid)'::regprocedure::oid AS reader")).rows[0];
  for (const original of ["development", "test"] as const) {
    const wrong = new URL(databaseUrl(original, "content")); wrong.pathname = `/${database}`;
    const blocked = new Client({ connectionString: wrong.toString() });
    try { await assert.rejects(blocked.connect()); } finally { await blocked.end(); }
  }
  for (const access of accesses) {
    const wrong = new URL(credentials.get(access)!); wrong.pathname = `/${databaseName("development")}`;
    const blocked = new Client({ connectionString: wrong.toString() });
    try { await assert.rejects(blocked.connect()); } finally { await blocked.end(); }
    const connection = new Client({ connectionString: credentials.get(access) }); await connection.connect();
    try {
      const flags = (await connection.query("SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit AS elevated FROM pg_roles WHERE rolname=current_user")).rows[0]; assert.equal(flags.elevated, false);
      if (!["owner", "lifecycle"].includes(access)) await assert.rejects(connection.query("SELECT identity.deletion_attempt($1)", [accounts[0].session]));
      if (!["owner", "moderation"].includes(access)) await assert.rejects(connection.query("SELECT community.moderation_access($1)", [accounts[1].session]));
      assert.equal((await connection.query("SELECT has_function_privilege(current_user,$1::oid,'EXECUTE') AS allowed",[curationOid])).rows[0].allowed,access==='owner');
      assert.equal((await connection.query("SELECT has_function_privilege(current_user,$1::oid,'EXECUTE') AS allowed",[reviewOid])).rows[0].allowed,access==='owner');
      for(const oid of [workflowOids.command,workflowOids.reader])assert.equal((await connection.query("SELECT has_function_privilege(current_user,$1::oid,'EXECUTE') AS allowed",[oid])).rows[0].allowed,["owner","curator"].includes(access));
      if(access==='content'){const sources=(await connection.query('SELECT community.company_public_sources($1) AS sources',[companyId])).rows[0].sources;assert.equal(sources.length,1);assert.deepEqual(Object.keys(sources[0]).sort(),['checkedAt','field','url']);}
      if (access === 'insider') {const v=(await connection.query("SELECT insider.read($1,'thread',$2,NULL,NULL,20) AS v",[accounts[1].session,insiderRoot])).rows[0].v;assert.equal(v.root.alias,'Contributor 1');assert.ok(!JSON.stringify(v).includes(accounts[0].profile));}
      if (access !== "owner") {
        for(const table of ['identity.community_operators','identity.room_proposals','identity.room_activation_events','identity.room_activation_receipts','identity.video_jobs','identity.video_objects','identity.media_uploads'])await assert.rejects(connection.query(`SELECT * FROM ${table}`));
        for(const table of ['insider.messages','identity.insider_participants','identity.insider_reports','identity.insider_actions'])await assert.rejects(connection.query(`SELECT * FROM ${table}`));
        for(const table of ['interview_report_evidence','interview_edit_requests'])await assert.rejects(connection.query(`SELECT * FROM identity.${table}`));

        await assert.rejects(connection.query("SELECT * FROM verification.metadata"), (error: unknown) => error instanceof Error && "code" in error && error.code === "42501");
        await assert.rejects(connection.query("SELECT identity.reconcile_deletions(ARRAY[]::text[],false)"));
      }
      if (["content", "writer", "safety", "moderation", "lifecycle", "retention", "curator", "insider", "mediaworker"].includes(access)) await assert.rejects(connection.query("SELECT email FROM identity.accounts"));
      if(access==='content'){assert.equal((await connection.query("SELECT count(*)::int AS n FROM community.fields WHERE status='active'")).rows[0].n,12);assert.equal((await connection.query('SELECT count(*)::int AS n FROM community.room_fields')).rows[0].n,1);await assert.rejects(connection.query("UPDATE community.fields SET name='forged'"));}
      else if(access!=='owner')await assert.rejects(connection.query('SELECT * FROM community.fields'));
      if(access!=='owner')for(const table of ['field_follows','field_preferences'])await assert.rejects(connection.query(`SELECT * FROM identity.${table}`));
      if(access==='safety')assert.equal((await connection.query('SELECT community.own_fields($1) AS v',[accounts[1].session])).rows[0].v.fields.length,1);
      if (access === "content") { assert.equal((await connection.query("SELECT count(*)::int AS n FROM community.interview_experiences")).rows[0].n,1);assert.equal((await connection.query("SELECT count(*)::integer AS n FROM community.posts")).rows[0].n, 9); await assert.rejects(connection.query("DELETE FROM community.posts")); }
      if (access === "moderation") assert.equal((await connection.query("SELECT community.moderation_access($1) AS allowed", [accounts[1].session])).rows[0].allowed, true);
      if (access === "retention") {
        await connection.query("BEGIN READ ONLY");
        assert.equal((await connection.query("SELECT identity.run_retention(10,true,'all') AS result")).rows[0].result.status, "completed");
        await connection.query("ROLLBACK");
      }
    } finally { await connection.end(); }
  }
  // Close the owner connection: reconciliation refuses a target with other live connections.
  await restored.end(); restored = undefined;
  stage = "restore connection quiescence";
  // Client.end can resolve before PostgreSQL removes its closing backend.
  const quiescenceDeadline=Date.now()+2000;
  while((await admin.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1',[database])).rows[0].n>0){
    if(Date.now()>=quiescenceDeadline)throw new Error('Restore is not quiescent; no connection was terminated');
    await delay(25);
  }
  stage = "signed deletion reconciliation";
  assert.equal(await archiveChecksum(ledgerEncrypted), ledgerChecksum); await decryptArchive(ledgerEncrypted, ledgerFile, encryptionKey);
  stage="restored ledger check";assert.equal(ledger("check", ledgerFile, restoreConnection).matched, 1);
  stage="restored reconciliation preview";assert.equal(ledger("reconcile", ledgerFile, restoreConnection).matched, 1, "Default reconciliation must stay read-only");
  stage="restored reconciliation apply";assert.equal(ledger("reconcile", ledgerFile, restoreConnection, true).matched, 1);
  stage="restored reconciliation confirmation";assert.equal(ledger("check", ledgerFile, restoreConnection).matched, 0);
  assert.equal(ledger("reconcile", ledgerFile, restoreConnection, true).matched, 0, "Retries must be idempotent");
  stage="reconciled record integrity";restored = new Client({ connectionString: restoreConnection }); await restored.connect();
  for (const table of ["accounts", "auth_sessions", "auth_credentials", "account_profiles", "post_submissions", "item_likes", "saved_posts", "interaction_limits", "field_follows", "field_preferences"]) {
    const column = table === "accounts" ? "id" : ["auth_sessions", "auth_credentials"].includes(table) ? "user_id" : "account_id";
    assert.equal((await restored.query(`SELECT count(*)::integer AS n FROM identity.${table} WHERE ${column}=$1`, [accounts[0].id])).rows[0].n, 0);
  }
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.auth_verification_tokens WHERE value=$1", [accounts[0].id])).rows[0].n, 0);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM community.profiles WHERE id=$1", [accounts[0].profile])).rows[0].n, 0);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM community.posts WHERE profile_id=$1", [accounts[0].profile])).rows[0].n, 0);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.moderation_events WHERE action='hide'")).rows[0].n, 1);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.post_reports WHERE account_id=$1 OR explanation IS NOT NULL", [accounts[0].id])).rows[0].n, 0);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.deletion_ledger")).rows[0].n, 1);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM verification.metadata")).rows[0].n, 0);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.accounts")).rows[0].n, 1);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.auth_sessions WHERE user_id=$1", [accounts[1].id])).rows[0].n, 1);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM community.posts WHERE id=$1",[removedReply])).rows[0].n,0);
  const surviving=(await restored.query("SELECT root_post_id,thread_removed_at,body FROM community.posts WHERE id=$1",[survivingReply])).rows[0];
  assert.equal(surviving.root_post_id,null);assert.ok(surviving.thread_removed_at);assert.equal(surviving.body,"Synthetic surviving reply");
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.item_likes")).rows[0].n,0);
  assert.equal((await restored.query("SELECT count(*)::integer AS n FROM identity.saved_posts")).rows[0].n,1);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM community.posts WHERE company_id=$1",[companyId])).rows[0].n,1);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM community.companies WHERE id=$1",[companyId])).rows[0].n,1);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.company_reviews WHERE id=$1',[sourceApproval.id])).rows[0].n,1);
  assert.deepEqual((await restored.query('SELECT account_id,enabled FROM identity.company_curators WHERE id=$1',[restoredOperator])).rows[0],{account_id:null,enabled:false});
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1",[posts[0]])).rows[0].n,0);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1",[posts[1]])).rows[0].n,1);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM identity.interview_edit_requests")).rows[0].n,0);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM identity.interview_report_evidence WHERE post_id=$1",[posts[0]])).rows[0].n,0);
  assert.equal((await restored.query("SELECT count(*)::int AS n FROM identity.interview_report_evidence WHERE post_id=$1",[posts[1]])).rows[0].n,1);
  assert.equal((await restored.query('SELECT count(*)::int n FROM community.structured_posts WHERE post_id=$1',[structuredPosts[0]])).rows[0].n,0);
  assert.equal((await restored.query('SELECT count(*)::int n FROM identity.structured_report_evidence WHERE post_id=$1',[structuredPosts[0]])).rows[0].n,0);
  assert.equal((await restored.query('SELECT count(*)::int n FROM identity.structured_edit_requests')).rows[0].n,1);
  assert.equal((await restored.query('SELECT count(*)::int n FROM identity.structured_edit_requests WHERE account_id=$1 AND post_id=$2',[accounts[1].id,structuredPosts[1]])).rows[0].n,1);
  assert.equal((await restored.query('SELECT count(*)::int n FROM community.structured_posts WHERE post_id=$1',[structuredPosts[1]])).rows[0].n,1);
  assert.equal((await restored.query('SELECT count(*)::int n FROM identity.structured_report_evidence WHERE post_id=$1',[structuredPosts[1]])).rows[0].n,1);
  for(const table of ['identity.career_shelves','identity.shelf_requests'])assert.equal((await restored.query(`SELECT count(*)::int n FROM ${table} WHERE account_id=$1`,[accounts[0].id])).rows[0].n,0);
  assert.equal((await restored.query('SELECT count(*)::int n FROM identity.career_shelves WHERE id=$1',[shelfIds[1]])).rows[0].n,1);
  assert.equal((await restored.query('SELECT note FROM identity.saved_posts WHERE account_id=$1 AND post_id=$2',[accounts[1].id,structuredPosts[1]])).rows[0].note,'Synthetic private restore note');
  assert.equal((await restored.query("SELECT metadata->'followUp'->>'narrative' text FROM community.structured_posts WHERE post_id=$1",[structuredPosts[1]])).rows[0].text,'Synthetic restored Follow-Up');
  const restoredInsider=(await restored.query("SELECT insider.read($1,'thread',$2,NULL,NULL,20) AS v",[accounts[1].session,insiderRoot])).rows[0].v;
  assert.equal(restoredInsider.root.body,null);assert.equal(restoredInsider.root.alias,null);assert.equal(restoredInsider.closed,true);assert.equal(restoredInsider.items.find((m:{id:string})=>m.id===insiderSurvivor).body,'Synthetic surviving Insider reply');
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.insider_participants WHERE account_id=$1',[accounts[0].id])).rows[0].n,0);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.insider_receipts WHERE account_id=$1',[accounts[0].id])).rows[0].n,0);
  const removedMedia=mediaItems.find(m=>m.owner===0)!,preservedMedia=mediaItems.find(m=>m.owner===1)!;
  assert.equal((await restored.query('SELECT community.public_image($1) AS v',[removedMedia.id])).rows[0].v,null);
  assert.equal((await restored.query('SELECT account_id FROM identity.media_uploads WHERE id=$1',[removedMedia.id])).rows[0].account_id,null);
  assert.ok((await restored.query('SELECT community.public_image($1) AS v',[preservedMedia.id])).rows[0].v);
  const mediaRetention=new Client({connectionString:credentials.get('retention')!});await mediaRetention.connect();
  try{const pending=(await mediaRetention.query('SELECT identity.image_cleanup(100,false,NULL) AS v')).rows[0].v.items;assert.equal(pending.length,1);assert.equal(pending[0].id,removedMedia.id);await rm(join(directory,'media-restored',`${pending[0].key}.webp`));await mediaRetention.query('SELECT identity.image_cleanup(100,false,$1)',[pending[0].id]);assert.equal((await mediaRetention.query('SELECT identity.image_cleanup(100,false,NULL) AS v')).rows[0].v.items.length,0);}finally{await mediaRetention.end();}
  assert.deepEqual(await readFile(join(directory,'media-restored',`${preservedMedia.key}.webp`)),syntheticImage);
  const videoRetention=new Client({connectionString:credentials.get('retention')!});await videoRetention.connect();
  try{const queue=(await videoRetention.query('SELECT identity.video_cleanup(100,false,NULL) AS v')).rows[0].v.items;assert.equal(queue.length,3);for(const item of queue){assert.ok(videoItems.some(v=>v.key===item.key&&v.owner===0));await rm(join(directory,'media-restored',videoName(item)));await videoRetention.query('SELECT identity.video_cleanup(100,false,$1)',[item.key]);}assert.equal((await videoRetention.query('SELECT identity.video_cleanup(100,false,NULL) AS v')).rows[0].v.items.length,0);}finally{await videoRetention.end();}
  for(const item of videoItems.filter(v=>v.owner===1))assert.equal(createHash('sha256').update(await readFile(join(directory,'media-restored',videoName(item)))).digest('hex'),item.sha256);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.video_jobs WHERE media_id=ANY($1::uuid[])',[videoItems.filter(v=>v.owner===0).map(v=>v.id)])).rows[0].n,0);
  assert.deepEqual((await restored.query(taxonomyQuery)).rows,taxonomy);
  assert.deepEqual((await restored.query(mappingQuery)).rows,fieldMappings);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.field_follows WHERE account_id=$1',[accounts[1].id])).rows[0].n,1);
  assert.equal((await restored.query('SELECT community.own_fields($1) AS v',[accounts[1].session])).rows[0].v.fields[0].slug,'photography-creative-media');
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.community_operators WHERE account_id=$1',[accounts[0].id])).rows[0].n,0);
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.room_activation_receipts WHERE account_id=$1',[accounts[0].id])).rows[0].n,0);
  assert.equal((await restored.query('SELECT state FROM identity.room_proposals WHERE id=$1',[activationProposalId])).rows[0].state,'paused');
  assert.equal((await restored.query('SELECT count(*)::int AS n FROM identity.community_operators WHERE enabled')).rows[0].n,0);
  console.log(JSON.stringify({ restoredFutureFunctionDefaultsVerified:true,followUpReconciliationVerified:true,careerShelfReconciliationVerified:true,crossroadsRevisionReconciliationVerified:true,structuredRevisionReconciliationVerified:true,communityActivationRestoreVerified:true,restoredOperatorQuarantineVerified:true,privateFieldReconciliationVerified:true,fieldTaxonomyRestoreVerified:true,fieldDeletionIndependenceVerified:true,videoReconciliationVerified:true,erasedRestoredVideoObjects:3,preservedRestoredVideoObjects:2,queuedVideoReconciliationVerified:true,mediaReconciliationVerified:true,mediaObjectHashesVerified:true,erasedRestoredMediaObjects:1,insiderReconciliationVerified:true, interviewRevisionReconciliationVerified:true, interviewReconciliationVerified:true, individualCuratorReconciliationVerified:true, sourceReviewRestoreVerified:true, companyLifecycleVerified:true, socialLifecycleVerified:true, status: "completed", logicalRestoreOnly: true, database, migrationCount: migrations.length, reboundRoles: accesses.length, encryptedArchives: 4, authenticatedLedgerEntries: 1, resurrectedAccountsFound: 1, remainingMatches: 0, recoveryDurationMs: Date.now() - recoveryStarted, totalDurationMs: Date.now() - elapsed, applicationTrafficEnabled: false }));
} catch (error) {
  const sqlState = error instanceof Error && "code" in error && typeof error.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : undefined;
  const failureLocation=error instanceof Error ? error.stack?.match(/restore-drill\.ts:(\d+):\d+/)?.[1] : undefined;
  console.error(JSON.stringify({ status: "failed", stage, sqlState, failureLine:failureLocation, message: "Disposable restore drill failed closed. No restored database may serve traffic. Check local PostgreSQL 17 tools, configured test/admin credentials and isolated test readiness." })); process.exitCode = 1;
} finally {
  await restored?.end();
  try {
    if (source && fixtures) {
      assert.equal((await source.query("SELECT count(*)::integer AS n FROM identity.accounts WHERE id<>ALL($1::uuid[])", [accounts.map((account) => account.id)])).rows[0].n, 0, "Unknown account; fixture cleanup refused");
      for (const account of accounts) await source.query("SELECT identity.purge_account($1,clock_timestamp())", [account.id]);
      await cleanupInsiderFixtures(source,insiderRoot?[insiderRoot]:[]);
      await cleanupActivationFixtures(source,{proposalIds:activationProposalId?[activationProposalId]:[],operatorIds:activationOperatorIds});
      if(companyId)await source.query("DELETE FROM community.companies WHERE id=$1",[companyId]);
      await cleanupCompanyReviewFixtures(source);
      await source.query("BEGIN");
      try {
        await source.query("ALTER TABLE identity.moderation_events DISABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events DISABLE TRIGGER audit_immutable");
        await source.query("DELETE FROM identity.moderation_events; DELETE FROM identity.moderator_access_events");
        await source.query("ALTER TABLE identity.moderation_events ENABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events ENABLE TRIGGER audit_immutable");
        await source.query("DELETE FROM identity.media_uploads; DELETE FROM identity.post_reports; DELETE FROM identity.deletion_ledger; DELETE FROM identity.retired_usernames; DELETE FROM identity.retired_emails"); await source.query("COMMIT");
      } catch (error) { await source.query("ROLLBACK"); throw error; }
    }
    // Only resources created by this invocation are eligible for destructive teardown.
    if (admin && createdDatabase) await admin.query(`DROP DATABASE "${database}"`);
    if (admin) for (const role of [...createdRoles].reverse()) await admin.query(`DROP ROLE "${role}"`);
  } catch { console.error(JSON.stringify({ status: "cleanup-failed", database, message: "Inspect only this invocation's disposable resources; never drop dev/test or unrelated databases." })); process.exitCode = 1; }
  await source?.end(); await admin?.end();
  if(videoFixtures)await rm(videoFixtures,{recursive:true,force:true});if(videoMedia)await rm(videoMedia,{recursive:true,force:true});
  if (directory) await rm(directory, { recursive: true, force: true }); if (keyDirectory) await rm(keyDirectory, { recursive: true, force: true });
}
