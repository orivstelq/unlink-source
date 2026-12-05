import {databaseName} from "../scripts/database-env";
import assert from "node:assert/strict";
import type {Client} from "pg";
import {randomUUID} from "node:crypto";
import type {RoomAction,RoomProposalData,RoomProposalRecord} from "../src/types/community-activation";
export function syntheticRoomData(suffix=randomUUID().slice(0,8)):RoomProposalData{return {name:`Synthetic creative practice ${suffix}`,slug:`synthetic-room-${suffix}`,purpose:"Synthetic community for arts, practical work and shared learning.",rules:"Synthetic test rules: discuss respectfully and do not share private information.",coverage:"Synthetic coverage fixture only. No actual staffed moderation is claimed.",fieldIds:["00000000-0000-4000-8100-000000000005","00000000-0000-4000-8100-000000000006"]};}
export function roomCommand(action:RoomAction,record?:Pick<RoomProposalRecord,"id"|"version">,data?:RoomProposalData,requestId=randomUUID()){
 return {action,requestId,payload:{id:record?.id??null,version:record?.version??0,data:data??null,gates:action==="approve"?{scope:true,rules:true,duplicates:true,reporting:true}:null,confirmation:action==="approve"?"APPROVE":action==="activate"?"ACTIVATE":null,reason:"review_complete"}};
}
// Called only after an empty/exclusively locked test harness owns all synthetic records.
export async function cleanupActivationFixtures(db:Client,owned:{proposalIds:string[];operatorIds:string[];eventIds?:string[]}){
 const actual=(await db.query("SELECT current_database() AS database,current_user AS role")).rows[0];assert.deepEqual(actual,{database:`${databaseName("test")}`,role:`${databaseName("test")}_owner`});
 assert.equal((await db.query("SELECT count(*)::int AS n FROM identity.room_proposals WHERE id=ANY($1::uuid[]) AND data->>'slug' NOT LIKE 'synthetic-%'",[owned.proposalIds])).rows[0].n,0,"Refuse non-synthetic proposal cleanup");
 assert.equal((await db.query("SELECT count(*)::int AS n FROM identity.community_operators o JOIN identity.accounts a ON a.id=o.account_id WHERE o.id=ANY($1::uuid[]) AND a.email NOT LIKE 'e2e_%' AND a.email NOT LIKE 'integration-%' AND a.email NOT LIKE 'activation-%' AND a.email NOT LIKE 'drill_%'",[owned.operatorIds])).rows[0].n,0,"Refuse non-synthetic operator cleanup");
 const rooms=(await db.query("SELECT room_id FROM identity.room_proposals WHERE id=ANY($1::uuid[]) AND room_id IS NOT NULL",[owned.proposalIds])).rows.map(row=>row.room_id);assert.ok(!rooms.some(id=>/^00000000-0000-4000-8000-/.test(id)));
 await db.query("BEGIN");try{
  await db.query("LOCK TABLE identity.room_activation_events IN ACCESS EXCLUSIVE MODE");
  const events=(await db.query("SELECT id FROM identity.room_activation_events WHERE proposal_id=ANY($1::uuid[]) OR operator_id=ANY($2::uuid[]) OR id=ANY($3::uuid[])",[owned.proposalIds,owned.operatorIds,owned.eventIds??[]])).rows.map(row=>row.id);
  if(events.length){await db.query("ALTER TABLE identity.room_activation_events DISABLE TRIGGER room_activation_immutable");await db.query("DELETE FROM identity.room_activation_events WHERE id=ANY($1::uuid[])",[events]);await db.query("ALTER TABLE identity.room_activation_events ENABLE TRIGGER room_activation_immutable");}
  await db.query("DELETE FROM identity.room_activation_receipts WHERE proposal_id=ANY($1::uuid[])",[owned.proposalIds]);
  await db.query("DELETE FROM identity.room_proposals WHERE id=ANY($1::uuid[])",[owned.proposalIds]);
  await db.query("DELETE FROM identity.community_operators WHERE id=ANY($1::uuid[])",[owned.operatorIds]);
  await db.query("DELETE FROM community.room_fields WHERE room_id=ANY($1::uuid[])",[rooms]);await db.query("DELETE FROM community.rooms WHERE id=ANY($1::uuid[])",[rooms]);await db.query("COMMIT");
 }catch(error){await db.query("ROLLBACK");throw error;}
}
