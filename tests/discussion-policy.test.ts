import assert from "node:assert/strict";
import test from "node:test";
import { discussionInput, loopDiscoveryView } from "../src/lib/discussion-policy";

test("follow-up actions reject extra keys, false identity claims, unbounded text and invalid revisions", () => {
  assert.deepEqual(discussionInput({ action:"follow", following:false }), { action:"follow", following:false });
  assert.deepEqual(discussionInput({ action:"update", state:"resolved", note:"  Optional note. ", version:0 }),
    { action:"update", state:"resolved", note:"Optional note.", version:0 });
  assert.deepEqual(discussionInput({ action:"update", state:"pending", note:"", version:0 }),
    { action:"update", state:"pending", note:null, version:0 });
  assert.deepEqual(discussionInput({ action:"read", version:2 }), { action:"read", version:2 });
  for (const input of [
    { action:"follow", following:true, accountId:"forged" },
    { action:"read", version:0 }, { action:"read", version:3.1 },
    { action:"update", state:"pending", note:"hidden update", version:0 },
    { action:"update", state:"resolved", note:"a".repeat(1001), version:0 },
    { action:"update", state:"__proto__", note:"", version:0 },
  ]) assert.throws(() => discussionInput(input));
  assert.equal(loopDiscoveryView("updates"),"updates");
  assert.throws(() => loopDiscoveryView("ranked"));
});
