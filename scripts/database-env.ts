import { isAbsolute } from "node:path";

export type DatabaseAccess = "owner" | "content" | "identity" | "auth" | "onboarding" | "writer" | "safety" | "moderation" | "lifecycle" | "retention" | "curator" | "insider" | "mediaworker" | "activation";
export type DatabaseTarget = "development" | "test" | "managed";
export function managedTarget(env: Readonly<Record<string, string | undefined>>) {
  const database = env.UNLINKED_MANAGED_DATABASE ?? "";
  const host = env.UNLINKED_MANAGED_HOST ?? "";
  const project = env.UNLINKED_MANAGED_PROJECT_REF ?? "";
  if (!/^unlinked_[a-z0-9][a-z0-9_]{0,39}$/.test(database) ||
      /^unlinked_(?:dev$|test$|rehearsal_|restore_drill_)/.test(database) ||
      host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host) ||
      !/^[a-z0-9]{20}$/.test(project)) {
    throw new Error("Invalid managed database target");
  }
  return { database, host, project };
}
export const managedRuntimeRoles = ["content", "identity", "auth", "onboarding", "writer", "safety", "moderation", "lifecycle", "curator", "insider", "activation"] as const;

export function managedRuntimeConnection(access: DatabaseAccess, env: Readonly<Record<string, string | undefined>> = process.env) {
  const variable = `${access.toUpperCase()}_DATABASE_URL`;
  try {
    const { database, host, project } = managedTarget(env);
    const ca = env.UNLINKED_MANAGED_CA_PEM?.trim();
    const url = new URL(env[variable] ?? "");
    if (env.UNLINKED_DATABASE_TARGET !== "managed" || env.UNLINKED_DATABASE_REHEARSAL !== undefined ||
        !managedRuntimeRoles.some((role) => role === access) ||
        url.protocol !== "postgresql:" || url.hostname !== host || url.port !== "5432" ||
        url.pathname !== "/" + database || url.username !== `${database}_${access}.${project}` ||
        !/^[A-Za-z0-9_-]{32,}$/.test(url.password) || url.href.includes("?") || url.href.includes("#") ||
        !ca || ca.length > 65536 || !/^-----BEGIN CERTIFICATE-----\r?\n[\s\S]+\r?\n-----END CERTIFICATE-----$/.test(ca)) {
      throw new Error();
    }
    // URI SSL parameters can replace node-postgres's explicit TLS options.
    return {
      host, port: 5432, database, user: url.username, password: url.password,
      ssl: { ca, servername: host, rejectUnauthorized: true as const, minVersion: "TLSv1.3" as const },
    };
  } catch {
    throw new Error(`Invalid managed ${variable} or CA configuration`);
  }
}

// Rehearsal routing cannot select production, the normal port, or a remote host.
export function databaseName(target: DatabaseTarget, env: Readonly<Record<string, string | undefined>> = process.env) {
  if (target === "managed") {
    if (env.UNLINKED_DATABASE_TARGET !== "managed" || env.UNLINKED_DATABASE_REHEARSAL !== undefined) throw new Error("Invalid managed database target");
    return managedTarget(env).database;
  }
  const id = env.UNLINKED_DATABASE_REHEARSAL;
  if (id === undefined) return target === "test" ? "unlinked_test" : "unlinked_dev";
  if (!/^[a-f0-9]{12}$/.test(id) || !["test", "development"].includes(env.NODE_ENV ?? "") ||
      env.UNLINKED_DATABASE_TARGET !== "test" || !/^[1-9][0-9]{3,4}$/.test(env.UNLINKED_REHEARSAL_PORT ?? "") ||
      Number(env.UNLINKED_REHEARSAL_PORT) > 65535 || env.UNLINKED_REHEARSAL_PORT === "5432" ||
      !isAbsolute(env.UNLINKED_REHEARSAL_CA ?? "")) throw new Error("Invalid isolated database rehearsal configuration");
  return `unlinked_rehearsal_${id}_${target === "test" ? "test" : "dev"}`;
}

export function rehearsalTlsUrl(url: URL, env: Readonly<Record<string, string | undefined>> = process.env) {
  if (env.UNLINKED_DATABASE_REHEARSAL === undefined) return false;
  databaseName("test", env);
  return url.hostname === "127.0.0.1" && url.port === env.UNLINKED_REHEARSAL_PORT &&
    url.searchParams.size === 2 && url.searchParams.get("sslmode") === "verify-full" &&
    url.searchParams.get("sslrootcert") === env.UNLINKED_REHEARSAL_CA;
}

export function databaseUrl(
  target: DatabaseTarget,
  access: DatabaseAccess,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  if (target === "managed") throw new Error("Managed access requires the restricted TLS configuration");
  const prefix = target === "test" ? "TEST_" : "";
  const variable = `${prefix}${access === "owner" ? "MIGRATION" : access.toUpperCase()}_DATABASE_URL`;
  const value = environment[variable];
  if (!value) throw new Error(`Missing ${variable}`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid ${variable}`);
  }
  const name = databaseName(target, environment);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.pathname !== `/${name}` ||
    decodeURIComponent(url.username) !== `${name}_${access}` ||
    (environment.UNLINKED_DATABASE_REHEARSAL !== undefined ? !rehearsalTlsUrl(url, environment) : url.search !== "") || url.hash !== "" ||
    !url.password ||
    url.password.includes("REPLACE_WITH")
  ) {
    throw new Error(`${variable} must use the dedicated ${name}_${access} role and ${name} database`);
  }
  return value;
}
