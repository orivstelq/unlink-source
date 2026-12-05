// Test-only launcher. Mounted read-only by the disposable controller, never packaged.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire('/run/local-runtime/package.json'),{Client}=require('pg');
try {
 const manifest=JSON.parse(fs.readFileSync('/run/local-runtime/manifest.json','utf8'));
 assert.equal(process.env.NODE_ENV,'production');
 assert.ok(manifest.expires>Date.now()&&manifest.expires<Date.now()+1800000);
 assert.match(manifest.run,/^[0-9a-f]{12}$/);
 assert.equal(process.env.PGSSLMODE,'verify-full');
 assert.equal(process.env.NODE_EXTRA_CA_CERTS,'/run/local-runtime/ca.crt');
 for(const key of Object.keys(process.env))assert.ok(!/MIGRATION_DATABASE|ADMIN_URL|RETENTION_DATABASE|MEDIAWORKER_DATABASE|DELETION_LEDGER|REHEARSAL|NODE_TLS_REJECT|PGPASSWORD/.test(key));
 const {authSettings}=await import('/run/local-runtime/auth-policy.ts');authSettings(process.env);
 const origin=new URL(process.env.AUTH_BASE_URL);assert.equal(origin.protocol,'https:');assert.equal(origin.hostname,'127.0.0.1');
 for(const role of ['content','identity','auth','onboarding','writer','safety','moderation','lifecycle','curator','insider','activation']){
  const u=new URL(process.env[role.toUpperCase()+'_DATABASE_URL']);
  if(manifest.privateHost)assert.equal(manifest.privateHost,`db-${manifest.run}.rehearsal.invalid`);assert.equal(u.hostname,manifest.privateHost??'127.0.0.1');assert.equal(u.port,'5432');assert.equal(u.pathname,'/unlinked_dev');assert.equal(u.username,'unlinked_dev_'+role);assert.ok(u.password);assert.equal(u.search,'');
  const c=new Client({connectionString:u.toString(),connectionTimeoutMillis:1500});
  try{await c.connect();const r=(await c.query("SELECT current_database() AS db,current_user AS role,pg_postmaster_start_time()::text AS fingerprint,(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls,(rolsuper OR rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) AS elevated FROM pg_roles WHERE rolname=current_user")).rows[0];assert.equal(r.db,'unlinked_dev');assert.equal(r.role,u.username);assert.equal(r.fingerprint,manifest.fingerprint);assert.equal(r.tls,true);assert.equal(r.elevated,false);}finally{await c.end();}
 }
 await import('/app/server.js');
}catch{console.error('Local runtime configuration or isolated dependency verification failed');process.exitCode=1;}
