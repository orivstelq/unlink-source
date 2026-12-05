import assert from "node:assert/strict";
import test from "node:test";
import {communityTime} from "../src/lib/community-time";

test("community metadata uses the same minute-precision UTC clock regardless of input offset",()=>{
  assert.equal(communityTime("2026-11-14T09:04:59Z"),"14 Nov 2026, 09:04 UTC");
  assert.equal(communityTime("2026-11-14T00:30:00+05:30"),"13 Nov 2026, 19:00 UTC");
});
test("invalid metadata cannot silently render as a plausible creation date",()=>{
  assert.throws(()=>communityTime("not-a-date"),RangeError);
});
