import {cleanupActivationFixtures} from '../tests/community-activation-fixtures';
import {cleanupInsiderFixtures} from '../tests/insider-fixtures';
import {cleanupCompanyReviewFixtures} from '../tests/company-fixtures';
import "dotenv/config";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { Client } from "pg";
import { browserTestOptions } from "./browser-test-options";
import { databaseUrl } from "./database-env";

process.umask(0o077);
const run = randomUUID();
const directory = resolve(`.tmp/next-http-${run}`);
const mail = `.tmp/e2e-mail-${run}`;
const media=`.tmp/media-test-${run}`;
const owner = new Client({ connectionString: databaseUrl("test", "owner") });
let locked = false;
let ready = false;
let mediaCreated=false;
try {
  const selectors = browserTestOptions(process.argv.slice(2));
  await owner.connect();
  const actual = (await owner.query("SELECT current_database() AS database,current_user AS role,pg_try_advisory_lock(1936617316,1701737590) AS locked")).rows[0];
  if (actual.database !== "unlinked_test" || actual.role !== "unlinked_test_owner" || !actual.locked) throw new Error("Exclusive dedicated test database required");
  locked = true;
  const tables = ["identity.community_operators","identity.room_proposals","identity.room_activation_events","identity.room_activation_receipts","identity.media_uploads","identity.accounts", "community.profiles", "community.posts", "identity.post_reports", "identity.moderation_events", "identity.moderator_access_events", "identity.deletion_ledger", "identity.retired_usernames", "identity.retired_emails", "community.companies", "identity.company_reviews", "identity.company_corrections", "identity.company_review_events", "insider.messages", "identity.insider_participants", "identity.insider_actions", "identity.insider_reports", "community.pulse_polls", "community.weekly_reveals", "community.weekly_reveal_items", "identity.weekly_reveal_visits"];
  for (const table of tables) if ((await owner.query(`SELECT count(*)::integer AS n FROM ${table}`)).rows[0].n !== 0) throw new Error("Test fixtures remain; run the database foundation suite first");
  ready = true;
  const socket = createServer();
  await new Promise<void>((accept) => socket.listen(0, "127.0.0.1", accept));
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("No isolated port available");
  const port = String(address.port);
  await new Promise<void>((accept, reject) => socket.close((error) => error ? reject(error) : accept()));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await mkdir(media,{mode:0o700});mediaCreated=true;
  await mkdir(mail, { recursive: true, mode: 0o700 });
  await writeFile(resolve(directory, "tsconfig.json"), JSON.stringify({ extends: "../../tsconfig.json", compilerOptions: { baseUrl: resolve(".") }, include: ["../../next-env.d.ts", "../../src/**/*.ts", "../../src/**/*.tsx"], exclude: ["../../node_modules"] }), { mode: 0o600 });
  const child = spawn(process.execPath, ["node_modules/@playwright/test/cli.js", "test", ...selectors], {
    env: { ...process.env, DEBUG: "", PWDEBUG: "", UNLINKED_E2E_DESKTOP_WEBKIT: selectors.includes("--project=desktop-webkit") ? "1" : "", UNLINKED_E2E_RUN_ID: run, UNLINKED_E2E_PORT: port, AUTH_MAIL_CAPTURE_DIR: mail,MEDIA_STORAGE_PROVIDER:"local",MEDIA_TEST_STORAGE_DIR:media,VIDEO_PROCESSING_ENABLED:"local", BETTER_AUTH_SECRET: randomBytes(48).toString("hex") }, stdio: "inherit",
  });
  const interrupt = () => child.kill("SIGTERM");
  process.once("SIGINT", interrupt); process.once("SIGTERM", interrupt);
  process.exitCode = await new Promise<number>((accept) => child.once("exit", (code) => accept(code ?? 1)));
  process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt);
} catch {
  console.error(JSON.stringify({ status: "failed", message: "Browser suite requires migrated, empty unlinked_test, exclusive access, and installed Playwright browsers. No developer server is reused." })); process.exitCode = 1;
} finally {
  try {
    if (locked && ready) {
      const accounts = (await owner.query("SELECT id,email FROM identity.accounts")).rows;
      if (accounts.some((row) => !String(row.email).startsWith(`e2e_${run.replaceAll("-", "")}_`))) throw new Error("Unknown account; cleanup refused");
      const ownedOperators=(await owner.query('SELECT id FROM identity.community_operators WHERE account_id=ANY($1::uuid[]) OR account_id IS NULL',[accounts.map(row=>row.id)])).rows.map(row=>row.id);
      const ownedProposals=(await owner.query("SELECT id FROM identity.room_proposals WHERE data->>'slug' LIKE $1",[`synthetic-e2e-${run.slice(0,8)}-%`])).rows.map(row=>row.id);
      await owner.query("BEGIN");
      try {
        for (const row of accounts) await owner.query("SELECT identity.purge_account($1,clock_timestamp())", [row.id]);
        // Initial emptiness plus the exclusive suite lock confines teardown to synthetic fixtures.
        await owner.query("ALTER TABLE identity.moderation_events DISABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events DISABLE TRIGGER audit_immutable");
        await owner.query("DELETE FROM identity.moderation_events; DELETE FROM identity.moderator_access_events");
        await owner.query("ALTER TABLE identity.moderation_events ENABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events ENABLE TRIGGER audit_immutable");
        await owner.query("DELETE FROM identity.media_uploads; DELETE FROM identity.post_reports; DELETE FROM identity.auth_rate_limits; DELETE FROM identity.deletion_ledger; DELETE FROM identity.retired_usernames; DELETE FROM identity.retired_emails");
        await owner.query("DELETE FROM community.weekly_reveals; DELETE FROM community.pulse_polls");
        await owner.query("UPDATE community.companies SET status='inactive',merged_into_id=NULL; DELETE FROM community.companies");
        await cleanupCompanyReviewFixtures(owner);
        await owner.query("COMMIT");
        await cleanupInsiderFixtures(owner,(await owner.query("SELECT id FROM insider.conversations")).rows.map(row=>row.id));
        await cleanupActivationFixtures(owner,{proposalIds:ownedProposals,operatorIds:ownedOperators});
      } catch (error) { await owner.query("ROLLBACK"); throw error; }
    }
  } catch { console.error(JSON.stringify({ status: "failed", message: "Synthetic fixture cleanup failed; inspect the isolated test database before retrying." })); process.exitCode = 1; }
  await owner.end();
  if(mediaCreated)await rm(media,{recursive:true,force:true});
  await rm(directory, { recursive: true, force: true }); await rm(mail, { recursive: true, force: true });
  await rm(resolve(".tmp/playwright-results"), { recursive: true, force: true });
}
