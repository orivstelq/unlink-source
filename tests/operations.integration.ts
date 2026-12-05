import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { Client } from "pg";
import { applyDatabaseGrants } from "../scripts/database-grants";
import { databaseName, databaseUrl } from "../scripts/database-env";
import type { RetentionStatus, RetentionResult } from "../src/lib/retention-status";

test("retention operator runs dry, applies bounded cleanup, records health, denies concurrency and redacts failures", { timeout: 60000 }, async () => {
  const owner = new Client({ connectionString: databaseUrl("test", "owner") });
  const directory = await mkdtemp(resolve(".tmp/retention-status-test-")); const file = join(directory, "status.json");
  let account: string | undefined;let profile:string|undefined;let post:string|undefined;
  function job(args: string[] = [], environment: NodeJS.ProcessEnv = process.env) {
    return spawnSync(process.execPath, ["--import", "tsx", "scripts/retention-job.ts", "test", `--status-file=${file}`, ...args], { env: environment, encoding: "utf8", timeout: 45000 });
  }
  try {
    await owner.connect();
    assert.deepEqual((await owner.query("SELECT current_database() AS database,current_user AS role")).rows[0], { database: `${databaseName("test")}`, role: `${databaseName("test")}_owner` });
    assert.equal((await owner.query("SELECT pg_try_advisory_lock(1936617316,1701737590) AS locked")).rows[0].locked, true);
    assert.equal((await owner.query("SELECT count(*)::integer AS n FROM identity.accounts")).rows[0].n, 0);
    await assert.rejects(applyDatabaseGrants(owner, `${databaseName("development")}`), /Grant target\/owner mismatch/);
    await applyDatabaseGrants(owner, `${databaseName("test")}`);
    account = (await owner.query("INSERT INTO identity.accounts(auth_provider,auth_subject) VALUES('operations-test',$1) RETURNING id", [randomUUID()])).rows[0].id;
    await owner.query("INSERT INTO identity.post_submissions(account_id,request_id,payload_hash,created_at,expires_at) VALUES($1,gen_random_uuid(),repeat('0',64),now()-interval '2 days',now()-interval '1 day')", [account]);
    profile=(await owner.query("INSERT INTO community.profiles(username,username_normalized) VALUES('synthetic_ops_fixture','synthetic_ops_fixture') RETURNING id")).rows[0].id;
    post=(await owner.query("INSERT INTO community.posts(profile_id,room_id,title,body) SELECT $1,id,'Synthetic retained interview','Synthetic operator retention fixture' FROM community.rooms WHERE slug='waiting-room' RETURNING id",[profile])).rows[0].id;
    await owner.query("INSERT INTO identity.interview_report_evidence(post_id,revision,source,title,narrative,metadata,created_at,expires_at) VALUES($1,0,'report_capture','Synthetic evidence','Synthetic expired operator evidence','{}',clock_timestamp()-interval '92 days',clock_timestamp()-interval '2 days')",[post]);
    await owner.query("INSERT INTO identity.interview_edit_requests(account_id,request_id,post_id,payload_hash,expected_revision,applied_revision,changed,created_at,expires_at) VALUES($1,gen_random_uuid(),$2,repeat('0',64),0,1,true,clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day')",[account,post]);
    let result = job(); assert.equal(result.status, 0);
    let output = JSON.parse(result.stdout) as RetentionResult; assert.equal(output.dryRun, true); assert.ok(output.durationMs >= 0); assert.equal(output.counts.expiredPostReceipts, 1);assert.equal(output.counts.expiredInterviewEvidence,1);assert.equal(output.counts.expiredInterviewEditReceipts,1);
    assert.equal((await owner.query("SELECT count(*)::integer AS n FROM identity.post_submissions WHERE account_id=$1", [account])).rows[0].n, 1);
    for(const table of ['interview_report_evidence','interview_edit_requests'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM identity.${table} WHERE post_id=$1`,[post])).rows[0].n,1);
    let status = JSON.parse(await readFile(file, "utf8")) as RetentionStatus; assert.equal(status.lastApplySuccess, null);
    assert.equal(job(["--check", "--max-age-seconds=3600"]).status, 1);
    result = job(["--apply", "--limit=1", "--max-batches=2"]); assert.equal(result.status, 0); output = JSON.parse(result.stdout); assert.equal(output.dryRun, false); assert.equal(output.counts.expiredPostReceipts, 1);assert.equal(output.counts.expiredInterviewEvidence,1);assert.equal(output.counts.expiredInterviewEditReceipts,1); assert.ok(output.batches <= 2);
    assert.equal((await owner.query("SELECT count(*)::integer AS n FROM identity.post_submissions WHERE account_id=$1", [account])).rows[0].n, 0);
    for(const table of ['interview_report_evidence','interview_edit_requests'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM identity.${table} WHERE post_id=$1`,[post])).rows[0].n,0);
    assert.equal(job(["--check", "--max-age-seconds=3600"]).status, 0);
    assert.equal(job(["--apply"]).status, 0);
    status = JSON.parse(await readFile(file, "utf8")); const success = status.lastApplySuccess; assert.ok(success);
    await owner.query("SELECT pg_advisory_lock(1936617316,1701737589)");
    try { assert.equal(job(["--apply"]).status, 75); } finally { await owner.query("SELECT pg_advisory_unlock(1936617316,1701737589)"); }
    status = JSON.parse(await readFile(file, "utf8")); assert.equal(status.lastRun.status, "busy"); assert.equal(status.lastApplySuccess, success);
    assert.equal(job(["--check", "--max-age-seconds=3600"]).status, 1);
    await writeFile(`${file}.lock`, "", { flag: "wx", mode: 0o600 }); assert.equal(job().status, 75); await rm(`${file}.lock`);
    assert.equal(job(["--force"]).status, 1);
    const socket = createServer(); await new Promise<void>((accept) => socket.listen(0, "127.0.0.1", accept));
    const address = socket.address(); assert.ok(address && typeof address !== "string");
    const bad = new URL(databaseUrl("test", "retention")); bad.password = randomUUID(); if (!process.env.UNLINKED_DATABASE_REHEARSAL) bad.port = String(address.port);
    await new Promise<void>((accept, reject) => socket.close((error) => error ? reject(error) : accept()));
    result = job(["--apply"], { ...process.env, TEST_RETENTION_DATABASE_URL: bad.toString() }); assert.equal(result.status, 1);
    assert.ok(!`${result.stdout}${result.stderr}`.includes(bad.password)); assert.ok(!`${result.stdout}${result.stderr}`.includes(bad.toString()));
    status = JSON.parse(await readFile(file, "utf8")); assert.equal(status.lastRun.status, "failed"); assert.equal(status.lastApplySuccess, success);
    assert.equal((await stat(file)).mode & 0o077, 0);
    // A stale success is detectable without running any destructive job.
    status.lastApplySuccess = "2026-01-01T00:00:00.000Z"; await writeFile(file, JSON.stringify(status), { mode: 0o600 }); assert.equal(job(["--check", "--max-age-seconds=60"]).status, 1);
    const unconfirmed = spawnSync(process.execPath, ["--import", "tsx", "scripts/restore-drill.ts"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.equal(unconfirmed.status, 1); assert.equal(JSON.parse(unconfirmed.stderr).stage, "validation");
  } finally { if(post)await owner.query("DELETE FROM community.posts WHERE id=$1",[post]);if(profile)await owner.query("DELETE FROM community.profiles WHERE id=$1",[profile]);if (account) await owner.query("DELETE FROM identity.accounts WHERE id=$1", [account]); await owner.end(); await rm(directory, { recursive: true, force: true }); }
});
