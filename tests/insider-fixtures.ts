import {databaseName} from "../scripts/database-env";
import assert from 'node:assert/strict';import type{Client}from'pg';
export async function cleanupInsiderFixtures(owner:Client,ids:string[]){
 assert.deepEqual((await owner.query('SELECT current_database() AS db,current_user AS role')).rows[0],{db:`${databaseName("test")}`,role:`${databaseName("test")}_owner`});
 if(!ids.length)return;await owner.query('BEGIN');try{
 await owner.query('ALTER TABLE identity.insider_actions DISABLE TRIGGER insider_audit_immutable');
 await owner.query('DELETE FROM identity.insider_actions WHERE message_id IN(SELECT id FROM insider.messages WHERE conversation_id=ANY($1::uuid[]))',[ids]);
 await owner.query('ALTER TABLE identity.insider_actions ENABLE TRIGGER insider_audit_immutable');
 await owner.query('DELETE FROM identity.insider_reports WHERE message_id IN(SELECT id FROM insider.messages WHERE conversation_id=ANY($1::uuid[]))',[ids]);
 for(let depth=3;depth>=0;depth--)await owner.query('DELETE FROM insider.messages WHERE conversation_id=ANY($1::uuid[]) AND depth=$2',[ids,depth]);
 await owner.query('DELETE FROM insider.conversations WHERE id=ANY($1::uuid[])',[ids]);await owner.query('COMMIT');
 }catch(e){await owner.query('ROLLBACK');throw e;}
}
// Only suites that required an initially empty, exclusively locked synthetic database use this.
export async function cleanupInsiderTestSafety(owner:Client){
 assert.deepEqual((await owner.query('SELECT current_database() AS db,current_user AS role,(SELECT count(*)::int FROM identity.accounts) AS accounts')).rows[0],{db:`${databaseName("test")}`,role:`${databaseName("test")}_owner`,accounts:0});
 await owner.query('BEGIN');try{await owner.query('ALTER TABLE identity.moderator_access_events DISABLE TRIGGER audit_immutable');await owner.query('DELETE FROM identity.moderator_access_events');await owner.query('ALTER TABLE identity.moderator_access_events ENABLE TRIGGER audit_immutable');await owner.query('DELETE FROM identity.retired_emails;DELETE FROM identity.retired_usernames;DELETE FROM identity.deletion_ledger');await owner.query('COMMIT');}catch(e){await owner.query('ROLLBACK');throw e;}
}
