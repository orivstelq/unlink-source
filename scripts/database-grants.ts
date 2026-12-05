import type { Client } from "pg";
import { connectManagedOwner, managedConnection, verifyManagedMigrations } from "./managed-database";

// Reused for normal provisioning and isolated restore role rebinding.
export async function applyDatabaseGrants(client: Client, database: string) {
  if (!/^(unlinked_dev|unlinked_test|unlinked_restore_drill_[a-f0-9]{12}|unlinked_rehearsal_[a-f0-9]{12}_(dev|test))$/.test(database)) throw new Error("Unrecognized grant target");
  await applyGrants(client, database, true);
}

export async function applyManagedDatabaseGrants() {
  const connection = managedConnection();
  const client = await connectManagedOwner(connection);
  try {
    await verifyManagedMigrations(client);
    await applyGrants(client, connection.database, false);
  } finally {
    await client.end();
  }
}

async function applyGrants(client: Client, database: string, enableMaintenanceRoles: boolean) {
  const actual = (await client.query("SELECT current_database() AS database,current_user AS role,session_user AS login,(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AS owner")).rows[0];
  if (actual.database !== database || actual.role !== `${database}_owner` || actual.login !== actual.role || actual.owner !== actual.role) throw new Error("Grant target/owner mismatch");
  const content = `${database}_content`;
  const identity = `${database}_identity`;
  const auth = `${database}_auth`;
  const onboarding = `${database}_onboarding`;
  const writer = `${database}_writer`;
  const safety = `${database}_safety`;
  const moderation = `${database}_moderation`;
  const lifecycle = `${database}_lifecycle`;
  const retention = `${database}_retention`;
  const curator = `${database}_curator`;
  const insider = `${database}_insider`;
  const mediaworker = `${database}_mediaworker`;
  const activation = `${database}_activation`;
  const runtimeRoles = [activation, mediaworker, insider, content, identity, auth, onboarding, writer, safety, moderation, lifecycle, retention, curator].map((role) => `"${role}"`).join(", ");
  await client.query("BEGIN");
  await client.query(`REVOKE ALL ON SCHEMA public, community, identity, verification, insider FROM PUBLIC`);
  // Logical restores with --no-acl recreate PostgreSQL's default PUBLIC function execution.
  await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA community, identity, verification, insider FROM PUBLIC`);
  await client.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA community, identity, verification, insider FROM PUBLIC`);
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA community, identity, verification, insider REVOKE ALL ON TABLES FROM PUBLIC`);
  // --no-acl logical restores omit default ACLs as well as existing object ACLs.
  // Re-establish migration 068 for the actual fresh restore/function owner.
  await client.query(`ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`);
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public, community, identity, verification, insider REVOKE ALL ON FUNCTIONS FROM PUBLIC`);
  await client.query(`REVOKE ALL ON SCHEMA community, identity, verification, insider FROM ${runtimeRoles}`);
  await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA community, identity, verification, insider FROM ${runtimeRoles}`);
  await client.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA community, identity, verification, insider FROM ${runtimeRoles}`);
  await client.query(`GRANT USAGE ON SCHEMA community TO "${content}"`);
  await client.query(`GRANT SELECT ON community.profiles, community.rooms, community.posts, community.companies, community.interview_experiences,community.structured_posts TO "${content}"`);
  await client.query(`GRANT SELECT ON community.fields,community.room_fields TO "${content}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.search_posts_in_field(text,text,timestamptz,uuid,integer) TO "${content}"`);
  await client.query(`GRANT USAGE ON SCHEMA identity TO "${identity}"`);
  await client.query(`GRANT SELECT, INSERT, UPDATE ON identity.accounts, identity.account_profiles TO "${identity}"`);
  await client.query(`GRANT USAGE ON SCHEMA identity TO "${auth}", "${onboarding}"`);
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON identity.accounts, identity.auth_credentials, identity.auth_sessions, identity.auth_verification_tokens, identity.auth_rate_limits TO "${auth}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION identity.complete_onboarding(uuid, text), identity.current_public_profile(uuid) TO "${onboarding}"`);
  await client.query(`GRANT USAGE ON SCHEMA community TO "${writer}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.publish_post(uuid, text, text, text, uuid) TO "${writer}"`);
  await client.query(`GRANT USAGE ON SCHEMA community TO "${safety}", "${moderation}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.report_post(uuid,uuid,text,text), community.delete_own_post(uuid,uuid), community.own_posts(uuid,timestamptz,uuid,integer) TO "${safety}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.moderation_access(uuid), community.moderation_page(uuid,text,timestamptz,uuid,integer), community.moderation_review(uuid,uuid), community.moderate_post(uuid,uuid,text,integer,uuid) TO "${moderation}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION identity.email_available(text) TO "${auth}"`);
  await client.query(`REVOKE DELETE ON identity.accounts FROM "${auth}"`);
  await client.query(`GRANT USAGE ON SCHEMA identity TO "${lifecycle}"`);
  if (enableMaintenanceRoles) await client.query(`GRANT USAGE ON SCHEMA identity TO "${retention}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION identity.deletion_attempt(uuid), identity.complete_account_deletion(uuid,uuid,integer,uuid,text), identity.deletion_completed(uuid,text) TO "${lifecycle}"`);
  if (enableMaintenanceRoles) await client.query(`GRANT EXECUTE ON FUNCTION identity.run_retention(integer,boolean,text) TO "${retention}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.public_item_visible(uuid), community.item_totals(uuid[]), community.reply_page(uuid,timestamptz,uuid,integer) TO "${content}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.publish_reply(uuid,uuid,uuid,text,uuid), community.set_like(uuid,uuid,boolean), community.set_saved(uuid,uuid,boolean) TO "${writer}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.viewer_interactions(uuid,uuid[]), community.saved_page(uuid,timestamptz,uuid,integer) TO "${safety}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.own_profile(uuid) TO "${safety}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.own_fields(uuid),community.following_rooms(uuid,text,text,uuid,integer,integer) TO "${safety}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.set_fields(uuid,uuid[],integer) TO "${writer}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.update_public_profile(uuid,text,text,integer) TO "${writer}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.search_posts(text,timestamptz,uuid,integer) TO "${content}"`);
  await client.query(`GRANT USAGE ON SCHEMA community TO "${curator}"`);
  await client.query(`GRANT USAGE ON SCHEMA community TO "${activation}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.room_operator_read(uuid,uuid,text,timestamptz,uuid,integer),community.room_operator_attempt(uuid),community.room_operator_command(uuid,uuid,integer,text,jsonb,uuid) TO "${activation}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.company_curator_attempt(uuid),community.company_review_command(uuid,uuid,integer,text,jsonb,uuid),community.company_review_read(uuid,text,uuid,integer,timestamptz,uuid),community.company_review_redact(uuid,uuid,integer,text,uuid,integer,uuid) TO "${curator}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.company_public_sources(uuid),community.company_page(text,timestamptz,uuid,integer) TO "${content}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.publish_post(uuid,text,text,text,uuid,text) TO "${writer}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.publish_interview(uuid,jsonb,uuid) TO "${writer}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.interview_page(text,text,text,text,text,timestamptz,uuid,integer) TO "${content}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.own_interview(uuid,uuid) TO "${safety}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.edit_interview(uuid,uuid,jsonb,integer,uuid) TO "${writer}"`);
  await client.query(`GRANT USAGE ON SCHEMA insider TO "${insider}", "${moderation}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION insider.read(uuid,text,uuid,text,uuid,integer),insider.mutate(uuid,text,uuid,jsonb,uuid) TO "${insider}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION insider.review(uuid,uuid,uuid,integer),insider.moderate(uuid,uuid,text,integer,uuid) TO "${moderation}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.fail_image(uuid,uuid),community.own_image(uuid,uuid),community.begin_image(uuid,uuid,text),community.finish_image(uuid,uuid,integer,integer,integer),community.discard_image(uuid,uuid),community.publish_image_post(uuid,text,text,text,uuid,text,jsonb) TO "${writer}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.post_images(uuid[]),community.public_image(uuid) TO "${content}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.review_images(uuid,uuid),community.review_image(uuid,uuid) TO "${moderation}"`);
  if (enableMaintenanceRoles) {
    await client.query(`GRANT EXECUTE ON FUNCTION identity.image_cleanup(integer,boolean,uuid) TO "${retention}"`);
    await client.query(`GRANT USAGE ON SCHEMA community TO "${mediaworker}"`);
    await client.query(`GRANT EXECUTE ON FUNCTION community.claim_video(),community.finish_video(uuid,uuid,jsonb),community.fail_video(uuid,uuid,boolean),community.recover_videos(integer),community.video_garbage(integer,uuid) TO "${mediaworker}"`);
  }
  await client.query(`GRANT EXECUTE ON FUNCTION community.begin_video(uuid,uuid,text,integer,text,text),community.queue_video(uuid,uuid),community.video_status(uuid,uuid),community.publish_media_post(uuid,text,text,text,uuid,text,jsonb),community.own_video(uuid,uuid,text) TO "${writer}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.post_attachments(uuid[]),community.public_video(uuid,text) TO "${content}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.review_attachments(uuid,uuid),community.review_video(uuid,uuid,text) TO "${moderation}"`);
  if (enableMaintenanceRoles) await client.query(`GRANT EXECUTE ON FUNCTION identity.video_cleanup(integer,boolean,uuid) TO "${retention}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.publish_structured(uuid,jsonb,uuid),community.edit_structured(uuid,uuid,jsonb,integer,uuid) TO "${writer}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.own_structured(uuid,uuid) TO "${safety}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.structured_page(text,text,text,text,timestamptz,uuid,integer) TO "${content}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.own_shelves(uuid),community.career_saved_page(uuid,uuid,timestamptz,uuid,integer) TO "${safety}"`);
  await client.query(`GRANT EXECUTE ON FUNCTION community.shelf_command(uuid,text,uuid,jsonb,integer,uuid) TO "${writer}"`);
  // The approved managed baseline and historical restore kits can predate migration 069.
  if (enableMaintenanceRoles && (await client.query("SELECT to_regclass('community.pulse_polls') IS NOT NULL AS installed")).rows[0].installed) {
    await client.query(`GRANT EXECUTE ON FUNCTION community.story_page(text,timestamptz,uuid,integer) TO "${content}"`);
    await client.query(`GRANT EXECUTE ON FUNCTION community.publish_story(uuid,text,text,text,text,uuid),community.pulse_vote(uuid,uuid,integer) TO "${writer}"`);
    await client.query(`GRANT EXECUTE ON FUNCTION community.pulse_read(uuid,date,boolean) TO "${safety}"`);
    await client.query(`GRANT EXECUTE ON FUNCTION community.pulse_admin_list(uuid,date),community.pulse_manage(uuid,date,integer,text,text[]) TO "${moderation}"`);
  }
  if (enableMaintenanceRoles && (await client.query("SELECT to_regclass('community.open_loops') IS NOT NULL AS installed")).rows[0].installed) {
    await client.query(`GRANT EXECUTE ON FUNCTION community.read_loop(uuid),community.public_discussion_discovery(text) TO "${content}"`);
    await client.query(`GRANT EXECUTE ON FUNCTION community.discussion_following(uuid,uuid),community.discussion_inbox(uuid),community.member_discussion_discovery(uuid) TO "${safety}"`);
    await client.query(`GRANT EXECUTE ON FUNCTION community.update_loop(uuid,uuid,text,text,integer),community.set_discussion_follow(uuid,uuid,boolean),community.read_discussion_notice(uuid,uuid,integer) TO "${writer}"`);
    await client.query(`GRANT EXECUTE ON FUNCTION community.review_loop(uuid,uuid) TO "${moderation}"`);
  }
  if (enableMaintenanceRoles && (await client.query("SELECT to_regclass('community.weekly_reveals') IS NOT NULL AS installed")).rows[0].installed) {
    await client.query(`GRANT EXECUTE ON FUNCTION community.weekly_reveal_members(uuid,date,date) TO "${safety}"`);
    await client.query(`GRANT EXECUTE ON FUNCTION community.weekly_reveal_visit(uuid,date,boolean) TO "${writer}"`);
    await client.query(`GRANT EXECUTE ON FUNCTION community.weekly_reveal_manage(uuid,text,date,integer,date,text[],uuid[]),
      community.weekly_reveal_preview(uuid,date,date),community.weekly_reveal_candidates(uuid,date),community.weekly_reveal_metrics(uuid,date) TO "${moderation}"`);
  }
  await client.query("COMMIT");
}
