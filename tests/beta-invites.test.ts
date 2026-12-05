import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { betaInviteDigest, permitsBetaSignup, requiresBetaInvite } from "../src/server/auth/beta-invites";

test("production signup fails closed and local defaults preserve existing test flows", () => {
  const code = randomBytes(32).toString("hex");
  const email = "invite@example.test";
  assert.equal(requiresBetaInvite({ NODE_ENV: "production" }), true);
  assert.equal(permitsBetaSignup({ NODE_ENV: "production" }, email, code), false);
  assert.equal(permitsBetaSignup({ NODE_ENV: "development", UNLINKED_BETA_INVITE_DIGESTS: "" }, email, undefined), false);
  assert.equal(permitsBetaSignup({ NODE_ENV: "test" }, email, undefined), true);
  assert.equal(permitsBetaSignup({ NODE_ENV: "development", UNLINKED_DATABASE_TARGET: "managed" }, email, undefined), false);
});

test("an invitation is bound to its case-normalized email and exact code", () => {
  const code = randomBytes(32).toString("hex");
  const email = "invite@example.test";
  const env = { UNLINKED_BETA_INVITE_DIGESTS: betaInviteDigest(email, code) };
  assert.equal(permitsBetaSignup(env, "  Invite@EXAMPLE.TEST ", code), true);
  assert.equal(permitsBetaSignup(env, "other@example.test", code), false);
  assert.equal(permitsBetaSignup(env, email, "0".repeat(64)), false);
  assert.equal(permitsBetaSignup(env, email, undefined), false);
  assert.equal(permitsBetaSignup(env, email, [code]), false);
});

test("malformed, duplicate and oversized invite lists reject legitimate codes", () => {
  const code = randomBytes(32).toString("hex");
  const email = "invite@example.test";
  const valid = betaInviteDigest(email, code);
  const cohort = Array.from({ length: 49 }, (_, index) => betaInviteDigest(`other-${index}@example.test`, code));
  const permits = (digests: string[]) => permitsBetaSignup({ UNLINKED_BETA_INVITE_DIGESTS: digests.join(",") }, email, code);
  assert.equal(permits([valid, ...cohort]), true);
  assert.equal(permits([valid, ...cohort, "1".repeat(64)]), false);
  assert.equal(permits([valid, valid]), false);
  assert.equal(permits([valid, "bad"]), false);
});
