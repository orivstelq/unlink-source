import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encryptArchive, decryptArchive, archiveChecksum, publishPrivateArtifact } from "../scripts/backup-archive";
import { browserTestOptions } from "../scripts/browser-test-options";
import { restoreDatabaseUrl } from "../scripts/restore-target";
import { nextRetentionStatus, retentionHealth, type RetentionResult } from "../src/lib/retention-status";
test("restore target rejects live databases, ambiguous roles, remote hosts and URL options", () => {
  const value = "postgresql://unlinked_restore_drill_012345abcdef_owner:synthetic@127.0.0.1/unlinked_restore_drill_012345abcdef";
  assert.equal(restoreDatabaseUrl(value).database, "unlinked_restore_drill_012345abcdef");
  for (const wrong of [undefined, value.replaceAll("unlinked_restore_drill_012345abcdef", "unlinked_dev"), value.replaceAll("unlinked_restore_drill_012345abcdef", "unlinked_test"), value.replace("_owner:", "_auth:"), value.replace("127.0.0.1", "other.example"), `${value}?schema=identity`, `${value}#fragment`, value.replace(":synthetic@", "@")]) assert.throws(() => restoreDatabaseUrl(wrong));
});
test("archive encryption round trip authenticates contents and rejects changed archives or wrong keys", async () => {
  const directory = await mkdtemp(join(tmpdir(), "unlinked-encryption-test-"));
  try {
    const source = join(directory, "source"); const encrypted = join(directory, "encrypted"); const key = randomBytes(32);
    await writeFile(source, "Synthetic fixture with private fields", { mode: 0o600 });
    await encryptArchive(source, encrypted, key);
    const checksum = await archiveChecksum(encrypted);
    assert.equal(checksum.length, 64);
    assert.ok(!(await readFile(encrypted)).includes(Buffer.from("private fields")));
    await decryptArchive(encrypted, join(directory, "restored"), key);
    assert.deepEqual(await readFile(source), await readFile(join(directory, "restored")));
    await assert.rejects(() => decryptArchive(encrypted, join(directory, "wrong-key"), randomBytes(32)));
    await assert.rejects(stat(join(directory, "wrong-key")),{code:"ENOENT"});
    await assert.rejects(() => decryptArchive(encrypted, join(directory, "restored"), key),{code:"EEXIST"});
    assert.deepEqual(await readFile(source),await readFile(join(directory,"restored")),"Existing destinations must never be removed");
    const corrupted = await readFile(encrypted); corrupted[corrupted.length - 20] ^= 1;
    await writeFile(encrypted, corrupted, { mode: 0o600 });
    assert.notEqual(await archiveChecksum(encrypted), checksum);
    await assert.rejects(() => decryptArchive(encrypted, join(directory, "tampered"), key));
    await assert.rejects(stat(join(directory, "tampered")),{code:"ENOENT"});
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test("failed encryption removes only its incomplete artifact",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"unlinked-encryption-failure-"));
 try{
  const destination=join(directory,"archive");
  await assert.rejects(encryptArchive(join(directory,"missing"),destination,randomBytes(32)),{code:"ENOENT"});
  await assert.rejects(stat(destination),{code:"ENOENT"});
  await writeFile(destination,"Existing artifact",{mode:0o600});
  await assert.rejects(encryptArchive(join(directory,"missing"),destination,randomBytes(32)),{code:"EEXIST"});
  assert.equal(await readFile(destination,"utf8"),"Existing artifact");
 }finally{await rm(directory,{recursive:true,force:true});}
});
test("archive bridge refuses arbitrary DNS names before invoking Docker",()=>{
 const result=spawnSync(process.execPath,['scripts/rehearsal-pg-tool.mjs','pg_restore','--version'],{encoding:'utf8',env:{NODE_ENV:'test',UNLINKED_REHEARSAL_CONTAINER:'unlinked-rehearsal-123456abcdef',UNLINKED_REHEARSAL_TOOL_HOST:'outside.example'}});
 assert.notEqual(result.status,0);assert.match(result.stderr,/Invalid isolated PostgreSQL hostname/);
});
test("retention monitoring distinguishes apply success from previews, failures, missed runs and future clocks", () => {
  const result: RetentionResult = { status: "completed", target: "test", dryRun: true, scope: "all", startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:00:01.000Z", durationMs: 1000, batches: 1, counts: {}, bounded: false };
  const now = Date.parse("2026-01-01T00:01:00.000Z");
  let status = nextRetentionStatus(undefined, result);
  assert.equal(retentionHealth(status, "test", 60, now), "missed");
  status = nextRetentionStatus(status, { ...result, dryRun: false });
  assert.equal(retentionHealth(status, "test", 60, now), "healthy");
  status = nextRetentionStatus(status, { ...result, status: "failed", dryRun: false });
  assert.equal(retentionHealth(status, "test", 60, now), "failed");
  status = nextRetentionStatus(status, result);
  assert.equal(retentionHealth(status, "test", 60, now), "failed", "A preview cannot hide a failed apply run");
  assert.equal(retentionHealth(status, "test", 60, now + 60000), "missed");
  assert.equal(retentionHealth(status, "test", 60, now - 120000), "missed");
  assert.equal(retentionHealth(status, "development", 60, now), "unknown");
  assert.throws(() => nextRetentionStatus(status, { ...result, target: "development" }));
});

test("browser selectors cannot override isolated configuration or enable secret-bearing diagnostics", () => {
  assert.deepEqual(browserTestOptions(["--project=mobile-webkit", "-g", "verified onboarding"]), ["--project=mobile-webkit", "-g", "verified onboarding"]);
  assert.deepEqual(browserTestOptions(["--project=desktop-webkit"]), ["--project=desktop-webkit"]);
  for (const args of [["--grep", "--trace=on"], ["--trace=on"], ["--reporter=html"], ["--config=other.ts"], ["--output=public"], ["--debug"], ["--grep"], ["--project=other"], ["--grep", "x".repeat(201)]]) assert.throws(() => browserTestOptions(args));
});


test("private artifact publication waits for completion and cleans interrupted stages", async () => {
  const directory = await mkdtemp(join(tmpdir(), "unlinked-publication-"));
  try {
    const destination = join(directory, "complete");
    let ready!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    const finish = new Promise<void>(resolve => { release = resolve; });
    const pending = publishPrivateArtifact(destination, async stage => {
      await writeFile(stage, "partial synthetic data"); ready(); await finish;
      await writeFile(stage, "complete synthetic data");
    });
    await started;
    try { await assert.rejects(stat(destination), { code: "ENOENT" }); }
    finally { release(); await pending; }
    assert.equal(await readFile(destination, "utf8"), "complete synthetic data");
    assert.equal((await stat(destination)).mode & 0o077, 0);
    await assert.rejects(publishPrivateArtifact(join(directory, "aborted"), async stage => {
      await writeFile(stage, "partial plaintext"); throw Object.assign(new Error("interrupted"), { name: "AbortError" });
    }), { name: "AbortError" });
    assert.deepEqual(await readdir(directory), ["complete"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("concurrent publishers cannot overwrite a completed artifact or a symlink", async () => {
  const directory = await mkdtemp(join(tmpdir(), "unlinked-publication-race-"));
  try {
    const destination = join(directory, "winner");
    let ready!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    const finish = new Promise<void>(resolve => { release = resolve; });
    const first = publishPrivateArtifact(destination, async stage => {
      await writeFile(stage, "first"); ready(); await finish;
    });
    // Attach rejection handling before releasing the first writer.
    const rejected = assert.rejects(first, { code: "EEXIST" });
    await started;
    try { await publishPrivateArtifact(destination, async stage => { await writeFile(stage, "second"); }); }
    finally { release(); }
    await rejected;
    assert.equal(await readFile(destination, "utf8"), "second");
    await symlink(destination, join(directory, "alias"));
    await assert.rejects(publishPrivateArtifact(join(directory, "alias"), async () => assert.fail("Must not produce")), { code: "EEXIST" });
    assert.equal(await readFile(destination, "utf8"), "second");
    assert.deepEqual((await readdir(directory)).sort(), ["alias", "winner"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("archive missing input, truncation, nonce, header and tag damage fail without plaintext", async () => {
  const directory = await mkdtemp(join(tmpdir(), "unlinked-archive-negative-"));
  try {
    const source = join(directory, "source"), encrypted = join(directory, "encrypted"), key = randomBytes(32);
    await writeFile(source, "Synthetic archive only", { mode: 0o600 });
    await encryptArchive(source, encrypted, key);
    const valid = await readFile(encrypted), output = join(directory, "output");
    await assert.rejects(decryptArchive(encrypted, output, Buffer.alloc(0)), /256-bit archive key required/);
    await assert.rejects(encryptArchive(source, output, Buffer.alloc(0)), /256-bit archive key required/);
    await assert.rejects(decryptArchive(join(directory, "missing"), output, key), { code: "ENOENT" });
    const cases = [valid.subarray(0, 5), valid.subarray(0, valid.length - 1)];
    for (const position of [0, 18, valid.length - 1]) {
      const damaged = Buffer.from(valid); damaged[position] ^= 1; cases.push(damaged);
    }
    for (const damaged of cases) {
      await writeFile(encrypted, damaged);
      await assert.rejects(decryptArchive(encrypted, output, key));
      await assert.rejects(stat(output), { code: "ENOENT" });
      assert.deepEqual((await readdir(directory)).sort(), ["encrypted", "source"]);
    }
    await writeFile(encrypted, valid);
    await symlink(encrypted, join(directory, "alias"));
    await assert.rejects(decryptArchive(join(directory, "alias"), output, key), { code: "ELOOP" });
    await assert.rejects(archiveChecksum(join(directory, "alias")), { code: "ELOOP" });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("each encryption uses a fresh nonce and empty archives also authenticate", async () => {
  const directory = await mkdtemp(join(tmpdir(), "unlinked-nonce-"));
  try {
    const source = join(directory, "source"), key = randomBytes(32);
    await writeFile(source, "", { mode: 0o600 });
    await encryptArchive(source, join(directory, "a"), key);
    await encryptArchive(source, join(directory, "b"), key);
    const a = await readFile(join(directory, "a")), b = await readFile(join(directory, "b"));
    assert.notDeepEqual(a.subarray(18, 30), b.subarray(18, 30));
    await decryptArchive(join(directory, "a"), join(directory, "restored"), key);
    assert.equal((await stat(join(directory, "restored"))).size, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
