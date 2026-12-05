import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Client } from "pg";
import { managedTarget } from "./database-env";
const approvedManifest = "a644aef47876c32b121fdabbf075a8b751ee1a58e70adbf2e420a12825904d44";

export function managedOwnerUrl(env: Readonly<Record<string, string | undefined>>) {
  try {
    const { database, host, project } = managedTarget(env);
    const owner = `${database}_owner`;
    const url = new URL(env.UNLINKED_MANAGED_OWNER_URL ?? "");
    const caFile = url.searchParams.get("sslrootcert") ?? "";
    if (url.protocol !== "postgresql:" ||
        url.hostname !== host || url.port !== "5432" || url.pathname !== "/" + database ||
        url.username !== owner + "." + project || !/^[A-Za-z0-9_-]{32,}$/.test(url.password) ||
        url.hash || url.searchParams.size !== 2 || url.searchParams.get("sslmode") !== "verify-full" ||
        !isAbsolute(caFile) || env.UNLINKED_DATABASE_REHEARSAL) {
      throw new Error();
    }
    return { url, caFile, database, owner };
  } catch {
    throw new Error("Managed database configuration must match the approved project, pooler, database, owner and verify-full CA");
  }
}

export function managedConnection(env = process.env) {
  const { url, caFile, database, owner } = managedOwnerUrl(env);
  const file = lstatSync(caFile);
  if (!file.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o077) || file.size > 65536) {
    throw new Error("Managed CA must be an owner-only regular file");
  }
  return { url, database, owner, ca: readFileSync(caFile, "utf8") };
}

export type ManagedConnection = ReturnType<typeof managedConnection>;

export async function connectManagedOwner(connection: ManagedConnection) {
  const { url, ca, database, owner } = connection;
  const client = new Client({
    host: url.hostname, port: Number(url.port), database,
    user: url.username, password: url.password, ssl: { ca, servername: url.hostname, rejectUnauthorized: true, minVersion: "TLSv1.3" },
    connectionTimeoutMillis: 5000, query_timeout: 10000,
  });
  try {
    await client.connect();
    const { rows: [check] } = await client.query(`
      SELECT current_database() = $1 AND current_user = $2 AND session_user = $2
        AND pg_get_userbyid(d.datdba) = $2 AS identity,
        NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolinherit)
          AS restricted_owner,
        s.ssl AND s.version = 'TLSv1.3' AS tls,
        to_regprocedure('public.hmac(bytea,bytea,text)') IS NOT NULL AND EXISTS(
          SELECT 1 FROM pg_extension e JOIN pg_namespace n ON e.extnamespace=n.oid
          WHERE e.extname='pgcrypto' AND n.nspname='public') AS pgcrypto
      FROM pg_database d JOIN pg_roles r ON r.rolname=current_user
      JOIN pg_stat_ssl s ON s.pid=pg_backend_pid() WHERE d.datname=current_database()
    `, [database, owner]);
    if (!check?.identity || !check.restricted_owner || !check.tls || !check.pgcrypto) {
      throw new Error("Managed database preflight rejected owner, TLS or pgcrypto");
    }
    const { rows: [hmac] } = await client.query(`
      SELECT encode(public.hmac(convert_to('The quick brown fox jumps over the lazy dog','UTF8'),
        convert_to('key','UTF8'),'sha256'),'hex')
        = 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8' AS valid
    `);
    if (!hmac?.valid) throw new Error("Managed database HMAC did not match the expected value");
    return client;
  } catch (error) {
    await client.end();
    if (error instanceof Error && error.message.startsWith("Managed database ")) throw error;
    throw new Error("Managed database connection or catalog preflight failed");
  }
}

export function approvedManagedMigrations({ verifyHistoricalBaseline = false } = {}) {
  const files = readdirSync("prisma/migrations", { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const expected = (verifyHistoricalBaseline ? files.slice(0, 68) : files).map((migration_name) => ({
      migration_name,
      checksum: createHash("sha256").update(readFileSync(join("prisma/migrations", migration_name, "migration.sql"))).digest("hex"),
    }));
  if (createHash("sha256").update(JSON.stringify(expected)).digest("hex") !== approvedManifest) {
    throw new Error("Migration files do not match the approved 68-migration manifest");
  }
  return expected;
}

export async function requireEmptyManagedDatabase(client: Client) {
  const { rows: [check] } = await client.query(`
    SELECT NOT EXISTS(SELECT 1 FROM pg_namespace
      WHERE nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_')
      AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public')
      AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND NOT EXISTS (
          SELECT 1 FROM pg_depend d JOIN pg_extension e ON e.oid=d.refobjid
          WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.refclassid='pg_extension'::regclass
            AND d.deptype='e' AND e.extname='pgcrypto'))
      AS empty
  `);
  if (!check?.empty) throw new Error("Managed migration requires an empty application database");
}

export async function verifyManagedMigrations(client: Client) {
  const expected = approvedManagedMigrations({ verifyHistoricalBaseline: true });
  const { rows } = await client.query(`
    SELECT migration_name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS applied
    FROM public._prisma_migrations ORDER BY migration_name
  `);
  if (rows.length !== expected.length || rows.some((row, index) =>
    !row.applied || row.migration_name !== expected[index].migration_name || row.checksum !== expected[index].checksum)) {
    throw new Error("Managed migration history or SHA-256 checksums do not match the approved set");
  }
}
