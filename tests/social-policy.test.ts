import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { emptyInteraction, replyInput } from "../src/lib/social-policy";
import { encodeFeedCursor, parseFeedQuery } from "../src/lib/feed-policy";
test("replies validate Unicode text, public parents, and exact fields without accepting authority", () => {
 const parentId = randomUUID(); assert.deepEqual(replyInput({ body: " hello ", parentId }), { body: "hello", parentId });
 assert.equal(replyInput({ body: "🙂".repeat(2000) }).body.length, 4000);
 for(const body of ["", "\u2003", "x".repeat(2001), "\ud800", "bad\0text", 12]) assert.throws(()=>replyInput({ body }));
 for(const parentId of [null, "bad", false]) assert.throws(()=>replyInput({ body:"text",parentId }));
 for(const key of ["authorId","accountId","sessionId","verified","isModerator","depth","roomId"]) assert.throws(()=>replyInput({ body:"text",[key]:randomUUID() }));
 assert.doesNotThrow(()=>emptyInteraction({})); for(const key of ["liked","saved","accountId"]) assert.throws(()=>emptyInteraction({[key]:true}));
});
test("reply and saved cursors have separate scopes and remain valid without the anchor record", () => {
 const root = randomUUID(); const cursor={id:randomUUID(),createdAt:"2026-01-01T00:00:00.000Z"};
 const encoded=encodeFeedCursor(cursor,`replies:${root}`); assert.deepEqual(parseFeedQuery(new URLSearchParams({cursor:encoded}),`replies:${root}`).cursor,cursor);
 assert.throws(()=>parseFeedQuery(new URLSearchParams({cursor:encoded}),"saved"));
 assert.throws(()=>parseFeedQuery(new URLSearchParams({cursor:encoded}),`replies:${randomUUID()}`));
 for(const limit of ["0","51","500"]) assert.throws(()=>parseFeedQuery(new URLSearchParams({limit}),"saved"));
});
