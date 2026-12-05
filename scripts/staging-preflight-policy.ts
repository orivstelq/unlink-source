import { isAbsolute } from "node:path";

type Environment = Readonly<Record<string, string | undefined>>;
export type StagingCheck = { id: string; status: "CONFIG_ONLY" | "BLOCKED" | "NOT_VERIFIED"; detail: string };
export const stagingRuntimeRoles = ["content", "identity", "auth", "onboarding", "writer", "safety", "moderation", "lifecycle", "curator", "insider", "activation"] as const;

const configuredSecret = (value: string | undefined) => !!value && value.length >= 32 && !/REPLACE|placeholder|example|fixture/i.test(value);

// Offline planning only: configuration syntax cannot prove infrastructure or human approval.
export function stagingPreflight(env: Environment) {
  const checks: StagingCheck[] = [];
  const config = (id: string, valid: boolean, detail: string) => checks.push({ id, status: valid ? "CONFIG_ONLY" : "BLOCKED", detail });
  const name = env.STAGING_DATABASE_NAME ?? "";
  const host = env.STAGING_DATABASE_HOST ?? "";
  const ca = env.STAGING_DATABASE_CA ?? "";
  const validHost = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host) && host.includes(".") && !/^(localhost|127\.|0\.)/i.test(host);
  config("database_namespace", /^unlinked_staging_[a-z][a-z0-9_]{0,20}$/.test(name) && validHost && isAbsolute(ca), "Dedicated staging name, explicit non-loopback host and absolute CA path required; private routing and CA contents are not tested.");
  const passwords = new Set<string>();
  const endpoints = new Set<string>();
  for (const role of stagingRuntimeRoles) {
    let valid = false;
    try {
      const url = new URL(env[`${role.toUpperCase()}_DATABASE_URL`] ?? "");
      const password = decodeURIComponent(url.password);
      valid = ["postgresql:", "postgres:"].includes(url.protocol) && url.hostname === host && validHost &&
        url.pathname === `/${name}` && decodeURIComponent(url.username) === `${name}_${role}` &&
        configuredSecret(password) && !passwords.has(password) && url.hash === "" &&
        url.searchParams.size === 2 && url.searchParams.get("sslmode") === "verify-full" &&
        url.searchParams.get("sslrootcert") === ca && isAbsolute(ca);
      passwords.add(password);
      endpoints.add(`${url.hostname}:${url.port || "5432"}`);
    } catch { /* Do not serialize URLs, credentials, or parser errors. */ }
    config(`database_${role}`, valid, "Distinct role/password and exact database/host with verify-full and matching CA required; live grants and certificates remain unverified.");
  }
  config("database_endpoint", endpoints.size === 1, "All runtime roles must use one explicitly reviewed database endpoint.");
  const webUrlKeys = new Set(stagingRuntimeRoles.map(role => `${role.toUpperCase()}_DATABASE_URL`));
  config("secret_separation", !Object.entries(env).some(([key, value]) => value && (
    (key.endsWith("DATABASE_URL") && !webUrlKeys.has(key)) ||
    /^(TEST_|RESTORE_|MIGRATION_DATABASE_URL$|UNLINKED_ADMIN_URL$|RETENTION_DATABASE_URL$|MEDIAWORKER_DATABASE_URL$|DELETION_LEDGER_KEY$|DOCKER_HOST$)/.test(key) ||
    /^NEXT_PUBLIC_.*(SECRET|PASSWORD|TOKEN|DATABASE|KEY)/.test(key)
  )), "Web runtime must omit test, migration, maintenance, ledger, restore and Docker credentials; service filesystem/IAM isolation still needs inspection.");
  config("tls_environment", env.NODE_TLS_REJECT_UNAUTHORIZED !== "0" && (!env.PGSSLMODE || env.PGSSLMODE === "verify-full") &&
    !["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE", "PGSERVICE", "PGSERVICEFILE", "PGSSLROOTCERT"].some(key => !!env[key]),
  "No disabled TLS validation, weak SSL mode or ambient libpq connection overrides.");
  let origin = false;
  try {
    const url = new URL(env.AUTH_BASE_URL ?? "");
    origin = url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch { /* Only fixed check messages are emitted. */ }
  config("session_configuration", env.NODE_ENV === "production" && origin && configuredSecret(env.BETTER_AUTH_SECRET),
    "Production Node mode, HTTPS origin and separate authentication secret required; deployed cookie/revocation behavior remains unverified.");
  config("email_configuration", env.AUTH_MAIL_TRANSPORT === "resend" && !!env.RESEND_API_KEY?.startsWith("re_") && configuredSecret(env.RESEND_API_KEY) &&
    /^[^\r\n]+@[^\r\n]+$/.test(env.AUTH_EMAIL_FROM ?? "") && !/(\.example|localhost)(?:>|$)/i.test(env.AUTH_EMAIL_FROM ?? ""),
    "Configured Resend sender/key syntax required; domain ownership, delivery and recovery are not verified.");
  config("proxy_configuration", ["x-real-ip", "cf-connecting-ip"].includes(env.AUTH_TRUSTED_IP_HEADER ?? ""),
    "Select a supported header only after trusted edge overwrite and direct-origin denial are tested.");
  config("local_feature_gates", !env.UNLINKED_DATABASE_REHEARSAL && !env.UNLINKED_REHEARSAL_PORT && !env.UNLINKED_REHEARSAL_CA &&
    !env.UNLINKED_DATABASE_TARGET && env.MEDIA_STORAGE_PROVIDER !== "local" && !env.MEDIA_TEST_STORAGE_DIR && !env.VIDEO_PROCESSING_ENABLED && !env.ACCOUNT_DELETION_ENABLED,
    "Local/rehearsal routing and local media/video/deletion switches must be absent from a staging web manifest.");
  for (const [id, detail] of [
    ["staging_routing", "BLOCKED: application and maintenance routing currently accept only development/test or isolated local rehearsal targets."],
    ["private_media", "BLOCKED: private object-storage adapter and deployed visibility/byte lifecycle tests are not implemented."],
    ["linux_worker", "BLOCKED: controller is macOS/Docker Desktop specific; Linux portability and actual-host isolation require review."],
    ["operator_mfa", "BLOCKED: privileged MFA and recovery are not implemented or enrolled."],
  ]) checks.push({ id, status: "BLOCKED", detail });
  for (const [id, detail] of [
    ["network_and_grants", "SCRAM, certificate identity, public SQL denial, runtime role attributes/RLS and pool capacity need actual staging tests."],
    ["ingress_and_sessions", "Trusted proxy, direct-origin denial, HTTPS cookies, CSRF, rate limits, HTML CSP/frame/HSTS and cache isolation need deployed tests."],
    ["operations", "Schedules, independent last-success alerts, offsite encrypted backups/PITR and current deletion-ledger reconciliation need demonstrated operation."],
    ["human_approval", "Provider/region/budget, privacy review, named operators/moderators, incident contacts and independent security approval are absent; environment flags cannot approve them."],
  ]) checks.push({ id, status: "NOT_VERIFIED", detail });
  // No green exit is available until implemented blockers and independent evidence are reviewed.
  return { version: 1, scope: "offline-staging-plan", readiness: "NO_GO", checks } as const;
}
