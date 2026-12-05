import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { validatePostInput, validateRequestId } from "../src/lib/post-policy";
import { encodeFeedCursor, parseFeedQuery } from "../src/lib/feed-policy";
const valid = { roomSlug: "dev-room", title: "A question", body: "A thoughtful post." };
test("posts accept only bounded plain text and room slugs, never client ownership", () => {
  assert.deepEqual(validatePostInput({ ...valid, body: " \nText\u00a0" }), { ...valid, body: "Text" });
  for (const key of ["authorId", "accountId", "profileId", "verified", "permissions", "sessionId"]) assert.throws(() => validatePostInput({ ...valid, [key]: randomUUID() }));
  for (const body of ["", " \t\n\u00a0\uFEFF", "a".repeat(5001), "bad\0text", "bad\ud800", null, {}]) assert.throws(() => validatePostInput({ ...valid, body }));
  assert.throws(() => validatePostInput({ ...valid, title: "a".repeat(151) }));
  assert.throws(() => validatePostInput({ ...valid, roomSlug: "../identity" }));
  assert.equal([...validatePostInput({ ...valid, body: "🙂".repeat(5000) }).body].length, 5000);
  assert.throws(() => validateRequestId(null)); assert.throws(() => validateRequestId("forged"));
  const key = randomUUID(); assert.equal(validateRequestId(key.toUpperCase()), key);
});
test("feed cursors are bounded, canonical, and bound to their feed with strict page limits", () => {
  const row = { id: randomUUID(), createdAt: "2026-11-12T10:00:00.123Z" };
  const cursor = encodeFeedCursor(row, "dev-room");
  assert.deepEqual(parseFeedQuery(new URLSearchParams({ cursor, limit: "50" }), "dev-room"), { limit: 50, cursor: row });
  assert.deepEqual(parseFeedQuery(new URLSearchParams(), "all"), { limit: 20 });
  for (const value of ["", "!", "x".repeat(257), encodeFeedCursor({ ...row, id: "bad" }, "all"), encodeFeedCursor({ ...row, createdAt: "2026-11-12" }, "all"), cursor]) assert.throws(() => parseFeedQuery(new URLSearchParams({ cursor: value }), "all"));
  for (const query of ["limit=0", "limit=51", "limit=-1", "limit=1.5", "limit=1&limit=2", "cursor=a&cursor=b", "accountId=forged", "limit=Infinity"]) assert.throws(() => parseFeedQuery(new URLSearchParams(query), "all"));
});
