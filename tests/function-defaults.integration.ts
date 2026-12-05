import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFile,readdir} from 'node:fs/promises';
import {Client} from 'pg';
import {databaseName,databaseUrl} from '../scripts/database-env';
import {applyDatabaseGrants} from '../scripts/database-grants';

const migration='20261121006800_private_function_defaults';
const schemas=['public','community','identity','verification','insider'];
const denied=(e:unknown)=>e instanceof Error&&'code'in e&&e.code==='42501';

async function defaults(owner:Client){
 const row=(await owner.query(`SELECT EXISTS(SELECT 1 FROM aclexplode(COALESCE(
  (SELECT defaclacl FROM pg_default_acl WHERE defaclrole=r.oid AND defaclnamespace=0 AND defaclobjtype='f'),
  acldefault('f',r.oid))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS global_public,
  (SELECT count(*)::int FROM pg_default_acl d JOIN pg_namespace n ON n.oid=d.defaclnamespace
   CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE d.defaclrole=r.oid AND d.defaclobjtype='f'
   AND n.nspname=ANY($1::text[]) AND a.grantee=0 AND a.privilege_type='EXECUTE') AS schema_public
  FROM pg_roles r WHERE r.rolname=current_user`,[schemas])).rows[0];
 assert.deepEqual(row,{global_public:false,schema_public:0});
}

async function functionACLs(owner:Client){
 return (await owner.query(`SELECT n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) AS arguments,
  p.proowner::text,p.prosecdef,p.proconfig,a.grantee::text,a.privilege_type,a.is_grantable
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
  WHERE n.nspname=ANY($1::text[]) ORDER BY 1,2,3,7,8`,[schemas.slice(1)])).rows;
}

async function history(owner:Client){
 const rows=(await owner.query('SELECT migration_name,checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name')).rows;
 const names=(await readdir('prisma/migrations')).filter(n=>/^\d/.test(n)).sort();
 assert.deepEqual(rows.map(r=>r.migration_name),names);
 for(const r of rows)assert.equal(r.checksum,createHash('sha256').update(await readFile(`prisma/migrations/${r.migration_name}/migration.sql`)).digest('hex'));
}

async function probes(owner:Client,content:Client,writer:Client,database:string){
 await defaults(owner);
 const suffix=randomBytes(6).toString('hex'),names=schemas.map((s,i)=>`${s}.default_probe_${suffix}_${i}`),created:string[]=[];
 try{
  for(const name of names){
   await owner.query(`CREATE FUNCTION ${name}() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS 'SELECT 42'`);created.push(name);
   const oid=(await owner.query('SELECT $1::regprocedure::oid AS oid',[name+'()'])).rows[0].oid;
   const acl=(await owner.query(`SELECT pg_get_userbyid(p.proowner) AS owner,p.prosecdef,p.proconfig,
    EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
    FROM pg_proc p WHERE p.oid=$1`,[oid])).rows[0];
   assert.deepEqual(acl,{owner:database+'_owner',prosecdef:true,proconfig:['search_path=pg_catalog'],public_execute:false});
   for(const c of [content,writer])assert.equal((await c.query("SELECT has_function_privilege(current_user,$1::oid,'EXECUTE') AS allowed",[oid])).rows[0].allowed,false);
   assert.equal((await owner.query(`SELECT ${name}() AS value`)).rows[0].value,42);
  }
  const community=names[1];
  for(const c of [content,writer])await assert.rejects(c.query(`SELECT ${community}()`),denied);
  await owner.query(`GRANT EXECUTE ON FUNCTION ${community}() TO "${database}_content"`);
  assert.equal((await content.query(`SELECT ${community}() AS value`)).rows[0].value,42);
  await assert.rejects(writer.query(`SELECT ${community}()`),denied);
  const actor=(await owner.query("SELECT 'identity.community_actor(uuid,boolean)'::regprocedure::oid AS oid")).rows[0].oid;
  for(const c of [content,writer])assert.equal((await c.query("SELECT has_function_privilege(current_user,$1::oid,'EXECUTE') AS allowed",[actor])).rows[0].allowed,false);
 }finally{for(const name of created.reverse())await owner.query(`DROP FUNCTION ${name}()`);}
}

