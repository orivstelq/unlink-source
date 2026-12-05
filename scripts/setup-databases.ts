import "dotenv/config";
import { Client } from "pg";
import { databaseUrl } from "./database-env";

// This provisions only the two named local Unlinked databases. No role is altered.
const adminUrl = process.env.UNLINKED_ADMIN_URL;
if (!adminUrl) throw new Error("Set UNLINKED_ADMIN_URL to an authorized local PostgreSQL administrator URL");
const adminAddress = new URL(adminUrl);
const localHosts = ["", "localhost", "127.0.0.1", "[::1]"];
if (!localHosts.includes(adminAddress.hostname)) throw new Error("Local provisioning requires a local administrator connection");
for (const [key, value] of adminAddress.searchParams) {
  if (key !== "host" || !value.startsWith("/")) throw new Error("Administrator URL permits only a local Unix socket host parameter");
}

const admin = new Client({ connectionString: adminUrl });
try {
  await admin.connect();
  for (const target of ["development", "test"] as const) {
    const entries = (["owner", "content", "identity", "auth", "onboarding", "writer", "safety", "moderation", "lifecycle", "retention", "curator", "insider", "mediaworker", "activation"] as const).map((access) => {
      const url = new URL(databaseUrl(target, access));
      if (!localHosts.includes(url.hostname) || url.search) throw new Error("Local provisioning URLs must use localhost and no query parameters");
      if ((url.port || "5432") !== (adminAddress.port || "5432")) throw new Error("Administrator and database ports must match");
      return { url, role: decodeURIComponent(url.username), password: decodeURIComponent(url.password) };
    });
    for (const { role, password } of entries) {
      const existing = await admin.query("SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolinherit FROM pg_roles WHERE rolname = $1", [role]);
      if (existing.rowCount) {
        if (Object.values(existing.rows[0]).some(Boolean)) throw new Error(`Existing ${role} has elevated attributes; refusing to alter it`);
        const memberships = await admin.query("SELECT 1 FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = $1)", [role]);
        if (memberships.rowCount) throw new Error(`Existing ${role} has role memberships; refusing to use it`);
      } else {
        const sql = await admin.query("SELECT format('CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', $1::text, $2::text) AS sql", [role, password]);
        await admin.query(sql.rows[0].sql);
      }
    }
    const database = entries[0].url.pathname.slice(1);
    const owner = entries[0].role;
    const existing = await admin.query("SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = $1", [database]);
    if (existing.rowCount && existing.rows[0].owner !== owner) throw new Error(`Existing ${database} belongs to another owner; refusing to modify it`);
    if (!existing.rowCount) {
      await admin.query(`CREATE DATABASE "${database}" OWNER "${owner}"`);
    }
    // Names are validated against fixed Unlinked database/role names above.
    await admin.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
    await admin.query(`GRANT CONNECT ON DATABASE "${database}" TO ${entries.map(({ role }) => `"${role}"`).join(", ")}`);
    console.log(`Provisioned ${database} and its dedicated roles`);
  }
} catch {
  throw new Error("Unlinked provisioning failed. Check local administrator access, configured role credentials, and existing Unlinked ownership; no existing role/password was changed.");
} finally {
  await admin.end();
}
