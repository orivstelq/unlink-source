import "dotenv/config";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { Client } from "pg";
import { databaseUrl } from "./database-env";
import { connectManagedOwner, managedConnection, verifyManagedMigrations } from "./managed-database";
const target = process.argv[2] ?? "development";
if (target !== "development" && target !== "test" && target !== "managed") throw new Error("Invalid privacy key target");
if (target === "managed" && process.argv.length !== 3) throw new Error("Unexpected managed privacy key arguments");
const key = target === "managed" ? await readManagedKey() : process.env[`${target === "test" ? "TEST_" : ""}DELETION_LEDGER_KEY`];
if (!key || !/^[a-f0-9]{64}$/.test(key)) throw new Error("Configure a private 32-byte hex DELETION_LEDGER_KEY for this database; never rotate it implicitly");
const db = target === "managed" ? await connectManagedOwner(managedConnection()) : new Client({ connectionString: databaseUrl(target, "owner") });
try {
  if (target === "managed") await verifyManagedMigrations(db);
  else await db.connect();
  await db.query("BEGIN");
  if (target === "managed") {
    await db.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='2s'; SET LOCAL log_parameter_max_length_on_error=0");
    const { rows: [logging] } = await db.query(`
      SELECT current_setting('log_statement') IN ('none','ddl')
        AND current_setting('log_duration') = 'off'
        AND current_setting('log_min_duration_statement') = '-1'
        AND current_setting('log_min_duration_sample') = '-1'
        AND current_setting('log_transaction_sample_rate')::float = 0
        AND current_setting('log_parameter_max_length_on_error') = '0'
        AND COALESCE(current_setting('pgaudit.log', true), 'none') = 'none'
        AND COALESCE((SELECT setting::int FROM pg_settings WHERE name='auto_explain.log_min_duration'), -1) NOT BETWEEN 0 AND 5000
        AS safe
    `);
    if (!logging?.safe) throw new Error("Managed key initialization refused statement logging settings");
  }
  await db.query("LOCK TABLE identity.lifecycle_keys IN SHARE ROW EXCLUSIVE MODE");
  await provision(db, key);
  await db.query("COMMIT");
  console.log(`Unlinked ${target} privacy key provisioned and verified without replacement`);
} finally { await db.end(); }

async function provision(db: Client, key: string) {
  const state = (await db.query("SELECT EXISTS(SELECT 1 FROM identity.lifecycle_keys WHERE name='deletion-v1') AS present, (EXISTS(SELECT 1 FROM identity.deletion_ledger) OR EXISTS(SELECT 1 FROM identity.retired_emails) OR EXISTS(SELECT 1 FROM identity.retired_usernames)) AS protected_records")).rows[0];
  if (!state.present && state.protected_records) throw new Error("Privacy records exist without their key. Restore the original key; refusing to initialize an unrelated key.");
  let result;
  try {
    if (!state.present) await db.query("INSERT INTO identity.lifecycle_keys(name,secret) VALUES('deletion-v1',decode($1,'hex'))", [key]);
    result = await db.query("SELECT secret=decode($1,'hex') AS matches FROM identity.lifecycle_keys WHERE name='deletion-v1'", [key]);
  } catch {
    throw new Error("Unable to provision or compare the privacy key");
  }
  if (!result.rows[0]?.matches) throw new Error("The existing privacy key differs; refusing replacement. Restore the original configured key.");
}

async function readManagedKey() {
  const path = process.env.UNLINKED_MANAGED_LIFECYCLE_KEY_FILE;
  if (!path) throw new Error("Set UNLINKED_MANAGED_LIFECYCLE_KEY_FILE to the operator's private key file");
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) ||
          ![64, 65].includes(info.size)) throw new Error();
      return (await file.readFile("utf8")).replace(/\n$/, "");
    } finally { await file.close(); }
  } catch {
    throw new Error("The managed lifecycle key must be an operator-owned, private regular file");
  }
}
