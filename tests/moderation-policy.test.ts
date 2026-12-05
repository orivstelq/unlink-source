import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { moderationInput, moderationQuery, postIdentifier, reportInput, REPORT_REASONS } from "../src/lib/moderation-policy";
test("report reasons and explanation are strict and never accept reporter identity", () => {
  for (const reason of Object.keys(REPORT_REASONS)) assert.deepEqual(reportInput({ reason, explanation: "  Context  " }), { reason, explanation: "Context" });
  assert.deepEqual(reportInput({ reason: "other" }), { reason: "other", explanation: null });
  for (const reason of ["constructor", "toString", "invalid", null, [], {}]) assert.throws(() => reportInput({ reason }));
  for (const explanation of [null, {}, "x".repeat(1001), "\ud800", "text\0"]) assert.throws(() => reportInput({ reason: "spam", explanation }));
  for (const key of ["accountId", "reporterId", "isModerator", "permissions"]) assert.throws(() => reportInput({ reason: "spam", [key]: true }));
  assert.throws(() => postIdentifier("invalid")); assert.equal(postIdentifier(randomUUID()).length, 36);
});
test("moderation actions require a current version, exact fields and a report only for dismissals", () => {
  assert.deepEqual(moderationInput({ action: "hide", version: 0 }), { action: "hide", version: 0, reportId: undefined });
  const reportId = randomUUID(); assert.equal(moderationInput({ action: "dismiss", version: 2, reportId }).reportId, reportId);
  for (const input of [{ action: ["hide"], version: 0 }, { action: "purge", version: 0 }, { action: "hide", version: -1 }, { action: "hide", version: 0.5 }, { action: "restore", version: 0, isModerator: true }, { action: "dismiss", version: 0 }, { action: "hide", version: 0, reportId }]) assert.throws(() => moderationInput(input));
  assert.equal(moderationQuery(new URLSearchParams()).view, "pending");
  for (const query of ["view=credentials", "view=hidden&view=history", "view=pending&limit=51", "isModerator=true"]) assert.throws(() => moderationQuery(new URLSearchParams(query)));
});
