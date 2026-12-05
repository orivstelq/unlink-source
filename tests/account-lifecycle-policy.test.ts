import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { accountDeletionEnabled, deletionInput } from "../src/lib/account-lifecycle-policy";
import { retentionOptions } from "../src/lib/retention-policy";
test("deletion confirmation is exact, password-bound, and never accepts account identity or permissions", () => {
  const body = { password: "Synthetic-current-password", confirmation: "DELETE" }; const key = randomUUID();
  assert.equal(deletionInput(body, key).requestId, key);
  for (const field of ["accountId", "profileId", "sessionId", "verified", "isAdmin"]) assert.throws(() => deletionInput({ ...body, [field]: true }, key));
  for (const confirmation of ["delete", "DELETE ", true]) assert.throws(() => deletionInput({ ...body, confirmation }, key));
  for (const password of ["", "a".repeat(129), null, "\ud800", "bad\0value"]) assert.throws(() => deletionInput({ ...body, password }, key));
  assert.throws(() => deletionInput(body, null));
  assert.equal(accountDeletionEnabled({ NODE_ENV: "production" }), false); assert.equal(accountDeletionEnabled({ NODE_ENV: "production", ACCOUNT_DELETION_ENABLED: "true" }), true);
  assert.equal(accountDeletionEnabled({ NODE_ENV: "development" }), true);
});
test("retention operations default to read-only and enforce bounded, explicit operator options", () => {
  assert.deepEqual(retentionOptions([]), { target: "development", apply: false, limit: 1000, maxBatches: 1 });
  assert.deepEqual(retentionOptions(["test", "--apply", "--limit=10", "--max-batches=2"]), { target: "test", apply: true, limit: 10, maxBatches: 2 });
  for (const args of [["production"], ["--limit=0"], ["--limit=1001"], ["--max-batches=101"], ["--apply", "--apply"], ["--now=2099-01-01"], ["--force"]]) assert.throws(() => retentionOptions(args));
});
