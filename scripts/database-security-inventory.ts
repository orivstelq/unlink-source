/** Catalog-only evidence for the already-verified disposable rehearsal; never reads account rows or credentials. */
import assert from 'node:assert/strict';
import type {Client} from 'pg';
const suffixes=['owner','content','identity','auth','onboarding','writer','safety','moderation','lifecycle','retention','curator','insider','mediaworker','activation'];

export async function databaseSecurityInventory(client:Client,database:string){
 assert.match(database,/^(unlinked_rehearsal_[a-f0-9]{12}_(dev|test)|unlinked_restore_drill_[a-f0-9]{12})$/);
 const identity=(await client.query('SELECT current_database() AS database,current_user AS role,session_user AS login')).rows[0];
 assert.deepEqual(identity,{database,role:database+'_owner',login:database+'_owner'},'Catalog target must be the known isolated owner');
 await client.query('BEGIN READ ONLY');
 try{
  const transport=(await client.query('SELECT s.ssl,s.version,s.bits FROM pg_catalog.pg_stat_ssl s WHERE s.pid=pg_backend_pid()')).rows[0];assert.equal(transport?.ssl,true);
  const extensions=(await client.query('SELECT e.extname,e.extversion,n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace ORDER BY e.extname')).rows;
  assert.ok(extensions.some(e=>e.extname==='pgcrypto'&&e.schema==='public'));
  const tables=(await client.query(`SELECT n.nspname AS schema,c.relname AS name,c.relrowsecurity AS rls,c.relforcerowsecurity AS force_rls,
   pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname=ANY($1::text[]) AND c.relkind IN('r','p') ORDER BY 1,2`,[['community','identity','verification','insider']])).rows;
  for(const table of ['community.posts','community.structured_posts','community.fields','community.room_fields','identity.field_preferences','identity.field_follows','identity.career_shelves','identity.shelf_requests','identity.room_proposals','insider.messages'])assert.ok(tables.some(t=>t.schema+'.'+t.name===table&&t.rls),table+' must retain RLS');
  const policies=(await client.query(`SELECT schemaname,tablename,policyname,permissive,roles,cmd FROM pg_policies
   WHERE schemaname=ANY($1::text[]) ORDER BY 1,2,3`,[['community','identity','verification','insider']])).rows;
  const functions=(await client.query(`SELECT n.nspname AS schema,p.proname AS name,pg_get_function_identity_arguments(p.oid) AS arguments,
   p.prosecdef AS definer,pg_get_userbyid(p.proowner) AS owner,p.proconfig AS configuration,
   ARRAY(SELECT r.rolname::text FROM pg_roles r WHERE r.rolname=ANY($2::text[]) AND has_function_privilege(r.oid,p.oid,'EXECUTE') ORDER BY r.rolname) AS execute_roles,
   EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
   FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=ANY($1::text[]) ORDER BY 1,2,3`,[['community','identity','verification','insider'],suffixes.map(s=>database+'_'+s)])).rows;
  assert.ok(functions.some(f=>f.definer));
  assert.ok(functions.every(f=>!f.public_execute),'No PUBLIC execution of custom functions');
  assert.ok(functions.filter(f=>f.definer).every(f=>f.owner===database+'_owner'&&f.configuration?.includes('search_path=pg_catalog')),'Definers retain isolated owner and fixed safe search path');
  for(const name of ['community_actor','purge_account','reconcile_deletions']){
   const internal=functions.filter(f=>f.schema==='identity'&&f.name===name);assert.ok(internal.length>0);
   assert.ok(internal.every(f=>f.execute_roles.length===1&&f.execute_roles[0]===database+'_owner'),'Internal maintenance/actor helpers must remain owner-only');
  }
  const roles=(await client.query(`SELECT r.rolname AS name,r.rolcanlogin AS login,
   (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR r.rolinherit) AS elevated,
   EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) AS memberships,
   (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relowner=r.oid AND n.nspname=ANY($2::text[])) AS owned_relations,
   (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN('r','p') AND n.nspname=ANY($2::text[]) AND
    (has_table_privilege(r.oid,c.oid,'INSERT') OR has_any_column_privilege(r.oid,c.oid,'INSERT') OR has_table_privilege(r.oid,c.oid,'UPDATE') OR has_any_column_privilege(r.oid,c.oid,'UPDATE') OR has_table_privilege(r.oid,c.oid,'DELETE') OR has_table_privilege(r.oid,c.oid,'TRUNCATE'))) AS writable_tables,
   (SELECT count(*)::int FROM pg_namespace n WHERE n.nspname=ANY($3::text[]) AND has_schema_privilege(r.oid,n.oid,'CREATE')) AS creatable_schemas,
   has_schema_privilege(r.oid,'identity','USAGE') AS identity_schema,has_schema_privilege(r.oid,'verification','USAGE') AS verification_schema
   FROM pg_roles r WHERE r.rolname=ANY($1::text[]) ORDER BY r.rolname`,[suffixes.map(s=>database+'_'+s),['community','identity','verification','insider'],['public','community','identity','verification','insider']])).rows;
  assert.equal(roles.length,suffixes.length);assert.ok(roles.every(r=>!r.elevated&&!r.memberships&&r.login));
  for(const r of roles.filter(r=>r.name!==database+'_owner')){
   assert.equal(r.owned_relations,0);assert.equal(r.verification_schema,false);assert.equal(r.creatable_schemas,0,'Runtime schema CREATE must be denied');
   if(![database+'_identity',database+'_auth'].includes(r.name))assert.equal(r.writable_tables,0,r.name+' must remain function-only/read-only');
  }
  assert.equal(roles.find(r=>r.name===database+'_content')?.identity_schema,false);
  const publicTablePrivileges=(await client.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
   WHERE c.relkind IN('r','p') AND n.nspname=ANY($1::text[]) AND a.grantee=0`,[['community','identity','verification','insider']])).rows[0].n;assert.equal(publicTablePrivileges,0);
  const defaults=(await client.query(`SELECT n.nspname AS schema,d.defaclobjtype AS object_type,a.privilege_type
   FROM pg_default_acl d JOIN pg_namespace n ON n.oid=d.defaclnamespace CROSS JOIN LATERAL aclexplode(d.defaclacl) a
   WHERE pg_get_userbyid(d.defaclrole)=$1 AND n.nspname=ANY($2::text[]) AND a.grantee=0 ORDER BY 1,2,3`,[database+'_owner',['public','community','identity','verification','insider']])).rows;assert.equal(defaults.length,0);
  // Per-schema ACLs add to global defaults; an absent schema ACL cannot prove future functions deny PUBLIC.
  const globalFunctionDefaults=(await client.query(`SELECT EXISTS(SELECT 1 FROM aclexplode(COALESCE(
   (SELECT d.defaclacl FROM pg_default_acl d WHERE d.defaclrole=r.oid AND d.defaclnamespace=0 AND d.defaclobjtype='f'),
   acldefault('f',r.oid))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
   FROM pg_roles r WHERE r.rolname=$1`,[database+'_owner'])).rows[0];
  assert.equal(typeof globalFunctionDefaults?.public_execute,'boolean');
  assert.equal(globalFunctionDefaults.public_execute,false,'Migration 068 must deny global PUBLIC EXECUTE for future functions');
  return {scope:'disposable catalog only; no account/content rows or password hashes',transport,extensions,tables,policies,functions,roles,publicTablePrivileges,publicDefaultPrivileges:defaults,
   globalFunctionDefaults, futureFunctionDefaultsStatus:'PASS: global and checked schema defaults deny PUBLIC EXECUTE',
   ownerBypass:'RLS is not forced globally; owner/definer paths require function authorization and runtime ownership denial'};
 }finally{await client.query('ROLLBACK');}
}
