import assert from 'node:assert/strict';
import test from 'node:test';
import type {Client} from 'pg';
import {databaseSecurityInventory} from '../scripts/database-security-inventory';

test('catalog inventory rejects unowned targets before inspection and rolls back failed read-only inspection',async()=>{
 const database='unlinked_rehearsal_123456abcdef_test',commands:string[]=[];
 const mismatch={query:async(sql:string)=>{commands.push(sql);return {rows:[{database:'other',role:'other',login:'other'}]};}} as unknown as Client;
 await assert.rejects(databaseSecurityInventory(mismatch,'unlinked_dev'));assert.equal(commands.length,0);
 await assert.rejects(databaseSecurityInventory(mismatch,database));assert.equal(commands.length,1);assert.ok(!commands.includes('BEGIN READ ONLY'));
 await assert.rejects(databaseSecurityInventory(mismatch,'unlinked_restore_drill_123456abcdef'));assert.equal(commands.length,2);assert.ok(!commands.includes('BEGIN READ ONLY'));
 commands.length=0;
 const failed={query:async(sql:string)=>{
  commands.push(sql);
  if(sql.startsWith('SELECT current_database'))return {rows:[{database,role:database+'_owner',login:database+'_owner'}]};
  if(sql==='BEGIN READ ONLY'||sql==='ROLLBACK')return {rows:[]};
  throw Error('Synthetic unavailable catalog');
 }} as unknown as Client;
 await assert.rejects(databaseSecurityInventory(failed,database),/Synthetic unavailable catalog/);
 assert.equal(commands[1],'BEGIN READ ONLY');assert.equal(commands.at(-1),'ROLLBACK');
 assert.ok(commands.every(sql=>!/^\s*(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|GRANT|REVOKE)\b/i.test(sql)));
});

const database='unlinked_rehearsal_123456abcdef_test';
function fixture(change:{write?:boolean;create?:boolean;internalExecute?:boolean;publicDefault?:boolean}={}){
 const commands:string[]=[];
 const client={query:async(sql:string)=>{
  commands.push(sql);
  if(sql.startsWith('SELECT current_database'))return {rows:[{database,role:database+'_owner',login:database+'_owner'}]};
  if(sql==='BEGIN READ ONLY'||sql==='ROLLBACK')return {rows:[]};
  if(sql.includes('pg_stat_ssl'))return {rows:[{ssl:true}]};
  if(sql.includes('FROM pg_extension'))return {rows:[{extname:'pgcrypto',schema:'public'}]};
  if(sql.includes('c.relrowsecurity'))return {rows:['community.posts','community.structured_posts','community.fields','community.room_fields','identity.field_preferences','identity.field_follows','identity.career_shelves','identity.shelf_requests','identity.room_proposals','insider.messages'].map(name=>({schema:name.split('.')[0],name:name.split('.')[1],rls:true}))};
  if(sql.includes('FROM pg_policies'))return {rows:[]};
  if(sql.includes('FROM pg_proc'))return {rows:['community_actor','purge_account','reconcile_deletions'].map(name=>({schema:'identity',name,definer:true,owner:database+'_owner',configuration:['search_path=pg_catalog'],public_execute:false,execute_roles:[database+'_owner',...(change.internalExecute?[database+'_content']:[])]}))};
  if(sql.includes('r.rolcanlogin')){
   assert.ok(sql.includes('has_any_column_privilege')); // Table-only checks miss column INSERT/UPDATE grants.
   return {rows:['owner','content','identity','auth','onboarding','writer','safety','moderation','lifecycle','retention','curator','insider','mediaworker','activation'].map(s=>({name:database+'_'+s,login:true,elevated:false,memberships:false,owned_relations:0,verification_schema:false,identity_schema:false,writable_tables:change.write&&s==='content'?1:0,creatable_schemas:change.create&&s==='content'?1:0}))};
  }
  if(sql.includes('CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl'))return {rows:[{n:0}]};
  if(sql.includes('FROM pg_default_acl d JOIN pg_namespace'))return {rows:[]};
  if(sql.includes('d.defaclnamespace=0'))return {rows:[{public_execute:change.publicDefault??false}]};
  throw Error('Unexpected catalog query');
 }} as unknown as Client;
 return {client,commands};
}

test('absent schema defaults do not conceal global PUBLIC EXECUTE on future functions',async()=>{
 const {client,commands}=fixture({publicDefault:true});
 await assert.rejects(databaseSecurityInventory(client,database),/Migration 068 must deny global PUBLIC EXECUTE/);
 assert.equal(commands.at(-1),'ROLLBACK');
 const clean=await databaseSecurityInventory(fixture().client,database);
 assert.deepEqual(clean.publicDefaultPrivileges,[]);assert.equal(clean.globalFunctionDefaults.public_execute,false);
 assert.match(clean.futureFunctionDefaultsStatus,/^PASS:/);
});

for(const change of [{write:true},{create:true},{internalExecute:true}])test('catalog inventory rejects unexpected effective authority '+JSON.stringify(change),async()=>{
 const {client,commands}=fixture(change);await assert.rejects(databaseSecurityInventory(client,database));assert.equal(commands.at(-1),'ROLLBACK');
});
