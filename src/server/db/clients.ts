import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client";
import { databaseName, databaseUrl, managedRuntimeConnection, type DatabaseTarget } from "../../../scripts/database-env";

type Access = "content" | "identity" | "auth" | "onboarding" | "writer" | "safety" | "moderation" | "lifecycle" | "retention" | "curator" | "insider" | "activation";
const globalDatabase = globalThis as typeof globalThis & {
  unlinkedDatabaseClients?: Map<string, Promise<PrismaClient>>;
};
const clients = globalDatabase.unlinkedDatabaseClients ??= new Map();

async function connect(target: DatabaseTarget, access: Access): Promise<PrismaClient> {
  const managed = target === "managed";
  const timed = ["curator", "insider", "moderation", "activation"].includes(access);
  const client = new PrismaClient({
    adapter: new PrismaPg({
      ...managed ? {
        ...managedRuntimeConnection(access),
        // Session pooling keeps these settings with each physical client.
        onConnect: async (connection) => {
          await connection.query(timed
            ? "SET TIME ZONE 'UTC'; SET statement_timeout = '5s'; SET lock_timeout = '2s'"
            : "SET TIME ZONE 'UTC'");
        },
      } : {
        connectionString: databaseUrl(target, access),
        options: timed ? "-c timezone=UTC -c statement_timeout=5000 -c lock_timeout=2000" : "-c timezone=UTC",
      },
      max: managed ? 2 : 5,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 10000,
    }),
    log: [],
  });
  try {
    const [role] = await client.$queryRaw<{
      name: string; database: string; elevated: boolean; owner: boolean; memberships: boolean;
      community: boolean; identity: boolean; verification: boolean; insider: boolean; timezone: string;
      login: string; backend_tls: boolean; statement_timeout_ms: number; lock_timeout_ms: number;
    }[]>`
      SELECT current_user AS name, session_user AS login, current_database() AS database, current_setting('TimeZone') AS timezone,
        COALESCE((SELECT ssl AND version = 'TLSv1.3' FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS backend_tls,
        (SELECT setting::int FROM pg_settings WHERE name = 'statement_timeout') AS statement_timeout_ms,
        (SELECT setting::int FROM pg_settings WHERE name = 'lock_timeout') AS lock_timeout_ms,
        (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit) AS elevated,
        pg_has_role(current_user, pg_get_userbyid(d.datdba), 'MEMBER') AS owner,
        EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid) AS memberships,
        has_schema_privilege(current_user, 'community', 'USAGE') AS community,
        has_schema_privilege(current_user, 'identity', 'USAGE') AS identity,
        has_schema_privilege(current_user, 'verification', 'USAGE') AS verification,
        has_schema_privilege(current_user, 'insider', 'USAGE') AS insider
      FROM pg_roles r CROSS JOIN pg_database d
      WHERE r.rolname = current_user AND d.datname = current_database()
    `;
    const expectedRole = `${databaseName(target)}_${access}`;
    if (managed && (!role?.backend_tls || role.login !== expectedRole ||
        (timed && (role.statement_timeout_ms !== 5000 || role.lock_timeout_ms !== 2000)))) {
      throw new Error("Unexpected managed database connection");
    }
    if (!role || role.database !== databaseName(target) || role.timezone !== "UTC" || role.name !== expectedRole || role.elevated || role.owner || role.memberships || role.verification || role.insider !== ["insider","moderation"].includes(access) ||
      role.community !== (["content", "writer", "safety", "moderation", "curator", "activation"].includes(access)) || role.identity !== (!["content", "writer", "safety", "moderation", "curator", "insider", "activation"].includes(access))) {
      throw new Error("Unexpected runtime database privileges");
    }
    return client;
  } catch {
    await client.$disconnect();
    throw new Error(`Cannot initialize restricted ${target} ${access} database access; verify credentials, migrations, and grants`);
  }
}

export function getContentDatabase(target: DatabaseTarget = "development") {
  return getDatabase(target, "content");
}

export function getIdentityDatabase(target: DatabaseTarget = "development") {
  return getDatabase(target, "identity");
}

export function getAuthDatabase(target: DatabaseTarget = "development") {
  return getDatabase(target, "auth");
}

export function getOnboardingDatabase(target: DatabaseTarget = "development") {
  return getDatabase(target, "onboarding");
}

export function getWriterDatabase(target: DatabaseTarget = "development") {
  return getDatabase(target, "writer");
}

export function getSafetyDatabase(target: DatabaseTarget) { return getDatabase(target, "safety"); }
export function getModerationDatabase(target: DatabaseTarget) { return getDatabase(target, "moderation"); }

export function getInsiderDatabase(target: DatabaseTarget) { return getDatabase(target, "insider"); }

export function getCuratorDatabase(target: DatabaseTarget) { return getDatabase(target, "curator"); }
export function getActivationDatabase(target: DatabaseTarget) { return getDatabase(target, "activation"); }

export function getLifecycleDatabase(target: DatabaseTarget) { return getDatabase(target, "lifecycle"); }

function getDatabase(target: DatabaseTarget, access: Access): Promise<PrismaClient> {
  const key = `${target}:${access}`;
  let client = clients.get(key);
  if (!client) {
    client = connect(target, access).catch((error: unknown) => {
      clients.delete(key);
      throw error;
    });
    clients.set(key, client);
  }
  return client;
}

export async function closeDatabaseConnections() {
  const results = await Promise.allSettled(clients.values());
  clients.clear();
  await Promise.all(results.map((result) => result.status === "fulfilled" ? result.value.$disconnect() : undefined));
}

export function runtimeDatabaseTarget(): DatabaseTarget {
  const target = process.env.UNLINKED_DATABASE_TARGET ?? "development";
  if (target !== "development" && target !== "test" && target !== "managed" || target === "test" && process.env.NODE_ENV === "production") throw new Error("Invalid database target");
  databaseName(target);
  return target;
}
