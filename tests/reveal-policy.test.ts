import assert from "node:assert/strict";
import test from "node:test";
import { addUtcDays, closedRevealWeek, revealInput, revealVisitInput, revealVisitOpen, revealWeek } from "../src/lib/reveal-policy";

const week = "2026-11-23";
const source = "c8a43f5d-5e93-4ac9-9d8b-cb51e430c02f";
const draft = { action: "save", week, releaseDay: "2026-11-30", version: -1, selections: [{ kind: "story", source }] };

test("Reveal coverage uses Monday and UTC at weekly and yearly boundaries", () => {
  assert.equal(closedRevealWeek(new Date("2026-12-07T00:00:00Z")), "2026-11-30");
  assert.equal(closedRevealWeek(new Date("2026-12-06T23:59:59Z")), week);
  assert.equal(addUtcDays("2026-12-28", 7), "2027-01-04");
  assert.throws(() => revealWeek("2026-11-24"), /Monday/);
  assert.throws(() => revealWeek("2026-02-30"), /valid date/);
});

test("Reveal publication and visits validate dates, exact request shape and versions", () => {
  assert.deepEqual(revealInput(draft), draft);
  for (const releaseDay of ["2026-11-29", "2026-12-07"]) assert.throws(() => revealInput({ ...draft, releaseDay }), /schedule/i);
  assert.throws(() => revealInput({ ...draft, accountId: source }));
  assert.throws(() => revealInput({ action: "approve", week, version: -1 }));
  assert.equal(revealInput({ action: "publish", week, version: 2 }).action, "publish");
  assert.equal(revealVisitOpen("2026-11-30", "2026-11-30"), true);
  assert.equal(revealVisitOpen("2026-11-30", "2026-12-06"), true);
  assert.equal(revealVisitOpen("2026-11-30", "2026-12-07"), false);
  assert.deepEqual(revealVisitInput({ week, remove: false }), { week, remove: false });
  assert.throws(() => revealVisitInput({ week, remove: true, day: "2026-12-01" }));
});

test("Reveal selections reject duplicate, oversized and unknown collections", () => {
  assert.throws(() => revealInput({ ...draft, selections: [{ kind: "story", source }, { kind: "outcome", source: source.toUpperCase() }] }), /distinct/);
  assert.throws(() => revealInput({ ...draft, selections: Array.from({ length: 4 }, (_, index) => ({ kind: "story", source: source.slice(0, -1) + index })) }), /three/);
  assert.throws(() => revealInput({ ...draft, selections: [{ kind: "constructor", source }] }));
  assert.throws(() => revealInput({ ...draft, selections: [] }));
});
