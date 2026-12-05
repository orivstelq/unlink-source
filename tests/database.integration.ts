import { fieldDirectory,roomDirectory } from "../src/server/db/fields";
import { companyFields,approveSyntheticCompany,cleanupCompanyReviewFixtures,syntheticCurator } from './company-fixtures';
import { companyDirectory,companyFeed,publicCompany } from '../src/server/db/companies';
import { profilePage,publicProfile,discover } from "../src/server/db/discovery";
import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {mkdir,writeFile} from "node:fs/promises";
import { Client } from "pg";
import { databaseName, databaseUrl } from "../scripts/database-env";
import { closeDatabaseConnections, getContentDatabase, getIdentityDatabase } from "../src/server/db/clients";
import { listPublicPosts, listPublicRooms } from "../src/server/db/content";

const hasCode = (code: string) => (error: unknown) => {
  assert.ok(error instanceof Error && "code" in error);
  assert.equal(error.code, code);
  return true;
};

test("PostgreSQL foundation: migrations, constraints, privacy, and isolation", async (t) => {
  // Strict URL guards run before destructive SQL. Only unlinked_test is reset.
  const ownerUrl = databaseUrl("test", "owner");
  const contentUrl = databaseUrl("test", "content");
  const identityUrl = databaseUrl("test", "identity");
  const developmentUrl = databaseUrl("development", "content");
  const owner = new Client({ connectionString: ownerUrl });
  const content = new Client({ connectionString: contentUrl });
  const identity = new Client({ connectionString: identityUrl });
  const development = new Client({ connectionString: developmentUrl });
  let migrated = false;
  t.after(async () => {
    try {
      if (migrated) {
        await owner.query("BEGIN");
        try {
          // Strictly guarded disposable test database only; runtime roles cannot alter triggers.
          await owner.query("ALTER TABLE identity.moderation_events DISABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events DISABLE TRIGGER audit_immutable");
          await owner.query("DELETE FROM identity.moderation_events; DELETE FROM identity.moderator_access_events; DELETE FROM identity.post_reports; DELETE FROM identity.moderator_memberships; DELETE FROM identity.deletion_ledger; DELETE FROM identity.retired_emails; DELETE FROM identity.retired_usernames");
          await owner.query("ALTER TABLE identity.moderation_events ENABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events ENABLE TRIGGER audit_immutable");
          await owner.query("COMMIT");
        } catch (error) { await owner.query("ROLLBACK"); throw error; }
        await owner.query("DELETE FROM verification.metadata; DELETE FROM identity.auth_verification_tokens; DELETE FROM identity.auth_rate_limits; DELETE FROM identity.account_profiles; DELETE FROM community.posts; UPDATE community.companies SET status='inactive',merged_into_id=NULL; DELETE FROM community.companies; DELETE FROM community.profiles; DELETE FROM identity.accounts");
        await cleanupCompanyReviewFixtures(owner);
        const after = await development.query("SELECT (SELECT count(*) FROM community.posts) AS posts, (SELECT count(*) FROM community.profiles) AS profiles, (SELECT count(*) FROM community.rooms) AS rooms");
        assert.deepEqual(after.rows, before, "integration tests must not change development content");
      }
    } finally {
      await closeDatabaseConnections();
      await Promise.all([owner, content, identity, development].map((client) => client.end()));
    }
  });
  await owner.connect();
  await development.connect();
  const actual = await owner.query("SELECT current_database() AS database, current_user AS role, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = current_user");
  assert.deepEqual(actual.rows[0], {
    database: `${databaseName("test")}`, role: `${databaseName("test")}_owner`,
    rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false,
  });
  const before = (await development.query("SELECT (SELECT count(*) FROM community.posts) AS posts, (SELECT count(*) FROM community.profiles) AS profiles, (SELECT count(*) FROM community.rooms) AS rooms")).rows;

  await t.test("versioned migrations apply to empty application schemas", async () => {
    await owner.query("DROP SCHEMA IF EXISTS insider, community, identity, verification CASCADE; DROP TABLE IF EXISTS public._prisma_migrations");
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: { ...process.env, MIGRATION_DATABASE_URL: ownerUrl }, stdio: "pipe",
    });
    migrated = true;
    execFileSync(process.execPath, ["--import", "tsx", "scripts/initialize-privacy-key.ts", "test"], { stdio: "pipe" });
    execFileSync(process.execPath, ["--import", "tsx", "scripts/grant-database-access.ts", "test"], { stdio: "pipe" });
    await content.connect();
    await identity.connect();
    const migrations = await owner.query("SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name");
    assert.deepEqual(migrations.rows.map((row) => row.migration_name), ["20261112000100_identity_content_foundation", "20261112000200_constraints_and_rooms", "20261112000300_private_authentication", "20261112000400_session_authorized_onboarding", "20261112000500_session_authorized_posts", "20261112000600_reporting_moderation_deletion", "20261112000700_author_post_management", "20261112000800_account_privacy_lifecycle", "20261112000900_retention_operations", "20261112001000_lifecycle_query_guards", "20261112001100_privacy_reservation_queries", "20261112001200_audit_privacy_trigger_guards", "20261112001300_expired_session_retention", "20261112001400_recovery_identity_normalization", "20261112001500_threaded_social_interactions", "20261112001600_social_lifecycle_and_moderation", "20261112001700_owned_reply_context", "20261112001800_safe_reply_fk_detachment", "20261112001900_order_independent_reply_detachment", "20261112002000_flatten_deeper_reply_links", "20261112002100_public_profiles_and_discovery", "20261112002200_indexed_public_search_and_counts", "20261112002300_sourced_company_directory", "20261112002400_company_linked_publishing", "20261112002500_company_review_recovery", "20261113002600_company_source_review", "20261113002700_company_review_retention", "20261113002800_public_company_source_attribution", "20261113002900_company_review_operator_navigation", "20261113003000_company_publication_generations", "20261113003100_individual_curator_accountability", "20261113003200_company_privacy_redaction", "20261113003300_curator_publication_lock", "20261113003400_redaction_receipt_query", "20261113003500_structured_interview_experiences", "20261113003600_safe_interview_revisions", "20261113003700_consistent_interview_review", "20261113003800_private_insider_discussions", "20261113003900_insider_session_and_input_guards", "20261113004000_insider_private_history", "20261113004100_insider_hidden_history_guards", "20261113004200_insider_alias_lifetime", "20261113004300_insider_reply_context", "20261113004400_private_community_images", "20261113004500_owner_image_previews", "20261113004600_image_processing_retry_safety", "20261113004700_image_post_and_receipt_constraints", "20261113004800_image_cleanup_lock_safety", "20261114004900_private_video_jobs", "20261114005000_mixed_media_visibility", "20261114005100_video_quota_and_transcripts", "20261114005200_bounded_video_retention", "20261114005300_multi_field_community", "20261115005400_preserve_existing_room_copy", "20261115005500_private_field_discovery", "20261115005600_controlled_community_activation", "20261115005700_activation_input_and_dto_guards", "20261115005800_verified_community_approval", "20261115005900_revocable_community_access", "20261117006000_field_notes", "20261117006100_field_note_payload_bounds", "20261117006200_scoped_structured_review", "20261117006300_structured_room_lock", "20261117006400_crossroads", "20261117006500_career_shelves", "20261117006600_saved_incarnation", "20261118006700_crossroads_follow_up", "20261121006800_private_function_defaults", "20261121006900_daily_pulse_and_stories", "20261121007000_open_loops_and_discovery", "20261121007100_weekly_reveal"]);
    assert.deepEqual((await listPublicRooms("test")).map((room) => room.name).sort(), ["Next Move", "The Breakroom", "The Dev Room", "The Waiting Room"]);
    const counts = await owner.query("SELECT (SELECT count(*) FROM identity.accounts) AS accounts, (SELECT count(*) FROM community.profiles) AS profiles, (SELECT count(*) FROM community.posts) AS posts, (SELECT count(*) FROM verification.metadata) AS verification");
    assert.deepEqual(counts.rows[0], { accounts: "0", profiles: "0", posts: "0", verification: "0" });
  });
  assert.ok(migrated, "migrations must succeed before further database tests");

  await t.test("Weekly Reveal rechecks scheduled sources, approval, privacy thresholds and restricted grants", async () => {
    const safety = new Client({ connectionString: databaseUrl("test", "safety") });
    const moderation = new Client({ connectionString: databaseUrl("test", "moderation") });
    const writer = new Client({ connectionString: databaseUrl("test", "writer") });
    await Promise.all([safety, moderation, writer].map(db => db.connect()));
    const members: { id: string; session: string; profile: string }[] = [];
    async function addMember() {
      const [account] = (await owner.query("INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id", [`weekly-${randomUUID()}@example.test`])).rows;
      const [session] = (await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING id", [account.id, randomUUID()])).rows;
      const [profile] = (await owner.query("SELECT id FROM identity.complete_onboarding($1,$2)", [session.id, `Reveal_${randomUUID().slice(0,8)}`])).rows;
      const member = { id: account.id as string, session: session.id as string, profile: profile.id as string };
      members.push(member);
      return member;
    }
    const [calendar] = (await owner.query(`
      SELECT (date_trunc('week',now() AT TIME ZONE 'UTC')::date-7)::text AS week,
        (now() AT TIME ZONE 'UTC')::date::text AS today
    `)).rows;
    const week = calendar.week as string;
    const olderWeek = new Date(Date.parse(week) - 7 * 86400000).toISOString().slice(0, 10);
    const expiredWeek = new Date(Date.parse(week) - 42 * 86400000).toISOString().slice(0, 10);
    const posts: string[] = [], polls: string[] = [];
    async function addPost(profileId: string, title: string, root?: string, coverageWeek = week) {
      const [post] = (await owner.query(`
        INSERT INTO community.posts(profile_id,room_id,title,body,created_at,is_reply,root_post_id,depth)
        SELECT $1,id,$2,'Synthetic fixture excerpt',$3::date,$4::uuid IS NOT NULL,$4,CASE WHEN $4::uuid IS NULL THEN 0 ELSE 1 END
        FROM community.rooms WHERE slug='dev-room' RETURNING id
      `, [profileId, title, coverageWeek, root ?? null])).rows;
      posts.push(post.id);
      return post.id as string;
    }
    try {
      const admin = await addMember(), author = await addMember(), reader = await addMember();
      for (let i = 0; i < 8; i++) await addMember();
      await owner.query("INSERT INTO identity.moderator_memberships(account_id,enabled) VALUES($1,true)", [admin.id]);
      const insight = await addPost(author.profile, "Synthetic Weekly Reveal discussion");
      const story = await addPost(author.profile, "Synthetic Weekly Reveal story");
      const outcome = await addPost(author.profile, "Synthetic Weekly Reveal outcome");
      const replyOne = await addPost(reader.profile, "Synthetic reply", insight);
      await addPost(reader.profile, "Synthetic repeat reply", insight);
      await addPost(admin.profile, "Synthetic second peer", insight);
      await addPost(author.profile, "Synthetic self reply", insight);
      await owner.query("INSERT INTO community.stories(post_id,category,created_at) VALUES($1,'culture',$2::date)", [story, week]);
      await owner.query(`INSERT INTO community.open_loops(post_id,state,note,version,updated_at)
        VALUES($1,'resolved','Synthetic outcome note',1,$2::date)`, [outcome, week]);
      async function poll(offset: number, title: string, majority: number, voters: number) {
        const [row] = (await owner.query("INSERT INTO community.pulse_polls(day,question,options) VALUES($1::date+$2::int,$3,ARRAY['First','Second']) RETURNING id",
          [week, offset, title])).rows;
        polls.push(row.id);
        await owner.query(`INSERT INTO identity.pulse_votes(poll_id,account_id,choice)
          SELECT $1,account,CASE WHEN position<=$2 THEN 1 ELSE 2 END FROM unnest($3::uuid[]) WITH ORDINALITY AS voters(account,position)`,
          [row.id, majority, members.slice(0, voters).map(member => member.id)]);
        return row.id as string;
      }
      const qualifying = await poll(0, "Synthetic balanced Weekly Reveal poll?", 6, 11);
      const low = await poll(1,"Synthetic low participation?", 5, 9);
      const rare = await poll(2,"Synthetic rare response?", 9, 11);
      const eligible = () => moderation.query("SELECT * FROM community.weekly_reveal_candidates($1,$2)", [admin.session, week]);
      assert.deepEqual(new Set((await eligible()).rows.map(row => row.source)), new Set([story, outcome, qualifying]));
      await addPost(members[3].profile, "Synthetic third peer", insight);
      assert.deepEqual(new Set((await eligible()).rows.map(row => row.source)), new Set([insight, story, outcome, qualifying]));
      for (const table of ["community.weekly_reveals", "community.weekly_reveal_items", "identity.weekly_reveal_visits"]) {
        for (const role of [content, safety, writer, moderation]) {
          await assert.rejects(role.query(`SELECT * FROM ${table}`), hasCode("42501"));
        }
      }
      const flags = (await owner.query("SELECT relrowsecurity FROM pg_class WHERE oid IN ('community.weekly_reveals'::regclass,'community.weekly_reveal_items'::regclass,'identity.weekly_reveal_visits'::regclass)")).rows;
      assert.deepEqual(flags, Array.from({length:3}, () => ({ relrowsecurity: true })));
      await assert.rejects(content.query("SELECT * FROM community.weekly_reveal_source($1,'story',$2)", [week, story]), hasCode("42501"));
      await assert.rejects(safety.query("SELECT * FROM community.weekly_reveal_metrics($1,$2)", [reader.session, week]), hasCode("42501"));
      const manage = (action: string, version: number, kinds?: string[], ids?: string[], later = false) => moderation.query(
        "SELECT community.weekly_reveal_manage($1,$2,$3,$4,CASE WHEN $5 THEN $3::date+13 ELSE $3::date+7 END,$6,$7)",
        [admin.session, action, week, version, later, kinds ?? null, ids ?? null]);
      const publicRead = () => safety.query("SELECT * FROM community.weekly_reveal_members($1,$2,NULL)", [reader.session, week]);
      const metrics = () => moderation.query("SELECT * FROM community.weekly_reveal_metrics($1,$2)", [admin.session, week]);
      await assert.rejects(manage("save",-1,["poll"],[low]), hasCode("UL409"));
      await assert.rejects(manage("save",-1,["poll"],[rare]), hasCode("UL409"));
      await manage("save",-1,["insight","poll","story","outcome"],[insight,qualifying,story,outcome],true);
      assert.equal((await publicRead()).rowCount, 0);
      await assert.rejects(manage("publish",0), hasCode("UL409"));
      await manage("approve",0);
      const expiredStory = await addPost(author.profile, "Synthetic expired measurement", undefined, expiredWeek);
      await owner.query("INSERT INTO community.stories(post_id,category,created_at) VALUES($1,'culture',$2::date)", [expiredStory,expiredWeek]);
      await owner.query("INSERT INTO community.weekly_reveals(week,release_day,status,source_count) VALUES($1,$1::date+7,'published',1)", [expiredWeek]);
      await owner.query("INSERT INTO community.weekly_reveal_items(week,position,kind,post_id,source_version) VALUES($1,1,'story',$2,0)", [expiredWeek,expiredStory]);
      await owner.query(`
        INSERT INTO identity.weekly_reveal_visits(account_id,week,first_day,last_day)
        SELECT account,$1,$1::date+7,$1::date+8 FROM unnest($2::uuid[]) account
      `, [expiredWeek,members.map(member => member.id)]);
      const expiredMetrics = await moderation.query("SELECT * FROM community.weekly_reveal_metrics($1,$2)", [admin.session,expiredWeek]);
      assert.equal(expiredMetrics.rows[0].volunteers, null);
      await manage("publish",1);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.weekly_reveal_visits WHERE week=$1", [expiredWeek])).rows[0].n, 0);

      await owner.query("UPDATE community.weekly_reveals SET release_day=(now() AT TIME ZONE 'UTC')::date+1 WHERE week=$1 AND (now() AT TIME ZONE 'UTC')::date<$1::date+13", [week]);
      if (calendar.today !== new Date(Date.parse(week)+13*86400000).toISOString().slice(0,10)) assert.equal((await publicRead()).rowCount, 0);
      await owner.query("UPDATE community.weekly_reveals SET release_day=week+7 WHERE week=$1", [week]);
      const [published] = (await publicRead()).rows;
      assert.deepEqual(published.items.map((item: {kind:string}) => item.kind), ["insight","poll","story","outcome"]);
      assert.deepEqual(published.items.find((item: {kind:string}) => item.kind==="poll").shares, [55,45]);
      assert.match(published.items.find((item: {kind:string}) => item.kind==="outcome").excerpt, /Synthetic outcome note/);
      assert.doesNotMatch(JSON.stringify(published.items), /account|profile|source_size|voted|@example/);
      await assert.rejects(safety.query("SELECT * FROM community.weekly_reveal_members(NULL,$1,NULL)",[week]), hasCode("28000"));
      await writer.query("SELECT community.weekly_reveal_visit($1,$2,false), community.weekly_reveal_visit($1,$2,false)", [reader.session,week]);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.weekly_reveal_visits WHERE account_id=$1 AND first_day=last_day", [reader.id])).rows[0].n, 1);
      assert.equal((await metrics()).rowCount, 0, "Metrics stay suppressed while the visit window is open");
      await writer.query("SELECT community.weekly_reveal_visit($1,$2,true)", [reader.session, week]);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.weekly_reveal_visits WHERE week=$1", [week])).rows[0].n, 0);
      await owner.query("DELETE FROM identity.pulse_votes WHERE poll_id=$1 AND account_id=$2", [qualifying,members[10].id]);
      assert.ok(!(await publicRead()).rows[0].items.some((item: {kind:string}) => item.kind==="poll"), "A changed electorate is omitted even when thresholds still pass");
      await owner.query("UPDATE community.posts SET hidden_at=now() WHERE id=$1", [replyOne]);
      assert.ok((await publicRead()).rows[0].items.some((item: {kind:string}) => item.kind==="insight"), "A different visible reply by the same participant still qualifies");
      await owner.query("UPDATE community.posts SET hidden_at=now() WHERE root_post_id=$1 AND profile_id=$2", [insight,reader.profile]);
      await owner.query("UPDATE community.open_loops SET state='updated',version=version+1 WHERE post_id=$1", [outcome]);
      assert.deepEqual((await publicRead()).rows[0].items.map((item: {kind:string}) => item.kind), ["story"]);
      await safety.query("SELECT community.delete_own_post($1,$2)", [author.session,story]);
      assert.equal((await publicRead()).rowCount, 0);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM community.weekly_reveal_items WHERE post_id=$1",[story])).rows[0].n, 0);
      await manage("withdraw",2);

      const archived = await addPost(author.profile, "Synthetic earlier story", undefined, olderWeek);
      await owner.query("INSERT INTO community.stories(post_id,category,created_at) VALUES($1,'culture',$2::date)", [archived, olderWeek]);
      await moderation.query("SELECT community.weekly_reveal_manage($1,'save',$2,-1,$2::date+7,ARRAY['story'],ARRAY[$3]::uuid[])", [admin.session,olderWeek,archived]);
      await moderation.query("SELECT community.weekly_reveal_manage($1,'approve',$2,0,NULL,NULL,NULL)", [admin.session,olderWeek]);
      await moderation.query("SELECT community.weekly_reveal_manage($1,'publish',$2,1,NULL,NULL,NULL)", [admin.session,olderWeek]);
      await owner.query(`
        INSERT INTO identity.weekly_reveal_visits(account_id,week,first_day,last_day)
        SELECT account,$1,$1::date+7,$1::date+CASE WHEN position<=5 THEN 8 ELSE 7 END
        FROM unnest($2::uuid[]) WITH ORDINALITY AS participants(account,position)
      `, [olderWeek, members.slice(0, 9).map(member => member.id)]);
      const archivedMetrics = async () => (await moderation.query(
        "SELECT * FROM community.weekly_reveal_metrics($1,$2)", [admin.session,olderWeek])).rows[0];
      assert.deepEqual(await archivedMetrics(), {
        volunteers: null, return_share: null, participants: null, meaningful_discussions: null, resolved_outcomes: null,
      });
      await owner.query("INSERT INTO identity.weekly_reveal_visits VALUES($1,$2,$2::date+7,$2::date+8)", [members[9].id, olderWeek]);
      assert.deepEqual(await archivedMetrics(), {
        volunteers: 10, return_share: 60, participants: null, meaningful_discussions: null, resolved_outcomes: null,
      });
      await owner.query("UPDATE identity.weekly_reveal_visits SET last_day=first_day WHERE week=$1 AND account_id<>ALL($2::uuid[])",
        [olderWeek,members.slice(0,2).map(member => member.id)]);
      assert.equal((await archivedMetrics()).return_share, null);
      assert.deepEqual((await safety.query("SELECT week::text FROM community.weekly_reveal_members($1,NULL,$2)", [reader.session,week])).rows, [{week:olderWeek}, {week:expiredWeek}]);
    } finally {
      await owner.query("DELETE FROM community.weekly_reveals WHERE week=ANY($1::date[])", [[week,olderWeek,expiredWeek]]);
      await owner.query("DELETE FROM community.pulse_polls WHERE id=ANY($1::uuid[])", [polls]);
      await owner.query("DELETE FROM community.posts WHERE id=ANY($1::uuid[])", [posts]);
      await owner.query("DELETE FROM identity.moderator_memberships WHERE account_id=ANY($1::uuid[])", [members.map(member => member.id)]);
      await owner.query("DELETE FROM identity.account_profiles WHERE account_id=ANY($1::uuid[])", [members.map(member => member.id)]);
      await owner.query("DELETE FROM identity.accounts WHERE id=ANY($1::uuid[])", [members.map(member => member.id)]);
      await owner.query("DELETE FROM community.profiles WHERE id=ANY($1::uuid[])", [members.map(member => member.profile)]);
      await Promise.all([safety, moderation, writer].map(db => db.end()));
    }
  });

  await t.test("discussion ranking reserves new slots, diversifies fields, respects interests, and ignores like volume", async () => {
    const safety = new Client({ connectionString: databaseUrl("test", "safety") });
    await safety.connect();
    const roomIds: string[] = [];
    const accounts: string[] = [];
    const profiles: string[] = [];
    async function makeAccount() {
      const [account] = (await owner.query("INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id", [`ranking-${randomUUID()}@unlinked.example`])).rows;
      accounts.push(account.id);
      const [session] = (await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING id", [account.id, randomUUID()])).rows;
      const [profile] = (await owner.query("SELECT id FROM identity.complete_onboarding($1,$2)", [session.id, `Rank_${randomUUID().slice(0,8)}`])).rows;
      profiles.push(profile.id);
      return { id: account.id, session: session.id, profile: profile.id };
    }
    async function addPost(room: string, age: number, profile: string, root?: string) {
      const [row] = (await owner.query(`
        INSERT INTO community.posts(profile_id,room_id,title,body,created_at,is_reply,root_post_id,depth)
        VALUES($1,$2,'Synthetic discovery fixture','Synthetic bounded ranking evidence.',now()-$3*interval '1 hour',$4::uuid IS NOT NULL,$4,CASE WHEN $4::uuid IS NULL THEN 0 ELSE 1 END)
        RETURNING id
      `, [profile, room, age, root ?? null])).rows;
      return row.id as string;
    }
    async function rank() {
      return (await content.query("SELECT * FROM community.public_discussion_discovery('ranked')")).rows.map(row => row.id);
    }
    try {
      const viewer = await makeAccount(), author = await makeAccount(), peer = await makeAccount();
      const fields = (await owner.query("SELECT id FROM community.fields WHERE status='active' ORDER BY display_order LIMIT 3")).rows;
      for (const field of fields) {
        const [room] = (await owner.query("INSERT INTO community.rooms(slug,name,description) VALUES($1,'Synthetic ranking Room','Isolated ranking fixture') RETURNING id", [`ranking-${randomUUID().slice(0,8)}`])).rows;
        roomIds.push(room.id);
        await owner.query("INSERT INTO community.room_fields(room_id,field_id) VALUES($1,$2)", [room.id, field.id]);
      }
      const fresh: string[] = [];
      for (const age of [1,2,3]) fresh.push(await addPost(roomIds[0],age,author.profile));
      const newer = await addPost(roomIds[1],8,author.profile);
      const older = await addPost(roomIds[1],10,author.profile);
      const outside = await addPost(roomIds[2],40,author.profile);
      const expired = await addPost(roomIds[2],46*24,author.profile);
      const hidden = await addPost(roomIds[2],0,author.profile);
      await owner.query("UPDATE community.posts SET hidden_at=now() WHERE id=$1",[hidden]);
      const baseline = await rank();
      assert.deepEqual(baseline.slice(0,3),fresh);
      assert.ok(baseline.indexOf(newer)<baseline.indexOf(older));
      assert.ok(!baseline.includes(expired) && !baseline.includes(hidden));
      await owner.query("INSERT INTO identity.item_likes(account_id,post_id) VALUES($1,$2),($3,$2)",[viewer.id,older,peer.id]);
      assert.deepEqual(await rank(),baseline);
      await addPost(roomIds[1],4,author.profile,older);
      assert.deepEqual(await rank(),baseline,"An author's own reply does not influence ranking");
      await addPost(roomIds[1],4,peer.profile,older);
      const replied = await rank();
      assert.ok(replied.indexOf(older)<replied.indexOf(newer));
      await addPost(roomIds[1],3,peer.profile,older);
      assert.deepEqual(await rank(),replied,"Repeated replies from the same person do not compound");
      await owner.query("INSERT INTO identity.field_follows(account_id,field_id) VALUES($1,$2)",[viewer.id,fields[2].id]);
      const personalized = (await safety.query("SELECT * FROM community.member_discussion_discovery($1)",[viewer.session])).rows;
      assert.deepEqual(personalized.slice(0,3).map(row=>row.id),fresh);
      assert.equal(personalized[3].id,outside);
      assert.deepEqual(Object.keys(personalized[0]).sort(),["id","state","updated_at"]);
      await assert.rejects(content.query("SELECT * FROM community.rank_discussions($1,'ranked')",[viewer.id]),hasCode("42501"));
      await assert.rejects(content.query("SELECT * FROM community.member_discussion_discovery($1)",[viewer.session]),hasCode("42501"));
      await assert.rejects(safety.query("SELECT * FROM identity.discussion_follows"),hasCode("42501"));
      await assert.rejects(safety.query("SELECT * FROM community.member_discussion_discovery($1)",[randomUUID()]),hasCode("28000"));
    } finally {
      try {
        await owner.query("DELETE FROM community.posts WHERE room_id=ANY($1::uuid[])",[roomIds]);
        await owner.query("DELETE FROM community.room_fields WHERE room_id=ANY($1::uuid[])",[roomIds]);
        await owner.query("DELETE FROM community.rooms WHERE id=ANY($1::uuid[])",[roomIds]);
        await owner.query("DELETE FROM identity.account_profiles WHERE account_id=ANY($1::uuid[])",[accounts]);
        await owner.query("DELETE FROM identity.accounts WHERE id=ANY($1::uuid[])",[accounts]);
        await owner.query("DELETE FROM community.profiles WHERE id=ANY($1::uuid[])",[profiles]);
      } finally { await safety.end(); }
    }
  });

  await t.test("field taxonomy preserves existing Rooms and enforces stable identities and constraints",async()=>{
    assert.equal((await fieldDirectory(new URLSearchParams(),"test")).items.length,12);
    assert.deepEqual((await owner.query("SELECT slug FROM community.rooms WHERE is_shared ORDER BY slug")).rows.map(row=>row.slug),["breakroom","next-move","waiting-room"]);
    const dev=(await owner.query("SELECT id FROM community.rooms WHERE slug='dev-room'")).rows[0].id;
    assert.equal(dev,"00000000-0000-4000-8000-000000000003");
    assert.equal((await owner.query("SELECT description FROM community.rooms WHERE id=$1",[dev])).rows[0].description,"Building, learning, and engineering");
    await owner.query("BEGIN");
    async function rejected(sql:string,values:unknown[],code:string){await owner.query("SAVEPOINT invalid_field");await assert.rejects(owner.query(sql,values),hasCode(code));await owner.query("ROLLBACK TO SAVEPOINT invalid_field");}
    try{
      const field=(await owner.query("INSERT INTO community.fields(slug,name,description) VALUES('synthetic-field','Synthetic field','Synthetic bounded taxonomy fixture') RETURNING id,version,created_at,updated_at")).rows[0];assert.match(field.id,/^[0-9a-f-]{36}$/);assert.equal(field.version,0);assert.ok(field.created_at instanceof Date);
      for(const [slug,name,status]of [['Bad','Different','draft'],['bad--slug','Different','draft'],['valid-slug',' Synthetic field','draft'],['valid-slug','synthetic field','draft'],['valid-slug','Different','published']])await rejected("INSERT INTO community.fields(slug,name,description,status) VALUES($1,$2,'Synthetic description',$3)",[slug,name,status],name==='synthetic field'?'23505':'23514');
      await rejected("UPDATE community.fields SET slug='renamed' WHERE id=$1",[field.id],'23514');await rejected("DELETE FROM community.fields WHERE id=$1",[field.id],'23514');
      await rejected("INSERT INTO community.room_fields(room_id,field_id) VALUES($1,$2)",[randomUUID(),field.id],'23503');
      await owner.query("INSERT INTO community.room_fields(room_id,field_id) VALUES($1,$2)",[dev,field.id]);await rejected("INSERT INTO community.room_fields(room_id,field_id) VALUES($1,$2)",[dev,field.id],'23505');
      const updated=(await owner.query("UPDATE community.fields SET name='Synthetic renamed field' WHERE id=$1 AND version=0 RETURNING version,created_at,updated_at",[field.id])).rows[0];assert.equal(updated.version,1);assert.equal(updated.created_at.getTime(),field.created_at.getTime());assert.ok(updated.updated_at>=field.updated_at);
      assert.equal((await owner.query("UPDATE community.fields SET name='Stale synthetic name' WHERE id=$1 AND version=0",[field.id])).rowCount,0);
    }finally{await owner.query("ROLLBACK");}
  });
  await t.test("public taxonomy reads enforce active/open state and every other role stays denied",async()=>{
    const field=(await owner.query("SELECT id FROM community.fields WHERE slug='technology-computing'")).rows[0].id;
    try{await owner.query("UPDATE community.fields SET status='draft' WHERE id=$1",[field]);assert.equal((await content.query("SELECT id FROM community.fields WHERE id=$1",[field])).rowCount,0);assert.equal((await content.query("SELECT room_id FROM community.room_fields WHERE field_id=$1",[field])).rowCount,0);await assert.rejects(roomDirectory(new URLSearchParams({field:'technology-computing'}),'test'),/Field unavailable/);}
    finally{await owner.query("UPDATE community.fields SET status='active' WHERE id=$1",[field]);}
    for(const sql of ["UPDATE community.fields SET name='forged'","INSERT INTO community.room_fields SELECT id,id,now() FROM community.rooms","DELETE FROM community.fields","SELECT community.guard_field_identity()"]){await assert.rejects(content.query(sql),hasCode('42501'));}
    for(const role of ['identity','auth','onboarding','writer','safety','moderation','lifecycle','retention','curator','insider','mediaworker','activation'] as const){const restricted=new Client({connectionString:databaseUrl('test',role)});await restricted.connect();try{for(const table of ['fields','room_fields'])await assert.rejects(restricted.query(`SELECT * FROM community.${table}`),hasCode('42501'));await assert.rejects(restricted.query("SELECT * FROM community.search_posts_in_field('test','education',NULL,NULL,1)"),hasCode('42501'));}finally{await restricted.end();}}
    const fn=(await owner.query("SELECT prosecdef,proconfig,NOT EXISTS(SELECT 1 FROM aclexplode(proacl) WHERE grantee=0 AND privilege_type='EXECUTE') AS no_public FROM pg_proc WHERE oid='community.search_posts_in_field(text,text,timestamptz,uuid,integer)'::regprocedure")).rows[0];assert.equal(fn.prosecdef,true);assert.ok(fn.proconfig.includes('search_path=pg_catalog'));assert.equal(fn.no_public,true);
  });
  await t.test("multi-field Room membership and shared Rooms never duplicate results and paginate within scope",async()=>{
    const ids=(await owner.query("SELECT slug,id FROM community.fields WHERE slug IN ('healthcare-medicine','arts-performance')")).rows;const fields=Object.fromEntries(ids.map(row=>[row.slug,row.id]));const dev='00000000-0000-4000-8000-000000000003';const shared='00000000-0000-4000-8000-000000000002';
    try{
      await owner.query("INSERT INTO community.room_fields(room_id,field_id) VALUES($1,$2),($1,$3),($4,$2)",[dev,fields['healthcare-medicine'],fields['arts-performance'],shared]);
      for(const field of Object.keys(fields)){const page=await roomDirectory(new URLSearchParams({field}),'test');assert.equal(page.items.length,4);assert.equal(new Set(page.items.map(room=>room.id)).size,4);}
      assert.equal((await roomDirectory(new URLSearchParams(),'test')).items.length,4);
      const query=new URLSearchParams({field:'healthcare-medicine',limit:'2'}),first=await roomDirectory(query,'test');assert.ok(first.nextCursor);query.set('cursor',first.nextCursor);const second=await roomDirectory(query,'test');assert.equal(new Set([...first.items,...second.items].map(room=>room.id)).size,4);query.set('field','arts-performance');await assert.rejects(roomDirectory(query,'test'));
      const fieldPage=await fieldDirectory(new URLSearchParams({limit:'2'}),'test');assert.ok(fieldPage.nextCursor);const fieldNext=await fieldDirectory(new URLSearchParams({limit:'2',cursor:fieldPage.nextCursor}),'test');assert.equal(new Set([...fieldPage.items,...fieldNext.items].map(field=>field.id)).size,4);
      await owner.query("UPDATE community.rooms SET is_open=false WHERE id=$1",[dev]);assert.equal((await roomDirectory(new URLSearchParams({field:'healthcare-medicine'}),'test')).items.length,3);assert.equal((await content.query('SELECT room_id FROM community.room_fields WHERE room_id=$1',[dev])).rowCount,0);
    }finally{await owner.query("UPDATE community.rooms SET is_open=true WHERE id=$1",[dev]);await owner.query('DELETE FROM community.room_fields WHERE field_id=ANY($1::uuid[])',[Object.values(fields)]);}
  });
  await t.test("field metadata compare-and-set prevents concurrent stale operator updates",async()=>{
    const original=(await owner.query("SELECT id,name,version FROM community.fields WHERE slug='education'")).rows[0];const another=new Client({connectionString:ownerUrl});await another.connect();
    try{const results=await Promise.all([owner,another].map(client=>client.query('UPDATE community.fields SET name=name WHERE id=$1 AND version=$2 RETURNING version',[original.id,original.version])));assert.equal(results.reduce((n,result)=>n+(result.rowCount??0),0),1);assert.equal((await owner.query('SELECT version FROM community.fields WHERE id=$1',[original.id])).rows[0].version,original.version+1);}
    finally{await another.end();}
  });

  await t.test("private interests enforce session ownership, atomic concurrency and restricted discovery",async(privateFields)=>{
    const writer=new Client({connectionString:databaseUrl("test","writer")}),safety=new Client({connectionString:databaseUrl("test","safety")}),other=new Client({connectionString:databaseUrl("test","writer")});await Promise.all([writer.connect(),safety.connect(),other.connect()]);
    const accounts:string[]=[];const fields=(await owner.query("SELECT id,slug FROM community.fields WHERE status='active' ORDER BY display_order,id")).rows;const technology=fields[0].id,arts=fields.find(f=>f.slug==='arts-performance').id,health=fields.find(f=>f.slug==='healthcare-medicine').id;
    async function account(verified=true){const id=(await owner.query("INSERT INTO identity.accounts(email,email_verified) VALUES($1,$2) RETURNING id",[`private-field-${randomUUID()}@unlinked.example`,verified])).rows[0].id;accounts.push(id);const session=(await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING id",[id,randomUUID()])).rows[0].id;return {id,session};}
    const a=await account(),b=await account(),unverified=await account(false);
    const read=async(session:string)=>(await safety.query('SELECT community.own_fields($1) AS v',[session])).rows[0].v;
    const set=async(session:string,ids:string[],version:number,connection=writer)=>(await connection.query('SELECT community.set_fields($1,$2,$3) AS v',[session,ids,version])).rows[0].v;
    const rooms=async(session:string,after:string|null=null,id:string|null=null,revision:number|null=null)=>(await safety.query("SELECT community.following_rooms($1,'',$2,$3,2,$4) AS v",[session,after,id,revision])).rows[0].v;
    try{
      await privateFields.test("confirmed sessions may choose optional interests without profile disclosure",async()=>{
        assert.deepEqual(await read(a.session),{version:0,fields:[]});assert.equal((await rooms(a.session)).hasFields,false);assert.deepEqual((await rooms(a.session)).items,[]);
        for(const session of [a.id,randomUUID(),unverified.session]){await assert.rejects(read(session),hasCode('28000'));await assert.rejects(set(session,[technology],0),hasCode('28000'));}
        const result=await set(a.session,[technology,arts],0);assert.equal(result.version,1);assert.equal(result.fields.length,2);assert.equal((await read(b.session)).fields.length,0);
        assert.equal((await set(a.session,[arts,technology],0)).version,1);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.field_follows WHERE account_id=$1',[a.id])).rows[0].n,2);
        assert.deepEqual(Object.keys(result).sort(),['fields','version']);for(const key of ['accountId','account_id','profile','email','session','insider'])assert.ok(!JSON.stringify(result).includes(key));
        for(const ids of [[randomUUID()],[technology,technology],Array.from({length:31},()=>randomUUID())])await assert.rejects(set(a.session,ids,1),hasCode('22023'));
      });
      await privateFields.test("concurrent replacements conflict, retries are safe and rollback is atomic",async()=>{
        const results=await Promise.allSettled([set(a.session,[arts],1),set(a.session,[health],1,other)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);const rejected=results.find(r=>r.status==='rejected') as PromiseRejectedResult;assert.ok(hasCode('UL409')(rejected.reason));
        const saved=await read(a.session);assert.equal(saved.version,2);assert.equal(saved.fields.length,1);await assert.rejects(set(a.session,[technology],1),hasCode('UL409'));
        await writer.query('BEGIN');await set(a.session,[technology],2);await writer.query('ROLLBACK');assert.deepEqual(await read(a.session),saved);
        await owner.query('BEGIN');await owner.query('DELETE FROM identity.accounts WHERE id=$1',[a.id]);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.field_follows WHERE account_id=$1',[a.id])).rows[0].n,0);await owner.query('ROLLBACK');assert.deepEqual(await read(a.session),saved);
      });
      await privateFields.test("Following deduplicates shared and many-field Rooms with revision-bound seek pages",async()=>{
        await set(b.session,[technology,arts],0);const first=await rooms(b.session);assert.equal(first.items.length,2);const last=first.items.at(-1),second=await rooms(b.session,last.slug,last.id,first.version);assert.equal(new Set([...first.items,...second.items].map(r=>r.id)).size,4);
        const dev='00000000-0000-4000-8000-000000000003';await owner.query('INSERT INTO community.room_fields(room_id,field_id) VALUES($1,$2)',[dev,arts]);try{const result=(await safety.query("SELECT community.following_rooms($1,'',NULL,NULL,51,NULL) AS v",[b.session])).rows[0].v;assert.equal(result.items.length,4);}finally{await owner.query('DELETE FROM community.room_fields WHERE room_id=$1 AND field_id=$2',[dev,arts]);}
        await set(b.session,[arts],1);await assert.rejects(rooms(b.session,last.slug,last.id,first.version),hasCode('UL409'));assert.equal((await rooms(b.session)).items.some((r:{slug:string})=>r.slug==='dev-room'),false);
        await owner.query("UPDATE community.fields SET status='inactive' WHERE id=$1",[arts]);try{assert.equal((await read(b.session)).fields[0].active,false);assert.equal((await rooms(b.session)).hasFields,false);await assert.rejects(set(b.session,[arts],2),hasCode('22023'));await set(b.session,[],2);}finally{await owner.query("UPDATE community.fields SET status='active' WHERE id=$1",[arts]);}
        for(const args of [[null,1],['',52],['x'.repeat(513),1]])await assert.rejects(safety.query('SELECT community.following_rooms($1,$2,NULL,NULL,$3,NULL)',[b.session,...args]),hasCode('22023'));
      });
      await privateFields.test("Following has a bounded reproducible local query baseline",async()=>{
        const connections=Array.from({length:4},()=>new Client({connectionString:databaseUrl('test','safety')}));await Promise.all(connections.map(client=>client.connect()));const durations:number[]=[];
        try{await Promise.all(connections.map(async client=>{for(let i=0;i<10;i++){const start=performance.now();const result=(await client.query("SELECT community.following_rooms($1,'',NULL,NULL,21,NULL) AS v",[a.session])).rows[0].v;durations.push(performance.now()-start);assert.ok(result.items.length<=20);}}));}finally{await Promise.all(connections.map(client=>client.end()));}
        const plan=(await owner.query("EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) SELECT r.id FROM community.rooms r WHERE r.is_open AND (r.is_shared OR EXISTS(SELECT 1 FROM community.room_fields rf JOIN identity.field_follows ff ON ff.field_id=rf.field_id JOIN community.fields f ON f.id=ff.field_id AND f.status='active' WHERE rf.room_id=r.id AND ff.account_id=$1)) ORDER BY r.slug,r.id LIMIT 21",[a.id])).rows;
        durations.sort((a,b)=>a-b);await mkdir('.tmp/phase-2g2',{recursive:true});await writeFile('.tmp/phase-2g2/query-baseline.json',JSON.stringify({syntheticAccounts:3,fields:12,rooms:4,requests:40,concurrency:4,p50Ms:durations[19],p95Ms:durations[37],maximumMs:durations[39],plan:JSON.parse(JSON.stringify(plan).replaceAll(a.id,'[synthetic-account]')),productionScaleClaim:false},null,2),{mode:0o600});
      });
      await privateFields.test("revocation, expiry, quotas and direct role escalation fail closed",async()=>{
        await owner.query("UPDATE identity.auth_sessions SET expires_at=now()-interval '1 second' WHERE id=$1",[b.session]);await assert.rejects(read(b.session),hasCode('28000'));await assert.rejects(set(b.session,[],3),hasCode('28000'));
        await owner.query('DELETE FROM identity.auth_sessions WHERE id=$1',[b.session]);await assert.rejects(rooms(b.session),hasCode('28000'));
        await owner.query("INSERT INTO identity.interaction_limits VALUES($1,clock_timestamp(),30) ON CONFLICT(account_id) DO UPDATE SET window_started_at=clock_timestamp(),count=30",[a.id]);await assert.rejects(set(a.session,[technology],2),hasCode('UL429'));
        for(const role of ['content','identity','auth','onboarding','writer','safety','moderation','lifecycle','retention','curator','insider','mediaworker','activation'] as const){const client=new Client({connectionString:databaseUrl('test',role)});await client.connect();try{
          for(const table of ['field_follows','field_preferences']){await assert.rejects(client.query(`SELECT * FROM identity.${table}`),hasCode('42501'));await assert.rejects(client.query(`DELETE FROM identity.${table}`),hasCode('42501'));}
          await assert.rejects(client.query('SELECT identity.field_actor($1)',[a.session]),hasCode('42501'));
          if(role!=='safety')await assert.rejects(client.query('SELECT community.own_fields($1)',[a.session]),hasCode('42501'));
          if(role!=='writer')await assert.rejects(client.query('SELECT community.set_fields($1,ARRAY[]::uuid[],0)',[a.session]),hasCode('42501'));
        }finally{await client.end();}}
      });
    }finally{await owner.query('DELETE FROM identity.accounts WHERE id=ANY($1::uuid[])',[accounts]);for(const table of ['field_follows','field_preferences'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM identity.${table} WHERE account_id=ANY($1::uuid[])`,[accounts])).rows[0].n,0);await Promise.all([writer.end(),safety.end(),other.end()]);}
  });

  const accountId = randomUUID();
  const profileId = randomUUID();
  const privateSubject = `integration-private-${randomUUID()}`;
  const roomId = "00000000-0000-4000-8000-000000000001";
  await owner.query("INSERT INTO identity.accounts (id, auth_provider, auth_subject) VALUES ($1, 'integration-test', $2)", [accountId, privateSubject]);
  await owner.query("INSERT INTO community.profiles (id, username, username_normalized) VALUES ($1, 'Fixture_User', 'fixture_user')", [profileId]);

  await t.test("authentication identifiers and normalized usernames are unique", async () => {
    await assert.rejects(owner.query("INSERT INTO identity.accounts (auth_provider, auth_subject) VALUES ('integration-test', $1)", [privateSubject]), hasCode("23505"));
    await assert.rejects(owner.query("INSERT INTO community.profiles (username, username_normalized) VALUES ('fixture_user', 'fixture_user')"), hasCode("23505"));
    await assert.rejects(owner.query("INSERT INTO community.profiles (username, username_normalized) VALUES ('Other_User', 'wrong_normalization')"), hasCode("23514"));
    await assert.rejects(owner.query("INSERT INTO community.profiles (username, username_normalized) VALUES (' invalid ', ' invalid ')"), hasCode("23514"));
  });

  await t.test("account/profile mappings and posts enforce foreign keys", async () => {
    await assert.rejects(owner.query("INSERT INTO identity.account_profiles (account_id, profile_id) VALUES ($1, $2)", [randomUUID(), profileId]), hasCode("23503"));
    await assert.rejects(owner.query("INSERT INTO identity.account_profiles (account_id, profile_id) VALUES ($1, $2)", [accountId, randomUUID()]), hasCode("23503"));
    await owner.query("INSERT INTO identity.account_profiles (account_id, profile_id) VALUES ($1, $2)", [accountId, profileId]);
    await assert.rejects(owner.query("INSERT INTO community.posts (profile_id, room_id, title, body) VALUES ($1, $2, 'Fixture', 'Synthetic integration fixture')", [randomUUID(), roomId]), hasCode("23503"));
    await assert.rejects(owner.query("INSERT INTO community.posts (profile_id, room_id, title, body) VALUES ($1, $2, 'Fixture', 'Synthetic integration fixture')", [profileId, randomUUID()]), hasCode("23503"));
    await assert.rejects(owner.query("DELETE FROM community.profiles WHERE id = $1", [profileId]), hasCode("23503"));
  });

  await t.test("empty posts and inconsistent verification metadata are rejected", async () => {
    await assert.rejects(owner.query("INSERT INTO community.posts (profile_id, room_id, title, body) VALUES ($1, $2, ' ', 'Fixture')", [profileId, roomId]), hasCode("23514"));
    await assert.rejects(owner.query("INSERT INTO community.posts (profile_id, room_id, title, body) VALUES ($1, $2, 'Fixture', ' ') ", [profileId, roomId]), hasCode("23514"));
    await assert.rejects(owner.query("INSERT INTO verification.metadata (account_id, status) VALUES ($1, 'verified')", [accountId]), hasCode("23514"));
  });

  const firstId = "10000000-0000-4000-8000-000000000001";
  const secondId = "10000000-0000-4000-8000-000000000002";
  await t.test("creation timestamps, tie ordering, pagination indexes, and updates are reliable", async () => {
    const started = Date.now();
    const inserted = await owner.query("INSERT INTO community.posts (id, profile_id, room_id, title, body) VALUES ($1, $3, $4, 'Fixture one', 'Synthetic integration fixture'), ($2, $3, $4, 'Fixture two', 'Synthetic integration fixture') RETURNING created_at", [firstId, secondId, profileId, roomId]);
    for (const row of inserted.rows) {
      assert.ok(row.created_at instanceof Date);
      assert.ok(row.created_at.getTime() >= started - 1000 && row.created_at.getTime() <= Date.now() + 1000);
    }
    assert.equal(inserted.rows[0].created_at.getTime(), inserted.rows[1].created_at.getTime());
    const first = await listPublicPosts({ limit: 1 }, "test");
    assert.equal(first[0].id, secondId);
    const second = await listPublicPosts({ limit: 1, cursor: first[0] }, "test");
    assert.equal(second[0].id, firstId);
    assert.deepEqual(await listPublicPosts({ limit: 1, cursor: second[0] }, "test"), []);
    const indexes = await owner.query("SELECT indexname FROM pg_indexes WHERE schemaname = 'community' AND tablename = 'posts'");
    for (const index of ["posts_created_at_id_idx", "posts_room_id_created_at_id_idx", "posts_profile_id_created_at_id_idx"]) {
      assert.ok(indexes.rows.some((row) => row.indexname === index));
    }
    await owner.query("SELECT pg_sleep(0.01)");
    const updated = await owner.query("UPDATE community.posts SET body = 'Updated synthetic integration fixture' WHERE id = $1 RETURNING created_at, updated_at", [firstId]);
    assert.ok(updated.rows[0].updated_at > updated.rows[0].created_at);
  });

  await t.test("public DTOs contain only explicitly selected public fields", async () => {
    const posts = await listPublicPosts({}, "test");
    assert.equal(posts.length, 2);
    for (const post of posts) {
      assert.deepEqual(Object.keys(post).sort(), ["id", "title", "body", "createdAt", "updatedAt", "author", "room", "company", "likeCount", "replyCount"].sort());
      assert.deepEqual(Object.keys(post.author).sort(), ["id", "username"]);
      assert.deepEqual(Object.keys(post.room).sort(), ["description", "id", "name", "slug"]);
    }
    const serialized = JSON.stringify(posts);
    for (const forbidden of [privateSubject, accountId, "authProvider", "authSubject", "auth_provider", "auth_subject", "accountId", "account_id", "email", "ownership", "verification"]) {
      assert.ok(!serialized.includes(forbidden), `public result leaked ${forbidden}`);
    }
  });

  await t.test("content credentials cannot read private schemas, write content, create tables, or assume privileged roles", async () => {
    assert.equal((await (await getContentDatabase("test")).$queryRaw<{ role: string }[]>`SELECT current_user AS role`)[0].role, `${databaseName("test")}_content`);
    for (const sql of [
      "SELECT * FROM identity.accounts", "SELECT * FROM identity.account_profiles", "SELECT * FROM verification.metadata",
      "INSERT INTO community.posts DEFAULT VALUES", "CREATE TABLE community.forbidden (id integer)",
      `SET ROLE ${databaseName("test")}_owner`, `SET ROLE ${databaseName("test")}_identity`,
    ]) await assert.rejects(content.query(sql), hasCode("42501"));
  });

  await t.test("identity access is separate from public content and verification access", async () => {
    const db = await getIdentityDatabase("test");
    assert.equal((await db.account.findMany()).length, 1);
    assert.equal((await db.accountProfile.findMany()).length, 1);
    await db.account.update({ where: { id: accountId }, data: { authSubject: `${privateSubject}-updated` } });
    for (const sql of ["SELECT * FROM community.posts", "SELECT * FROM verification.metadata", `SET ROLE ${databaseName("test")}_owner`]) {
      await assert.rejects(identity.query(sql), hasCode("42501"));
    }
  });

  await t.test("development and test databases reject each other's eleven runtime/ownership role categories", async () => {
    for (const access of ["owner", "content", "identity", "auth", "onboarding", "writer", "safety", "moderation", "lifecycle", "retention", "curator", "insider"] as const) {
      for (const [url, other] of [
        [databaseUrl("development", access), `${databaseName("test")}`],
        [databaseUrl("test", access), `${databaseName("development")}`],
      ]) {
        const address = new URL(url);
        address.pathname = `/${other}`;
        const crossDatabase = new Client({ connectionString: address.toString() });
        try {
          await assert.rejects(crossDatabase.connect(), hasCode("42501"));
        } finally {
          await crossDatabase.end();
        }
      }
    }
    const developmentPosts = await listPublicPosts({}, "development");
    assert.ok(developmentPosts.every((post) => post.id !== firstId && post.id !== secondId));
  });

  await t.test("receipt maintenance deletes a bounded batch and preserves live retry keys", async () => {
    await owner.query("INSERT INTO identity.post_submissions (account_id, request_id, payload_hash, created_at, expires_at) SELECT $1, gen_random_uuid(), repeat('0',64), now()-interval '25 hours', now()-interval '1 hour' FROM generate_series(1,1001)", [accountId]);
    await owner.query("INSERT INTO identity.post_submissions (account_id, request_id, payload_hash, expires_at) VALUES ($1, gen_random_uuid(), repeat('0',64), now()+interval '1 hour')", [accountId]);
    execFileSync(process.execPath, ["--import", "tsx", "scripts/prune-post-submissions.ts", "test", "--apply"], { stdio: "pipe" });
    const remaining = await owner.query("SELECT count(*) FILTER (WHERE expires_at <= now()) AS expired, count(*) FILTER (WHERE expires_at > now()) AS live FROM identity.post_submissions WHERE account_id=$1", [accountId]);
    assert.deepEqual(remaining.rows[0], { expired: "1", live: "1" });
  });

  await t.test("public query inputs are validated", async () => {
    for (const limit of [0, -1, 101, 1.5, NaN]) await assert.rejects(listPublicPosts({ limit }, "test"), /Post limit/);
    await assert.rejects(listPublicPosts({ cursor: { id: firstId, createdAt: "invalid" } }, "test"), /Invalid post cursor/);
    await assert.rejects(listPublicPosts({ cursor: { id: "invalid", createdAt: new Date().toISOString() } }, "test"), /Invalid post cursor/);
  });
  await t.test("retention redacts old hidden text, expires reports/audits, and removes only eligible post tombstones", async () => {
    const [hidden, expired] = [randomUUID(), randomUUID()];
    await owner.query("INSERT INTO community.posts(id,profile_id,room_id,title,body,hidden_at) VALUES($1,$2,$3,'Retention fixture','Retained hidden text',now()-interval '91 days')", [hidden,profileId,roomId]);
    await owner.query("INSERT INTO community.posts(id,profile_id,room_id,title,body,deleted_at,purged_at) VALUES($1,$2,$3,'[deleted]','[deleted]',now()-interval '400 days',now()-interval '400 days')", [expired,profileId,roomId]);
    await owner.query("INSERT INTO identity.post_reports(account_id,post_id,reason,explanation,status,created_at,closed_at) VALUES($1,$2,'spam','Expired explanation','dismissed',now()-interval '100 days',now()-interval '91 days')", [accountId,expired]);
    await owner.query("INSERT INTO identity.moderation_events(post_id,actor_profile_id,action,version,created_at) VALUES($1,$2,'author_delete',1,now()-interval '400 days')", [expired,profileId]);
    await owner.query("INSERT INTO identity.moderator_access_events(profile_id,enabled,reference,operator_role,created_at) VALUES($1,true,'TEST-RETENTION',current_user,now()-interval '400 days')", [profileId]);
    await assert.rejects(owner.query("SELECT identity.prune_community_retention(1001)"), hasCode("22023"));
    const result = await owner.query("SELECT identity.prune_community_retention(1000) AS counts");
    assert.deepEqual(result.rows[0].counts, { redactedPosts:1, redactedClosedReplies:0, expiredReports:1, expiredActions:1, expiredAccessEvents:1, removedTombstones:1, expiredInterviewEvidence:0, expiredInterviewEditReceipts:0, expiredStructuredEvidence:0, expiredStructuredEditReceipts:0, expiredShelfReceipts:0, redactedInsiderMessages:0, expiredInsiderReports:0, expiredInsiderActions:0, removedInsiderTombstones:0, expiredInsiderReceipts:0, removedInsiderParticipants:0, expiredRoomActivationReceipts:0, expiredRoomActivationEvents:0, redactedRoomProposals:0, expiredCommunityOperators:0 });
    const remaining = (await owner.query("SELECT title,body,purged_at,hidden_at FROM community.posts WHERE id=$1", [hidden])).rows[0];
    assert.equal(remaining.title,"[removed]"); assert.equal(remaining.body,"[removed]"); assert.ok(remaining.purged_at && remaining.hidden_at);
    assert.equal((await owner.query("SELECT count(*) AS count FROM community.posts WHERE id=$1", [expired])).rows[0].count,"0");
    assert.equal((await owner.query("SELECT action FROM identity.moderation_events WHERE post_id=$1", [hidden])).rows[0].action,"retention_purge");
    assert.equal((await content.query("SELECT * FROM community.posts WHERE id=$1", [hidden])).rowCount,0);
    assert.equal((await owner.query("SELECT identity.prune_community_retention(1000) AS counts")).rows[0].counts.redactedPosts,0,"Repeated maintenance must not create duplicate purge actions");
  });
  await t.test("controlled-clock retention includes exact boundaries, dry runs never write, failures roll back and retries are idempotent", async () => {
    const instant = "2026-01-01T00:00:00.000Z";
    const hidden = [randomUUID(),randomUUID(),randomUUID()];
    const tombstones = [randomUUID(),randomUUID(),randomUUID()];
    for (let i=0;i<3;i++) {
      const delta=i-1;
      await owner.query("INSERT INTO community.posts(id,profile_id,room_id,title,body,hidden_at) VALUES($1,$2,$3,'Boundary fixture','Boundary retained text',$4::timestamptz-interval '90 days'+$5*interval '1 millisecond')",[hidden[i],profileId,roomId,instant,delta]);
      await owner.query("INSERT INTO community.posts(id,profile_id,room_id,title,body,purged_at,deleted_at) VALUES($1,$2,$3,'[deleted]','[deleted]',$4::timestamptz-interval '365 days'+$5*interval '1 millisecond',$4::timestamptz-interval '365 days'+$5*interval '1 millisecond')",[tombstones[i],profileId,roomId,instant,delta]);
      await owner.query("INSERT INTO identity.post_reports(account_id,post_id,reason,status,closed_at) VALUES($1,$2,'spam','dismissed',$3::timestamptz-interval '90 days'+$4*interval '1 millisecond')",[accountId,firstId,instant,delta]);
      await owner.query("INSERT INTO identity.moderation_events(post_id,action,version,created_at) VALUES($1,'hide',10,$2::timestamptz-interval '365 days'+$3*interval '1 millisecond')",[firstId,instant,delta]);
      await owner.query("INSERT INTO identity.moderator_access_events(profile_id,enabled,reference,operator_role,created_at) VALUES($1,true,'TEST-BOUNDARY',current_user,$2::timestamptz-interval '365 days'+$3*interval '1 millisecond')",[profileId,instant,delta]);
      await owner.query("INSERT INTO identity.post_submissions(account_id,request_id,payload_hash,created_at,expires_at) VALUES($1,gen_random_uuid(),repeat('0',64),$2::timestamptz-interval '2 days',$2::timestamptz+$3*interval '1 millisecond')",[accountId,instant,delta]);
      await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,$3::timestamptz+$4*interval '1 millisecond')",[accountId,randomUUID(),instant,delta]);
      await owner.query("INSERT INTO identity.auth_verification_tokens(identifier,value,expires_at) VALUES($1,$2,$3::timestamptz+$4*interval '1 millisecond')",[randomUUID(),accountId,instant,delta]);
      await owner.query("INSERT INTO identity.auth_rate_limits(key,count,last_request) VALUES($1,1,(extract(epoch FROM($2::timestamptz-interval '24 hours'))*1000)::bigint+$3)",[randomUUID(),instant,delta]);
      await owner.query("INSERT INTO identity.retired_emails(digest,expires_at) VALUES($1,$2::timestamptz+$3*interval '1 millisecond')",['c'.repeat(63)+i,instant,delta]);
      await owner.query("INSERT INTO identity.retired_usernames(digest,expires_at) VALUES($1,$2::timestamptz+$3*interval '1 millisecond')",['d'.repeat(63)+i,instant,delta]);
      await owner.query("INSERT INTO identity.deletion_ledger(account_digest,request_digest,completed_at,retry_until,expires_at) VALUES($1,$2,$3::timestamptz-interval '400 days',$3::timestamptz-interval '399 days',$3::timestamptz+$4*interval '1 millisecond')",['a'.repeat(63)+i,'b'.repeat(63)+i,instant,delta]);
    }
    await owner.query("INSERT INTO identity.deletion_attempts(account_id,window_started_at,count) VALUES($1,$2::timestamptz-interval '24 hours',1)",[accountId,instant]);
    const snapshot = async () => (await owner.query("SELECT (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM community.posts p) AS posts,(SELECT count(*) FROM identity.post_reports) AS reports,(SELECT count(*) FROM identity.deletion_ledger) AS ledger")).rows[0];
    const before=await snapshot();
    await owner.query("BEGIN READ ONLY");
    const dry=(await owner.query("SELECT identity.retention_batch(1000,true,$1::timestamptz,'all') AS result",[instant])).rows[0].result;
    await owner.query("COMMIT");
    assert.equal(dry.status,'completed');assert.equal(dry.dryRun,true);
    for(const key of ['redactedPosts','expiredReports','expiredActions','expiredAccessEvents','removedTombstones','expiredSessions','expiredRecoveryTokens','expiredAuthCounters','expiredEmailReservations','expiredUsernameReservations','expiredDeletionRecords'])assert.equal(dry.counts[key],2,key);
    assert.equal(dry.counts.clearedDeletionRetryProofs,3);assert.equal(dry.counts.expiredDeletionCounters,1);
    assert.deepEqual(await snapshot(),before);
    await owner.query("CREATE FUNCTION identity.integration_fail_retention() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic retention failure'; END; $$; CREATE TRIGGER integration_fail_retention BEFORE DELETE ON identity.post_reports FOR EACH ROW EXECUTE FUNCTION identity.integration_fail_retention()");
    try { await assert.rejects(owner.query("SELECT identity.retention_batch(1000,false,$1::timestamptz,'all')",[instant]),hasCode('P0001'));assert.deepEqual(await snapshot(),before); }
    finally {await owner.query("DROP TRIGGER integration_fail_retention ON identity.post_reports; DROP FUNCTION identity.integration_fail_retention()");}
    const applied=(await owner.query("SELECT identity.retention_batch(1000,false,$1::timestamptz,'all') AS result",[instant])).rows[0].result;
    assert.equal(applied.counts.redactedPosts,2);assert.equal(applied.counts.expiredPostReceipts,2);
    assert.equal((await owner.query("SELECT body FROM community.posts WHERE id=$1",[hidden[2]])).rows[0].body,'Boundary retained text');
    const again=(await owner.query("SELECT identity.retention_batch(1000,false,$1::timestamptz,'all') AS result",[instant])).rows[0].result;
    assert.ok(Object.values(again.counts).every(value=>value===0));
    const cliBefore=await snapshot();
    const output=execFileSync(process.execPath,['--import','tsx','scripts/prune-community-retention.ts','test'],{encoding:'utf8'});
    assert.equal(JSON.parse(output).dryRun,true);assert.deepEqual(await snapshot(),cliBefore);
    await owner.query('BEGIN');await owner.query('SELECT pg_advisory_xact_lock(1936617316,1701737588)');
    try {assert.throws(()=>execFileSync(process.execPath,['--import','tsx','scripts/prune-community-retention.ts','test','--apply'],{stdio:'pipe'}),(error:unknown)=>{assert.ok(error instanceof Error&&'status'in error);assert.equal(error.status,75);return true;});}
    finally {await owner.query('ROLLBACK');}
    const retention=new Client({connectionString:databaseUrl('test','retention')});await retention.connect();
    try {await retention.query('BEGIN READ ONLY');await assert.rejects(retention.query("SELECT identity.run_retention(1,false,'all')"),hasCode('25006'));await retention.query('ROLLBACK');}
    finally {await retention.end();}
  });

  await t.test("privacy key provisioning refuses replacement or key loss with retained records", async () => {
    const secret=(await owner.query("SELECT secret FROM identity.lifecycle_keys WHERE name='deletion-v1'")).rows[0].secret as Buffer;
    assert.throws(()=>execFileSync(process.execPath,['--import','tsx','scripts/initialize-privacy-key.ts','test'],{env:{...process.env,TEST_DELETION_LEDGER_KEY:'f'.repeat(64)},stdio:'pipe'}));
    await owner.query("DELETE FROM identity.lifecycle_keys WHERE name='deletion-v1'");
    await owner.query("INSERT INTO identity.retired_emails(digest,expires_at) VALUES($1,now()+interval '1 hour') ON CONFLICT DO NOTHING",['e'.repeat(64)]);
    try {
      assert.throws(()=>execFileSync(process.execPath,['--import','tsx','scripts/initialize-privacy-key.ts','test'],{stdio:'pipe'}));
      assert.equal((await owner.query('SELECT count(*) AS count FROM identity.lifecycle_keys')).rows[0].count,'0');
    } finally {
      await owner.query("INSERT INTO identity.lifecycle_keys(name,secret) VALUES('deletion-v1',$1)",[secret]);
      await owner.query('DELETE FROM identity.retired_emails WHERE digest=$1',['e'.repeat(64)]);
    }
  });

  await t.test("Phase 2A database interactions, privacy lifecycle and retention", async (social) => {
    const writer = new Client({ connectionString: databaseUrl("test", "writer") });
    const safety = new Client({ connectionString: databaseUrl("test", "safety") });
    const moderation = new Client({ connectionString: databaseUrl("test", "moderation") });
    await Promise.all([writer.connect(), safety.connect(), moderation.connect()]);
    social.after(() => Promise.all([writer.end(), safety.end(), moderation.end()]));
    async function actor() {
      const id = (await owner.query("INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id", [`social-${randomUUID()}@unlinked.example`])).rows[0].id;
      const session = (await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING id", [id,randomUUID()])).rows[0].id;
      const profile = (await owner.query("SELECT * FROM identity.complete_onboarding($1,$2)", [session,`Social_${randomUUID().slice(0,8)}`])).rows[0].id;
      return { id,session,profile };
    }
    const a=await actor(), b=await actor(), mod=await actor();
    await owner.query("SELECT identity.set_moderator($1,true,'TEST-SOCIAL')", [mod.profile]);
    const root=(await writer.query("SELECT * FROM community.publish_post($1,'dev-room','Social fixture','Synthetic isolated content',$2)", [a.session,randomUUID()])).rows[0].id;
    const reply=async (user:typeof a,parent:string|null=null,key=randomUUID(),body="Synthetic reply") => (await writer.query("SELECT * FROM community.publish_reply($1,$2,$3,$4,$5)",[user.session,root,parent,body,key])).rows[0];
    const first=await reply(b); const second=await reply(a,first.id); const third=await reply(b,second.id);
    await social.test("reply structure, depth, idempotency and counts are constrained",async()=>{
      const key=randomUUID(); const retried=await reply(a,null,key); assert.equal((await reply(a,null,key)).id,retried.id);
      await assert.rejects(reply(a,null,key,"changed"),hasCode("UL409"));
      const deeper=await reply(a,third.id); assert.equal((await owner.query("SELECT depth,parent_id FROM community.posts WHERE id=$1",[deeper.id])).rows[0].depth,3);
      await assert.rejects(reply(a,null,randomUUID(),"x".repeat(2001)),hasCode("22023"));
      await assert.rejects(reply(a,randomUUID()),hasCode("UL404"));
      const rows=(await content.query("SELECT * FROM community.reply_page($1,NULL,NULL,51)",[root])).rows;
      assert.equal(rows.length,5);assert.deepEqual(rows.slice(0,3).map(r=>r.depth),[1,2,3]);
      assert.equal((await content.query("SELECT reply_count FROM community.item_totals(ARRAY[$1]::uuid[])",[root])).rows[0].reply_count,"5");
      await assert.rejects(owner.query("INSERT INTO community.posts(profile_id,room_id,title,body,is_reply,root_post_id,depth) VALUES($1,$2,'Reply','bad',true,$3,4)",[a.profile,roomId,root]),hasCode("23514"));
    });
    await social.test("concurrent desired-state likes are unique and counts are accurate",async()=>{
      const other = new Client({connectionString:databaseUrl("test","writer")});await other.connect();
      try {
        await Promise.all([writer.query("SELECT community.set_like($1,$2,true)",[a.session,first.id]),other.query("SELECT community.set_like($1,$2,true)",[b.session,first.id])]);
        await Promise.all([writer.query("SELECT community.set_like($1,$2,true)",[a.session,first.id]),other.query("SELECT community.set_like($1,$2,true)",[a.session,first.id])]);
        assert.equal((await content.query("SELECT like_count FROM community.item_totals(ARRAY[$1]::uuid[])",[first.id])).rows[0].like_count,"2");
        await Promise.all([writer.query("SELECT community.set_like($1,$2,false)",[a.session,first.id]),other.query("SELECT community.set_like($1,$2,false)",[a.session,first.id])]);
        assert.equal((await content.query("SELECT like_count FROM community.item_totals(ARRAY[$1]::uuid[])",[first.id])).rows[0].like_count,"1");
      }finally{await other.end();}
    });
    await social.test("saved collections and viewer state cannot select another account",async()=>{
      await writer.query("SELECT community.set_saved($1,$2,true)",[b.session,root]);await writer.query("SELECT community.set_saved($1,$2,true)",[b.session,root]);
      assert.equal((await safety.query("SELECT * FROM community.saved_page($1,NULL,NULL,51)",[a.session])).rowCount,0);
      assert.equal((await safety.query("SELECT * FROM community.saved_page($1,NULL,NULL,51)",[b.session])).rowCount,1);
      const state=(await safety.query("SELECT * FROM community.viewer_interactions($1,ARRAY[$2]::uuid[])",[b.session,root])).rows[0];assert.equal(state.saved,true);assert.deepEqual(Object.keys(state).sort(),["id","liked","saved"]);
      await assert.rejects(writer.query("SELECT community.set_saved($1,$2,true)",[b.session,first.id]),hasCode("UL404"));
    });
    await social.test("reply moderation hides only that reply, descendants remain, and author deletion is enforced",async()=>{
      await safety.query("SELECT community.report_post($1,$2,'spam',NULL)",[a.session,first.id]);
      await assert.rejects(moderation.query("SELECT community.moderation_access($1)",[a.session]),hasCode("UL403"));
      await moderation.query("SELECT community.moderate_post($1,$2,'hide',0,NULL)",[mod.session,first.id]);
      const rows=(await content.query("SELECT * FROM community.reply_page($1,NULL,NULL,51)",[root])).rows;
      assert.equal(rows.find(r=>r.id===first.id).body,"[reply unavailable]");assert.equal(rows.find(r=>r.id===first.id).author_id,null);
      assert.equal(rows.find(r=>r.id===second.id).unavailable,false);
      await assert.rejects(writer.query("SELECT community.set_like($1,$2,true)",[a.session,first.id]),hasCode("UL404"));
      await moderation.query("SELECT community.moderate_post($1,$2,'restore',1,NULL)",[mod.session,first.id]);
      await assert.rejects(safety.query("SELECT community.delete_own_post($1,$2)",[a.session,first.id]),hasCode("UL404"));
      await safety.query("SELECT community.delete_own_post($1,$2)",[b.session,first.id]);
      assert.equal((await owner.query("SELECT body FROM community.posts WHERE id=$1",[second.id])).rows[0].body,"Synthetic reply");
    });
    await social.test("restricted roles cannot read identities, fabricate authors or execute private helpers",async()=>{
      for(const db of [content,writer,safety,moderation]) for(const sql of ["SELECT * FROM identity.item_likes","SELECT * FROM identity.saved_posts","SELECT * FROM identity.interaction_limits","SELECT identity.interaction_quota(gen_random_uuid())","INSERT INTO community.posts DEFAULT VALUES",`SET ROLE ${databaseName("test")}_owner`])await assert.rejects(db.query(sql),hasCode("42501"));
      await assert.rejects(content.query("SELECT community.set_like($1,$2,true)",[a.session,root]),hasCode("42501"));
      await assert.rejects(writer.query("SELECT * FROM community.saved_page($1,NULL,NULL,51)",[b.session]),hasCode("42501"));
      await owner.query("UPDATE identity.auth_sessions SET expires_at=now()-interval '1 second' WHERE id=$1",[mod.session]);
      await assert.rejects(writer.query("SELECT community.set_like($1,$2,true)",[mod.session,root]),hasCode("28000"));
    });
    await social.test("account purge cascades personal interactions, detaches others' replies and keeps audits coherent",async()=>{
      await writer.query("SELECT community.set_like($1,$2,true)",[a.session,third.id]);await writer.query("SELECT community.set_saved($1,$2,true)",[a.session,root]);
      await owner.query("SELECT identity.purge_account($1,clock_timestamp())",[a.id]);
      for(const table of ["item_likes","saved_posts","interaction_limits"])assert.equal((await owner.query(`SELECT count(*) AS n FROM identity.${table} WHERE account_id=$1`,[a.id])).rows[0].n,"0");
      const survivor=(await owner.query("SELECT root_post_id,parent_id,thread_removed_at,body FROM community.posts WHERE id=$1",[third.id])).rows[0];
      assert.equal(survivor.root_post_id,null);assert.equal(survivor.parent_id,null);assert.ok(survivor.thread_removed_at);assert.equal(survivor.body,"Synthetic reply");
      assert.equal((await content.query("SELECT * FROM community.posts WHERE id=$1",[third.id])).rowCount,0);
      await assert.rejects(content.query("SELECT * FROM community.reply_page($1,NULL,NULL,20)",[root]),hasCode("UL404"));
      await assert.rejects(writer.query("SELECT community.set_like($1,$2,true)",[a.session,third.id]),hasCode("28000"));
    });
    await social.test("closed-thread retention is bounded, read-only in preview, and includes the exact cutoff",async()=>{
      const instant="2026-01-01T00:00:00.000Z";
      await owner.query("UPDATE community.posts SET thread_removed_at=$2::timestamptz-interval '90 days' WHERE id=$1",[third.id,instant]);
      await owner.query("BEGIN READ ONLY");const dry=(await owner.query("SELECT identity.retention_batch(1,true,$1,'community') AS result",[instant])).rows[0].result;await owner.query("ROLLBACK");
      assert.equal(dry.counts.redactedClosedReplies,1);assert.equal((await owner.query("SELECT body FROM community.posts WHERE id=$1",[third.id])).rows[0].body,"Synthetic reply");
      const applied=(await owner.query("SELECT identity.retention_batch(1,false,$1,'community') AS result",[instant])).rows[0].result;assert.equal(applied.counts.redactedClosedReplies,1);
      assert.equal((await owner.query("SELECT body FROM community.posts WHERE id=$1",[third.id])).rows[0].body,"[removed]");
      assert.equal((await owner.query("SELECT identity.retention_batch(1,false,$1,'community') AS result",[instant])).rows[0].result.counts.redactedClosedReplies,0);
    });
  });

  await t.test("public profiles, discovery and owner edits preserve privacy and lifecycle",async(discoveryTest)=>{
    const writer=new Client({connectionString:databaseUrl("test","writer")}),otherWriter=new Client({connectionString:databaseUrl("test","writer")}),safety=new Client({connectionString:databaseUrl("test","safety")});await Promise.all([writer.connect(),otherWriter.connect(),safety.connect()]);discoveryTest.after(()=>Promise.all([writer.end(),otherWriter.end(),safety.end()]));
    const privateEmail=`authneedle${randomUUID().replaceAll("-", "").slice(0,8)}@unlinked.example`;
    const account=(await owner.query("INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id",[privateEmail])).rows[0].id;
    const session=(await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING id",[account,randomUUID()])).rows[0].id;
    const username=`Discovery_${randomUUID().slice(0,8)}`;const profile=(await owner.query("SELECT * FROM identity.complete_onboarding($1,$2)",[session,username])).rows[0].id;
    const key=`needle${randomUUID().replaceAll('-','').slice(0,8)}`;
    await discoveryTest.test("idempotent profile writes, version conflicts and input limits are enforced by SQL",async()=>{
      const update=(db:Client,name:string,version:number)=>db.query("SELECT community.update_public_profile($1,$2,'Synthetic public bio',$3) AS profile",[session,name,version]);
      const first=(await update(writer,key,0)).rows[0].profile;assert.equal(first.version,1);assert.equal((await update(writer,key,0)).rows[0].profile.version,1);
      const raced=await Promise.allSettled([update(writer,`${key} alpha`,1),update(otherWriter,`${key} beta`,1)]);assert.equal(raced.filter(r=>r.status==='fulfilled').length,1);const rejected=raced.find(r=>r.status==='rejected');assert.ok(rejected?.status==='rejected'&&rejected.reason.code==='UL409');
      await assert.rejects(update(writer,'x'.repeat(81),2),hasCode('22023'));
      assert.equal((await safety.query("SELECT community.own_profile($1) AS profile",[session])).rows[0].profile.version,2);
    });
    const ids:string[]=[];for(let i=0;i<3;i++)ids.push((await writer.query("SELECT * FROM community.publish_post($1,'dev-room',$2,'Synthetic public post',$3)",[session,`${key} post ${i}`,randomUUID()])).rows[0].id);
    await owner.query("UPDATE community.posts SET hidden_at=now() WHERE id=$1",[ids[1]]);await owner.query("UPDATE community.posts SET deleted_at=now(),purged_at=now(),body='[deleted]',title='[deleted]' WHERE id=$1",[ids[2]]);
    await discoveryTest.test("public profile/search DTOs exclude hidden/deleted content and all private identifiers",async()=>{
      const page=await profilePage(username.toUpperCase(),new URLSearchParams(),"test");assert.ok(page);assert.equal(page.profile.postCount,1);assert.equal(page.posts.length,1);assert.equal(page.posts[0].id,ids[0]);
      assert.deepEqual(Object.keys(page.profile).sort(),['id','username','displayName','bio','joinedAt','postCount'].sort());
      const found=await discover(new URLSearchParams({q:key,type:'posts'}),'test');assert.deepEqual(found.results.map(r=>r.id),[ids[0]]);
      const people=await discover(new URLSearchParams({q:key,type:'profiles'}),'test');assert.equal(people.results.length,1);assert.equal(people.results[0].url,`/u/${username.toLowerCase()}`);
      assert.equal((await discover(new URLSearchParams({q:privateEmail,type:'profiles'}),'test')).results.length,0);
      const serialized=JSON.stringify({page,people});for(const forbidden of [account,privateEmail,'account_id','accountId','password','verification','ownership','session'])assert.ok(!serialized.includes(forbidden));
      assert.ok((await discover(new URLSearchParams({q:'Dev',type:'rooms'}),'test')).results.some(r=>r.url==='/rooms/dev-room'));
      await owner.query("UPDATE community.rooms SET is_open=false WHERE slug='dev-room'");try{assert.equal((await discover(new URLSearchParams({q:key,type:'posts'}),'test')).results.length,0);assert.equal((await publicProfile(username,'test'))?.postCount,0);}finally{await owner.query("UPDATE community.rooms SET is_open=true WHERE slug='dev-room'");}
    });
    await discoveryTest.test("content and unrelated roles cannot edit profiles or query private settings",async()=>{
      for(const db of [content,safety])await assert.rejects(db.query("SELECT community.update_public_profile($1,'Forged','',2)",[session]),hasCode('42501'));
      await assert.rejects(writer.query("UPDATE community.profiles SET bio='forged' WHERE id=$1",[profile]),hasCode('42501'));
      await assert.rejects(content.query("SELECT community.own_profile($1)",[session]),hasCode('42501'));
      await assert.rejects(writer.query("SELECT community.update_public_profile($1,'Forged','',0)",[randomUUID()]),hasCode('28000'));
    });
    await discoveryTest.test("account purge removes public fields and search entries transactionally",async()=>{
      await owner.query("SELECT identity.purge_account($1,clock_timestamp())",[account]);assert.equal(await publicProfile(username,'test'),null);
      assert.equal((await discover(new URLSearchParams({q:key,type:'profiles'}),'test')).results.length,0);assert.equal((await discover(new URLSearchParams({q:key,type:'posts'}),'test')).results.length,0);
      await assert.rejects(writer.query("SELECT community.update_public_profile($1,'Deleted','',2)",[session]),hasCode('28000'));
    });
  });

  await t.test("company curation, source boundaries and company-linked lifecycle",async companyTest=>{
    const curator=new Client({connectionString:databaseUrl('test','curator')}),other=new Client({connectionString:databaseUrl('test','curator')}),writer=new Client({connectionString:databaseUrl('test','writer')});
    await Promise.all([curator.connect(),other.connect(),writer.connect()]);companyTest.after(()=>Promise.all([curator.end(),other.end(),writer.end()]));
    const fields=companyFields('synthetic-database');const create=(_db:Client,f:typeof fields)=>owner.query('SELECT * FROM community.curate_company(NULL,$1::jsonb,0)',[JSON.stringify(f)]);
    let company:string;
    await companyTest.test('concurrent duplicate creation, source validation, aliases, rebrands and version conflicts',async()=>{
      const raced=await Promise.allSettled([create(curator,fields),create(other,fields)]);assert.equal(raced.filter(r=>r.status==='fulfilled').length,1);company=(raced.find(r=>r.status==='fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof create>>>).value.rows[0].id;
      await assert.rejects(create(curator,{...fields,slug:'synthetic-other'}),hasCode('23505'));
      await assert.rejects(create(curator,{...fields,slug:'synthetic-invalid',sourceUrl:'http://unsafe.example/'}),hasCode('22023'));
      await assert.rejects(create(curator,{...fields,slug:'synthetic-invalid',aliases:['Same','same']}),hasCode('22023'));
      await assert.rejects(create(curator,{...fields,name:'x'.repeat(121)}),error=>error instanceof Error&&'code' in error&&['22001','22023'].includes(String(error.code)));
      for(const reviewedAt of [new Date(Date.now()+86400000).toISOString(),'2020-01-01T00:00:00.000Z'])await assert.rejects(create(curator,{...fields,reviewedAt}),hasCode('22023'));
      const edits=await Promise.allSettled([owner.query('SELECT * FROM community.curate_company($1,$2,0)',[company,JSON.stringify({...fields,description:'First synthetic edit'})]),owner.query('SELECT * FROM community.curate_company($1,$2,0)',[company,JSON.stringify({...fields,description:'Other synthetic edit'})])]);assert.equal(edits.filter(r=>r.status==='fulfilled').length,1);assert.equal((edits.find(r=>r.status==='rejected') as PromiseRejectedResult).reason.code,'UL409');
      await assert.rejects(owner.query('SELECT * FROM community.curate_company($1,$2,1)',[company,JSON.stringify({...fields,name:'Synthetic rebrand'})]),hasCode('22023'));
      await owner.query('SELECT * FROM community.curate_company($1,$2,1)',[company,JSON.stringify({...fields,name:'Synthetic rebrand',aliases:[fields.name]})]);
      assert.equal(await publicCompany(fields.slug,'test'),null);await approveSyntheticCompany(curator,fields.slug);
      assert.equal((await companyDirectory(new URLSearchParams({q:'rebrand'}),'test')).companies[0].id,company);
      assert.ok((await discover(new URLSearchParams({q:'rebrand',type:'companies'}),'test')).results.some(r=>r.url==='/companies/synthetic-database'));
    });
    await companyTest.test('name collisions remain distinct and merges cannot form cycles or erase discussions',async()=>{
      const collision={...fields,name:'Synthetic rebrand',slug:'synthetic-collision',website:'https://synthetic-collision.example/'};
      const second=(await create(curator,collision)).rows[0].id;assert.notEqual(second,company);
      await owner.query('SELECT * FROM community.curate_company($1,$2,0)',[second,JSON.stringify({...collision,status:'merged',mergedIntoId:company})]);
      await assert.rejects(owner.query('SELECT * FROM community.curate_company($1,$2,$3)',[company,JSON.stringify({...fields,name:'Synthetic rebrand',aliases:[fields.name],status:'merged',mergedIntoId:second}),(await owner.query('SELECT community.company_for_review($1) AS c',[fields.slug])).rows[0].c.version]),hasCode('22023'));
      await owner.query('DELETE FROM community.companies WHERE id=$1',[second]);
    });
    await companyTest.test('least-privilege curator and ordinary roles cannot edit tables or private identities',async()=>{
      for(const db of [content,writer,identity])await assert.rejects(db.query('SELECT * FROM community.curate_company(NULL,$1,0)',[JSON.stringify(fields)]),hasCode('42501'));
      for(const sql of ['SELECT * FROM identity.accounts','SELECT * FROM verification.metadata',"UPDATE community.companies SET name='forged'",'DELETE FROM community.companies',`SET ROLE ${databaseName("test")}_owner`])await assert.rejects(curator.query(sql),hasCode('42501'));
      await assert.rejects(content.query("UPDATE community.companies SET name='forged'"),hasCode('42501'));
      await assert.rejects(content.query('SELECT * FROM community.company_page(NULL,NULL,NULL,52)'),hasCode('22023'));
      await assert.rejects(content.query('SELECT * FROM community.company_page(NULL,now(),NULL,20)'),hasCode('22023'));
    });
    const account=(await owner.query("INSERT INTO identity.accounts(email,email_verified) VALUES('company-db@unlinked.example',true) RETURNING id")).rows[0].id;
    const session=(await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING id",[account,randomUUID()])).rows[0].id;
    await owner.query("SELECT * FROM identity.complete_onboarding($1,'Company_Db')",[session]);
    await companyTest.test('company links preserve Rooms, stable cursors, retry hashes and unavailable states',async()=>{
      const key=randomUUID();const sql="SELECT * FROM community.publish_post($1,'dev-room','Synthetic linked discussion','Synthetic text',$2,$3)";
      const first=(await writer.query(sql,[session,key,fields.slug])).rows[0];assert.equal((await writer.query(sql,[session,key,fields.slug])).rows[0].created,false);
      await assert.rejects(writer.query(sql,[session,key,null]),hasCode('UL409'));await writer.query(sql,[session,randomUUID(),fields.slug]);
      const page=await companyFeed(fields.slug,new URLSearchParams({limit:'1'}),'test');assert.ok(page?.nextCursor);assert.equal(page.posts[0].company?.id,company);assert.equal(page.posts[0].room.slug,'dev-room');
      const following=await companyFeed(fields.slug,new URLSearchParams({limit:'1',cursor:page.nextCursor}),'test');assert.notEqual(following?.posts[0].id,page.posts[0].id);
      await owner.query('UPDATE community.posts SET hidden_at=now() WHERE id=$1',[first.id]);assert.equal((await companyFeed(fields.slug,new URLSearchParams(),'test'))?.posts.length,1);
      await owner.query("UPDATE community.companies SET status='inactive' WHERE id=$1",[company]);await assert.rejects(writer.query(sql,[session,randomUUID(),fields.slug]),hasCode('UL403'));assert.equal((await companyFeed(fields.slug,new URLSearchParams(),'test'))?.posts.length,1);
      await owner.query("UPDATE community.companies SET status='withdrawn' WHERE id=$1",[company]);assert.equal(await publicCompany(fields.slug,'test'),null);assert.equal((await owner.query('SELECT community.company_for_review($1) AS company',[fields.slug])).rows[0].company.status,'withdrawn');await assert.rejects(content.query('SELECT community.company_for_review($1)',[fields.slug]),hasCode('42501')); assert.equal((await companyDirectory(new URLSearchParams(),'test')).companies.length,0);
      assert.equal((await listPublicPosts({limit:50},'test')).find(p=>p.id!==first.id&&p.title==='Synthetic linked discussion')?.company,null);
      await assert.rejects(owner.query('DELETE FROM community.companies WHERE id=$1',[company]),hasCode('23503'));
    });
    await companyTest.test('account purge removes company-linked posts and leaves directory facts intact',async()=>{
      await owner.query('SELECT identity.purge_account($1,clock_timestamp())',[account]);assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.posts WHERE company_id=$1',[company])).rows[0].n,0);assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.companies WHERE id=$1',[company])).rows[0].n,1);
    });
  });

  await t.test('source review, private corrections, publication and retention',async reviewTests=>{
    const curator=new Client({connectionString:databaseUrl('test','curator')}),other=new Client({connectionString:databaseUrl('test','curator')});await Promise.all([curator.connect(),other.connect()]);reviewTests.after(()=>Promise.all([curator.end(),other.end()]));
    const actor=await syntheticCurator(owner);reviewTests.after(()=>actor.cleanup());
    const base={operatorRef:'SYNTHETIC-REVIEW',reason:'Synthetic review decision; no real authorization'};
    const run=async(action:string,input:object,key=randomUUID(),db=curator)=>(await db.query('SELECT community.company_review_command($1,$2,0,$3,$4,$5) AS result',[actor.session,actor.credential,action,JSON.stringify({...base,...(action==='approve'?{confirmation:'APPROVE'}:{}),...input}),key])).rows[0].result;
    const inspect=async(id:string)=>(await curator.query("SELECT community.company_review_read($2,'review',$1,50,NULL,NULL) AS result",[id,actor.session])).rows[0].result;
    const draft=(slug:string,companyId:string|null=null,companyVersion=0,correctionId:string|null=null)=>{const proposed=companyFields(slug);const provenance=Object.fromEntries(['name','website','industry','description','aliases'].map(field=>[field,{url:proposed.sourceUrl,sourceType:'official_site',checkedAt:proposed.reviewedAt,locator:'Synthetic field evidence only'}]));return {id:null as string|null,version:0,companyId,companyVersion,correctionId,proposed,provenance,rights:{status:'pending',basis:'PRIVATE-USAGE-NOTE requires actual operator assessment',referenceUrl:null}};};
    let proposal=draft('synthetic-source-workflow');let review: {id:string;version:number;companyId?:string};let company:string;
    await reviewTests.test('drafts stay private; missing, null, forged or incomplete evidence cannot be approved',async()=>{
      review=await run('save',proposal);assert.equal(await publicCompany(proposal.proposed.slug,'test'),null);assert.equal((await discover(new URLSearchParams({q:'source workflow',type:'companies'}),'test')).results.length,0);
      await assert.rejects(run('publish',{id:review.id,version:review.version,confirmation:'PUBLISH'}),hasCode('42501'));
      review=await run('submit',{id:review.id,version:review.version});await assert.rejects(run('approve',{id:review.id,version:review.version}),hasCode('22023'));
      for(const bad of [{...proposal,provenance:{}},{...proposal,rights:{...proposal.rights,status:null}},{...proposal,accountId:randomUUID()}])await assert.rejects(run('save',bad),hasCode('22023'));
      const outdated=draft('synthetic-outdated-source');outdated.proposed.reviewedAt='2020-01-01T00:00:00.000Z';for(const field of Object.values(outdated.provenance))field.checkedAt=outdated.proposed.reviewedAt;outdated.rights.status='minimal_facts_only';let old=await run('save',outdated);old=await run('submit',{id:old.id,version:old.version});await assert.rejects(run('approve',{id:old.id,version:old.version}),hasCode('22023'));
    });
    await reviewTests.test('approval, explicit publication and retries are versioned, atomic and audited',async()=>{
      proposal={...proposal,id:review.id,version:review.version,rights:{...proposal.rights,status:'minimal_facts_only'}};review=await run('save',proposal);review=await run('submit',{id:review.id,version:review.version});
      const key=randomUUID(),input={id:review.id,version:review.version};const pair=await Promise.all([run('approve',input,key),run('approve',input,key,other)]);assert.deepEqual(pair[0],pair[1]);review=pair[0];assert.ok((await curator.query("SELECT community.company_review_read($1,'approved',NULL,50,NULL,NULL) AS rows",[actor.session])).rows[0].rows.some((r:{id:string})=>r.id===review.id));assert.equal(await publicCompany(proposal.proposed.slug,'test'),null);
      await assert.rejects(run('approve',{...input,reason:'Changed retry'},key),hasCode('UL409'));await assert.rejects(run('publish',{id:review.id,version:review.version,confirmation:'yes'}),hasCode('UL409'));
      const publishKey=randomUUID();review=await run('publish',{id:review.id,version:review.version,confirmation:'PUBLISH'},publishKey);company=review.companyId!;
      const page=await publicCompany(proposal.proposed.slug,'test');assert.ok(page);assert.equal(page.sources.length,5);for(const source of page.sources)assert.deepEqual(Object.keys(source).sort(),['checkedAt','field','url']);
      const serialized=JSON.stringify(page);for(const hidden of [review.id,'PRIVATE-USAGE-NOTE','operatorRef','principal','rights','digest','correctionId'])assert.ok(!serialized.includes(hidden));
      const audit=await inspect(review.id);const history=(await curator.query("SELECT community.company_review_read($2,'history',$1,2,NULL,NULL) AS rows",[review.id,actor.session])).rows[0].rows;assert.equal(history.length,2);const anchor=history[1];assert.ok((await curator.query("SELECT community.company_review_read($4,'history',$1,2,$2,$3) AS rows",[review.id,anchor.created_at,anchor.id,actor.session])).rows[0].rows.every((e:{id:string})=>!history.some((h:{id:string})=>h.id===e.id)));assert.ok(audit.history.some((e:{action:string})=>e.action==='approve'));assert.ok(audit.history.some((e:{action:string})=>e.action==='publish'));assert.ok(audit.record.decided_at);
      await assert.rejects(owner.query("UPDATE identity.company_review_events SET reason='forged' WHERE entity_id=$1",[review.id]),hasCode('42501'));
    });
    await reviewTests.test('duplicate correction intake is bounded, private, and decisions cannot close unapplied changes',async()=>{
      const body={companyId:company,category:'website',sourceUrl:'https://synthetic-source.example/about',reason:'PRIVATE-CORRECTION-CONTEXT'};
      const results=await Promise.all([run('correction',body),run('correction',body,randomUUID(),other)]);assert.equal(results[0].id,results[1].id);const correction=results[0];
      await assert.rejects(run('accept-correction',{id:correction.id,version:0,reviewId:null}),hasCode('22023'));await assert.rejects(run('correction',{...body,email:'private@example.test'}),hasCode('22023'));
      const update=draft(proposal.proposed.slug,company,(await owner.query('SELECT community.company_for_review($1) AS c',[proposal.proposed.slug])).rows[0].c.version,correction.id);update.rights.status='minimal_facts_only';update.proposed.website='https://synthetic-corrected.example/';let changed=await run('save',update);changed=await run('submit',{id:changed.id,version:changed.version});changed=await run('approve',{id:changed.id,version:changed.version});changed=await run('publish',{id:changed.id,version:changed.version,confirmation:'PUBLISH'});
      assert.equal((await run('accept-correction',{id:correction.id,version:0,reviewId:changed.id})).state,'accepted');assert.ok(!JSON.stringify(await publicCompany(proposal.proposed.slug,'test')).includes('PRIVATE-CORRECTION-CONTEXT'));
      const another=await run('correction',{...body,category:'outdated',reason:'Synthetic pending disagreement'});const decisions=await Promise.allSettled([run('reject-correction',{id:another.id,version:0,reviewId:null}),run('reject-correction',{id:another.id,version:0,reviewId:null},randomUUID(),other)]);assert.equal(decisions.filter(x=>x.status==='fulfilled').length,1);assert.equal((decisions.find(x=>x.status==='rejected') as PromiseRejectedResult).reason.code,'UL409');
    });
    await reviewTests.test('correction abuse limits serialize and duplicate retries do not consume quota',async()=>{
      await owner.query('DELETE FROM identity.company_review_limits');for(let i=0;i<30;i++)await run('correction',{companyId:company,category:'incorrect',sourceUrl:'https://synthetic-source.example/',reason:`Synthetic intake boundary ${i}`});
      await run('correction',{companyId:company,category:'incorrect',sourceUrl:'https://synthetic-source.example/',reason:'Synthetic intake boundary 0'});await assert.rejects(run('correction',{companyId:company,category:'incorrect',sourceUrl:'https://synthetic-source.example/',reason:'Synthetic excess request'}),hasCode('UL429'));
    });
    await reviewTests.test('source expiry and legacy edits cannot expose unapproved facts or accept new company links',async()=>{
      await owner.query('UPDATE community.companies SET review_expires_at=clock_timestamp() WHERE id=$1',[company]);assert.equal(await publicCompany(proposal.proposed.slug,'test'),null);assert.equal((await discover(new URLSearchParams({q:'source workflow',type:'companies'}),'test')).results.length,0);
      assert.equal((await content.query('SELECT count(*)::int AS n FROM community.companies WHERE id=$1',[company])).rows[0].n,0);
      await approveSyntheticCompany(curator,proposal.proposed.slug);const current=(await owner.query('SELECT community.company_for_review($1) AS c',[proposal.proposed.slug])).rows[0].c;const fields={...current};delete fields.id;delete fields.version;
      await owner.query('SELECT * FROM community.curate_company($1,$2,$3)',[company,JSON.stringify({...fields,description:'Synthetic unapproved edit'}),current.version]);assert.equal(await publicCompany(proposal.proposed.slug,'test'),null);
      const due=(await curator.query("SELECT community.company_review_read($1,'due',NULL,50,NULL,NULL) AS rows",[actor.session])).rows[0].rows;assert.ok(due.some((x:{id:string})=>x.id===company));
    });
    await reviewTests.test('competing source decisions and intervening company edits cannot overwrite one another',async()=>{
      const candidate=draft('synthetic-competing-source');candidate.rights.status='minimal_facts_only';let r=await run('save',candidate);r=await run('submit',{id:r.id,version:r.version});
      const race=await Promise.allSettled([run('approve',{id:r.id,version:r.version}),run('reject',{id:r.id,version:r.version},randomUUID(),other)]);assert.equal(race.filter(x=>x.status==='fulfilled').length,1);assert.equal((race.find(x=>x.status==='rejected') as PromiseRejectedResult).reason.code,'UL409');
      const current=(await owner.query('SELECT community.company_for_review($1) AS c',[proposal.proposed.slug])).rows[0].c;const pending=draft(proposal.proposed.slug,company,current.version);pending.rights.status='minimal_facts_only';r=await run('save',pending);r=await run('submit',{id:r.id,version:r.version});r=await run('approve',{id:r.id,version:r.version});
      const fields={...current};delete fields.id;delete fields.version;await owner.query('SELECT * FROM community.curate_company($1,$2,$3)',[company,JSON.stringify({...fields,description:'Synthetic newer factual edit'}),current.version]);
      await assert.rejects(run('publish',{id:r.id,version:r.version,confirmation:'PUBLISH'}),hasCode('UL409'));assert.equal((await inspect(r.id)).record.published_at,null);
      const rejected=draft('synthetic-rejected-source');let no=await run('save',rejected);no=await run('submit',{id:no.id,version:no.version});no=await run('reject',{id:no.id,version:no.version,reason:'Synthetic source rights not established'});assert.equal((await inspect(no.id)).record.state,'rejected');await assert.rejects(run('publish',{id:no.id,version:no.version,confirmation:'PUBLISH'}),hasCode('42501'));
    });
    await reviewTests.test('unchanged publications advance company generation and stale approvals cannot overwrite or flag newer decisions',async()=>{
      const item=draft('synthetic-publication-generation');item.rights.status='minimal_facts_only';const created=(await owner.query('SELECT * FROM community.curate_company(NULL,$1,0)',[JSON.stringify(item.proposed)])).rows[0];item.companyId=created.id;
      async function ready(input:typeof item){let r=await run('save',input);r=await run('submit',{id:r.id,version:r.version});return run('approve',{id:r.id,version:r.version});}
      let first=await ready(item);const stale=await ready({...item,proposed:{...item.proposed,website:'https://synthetic-stale.example/'}});first=await run('publish',{id:first.id,version:first.version,confirmation:'PUBLISH'});
      await assert.rejects(run('publish',{id:stale.id,version:stale.version,confirmation:'PUBLISH'}),hasCode('UL409'));
      const current=(await owner.query('SELECT community.company_for_review($1) AS c',[item.proposed.slug])).rows[0].c;assert.ok(current.version>0);
      let newer=await ready({...item,companyVersion:current.version});newer=await run('publish',{id:newer.id,version:newer.version,confirmation:'PUBLISH'});await run('rereview',{id:first.id,version:first.version});assert.ok(await publicCompany(item.proposed.slug,'test'));
      await run('rereview',{id:newer.id,version:newer.version});assert.equal(await publicCompany(item.proposed.slug,'test'),null);
    });
    await reviewTests.test('runtime roles cannot approve, inspect private reviews, forge audits or bypass retention',async()=>{
      for(const access of ['content','identity','auth','onboarding','writer','safety','moderation','lifecycle','retention'] as const){const db=new Client({connectionString:databaseUrl('test',access)});await db.connect();try{for(const sql of ["SELECT community.company_review_command('approve','{}',gen_random_uuid())","SELECT community.company_review_read('reviews',NULL,20,NULL,NULL)",'SELECT * FROM identity.company_corrections','SELECT * FROM identity.company_reviews','SELECT * FROM identity.company_review_events',"SELECT identity.company_review_cleanup(1,false,now())"])await assert.rejects(db.query(sql),hasCode('42501'));}finally{await db.end();}}
      const names=(await owner.query("SELECT column_name FROM information_schema.columns WHERE table_schema='identity' AND table_name IN('company_reviews','company_corrections','company_review_events')")).rows.map(r=>r.column_name);for(const key of ['account_id','email','session_id','password','reporter_id','submitter_id'])assert.ok(!names.includes(key));
    });
    await reviewTests.test('retention uses controlled boundaries, read-only previews and idempotent bounded cleanup',async()=>{
      const now=(await owner.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;const id=(await owner.query("UPDATE identity.company_corrections SET closed_at=$1::timestamptz-interval '90 days',state='rejected' WHERE id=(SELECT id FROM identity.company_corrections WHERE state='pending' LIMIT 1) RETURNING id",[now])).rows[0].id;
      const before=(await owner.query('SELECT identity.company_review_cleanup(1,true,$1) AS n',[now])).rows[0].n;assert.equal(before.expiredCompanyCorrections,1);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.company_corrections WHERE id=$1',[id])).rows[0].n,1);
      await owner.query('BEGIN READ ONLY');try{assert.equal((await owner.query('SELECT identity.company_review_cleanup(1,true,$1) AS n',[now])).rows[0].n.expiredCompanyCorrections,1);}finally{await owner.query('ROLLBACK');}
      assert.equal((await owner.query('SELECT identity.company_review_cleanup(1,false,$1) AS n',[now])).rows[0].n.expiredCompanyCorrections,1);assert.equal((await owner.query('SELECT identity.company_review_cleanup(1,false,$1) AS n',[now])).rows[0].n.expiredCompanyCorrections,0);
      const discarded=await run('save',draft('synthetic-old-review-retention'));await owner.query("UPDATE identity.company_reviews SET updated_at=$1::timestamptz-interval '365 days' WHERE id=$2",[now,discarded.id]);
      const eventId=randomUUID();await owner.query(`INSERT INTO identity.company_review_events(id,entity_kind,entity_id,action,version,operator_ref,principal,reason,created_at) VALUES($1,'review',$2,'synthetic_old_event',0,'SYNTHETIC-TEST','${databaseName("test")}_owner','Synthetic controlled-clock retention fixture',$3::timestamptz-interval '365 days')`,[eventId,discarded.id,now]);
      await owner.query("INSERT INTO identity.company_review_requests(request_id,digest,result,created_at) VALUES($1,repeat('0',64),'{}',$2::timestamptz-interval '24 hours')",[randomUUID(),now]);await owner.query("UPDATE identity.company_review_limits SET window_started_at=$1::timestamptz-interval '24 hours'",[now]);
      const preview=(await owner.query('SELECT identity.company_review_cleanup(10,true,$1) AS n',[now])).rows[0].n;assert.equal(preview.expiredCompanyReviews,1);assert.equal(preview.expiredCompanyReviewEvents,1);assert.equal(preview.expiredCompanyReviewReceipts,1);assert.equal(preview.expiredCompanyReviewCounters,1);
      const applied=(await owner.query('SELECT identity.company_review_cleanup(10,false,$1) AS n',[now])).rows[0].n;assert.deepEqual(applied,preview);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.company_review_events WHERE id=$1',[eventId])).rows[0].n,0);
      assert.ok(Object.values((await owner.query('SELECT identity.company_review_cleanup(10,false,$1) AS n',[now])).rows[0].n).every(n=>n===0));

    });
  });

  await t.test('individual curator capabilities and privacy redaction', async ct => {
    const a=await syntheticCurator(owner),b=await syntheticCurator(owner);
    const curator=new Client({connectionString:databaseUrl('test','curator')});await curator.connect();
    ct.after(async()=>{await a.cleanup();await b.cleanup();await curator.end();});
    const run=async(actor:typeof a,action:string,payload:object,key=randomUUID())=>(await curator.query('SELECT community.company_review_command($1,$2,0,$3,$4,$5) AS result',[actor.session,actor.credential,action,JSON.stringify({operatorRef:'SYNTHETIC-INDIVIDUAL',reason:'Synthetic private reviewer note',...(action==='approve'?{confirmation:'APPROVE'}:{}),...payload}),key])).rows[0].result;
    const fields=companyFields('synthetic-individual-curators');const evidence=Object.fromEntries(['name','website','industry','description','aliases'].map(field=>[field,{url:fields.sourceUrl,checkedAt:fields.reviewedAt,sourceType:'official_site',locator:'Synthetic private evidence note'}]));
    let review=await run(a,'save',{id:null,version:0,companyId:null,companyVersion:0,correctionId:null,proposed:fields,provenance:evidence,rights:{status:'minimal_facts_only',basis:'Synthetic private usage note',referenceUrl:null}});
    await ct.test('shared credentials, forged sessions and self-assignment cannot authorize decisions',async()=>{
      await assert.rejects(curator.query("SELECT community.company_review_command('approve','{}',gen_random_uuid())"),hasCode('42501'));
      await assert.rejects(curator.query("SELECT community.company_review_read('reviews',NULL,10,NULL,NULL)"),hasCode('42501'));
      await assert.rejects(curator.query("SELECT community.company_review_read($1,'reviews',NULL,10,NULL,NULL)",[randomUUID()]),hasCode('42501'));
      await assert.rejects(curator.query("SELECT identity.set_company_curator($1,true,'FORGED-SELF-GRANT')",[a.profile]),hasCode('42501'));
      await assert.rejects(curator.query('SELECT * FROM identity.company_curators'),hasCode('42501'));
      await assert.rejects(curator.query('SELECT community.company_review_command($1,$2,99,$3,$4,$5)',[a.session,a.credential,'submit',JSON.stringify({id:review.id,version:review.version,operatorRef:'FORGED',reason:'Synthetic credential forgery'}),randomUUID()]),hasCode('UL409'));
    });
    await ct.test('attribution comes from the session; revoked approvers cannot publish and concurrent publication has one result',async()=>{
      review=await run(a,'submit',{id:review.id,version:review.version});review=await run(a,'approve',{id:review.id,version:review.version});
      const key=randomUUID();await assert.rejects(run(b,'publish',{id:review.id,version:review.version,confirmation:'PUBLISH',operatorId:a.operator},key),hasCode('22023'));
      await owner.query("SELECT identity.set_company_curator($1,false,'SYNTHETIC-REVOKE')",[a.profile]);
      await assert.rejects(run(b,'publish',{id:review.id,version:review.version,confirmation:'PUBLISH'}),hasCode('42501'));
      await owner.query("SELECT identity.set_company_curator($1,true,'SYNTHETIC-REGRANT')",[a.profile]);
      const second=new Client({connectionString:databaseUrl('test','curator')});await second.connect();try{
        const key=randomUUID(),payload={id:review.id,version:review.version,confirmation:'PUBLISH'};
        const first=run(b,'publish',payload,key);const repeated=second.query('SELECT community.company_review_command($1,$2,0,$3,$4,$5) AS result',[b.session,b.credential,'publish',JSON.stringify({operatorRef:'SYNTHETIC-INDIVIDUAL',reason:'Synthetic private reviewer note',...payload}),key]);
        const results=await Promise.all([first,repeated]);assert.deepEqual(results[0],results[1].rows[0].result);await assert.rejects(run(a,'publish',payload,key),hasCode('UL409'));review=results[0];
      }finally{await second.end();}
      const row=(await owner.query('SELECT approved_by,published_by FROM identity.company_reviews WHERE id=$1',[review.id])).rows[0];assert.equal(row.approved_by,a.operator);assert.equal(row.published_by,b.operator);
      const events=(await owner.query("SELECT action,operator_id FROM identity.company_review_events WHERE entity_id=$1 AND action IN('approve','publish') ORDER BY created_at",[review.id])).rows;assert.deepEqual(events.map(e=>e.operator_id),[a.operator,b.operator]);
      assert.ok(!JSON.stringify(await publicCompany(fields.slug,'test')).includes(a.operator));
    });
    await ct.test('redaction removes sensitive note copies and fingerprints without rewriting decisions; replay is safe',async()=>{
      const before=(await owner.query('SELECT decided_at,published_at,state FROM identity.company_reviews WHERE id=$1',[review.id])).rows[0];
      const key=randomUUID();const redact=()=>curator.query("SELECT community.company_review_redact($1,$2,0,'review',$3,$4,$5) AS result",[b.session,b.credential,review.id,review.version,key]);
      const first=(await redact()).rows[0].result;assert.deepEqual((await redact()).rows[0].result,first);
      const after=(await owner.query('SELECT decided_at,published_at,state,rights,provenance FROM identity.company_reviews WHERE id=$1',[review.id])).rows[0];assert.deepEqual({decided_at:after.decided_at,published_at:after.published_at,state:after.state},before);assert.ok(!JSON.stringify(after).includes('Synthetic private'));
      const events=(await owner.query('SELECT * FROM identity.company_review_events WHERE entity_id=$1',[review.id])).rows;assert.ok(events.some(e=>e.action==='approve'));assert.ok(events.some(e=>e.action==='privacy_redacted'));assert.ok(!JSON.stringify(events).includes('Synthetic private reviewer note'));
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.company_review_requests WHERE result->>'id'=$1",[review.id])).rows[0].n,1);
      assert.equal(await publicCompany(fields.slug,'test'),null);
      await owner.query('BEGIN');try{await owner.query("SELECT set_config('unlinked.company_redaction','on',true)");await assert.rejects(owner.query("UPDATE identity.company_review_events SET action='publish' WHERE entity_id=$1",[review.id]),hasCode('42501'));}finally{await owner.query('ROLLBACK');}
      const event=(await owner.query("SELECT id,version,action,created_at FROM identity.company_review_events WHERE entity_id=$1 AND action='privacy_redacted' ORDER BY created_at DESC LIMIT 1",[review.id])).rows[0];
      await curator.query("SELECT community.company_review_redact($1,$2,0,'event',$3,$4,$5)",[b.session,b.credential,event.id,event.version,randomUUID()]);
      const preserved=(await owner.query('SELECT id,version,action,created_at FROM identity.company_review_events WHERE id=$1',[event.id])).rows[0];assert.deepEqual(preserved,event);
      await owner.query('DELETE FROM identity.company_review_limits');
      const correction=await run(b,'correction',{companyId:review.companyId,category:'incorrect',sourceUrl:'https://synthetic-private.example/',reason:'Synthetic sensitive correction context'});
      await curator.query("SELECT community.company_review_redact($1,$2,0,'correction',$3,0,$4)",[b.session,b.credential,correction.id,randomUUID()]);
      const scrubbed=(await owner.query('SELECT reason,source_url,version FROM identity.company_corrections WHERE id=$1',[correction.id])).rows[0];assert.equal(scrubbed.reason,'[privacy redacted]');assert.equal(scrubbed.source_url,'https://redacted.invalid/');assert.equal(scrubbed.version,1);
    });
    await ct.test('expiration, revocation and account deletion unlink operator identity atomically; retention is bounded',async()=>{
      await owner.query("UPDATE identity.auth_sessions SET created_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[a.session]);
      await assert.rejects(curator.query('SELECT * FROM community.company_curator_attempt($1)',[a.session]),hasCode('UL412'));
      await owner.query("UPDATE identity.auth_sessions SET created_at=clock_timestamp(),expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[a.session]);
      await assert.rejects(curator.query("SELECT community.company_review_read($1,'reviews',NULL,10,NULL,NULL)",[a.session]),hasCode('42501'));
      await owner.query('SELECT identity.purge_account($1,clock_timestamp())',[a.account]);
      const row=(await owner.query('SELECT account_id,enabled FROM identity.company_curators WHERE id=$1',[a.operator])).rows[0];assert.deepEqual(row,{account_id:null,enabled:false});
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.company_review_events WHERE operator_id=$1 AND action='approve'",[a.operator])).rows[0].n,1);
      const now=(await owner.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;await owner.query("UPDATE identity.company_curators SET revoked_at=$1::timestamptz-interval '365 days' WHERE id=$2",[now,a.operator]);
      const preview=(await owner.query('SELECT identity.company_review_cleanup(1,true,$1) AS result',[now])).rows[0].result;assert.equal(preview.expiredCompanyCurators,1);
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.company_curators WHERE id=$1',[a.operator])).rows[0].n,1);
      assert.equal((await owner.query('SELECT identity.company_review_cleanup(1,false,$1) AS result',[now])).rows[0].result.expiredCompanyCurators,1);
      assert.equal((await owner.query('SELECT identity.company_review_cleanup(1,false,$1) AS result',[now])).rows[0].result.expiredCompanyCurators,0);
    });
  });

});
