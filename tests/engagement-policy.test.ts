import assert from "node:assert/strict";
import test from "node:test";
import { pulseAdminInput, pulseDay, pulseVoteInput, storyInput } from "../src/lib/engagement-policy";

test("story inputs are text-only, category-scoped and bounded", () => {
  const draft = { roomSlug: "dev-room", title: " Synthetic story ", body: " Test narrative. ", category: "culture" };
  assert.deepEqual(storyInput(draft), { ...draft, title: "Synthetic story", body: "Test narrative." });
  for (const input of [
    { ...draft, body: "a".repeat(1001) }, { ...draft, title: "a".repeat(101) },
    { ...draft, category: "__proto__" }, { ...draft, accountId: "forged" },
    { ...draft, images: [] }, { ...draft, body: "\ud800" },
  ]) assert.throws(() => storyInput(input));
});

test("poll input accepts real UTC dates and rejects identity, tally or version overrides", () => {
  const id = "00000000-0000-4000-8000-000000000005";
  assert.equal(pulseDay("2028-02-29"), "2028-02-29");
  for (const value of ["2027-02-29", "2026-12-04T00:00Z", "0000-01-01", null]) {
    assert.throws(() => pulseDay(value));
  }
  assert.deepEqual(pulseVoteInput({ pollId: id, choice: 2 }), { pollId: id, choice: 2 });
  assert.throws(() => pulseVoteInput({ pollId: id, choice: 1, accountId: id }));
  assert.throws(() => pulseVoteInput({ pollId: id, choice: "2" }));
  const draft = { action: "save", day: "2028-02-29", question: "Test question?", options: [" First ", "Second"], version: null };
  assert.deepEqual(pulseAdminInput(draft), { day: draft.day, question: draft.question, options: ["First", "Second"], version: null });
  for (const changed of [
    { ...draft, version: -1 }, { ...draft, options: ["First", "first"] }, { ...draft, count: 10 },
    { ...draft, options: ["One", "Bad\nOption"] },
  ]) assert.throws(() => pulseAdminInput(changed));
});