test('isolated function defaults: real upgrade, fresh bootstrap and restore grant rebinding',async t=>{
 // No dotenv loading or ordinary test-name fallback: this suite writes only in
 // the namespaced TLS cluster created and verified by the hardened parent.
 assert.match(process.env.UNLINKED_DATABASE_REHEARSAL??'',/^[a-f0-9]{12}$/);
 const clients:Client[]=[];
 t.after(async()=>{await Promise.all(clients.map(c=>c.end()));});
 async function connect(target:'development'|'test',access:'owner'|'content'|'writer'){
  const database=databaseName(target),c=new Client({connectionString:databaseUrl(target,access)});clients.push(c);await c.connect();
  assert.deepEqual((await c.query('SELECT current_database() AS database,current_user AS role,session_user AS login')).rows[0],{database,role:database+'_'+access,login:database+'_'+access});
  assert.equal((await c.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0].ssl,true);
  return c;
 }
 const dev=await connect('development','owner'),fresh=await connect('test','owner');
 const devContent=await connect('development','content'),devWriter=await connect('development','writer');
 const freshContent=await connect('test','content'),freshWriter=await connect('test','writer');
 const db=databaseName('development');
 await t.test('67-to-68 Prisma upgrade removes global and additive defaults without changing existing function grants',async()=>{
  assert.equal((await dev.query('SELECT count(*)::int AS n FROM public._prisma_migrations WHERE finished_at IS NOT NULL')).rows[0].n,67);
  assert.equal((await dev.query(`SELECT EXISTS(SELECT 1 FROM aclexplode(COALESCE(
   (SELECT defaclacl FROM pg_default_acl WHERE defaclrole=r.oid AND defaclnamespace=0 AND defaclobjtype='f'),acldefault('f',r.oid))) a
   WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS global_public FROM pg_roles r WHERE rolname=current_user`)).rows[0].global_public,true);
  // Deliberate adversarial defaults only in this task-owned pre-upgrade DB.
  await dev.query('ALTER DEFAULT PRIVILEGES IN SCHEMA community GRANT EXECUTE ON FUNCTIONS TO PUBLIC');
  const name='community.upgrade_probe_'+randomBytes(6).toString('hex');
  try{
   await dev.query(`CREATE FUNCTION ${name}() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS 'SELECT 7'`);
   await dev.query(`GRANT USAGE ON SCHEMA community TO "${db}_content","${db}_writer"`);
   assert.equal((await devWriter.query(`SELECT ${name}() AS value`)).rows[0].value,7,'Pre-fix PUBLIC default exposes a new synthetic function');
   await dev.query(`REVOKE ALL ON FUNCTION ${name}() FROM PUBLIC; GRANT EXECUTE ON FUNCTION ${name}() TO "${db}_content"`);
   const before=await functionACLs(dev);
   execFileSync(process.execPath,['node_modules/prisma/build/index.js','migrate','deploy'],{env:{...process.env,MIGRATION_DATABASE_URL:databaseUrl('development','owner')},stdio:'pipe'});
   assert.deepEqual(await functionACLs(dev),before,'Default changes must not alter any existing function owner, path or EXECUTE ACL');
   assert.equal((await devContent.query(`SELECT ${name}() AS value`)).rows[0].value,7);await assert.rejects(devWriter.query(`SELECT ${name}()`),denied);
   await probes(dev,devContent,devWriter,db);await history(dev);
  }finally{await dev.query(`DROP FUNCTION IF EXISTS ${name}()`);}
  await applyDatabaseGrants(dev,db);
 });
 await t.test('fresh bootstrap denies new functions in all application schemas until an explicit grant',async()=>{
  await history(fresh);await probes(fresh,freshContent,freshWriter,databaseName('test'));
 });
 await t.test('grant rebinding repairs omitted default ACLs and schema overrides without changing runtime function authority',async()=>{
  const before=await functionACLs(fresh);
  await fresh.query('ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC; ALTER DEFAULT PRIVILEGES IN SCHEMA public,community GRANT EXECUTE ON FUNCTIONS TO PUBLIC');
  await applyDatabaseGrants(fresh,databaseName('test'));
  assert.deepEqual(await functionACLs(fresh),before);await probes(fresh,freshContent,freshWriter,databaseName('test'));
 });
 await t.test('migration rejects an unauthorized effective creator before altering defaults',async()=>{
  try{await assert.rejects(freshWriter.query(await readFile(`prisma/migrations/${migration}/migration.sql`,'utf8')),denied);}finally{await freshWriter.query('ROLLBACK');}
  await defaults(fresh);
 });
 await t.test('SET ROLE uses effective owner defaults rather than the bootstrap login defaults',async()=>{
  const url=new URL(process.env.UNLINKED_ADMIN_URL!);assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,process.env.UNLINKED_REHEARSAL_PORT);assert.equal(url.username,'rehearsal_admin');url.pathname='/'+db;
  const admin=new Client({connectionString:url.toString()});clients.push(admin);await admin.connect();
  assert.equal((await admin.query('SELECT pg_postmaster_start_time()::text AS started')).rows[0].started,(await dev.query('SELECT pg_postmaster_start_time()::text AS started')).rows[0].started);
  await admin.query('BEGIN');
  try{
   await admin.query(`SET LOCAL ROLE "${db}_owner"`);await defaults(admin);
   const name='community.role_probe_'+randomBytes(6).toString('hex');
   await admin.query(`CREATE FUNCTION ${name}() RETURNS integer LANGUAGE sql SET search_path=pg_catalog AS 'SELECT 1'`);
   const row=(await admin.query(`SELECT pg_get_userbyid(proowner) AS owner,EXISTS(SELECT 1 FROM aclexplode(COALESCE(proacl,acldefault('f',proowner))) a WHERE a.grantee=0) AS public_execute FROM pg_proc WHERE oid=$1::regprocedure`,[name+'()'])).rows[0];
   assert.deepEqual(row,{owner:db+'_owner',public_execute:false});
  }finally{await admin.query('ROLLBACK');}
 });
});
