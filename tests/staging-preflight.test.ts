import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { stagingPreflight, stagingRuntimeRoles } from "../scripts/staging-preflight-policy";

function proposal(): Record<string, string> {
  const env: Record<string, string> = {
    NODE_ENV: "production", STAGING_DATABASE_NAME: "unlinked_staging_review", STAGING_DATABASE_HOST: "db.private.invalid",
    STAGING_DATABASE_CA: "/run/config/database-ca.crt", AUTH_BASE_URL: "https://staging.invalid",
    BETTER_AUTH_SECRET: "s".repeat(40), AUTH_MAIL_TRANSPORT: "resend", AUTH_EMAIL_FROM: "Unlink <accounts@staging.invalid>",
    RESEND_API_KEY: `re_${"k".repeat(40)}`, AUTH_TRUSTED_IP_HEADER: "x-real-ip",
  };
  for (const role of stagingRuntimeRoles) {
    const url = new URL(`postgresql://unlinked_staging_review_${role}:${role}${"a".repeat(40)}@db.private.invalid:25060/unlinked_staging_review`);
    url.searchParams.set("sslmode", "verify-full"); url.searchParams.set("sslrootcert", env.STAGING_DATABASE_CA);
    env[`${role.toUpperCase()}_DATABASE_URL`] = url.toString();
  }
  return env;
}
const blocked = (env: Readonly<Record<string, string | undefined>>, id: string) => assert.equal(stagingPreflight(env).checks.find(c => c.id === id)?.status, "BLOCKED");

test("staging preflight never converts syntactically valid configuration or claimed approval into readiness", () => {
  const result = stagingPreflight({ ...proposal(), MFA_VERIFIED: "true", HUMAN_APPROVAL: "true", BACKUPS_VERIFIED: "true" });
  assert.equal(result.readiness, "NO_GO");
  assert.equal(result.checks.filter(c => c.status === "CONFIG_ONLY").length, 19);
  for (const id of ["staging_routing", "private_media", "linux_worker", "operator_mfa"]) blocked(proposal(), id);
  assert.equal(result.checks.find(c => c.id === "human_approval")?.status, "NOT_VERIFIED");
});

test("staging database plans reject privileged roles, malformed URLs and weak or overridden TLS", () => {
  const env = proposal(); const original = env.CONTENT_DATABASE_URL;
  for (const change of [
    () => "malformed", (u: URL) => { u.username = "unlinked_staging_review_owner"; },
    (u: URL) => { u.password = ""; }, (u: URL) => { u.password = "REPLACE_WITH_A_GENERATED_PASSWORD"; },
    (u: URL) => { u.hostname = "127.0.0.1"; }, (u: URL) => { u.pathname = "/unlinked_dev"; },
    (u: URL) => { u.searchParams.set("sslmode", "require"); },
    (u: URL) => { u.searchParams.append("sslmode", "disable"); },
    (u: URL) => { u.searchParams.set("user", "postgres"); },
    (u: URL) => { u.searchParams.set("sslrootcert", "/wrong-ca"); }, (u: URL) => { u.hash = "unexpected"; },
  ]) {
    const url = new URL(original); const replacement = change(url);
    blocked({ ...env, CONTENT_DATABASE_URL: replacement ?? url.toString() }, "database_content");
  }
  const identity = new URL(env.IDENTITY_DATABASE_URL); identity.password = new URL(original).password;
  blocked({ ...env, IDENTITY_DATABASE_URL: identity.toString() }, "database_identity");
  identity.password = `${"b".repeat(40)}`; identity.port = "5432";
  blocked({ ...env, IDENTITY_DATABASE_URL: identity.toString() }, "database_endpoint");
  for (const name of ["unlinked_dev", "unlinked_test", "unlinked_rehearsal_012345abcdef_test", "postgres"]) blocked({ ...env, STAGING_DATABASE_NAME: name }, "database_namespace");
});

test("staging app plans reject maintenance secrets, local gates, ambient database overrides and disabled TLS", () => {
  const env = proposal();
  for (const key of ["DATABASE_URL", "MIGRATION_DATABASE_URL", "UNLINKED_ADMIN_URL", "RETENTION_DATABASE_URL", "MEDIAWORKER_DATABASE_URL", "DELETION_LEDGER_KEY", "DOCKER_HOST", "TEST_AUTH_DATABASE_URL", "RESTORE_MIGRATION_DATABASE_URL", "NEXT_PUBLIC_AUTH_SECRET"]) blocked({ ...env, [key]: "sensitive-value" }, "secret_separation");
  for (const change of [{ NODE_TLS_REJECT_UNAUTHORIZED: "0" }, { PGSSLMODE: "require" }, { PGUSER: "postgres" }, { PGHOST: "localhost" }]) blocked({ ...env, ...change }, "tls_environment");
  for (const key of ["UNLINKED_DATABASE_REHEARSAL", "UNLINKED_DATABASE_TARGET", "MEDIA_TEST_STORAGE_DIR", "VIDEO_PROCESSING_ENABLED", "ACCOUNT_DELETION_ENABLED"]) blocked({ ...env, [key]: "enabled" }, "local_feature_gates");
  blocked({ ...env, MEDIA_STORAGE_PROVIDER: "local" }, "local_feature_gates");
});

test("staging auth plans require HTTPS, production cookie policy, explicit trusted header and real mail configuration", () => {
  const env = proposal();
  for (const change of [{ NODE_ENV: "development" }, { AUTH_BASE_URL: "http://staging.invalid" }, { AUTH_BASE_URL: "https://staging.invalid/path" }, { AUTH_BASE_URL: "https://user:pass@staging.invalid" }, { BETTER_AUTH_SECRET: "short" }]) blocked({ ...env, ...change }, "session_configuration");
  for (const change of [{ AUTH_MAIL_TRANSPORT: "capture" }, { RESEND_API_KEY: "" }, { AUTH_EMAIL_FROM: "a@b\r\nBcc:c@d" }]) blocked({ ...env, ...change }, "email_configuration");
  blocked({ ...env, AUTH_TRUSTED_IP_HEADER: "x-forwarded-for" }, "proxy_configuration");
});

test("offline preflight output contains no supplied credentials, origins, paths or parser errors", () => {
  const env = proposal(); const output = JSON.stringify(stagingPreflight(env));
  for (const value of Object.values(env)) if (value.length >= 20) assert.equal(output.includes(value), false);
  assert.equal(output.includes("db.private.invalid"), false);
  const child = spawnSync(process.execPath, ["--import", "tsx", "scripts/staging-preflight.ts"], { env: { PATH: process.env.PATH, NODE_ENV: "test" }, encoding: "utf8" });
  assert.equal(child.status, 1); assert.equal(JSON.parse(child.stdout).readiness, "NO_GO"); assert.equal(child.stderr, "");
  const args = spawnSync(process.execPath, ["--import", "tsx", "scripts/staging-preflight.ts", "--approve"], { env: { PATH: process.env.PATH, NODE_ENV: "test" }, encoding: "utf8" });
  assert.equal(args.status, 1); assert.equal(JSON.parse(args.stderr).readiness, "NO_GO");
});
