import "dotenv/config";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { Client } from "pg";
import { databaseName, databaseUrl } from "./database-env";
import { restoreDatabaseUrl } from "./restore-target";
type Entry = { accountDigest: string; completedAt: string; expiresAt: string };
type Payload = { version: 1; database: string; exportedAt: string; entries: Entry[] };
const [target, action, filename, ...flags] = process.argv.slice(2);
let db: Client | undefined;
try {
  if ((target !== "development" && target !== "test" && target !== "restore-test") || !["export", "check", "reconcile"].includes(action) || !filename || flags.some((flag) => !["--apply", "--isolated-restore"].includes(flag)) || new Set(flags).size !== flags.length || (action !== "reconcile" && flags.some((flag) => target !== "restore-test" || action !== "check" || flag !== "--isolated-restore")) || (flags.includes("--apply") && !flags.includes("--isolated-restore"))) throw new Error("Invalid operator options");
  const key = process.env[`${target !== "development" ? "TEST_" : ""}DELETION_LEDGER_KEY`];
  if (!key || !/^[a-f0-9]{64}$/.test(key)) throw new Error("Privacy key unavailable");
  const sign = (payload: Payload) => createHmac("sha256", Buffer.from(key, "hex")).update(`ledger-file:${JSON.stringify(payload)}`).digest("hex");
  const path = resolve(filename); const local = relative(process.cwd(), path);
  if (!local.startsWith(`..${sep}`) && !local.startsWith(`.tmp${sep}`)) throw new Error("Keep private archives outside the repository or inside ignored .tmp");
  if (await realpath(dirname(path)) !== dirname(path)) throw new Error("Archive parent must not be a symlink");
  const restored = target === "restore-test" ? restoreDatabaseUrl(process.env.RESTORE_MIGRATION_DATABASE_URL) : undefined;
  if (restored && (action === "export" || !flags.includes("--isolated-restore"))) throw new Error("Restore acknowledgement required");
  db = new Client({ connectionString: restored?.connectionString ?? databaseUrl(target === "test" ? "test" : "development", "owner"), application_name: "unlinked-private-restore", statement_timeout: 30000 }); await db.connect();
  const sourceDatabase = databaseName(target === "development" ? "development" : "test");
  const database = restored?.database ?? sourceDatabase;
  const actual = (await db.query("SELECT current_database() AS database,current_user AS role,(SELECT secret=decode($1,'hex') FROM identity.lifecycle_keys WHERE name='deletion-v1') AS key_matches", [key])).rows[0];
  if (actual.database !== database || actual.role !== `${database}_owner` || !actual.key_matches) throw new Error("Wrong target/key");
  if (restored && (await db.query("SELECT count(*)::integer AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()")).rows[0].n !== 0) throw new Error("Restore must be quiesced");
  if (action === "export") {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const entries: Entry[] = []; let cursor = "";
    while (true) {
      const result = await db.query("SELECT account_digest,completed_at,expires_at FROM identity.deletion_ledger WHERE account_digest>$1 ORDER BY account_digest LIMIT 1000", [cursor]);
      for (const row of result.rows) entries.push({ accountDigest: row.account_digest, completedAt: row.completed_at.toISOString(), expiresAt: row.expires_at.toISOString() });
      if (entries.length > 100000) throw new Error("Archive exceeds explicit 100,000-record capacity; segment the archive before proceeding");
      if (result.rows.length < 1000) break; cursor = entries.at(-1)!.accountDigest;
    }
    const payload: Payload = { version: 1, database, exportedAt: (await db.query("SELECT transaction_timestamp() AS instant")).rows[0].instant.toISOString(), entries };
    await db.query("COMMIT");
    await writeFile(path, JSON.stringify({ payload, signature: sign(payload) }), { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ status: "completed", action, entries: entries.length, message: "Private signed export created; copy to the independently protected archive before relying on restore reconciliation." }));
  } else {
    if ((await stat(path)).size > 32 * 1024 * 1024) throw new Error("Archive exceeds 32 MiB input limit");
    const value = JSON.parse(await readFile(path, "utf8")) as { payload: Payload; signature: string };
    if (!value.payload || value.payload.version !== 1 || value.payload.database !== sourceDatabase || !Array.isArray(value.payload.entries) || value.payload.entries.length > 100000 || !/^[a-f0-9]{64}$/.test(value.signature)) throw new Error("Invalid archive");
    if (!timingSafeEqual(Buffer.from(value.signature, "hex"), Buffer.from(sign(value.payload), "hex"))) throw new Error("Archive authentication failed");
    for (const row of value.payload.entries) if (!/^[a-f0-9]{64}$/.test(row.accountDigest) || new Date(row.completedAt).toISOString() !== row.completedAt || new Date(row.expiresAt).toISOString() !== row.expiresAt || row.completedAt >= row.expiresAt) throw new Error("Invalid archive entry");
    const apply = action === "reconcile" && flags.includes("--apply"); let matched = 0;
    for (let start = 0; start < value.payload.entries.length; start += 1000) {
      const entries = value.payload.entries.slice(start, start + 1000);
      await db.query(apply ? "BEGIN" : "BEGIN READ ONLY");
      try {
        matched += (await db.query("SELECT identity.reconcile_deletions($1::text[],$2) AS count", [entries.map((row) => row.accountDigest), !apply])).rows[0].count;
        if (apply) for (const row of entries) await db.query("INSERT INTO identity.deletion_ledger(account_digest,completed_at,retry_until,expires_at) VALUES($1,$2::timestamptz,$2::timestamptz+interval '24 hours',$3::timestamptz) ON CONFLICT(account_digest) DO NOTHING", [row.accountDigest, row.completedAt, row.expiresAt]);
        await db.query("COMMIT");
      } catch (error) { await db.query("ROLLBACK"); throw error; }
    }
    console.log(JSON.stringify({ status: "completed", action, dryRun: !apply, matched, entries: value.payload.entries.length }));
  }
} catch {
  console.error(JSON.stringify({ status: "failed", message: "Private ledger operation failed. Verify target, options, key, archive authentication, capacity and database access. Earlier reconciliation batches may have committed; retries are idempotent." })); process.exitCode = 1;
} finally { await db?.end(); }
