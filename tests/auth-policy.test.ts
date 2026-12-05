import assert from "node:assert/strict";
import test from "node:test";
import { authSettings, validateUsername } from "../src/lib/auth-policy";

const local = {
  NODE_ENV: "test", BETTER_AUTH_SECRET: "unit-test-fixture-not-a-real-auth-secret-1234567890",
  AUTH_BASE_URL: "http://localhost:3000", AUTH_MAIL_TRANSPORT: "capture", AUTH_EMAIL_FROM: "Unlinked <fixture@unlinked.example>",
};

test("public usernames match the existing ASCII policy and reject reserved identities", () => {
  for (const username of ["first_name", "MixedCase123", "123", "A".repeat(30)]) assert.equal(validateUsername(username), username);
  for (const username of [null, {}, "ab", "a".repeat(31), " leading", "trailing ", "bad-name", "éxample", "_name", "ADMIN", "Unlinked_Team", "security"]) {
    assert.throws(() => validateUsername(username));
  }
});

test("authentication requires explicit origins, secrets, and a working delivery configuration", () => {
  assert.equal(authSettings(local).target, "development");
  assert.equal(authSettings({ ...local, UNLINKED_DATABASE_TARGET: "test" }).target, "test");
  for (const change of [
    { BETTER_AUTH_SECRET: "short" }, { BETTER_AUTH_SECRET: "REPLACE_WITH_GENERATED_AUTH_SECRET" },
    { AUTH_BASE_URL: "http://remote.example" }, { AUTH_BASE_URL: "https://example.com/path" },
    { AUTH_BASE_URL: "https://user:fixture@example.com" }, { AUTH_MAIL_TRANSPORT: "" },
    { AUTH_EMAIL_FROM: "invalid" }, { AUTH_EMAIL_FROM: "sender@example.com\r\nBcc: other@example.com" },
    { UNLINKED_DATABASE_TARGET: "production" }, { AUTH_TRUSTED_IP_HEADER: "x-forwarded-for" },
  ]) assert.throws(() => authSettings({ ...local, ...change }));
});

test("production fails closed with capture, missing mail credentials, insecure origins, or a test database", () => {
  const production = {
    ...local, NODE_ENV: "production", AUTH_BASE_URL: "https://unlinked.test",
    AUTH_MAIL_TRANSPORT: "resend", AUTH_EMAIL_FROM: "Unlinked <accounts@unlinked.test>",
    RESEND_API_KEY: "re_unit_test_fixture_not_an_actual_provider_key",
  };
  assert.equal(authSettings(production).production, true);
  assert.equal(authSettings({ ...production, UNLINKED_DATABASE_TARGET: "managed" }).target, "managed");
  for (const change of [
    { AUTH_MAIL_TRANSPORT: "capture" }, { RESEND_API_KEY: "" },
    { AUTH_BASE_URL: "http://localhost:3000" }, { UNLINKED_DATABASE_TARGET: "test" },
    { UNLINKED_DATABASE_REHEARSAL: "012345abcdef" },
  ]) assert.throws(() => authSettings({ ...production, ...change }));
});

test("managed development authentication permits only loopback capture", () => {
  const managed = { ...local, NODE_ENV: "development", UNLINKED_DATABASE_TARGET: "managed" };
  assert.equal(authSettings(managed).target, "managed");
  assert.throws(() => authSettings({ ...managed, AUTH_BASE_URL: "https://remote.example" }));
  assert.throws(() => authSettings({ ...managed, AUTH_MAIL_TRANSPORT: "resend",
    AUTH_EMAIL_FROM: "accounts@unlinked.test", RESEND_API_KEY: "re_fixture" }));
});
