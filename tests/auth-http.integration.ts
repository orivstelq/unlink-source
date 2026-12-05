import {parseHttpTestDiagnostics,safeHttpError} from "../src/lib/http-test-diagnostics";
import {cleanupActivationFixtures,syntheticRoomData,roomCommand} from './community-activation-fixtures';
import {syntheticVideos,processSyntheticVideoJobsAsync} from './video-fixtures';
import {cleanupInsiderFixtures} from './insider-fixtures';
import {noteFields,crossroadsFields} from './structured-fixtures';
import {interviewFields} from "./interview-fixtures";
import {companyFields,approveSyntheticCompany,cleanupCompanyReviewFixtures} from './company-fixtures';
import "dotenv/config";
import sharp from "sharp";
import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { databaseName, databaseUrl } from "../scripts/database-env";

class CookieJar {
  values = new Map<string, string>();
  update(response: Response) {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (/max-age=0/i.test(cookie) || !value) this.values.delete(name);
      else this.values.set(name, value);
    }
  }
  header() { return [...this.values].map(([name, value]) => `${name}=${value}`).join("; "); }
  copy() { const copy = new CookieJar(); copy.values = new Map(this.values); return copy; }
}

test("real Next.js HTTP authentication, onboarding, and persistent community", { timeout: 300000 }, async (t) => {
  const owner = new Client({ connectionString: databaseUrl("test", "owner") });
  const companyIds:string[]=[];
  const activationProposals=new Set<string>(),activationOperators=new Set<string>();
  const mediaIds=new Set<string>();
  const insiderThreads:string[]=[];
  let cleanup: () => Promise<void> = () => owner.end();
  t.after(() => cleanup());
  await owner.connect();
  const connected = await owner.query("SELECT current_database() AS database, current_user AS role");
  assert.deepEqual(connected.rows[0], { database: `${databaseName("test")}`, role: `${databaseName("test")}_owner` });
  const initial = await owner.query("SELECT count(*) AS count FROM identity.accounts");
  assert.equal(initial.rows[0].count, "0", "Run the foundation suite first; HTTP tests require the dedicated test database to have no account fixtures");
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM community.companies")).rows[0].n,0,"Empty company fixtures required");
  const serverSocket = createServer();
  await new Promise<void>((accept) => serverSocket.listen(0, "127.0.0.1", accept));
  const address = serverSocket.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((accept, reject) => serverSocket.close((error) => error ? reject(error) : accept()));
  const origin = `http://127.0.0.1:${port}`;
  const captureRelative = `.tmp/auth-mail-test-${randomUUID()}`;
  const capture = resolve(captureRelative);
  await mkdir(capture, { recursive: true, mode: 0o700 });
  const runId = randomUUID();
  const mediaRelative=`.tmp/media-test-${runId}`;
  await mkdir(mediaRelative,{mode:0o700});
  const runtimeRelative = `.tmp/next-http-${runId}`;
  await mkdir(runtimeRelative, { recursive: true, mode: 0o700 });
  await writeFile(resolve(runtimeRelative, "tsconfig.json"), JSON.stringify({ extends: "../../tsconfig.json", compilerOptions: { baseUrl: resolve(".") }, include: ["../../next-env.d.ts", "../../src/**/*.ts", "../../src/**/*.tsx"], exclude: ["../../node_modules"] }), { mode: 0o600 });
  const secret = randomBytes(48).toString("hex");
  const sensitive = [secret];
  const emails: string[] = [];
  const mailFiles = new Set<string>();
  let output = "";
  const trace:Record<string,unknown>[]=[];let requestSequence=0;
  t.beforeEach(context=>{trace.push({event:'test-start',name:context.name,at:Date.now()});});
  t.afterEach(context=>{trace.push({event:'test-end',name:context.name,at:Date.now()});});
  const diagnosticRelative=`.tmp/http-investigation-${runId}`;await mkdir(diagnosticRelative,{mode:0o700});
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: {
      ...process.env,
      // Next must not refill maintenance credentials from the checkout .env.
      MIGRATION_DATABASE_URL:"",TEST_MIGRATION_DATABASE_URL:"",UNLINKED_ADMIN_URL:"",
      RETENTION_DATABASE_URL:"",TEST_RETENTION_DATABASE_URL:"",DELETION_LEDGER_KEY:"",TEST_DELETION_LEDGER_KEY:"",
      NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", UNLINKED_HTTP_TEST_RUN_ID: runId, UNLINKED_HTTP_DIAGNOSTICS:"1",
      AUTH_BASE_URL: origin, BETTER_AUTH_SECRET: secret, UNLINKED_DATABASE_TARGET: "test",
      AUTH_MAIL_TRANSPORT: "capture", AUTH_MAIL_CAPTURE_DIR: captureRelative,
      AUTH_EMAIL_FROM: "Unlinked <fixture@unlinked.example>", AUTH_TRUSTED_IP_HEADER: "x-real-ip",
      MEDIA_STORAGE_PROVIDER:"local",MEDIA_TEST_STORAGE_DIR:mediaRelative,VIDEO_PROCESSING_ENABLED:"local",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (chunk) => { output += chunk.toString(); });
  server.stderr.on("data", (chunk) => { output += chunk.toString(); });

  cleanup = async () => {
    try {
      server.kill("SIGTERM");
      if (server.exitCode === null) await Promise.race([
        new Promise<void>((accept) => server.once("exit", () => accept())), delay(5000).then(() => { server.kill("SIGKILL"); }),
      ]);
      await owner.query("DROP TRIGGER IF EXISTS integration_fail_discovery ON identity.accounts; DROP FUNCTION IF EXISTS identity.integration_fail_discovery()");
      await owner.query("DROP TRIGGER IF EXISTS integration_fail_social ON identity.accounts; DROP FUNCTION IF EXISTS identity.integration_fail_social()");
      await owner.query("DROP TRIGGER IF EXISTS integration_fail_account ON identity.accounts; DROP FUNCTION IF EXISTS identity.integration_fail_account()");
      await owner.query("DROP TRIGGER IF EXISTS integration_fail_mapping ON identity.account_profiles; DROP FUNCTION IF EXISTS identity.integration_fail_mapping()");
      const users = await owner.query("SELECT id FROM identity.accounts WHERE email = ANY($1::text[])", [emails]);
      const ids = users.rows.map((row) => row.id as string);
      for(const row of (await owner.query("SELECT id FROM identity.media_uploads WHERE account_id=ANY($1::uuid[])",[ids])).rows)mediaIds.add(row.id);
      await owner.query("DROP TRIGGER IF EXISTS integration_fail_post ON community.posts; DROP FUNCTION IF EXISTS community.integration_fail_post()");
      // Only the strictly verified test-owner connection may remove synthetic audit fixtures.
      const fixturePosts = (await owner.query("SELECT id FROM community.posts WHERE profile_id IN (SELECT profile_id FROM identity.account_profiles WHERE account_id=ANY($1::uuid[]))", [ids])).rows.map((r) => r.id);
      await owner.query("BEGIN");
      try {
        await owner.query("ALTER TABLE identity.moderation_events DISABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events DISABLE TRIGGER audit_immutable");
        await owner.query("DELETE FROM identity.moderation_events");
        await owner.query("DELETE FROM identity.moderator_access_events");
        await owner.query("ALTER TABLE identity.moderation_events ENABLE TRIGGER audit_immutable; ALTER TABLE identity.moderator_access_events ENABLE TRIGGER audit_immutable");
        await owner.query("COMMIT");
      } catch (error) { await owner.query("ROLLBACK"); throw error; }
      await owner.query("DELETE FROM identity.post_reports WHERE post_id=ANY($1::uuid[]) OR account_id=ANY($2::uuid[])", [fixturePosts, ids]);
      await owner.query("DELETE FROM identity.moderator_memberships WHERE account_id=ANY($1::uuid[])", [ids]);
      await owner.query("DELETE FROM community.posts WHERE profile_id IN (SELECT profile_id FROM identity.account_profiles WHERE account_id = ANY($1::uuid[]))", [ids]);
      await owner.query("UPDATE community.companies SET status='inactive',merged_into_id=NULL WHERE id=ANY($1::uuid[])",[companyIds]);
      await owner.query("DELETE FROM community.companies WHERE id=ANY($1::uuid[])",[companyIds]);
      await cleanupCompanyReviewFixtures(owner);
      const profiles = await owner.query("DELETE FROM identity.account_profiles WHERE account_id = ANY($1::uuid[]) RETURNING profile_id", [ids]);
      await owner.query("DELETE FROM community.profiles WHERE id = ANY($1::uuid[])", [profiles.rows.map((row) => row.profile_id)]);
      await owner.query("DELETE FROM identity.auth_verification_tokens WHERE value = ANY($1::text[])", [ids]);
      await owner.query("DELETE FROM verification.metadata WHERE account_id = ANY($1::uuid[])", [ids]);
      await owner.query("DELETE FROM identity.accounts WHERE id = ANY($1::uuid[])", [ids]);
      await cleanupInsiderFixtures(owner,insiderThreads);
      await cleanupActivationFixtures(owner,{proposalIds:[...activationProposals],operatorIds:[...activationOperators]});
      await owner.query("DELETE FROM identity.auth_rate_limits; DELETE FROM identity.post_reports; DELETE FROM identity.deletion_ledger; DELETE FROM identity.retired_emails; DELETE FROM identity.retired_usernames");
      for (const file of await readdir(capture)) {
        let mail;
        try { mail = JSON.parse(await readFile(resolve(capture, file), "utf8")); }
        catch (error) {
          // Capture is written asynchronously; retry a file observed mid-write.
          if (error instanceof SyntaxError) continue;
          throw error;
        }
        const link = String(mail.text).match(/https?:\/\/[^\s]+/)?.[0];
        if (link) {
          const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token");
          if (token) sensitive.push(token);
        }
      }
      assert.ok(sensitive.every((value) => !output.includes(value)), "Server output must not contain passwords, raw tokens, or auth secrets");
      assert.ok(emails.every(value=>!output.includes(value)),"Server output must not contain authentication email addresses");
    } finally {
      try {
        await writeFile(resolve(diagnosticRelative,'events.json'),JSON.stringify({trace,server:parseHttpTestDiagnostics(output)},null,2),{mode:0o600});
        console.log(JSON.stringify({httpDiagnosticEvidence:diagnosticRelative}));
      } finally {
        // Evidence publication must not prevent private fixture cleanup. Failures
        // remain test failures; finally blocks still close/remove owned resources.
        try {
          await owner.query("DELETE FROM identity.media_uploads WHERE id=ANY($1::uuid[])",[[...mediaIds]]);
        } finally {
          try { await owner.end(); }
          finally {
            await Promise.all([
              rm(mediaRelative,{recursive:true,force:true}),
              rm(capture, { recursive: true, force: true }),
              rm(runtimeRelative, { recursive: true, force: true }),
            ]);
          }
        }
      }
    }
  };

  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null) {
      let diagnostic = output;
      for (const [key, value] of Object.entries({ ...process.env, BETTER_AUTH_SECRET: secret })) {
        if (value && /SECRET|PASSWORD|DATABASE_URL|API_KEY/.test(key)) {
          diagnostic = diagnostic.replaceAll(value, "[redacted]");
          if (key.endsWith("DATABASE_URL")) diagnostic = diagnostic.replaceAll(decodeURIComponent(new URL(value).password), "[redacted]");
        }
      }
      throw new Error(`Next.js test server exited before readiness (code ${server.exitCode}): ${diagnostic.slice(-3000)}`);
    }
    try {
      if ((await fetch(`${origin}/sign-in`, { signal: AbortSignal.timeout(3000) })).status === 200) break;
    } catch { /* Wait for compilation without exposing server logs or secrets. */ }
    if (attempt === 119) throw new Error("Next.js authentication test server did not become ready");
    await delay(250);
  }

  async function request(path: string, body?: object, jar = new CookieJar(), extra: Record<string, string> = {}) {
    const correlation=path==='/api/account/delete'?`delete-${++requestSequence}`:undefined;
    const started=Date.now(),outputOffset=output.length;if(correlation)trace.push({event:'request-start',correlation,at:started});
    const response = await fetch(`${origin}${path}`, {
      method: body ? "POST" : "GET", redirect: "manual", signal: AbortSignal.timeout(20000),
      headers: { origin, cookie: jar.header(), ...(correlation?{"x-unlink-test-request":correlation}:{}), ...(body ? { "Content-Type": "application/json" } : {}), ...extra },
      body: body ? JSON.stringify(body) : undefined,
    });
    if(correlation){
      trace.push({event:'request-end',correlation,at:Date.now(),status:response.status,contentType:response.headers.get('content-type')});
      if(response.status>=500){const recent=output.slice(outputOffset);const frames=recent.split('\n').filter(line=>/^\s*at /.test(line)).slice(-20);trace.push({event:'request-console-summary',correlation,at:Date.now(),error:safeHttpError({name:'Error',message:recent,stack:'filtered\n'+frames.join('\n')})});}
    }
    jar.update(response);
    const activationContext=response.headers.get('x-unlinked-activation-context');if(activationContext)sensitive.push(activationContext);
    const context=response.headers.get('x-unlinked-insider-context');if(context)sensitive.push(context);
    const fieldsContext=response.headers.get('x-unlinked-fields-context');if(fieldsContext)sensitive.push(fieldsContext);
    return response;
  }
  async function clearLimits() { await owner.query("DELETE FROM identity.auth_rate_limits"); }
  async function mailToken(kind: "verification" | "reset", email: string) {
    for (let attempt = 0; attempt < 80; attempt++) {
      for (const file of await readdir(capture)) {
        if (mailFiles.has(file)) continue;
        let mail;
        try { mail = JSON.parse(await readFile(resolve(capture, file), "utf8")); }
        catch (error) {
          // Capture is written asynchronously; retry a file observed mid-write.
          if (error instanceof SyntaxError) continue;
          throw error;
        }
        if (mail.kind !== kind || mail.to !== email) continue;
        mailFiles.add(file);
        const match = String(mail.text).match(/https?:\/\/[^\s]+/);
        assert.ok(match);
        const url = new URL(match[0]);
        assert.equal(url.search, "", "Mail tokens must not appear in HTTP query strings");
        const token = new URLSearchParams(url.hash.slice(1)).get("token");
        assert.ok(token);
        sensitive.push(token);
        return token;
      }
      await delay(50);
    }
    throw new Error("Development capture did not receive the expected authentication email");
  }
  async function register() {
    const email = `integration-${randomUUID()}@example.test`;
    const password = `Fixture-${randomBytes(20).toString("hex")}`;
    emails.push(email); sensitive.push(password);
    const response = await request("/api/auth/sign-up/email", { email, password });
    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(await response.json()), ["message"]);
    return { email, password, token: await mailToken("verification", email) };
  }
  async function verifiedUser() {
    const user = await register();
    assert.equal((await request("/api/auth/verify-email", { token: user.token })).status, 200);
    const jar = new CookieJar();
    const response = await request("/api/auth/sign-in/email", { email: user.email, password: user.password }, jar);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    const cookie = response.headers.getSetCookie().join(";");
    assert.match(cookie, /HttpOnly/i); assert.match(cookie, /SameSite=Lax/i);
    sensitive.push(...jar.values.values());
    const record = await owner.query("SELECT id FROM identity.accounts WHERE email = $1", [user.email]);
    sensitive.push(record.rows[0].id as string);
    return { ...user, jar, accountId: record.rows[0].id as string };
  }

  async function interests(jar:CookieJar){const response=await request('/api/me/fields',undefined,jar);assert.equal(response.status,200);const context=response.headers.get('x-unlinked-fields-context');assert.ok(context);return {data:await response.json(),context};}
  async function changeInterests(jar:CookieJar,context:string,body:object,extra:Record<string,string>={}){return fetch(`${origin}/api/me/fields`,{method:'PUT',headers:{origin,cookie:jar.header(),'Content-Type':'application/json','X-Unlinked-Fields-Context':context,...extra},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});}
  await t.test("readiness is public, uncached and reports status only", async () => {
    const response = await request("/api/health");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.has("set-cookie"), false);
    assert.deepEqual(await response.json(), { status: "ready" });
  });

  await t.test('Field Note HTTP boundaries, edit conflicts, public integration and author deletion',async()=>{
    await clearLimits();const a=await verifiedUser(),b=await verifiedUser();
    assert.equal((await request('/api/posts',noteFields())).status,401);
    assert.equal((await request('/api/posts',noteFields(),a.jar,{'idempotency-key':randomUUID()})).status,403);
    await request('/api/onboarding',{username:'fn_http_'+randomBytes(4).toString('hex')},a.jar);await request('/api/onboarding',{username:'fn_http_'+randomBytes(4).toString('hex')},b.jar);
    const key=randomUUID();const created=await request('/api/posts',noteFields(),a.jar,{'idempotency-key':key});assert.equal(created.status,201);const {post}=await created.json();assert.equal(post.structured.kind,'field-note');
    assert.equal((await request('/api/posts',noteFields(),a.jar,{'idempotency-key':key})).status,200);
    assert.equal((await request('/api/posts',{...noteFields(),authorId:b.accountId},a.jar,{'idempotency-key':randomUUID()})).status,400);
    assert.equal((await request('/api/posts',noteFields(),a.jar,{origin:'https://invalid.example','idempotency-key':randomUUID()})).status,403);
    assert.equal((await request(`/api/posts/${post.id}/edit`,undefined,b.jar)).status,404);
    assert.equal((await request(`/api/posts/${post.id}/edit`)).status,401);
    const {roomSlug,...mutable}=noteFields();void roomSlug;
    const update=async(jar:CookieJar,version:number)=>fetch(`${origin}/api/posts/${post.id}`,{method:'PUT',headers:{origin,cookie:jar.header(),'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({...mutable,title:'Synthetic HTTP edited Field Note',expectedVersion:version})});
    assert.equal((await update(b.jar,0)).status,404);assert.equal((await update(a.jar,0)).status,200);assert.equal((await update(a.jar,0)).status,409);
    for(const path of [`/api/posts/${post.id}`,`/api/posts?format=field-note`,`/api/explore?q=opticsreflection&format=field-note`]){const response=await request(path,undefined,b.jar);assert.equal(response.status,200);assert.match(response.headers.get('cache-control')??'',/no-store/);const text=await response.text();assert.ok(!text.includes(a.accountId));assert.ok(!text.includes(b.accountId));assert.ok(text.includes(post.id));}
    const removed=await fetch(`${origin}/api/posts/${post.id}`,{method:'DELETE',headers:{origin,cookie:a.jar.header(),'content-type':'application/json'},body:'{}'});assert.equal(removed.status,200);assert.equal((await request(`/api/posts/${post.id}`)).status,404);assert.equal((await request(`/api/posts/${post.id}/edit`,undefined,a.jar)).status,404);
  });

  await t.test('Crossroads HTTP rejects forged fields and supports canonical edit, search and removal',async()=>{
    await clearLimits();const a=await verifiedUser(),b=await verifiedUser();assert.equal((await request('/api/posts',crossroadsFields())).status,401);
    for(const [index,user] of [a,b].entries())await request('/api/onboarding',{username:'cr_http_'+index+'_'+randomBytes(4).toString('hex')},user.jar);
    const key=randomUUID(),response=await request('/api/posts',crossroadsFields(),a.jar,{'idempotency-key':key});assert.equal(response.status,201);const {post}=await response.json();assert.equal(post.structured.kind,'crossroads');assert.equal(post.structured.crossroads.choices.length,2);assert.equal(Object.hasOwn(post.structured,'fieldNote'),false);
    assert.equal((await request('/api/posts',crossroadsFields(),a.jar,{'idempotency-key':key})).status,200);
    for(const patch of [{accountId:b.accountId},{followUp:'Synthetic outcome'},{crossroads:{...crossroadsFields().crossroads,choices:[]}}])assert.equal((await request('/api/posts',{...crossroadsFields(),...patch},a.jar,{'idempotency-key':randomUUID()})).status,400);
    const {roomSlug,...input}=crossroadsFields();void roomSlug;const edit=async(jar:CookieJar,version:number)=>fetch(`${origin}/api/posts/${post.id}`,{method:'PUT',headers:{origin,cookie:jar.header(),'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({...input,title:'Synthetic HTTP Crossroads edit',expectedVersion:version})});
    assert.equal((await edit(b.jar,0)).status,404);assert.equal((await edit(a.jar,0)).status,200);assert.equal((await edit(a.jar,0)).status,409);
    for(const path of [`/api/posts/${post.id}`,`/api/posts?format=crossroads`,'/api/rooms/waiting-room/posts?format=crossroads','/api/explore?q=pathreflection&format=crossroads']){const r=await request(path,undefined,b.jar);assert.equal(r.status,200);const text=await r.text();assert.ok(text.includes(post.id));assert.ok(!text.includes(a.accountId));assert.ok(!text.includes(b.accountId));assert.match(r.headers.get('cache-control')??'',/no-store/);}
    assert.equal((await fetch(`${origin}/api/posts/${post.id}`,{method:'DELETE',headers:{origin,cookie:a.jar.header(),'content-type':'application/json'},body:'{}'})).status,200);assert.equal((await request(`/api/posts/${post.id}`)).status,404);
  });

  await t.test('Career Shelves HTTP keeps notes private, checks ownership, CSRF and versions',async()=>{
    await clearLimits();const a=await verifiedUser(),b=await verifiedUser();for(const [index,user]of[a,b].entries())await request('/api/onboarding',{username:'shelf_http_'+index+'_'+randomBytes(4).toString('hex')},user.jar);
    const create={action:'create',target:null,expectedVersion:0,input:{name:'Synthetic private shelf',description:''}},key=randomUUID();
    assert.equal((await request('/api/me/shelves',create)).status,401);const r=await request('/api/me/shelves',create,a.jar,{'idempotency-key':key});assert.equal(r.status,200);const shelf=await r.json();assert.equal((await request('/api/me/shelves',create,a.jar,{'idempotency-key':key})).status,200);
    const source=await(await request('/api/posts',{roomSlug:'waiting-room',title:'Synthetic shelf HTTP source',body:'Synthetic ordinary source.'},a.jar,{'idempotency-key':randomUUID()})).json();const id=source.post.id;
    assert.equal((await fetch(`${origin}/api/posts/${id}/saved`,{method:'PUT',headers:{origin,cookie:a.jar.header(),'content-type':'application/json'},body:'{}'})).status,200);
    const savedEntry=(await(await request('/api/me/saved',undefined,a.jar)).json()).entries.find((e:{id:string})=>e.id===id);const item={action:'item',target:id,expectedVersion:0,input:{token:savedEntry.token,shelfId:shelf.id,note:'Synthetic private ShelfSecretMarker'}};
    assert.equal((await request('/api/me/shelves',item,b.jar,{'idempotency-key':randomUUID()})).status,404);assert.equal((await request('/api/me/shelves',item,a.jar,{'idempotency-key':randomUUID(),'x-unlinked-profile':randomUUID()})).status,403);
    assert.equal((await request('/api/me/shelves',item,a.jar,{'idempotency-key':randomUUID()})).status,200);assert.equal((await request('/api/me/shelves',item,a.jar,{'idempotency-key':randomUUID()})).status,409);
    const own=await request(`/api/me/saved?shelf=${shelf.id}`,undefined,a.jar);assert.match(own.headers.get('cache-control')??'',/no-store/);assert.match(await own.text(),/ShelfSecretMarker/);
    assert.equal((await request(`/api/me/saved?shelf=${shelf.id}`,undefined,b.jar)).status,404);assert.deepEqual((await(await request('/api/me/shelves',undefined,b.jar)).json()).shelves,[]);
    for(const path of ['/api/posts','/api/explore?q=ShelfSecretMarker',`/api/posts/${id}`,'/api/me/posts'])assert.ok(!(await(await request(path,undefined,a.jar)).text()).includes('ShelfSecretMarker'));
    assert.equal((await fetch(`${origin}/api/me/shelves`,{method:'POST',headers:{origin:'https://forged.example',cookie:a.jar.header(),'content-type':'application/json'},body:JSON.stringify(create)})).status,403);
    assert.equal((await fetch(`${origin}/api/posts/${id}/saved`,{method:'DELETE',headers:{origin,cookie:a.jar.header(),'content-type':'application/json'},body:'{}'})).status,200);
    assert.equal((await fetch(`${origin}/api/posts/${id}`,{method:'DELETE',headers:{origin,cookie:a.jar.header(),'content-type':'application/json'},body:'{}'})).status,200);
  });

  await t.test('Follow-Up HTTP uses original ownership, canonical visibility and protected revisions',async()=>{
    await clearLimits();const a=await verifiedUser(),b=await verifiedUser();for(const [index,user]of[a,b].entries())await request('/api/onboarding',{username:'fu_http_'+index+'_'+randomBytes(4).toString('hex')},user.jar);
    const input=crossroadsFields(),update={outcome:'learned',narrative:'Synthetic followhttpmarker context.'};assert.equal((await request('/api/posts',{...input,crossroads:{...input.crossroads,followUp:update}},a.jar,{'idempotency-key':randomUUID()})).status,400);
    const created=await(await request('/api/posts',input,a.jar,{'idempotency-key':randomUUID()})).json(),id=created.post.id,{roomSlug,...base}=input;void roomSlug;const changed={...base,crossroads:{...base.crossroads,followUp:update},expectedVersion:0},key=randomUUID();
    try{
    const save=(payload:object,jar=a.jar,k=key)=>fetch(`${origin}/api/posts/${id}`,{method:'PUT',headers:{origin,cookie:jar.header(),'content-type':'application/json','idempotency-key':k},body:JSON.stringify(payload)});
    assert.equal((await fetch(`${origin}/api/posts/${id}`,{method:'PUT',headers:{origin,'content-type':'application/json','idempotency-key':key},body:JSON.stringify(changed)})).status,401);assert.equal((await save(changed,b.jar)).status,404);assert.equal((await save({...changed,authorId:b.accountId})).status,400);
    assert.equal((await request(`/api/posts/${id}/loop`,{action:"follow",following:true},b.jar)).status,200);
    const applied=await save(changed);assert.equal(applied.status,200);const value=await applied.json();assert.equal(value.post.id,id);assert.equal(value.post.structured.crossroads.followUp.narrative,update.narrative);assert.ok(value.post.structured.followUpEditedAt);assert.equal((await save(changed)).status,200);assert.equal((await save(changed,a.jar,randomUUID())).status,409);
    const projected=(await owner.query("SELECT state,note,version FROM community.open_loops WHERE post_id=$1",[id])).rows[0];
    assert.deepEqual(projected,{state:"updated",note:null,version:1});
    assert.ok((await(await request("/api/me/notifications",undefined,b.jar)).text()).includes(id));
    assert.equal((await request(`/api/posts/${id}/reports`,{reason:'other',explanation:'Synthetic reported update'},b.jar)).status,201);
    const original=(await owner.query('SELECT metadata FROM identity.structured_report_evidence WHERE post_id=$1',[id])).rows[0].metadata;assert.equal(original.followUp.narrative,update.narrative);
    const withdrawn={...base,crossroads:{...base.crossroads,followUp:null},expectedVersion:1};assert.equal((await save(withdrawn,a.jar,randomUUID())).status,200);const text=await(await request(`/api/posts/${id}`)).text();assert.ok(!text.includes('followhttpmarker'));assert.ok(!text.includes(a.accountId));assert.ok(!text.includes(b.accountId));assert.equal((await request(`/api/posts/${id}/edit`,undefined,b.jar)).status,404);
    assert.ok(!(await(await request("/api/me/notifications",undefined,b.jar)).text()).includes(id));
    await owner.query('UPDATE community.posts SET hidden_at=clock_timestamp() WHERE id=$1',[id]);assert.equal((await request(`/api/posts/${id}`)).status,404);assert.equal((await save({...withdrawn,expectedVersion:2},a.jar,randomUUID())).status,404);await owner.query('UPDATE community.posts SET hidden_at=NULL WHERE id=$1',[id]);assert.equal((await fetch(`${origin}/api/posts/${id}`,{method:'DELETE',headers:{origin,cookie:a.jar.header(),'content-type':'application/json'},body:'{}'})).status,200);
    }finally{await fetch(`${origin}/api/posts/${id}`,{method:'DELETE',headers:{origin,cookie:a.jar.header(),'content-type':'application/json'},body:'{}'});}
  });

  await t.test('private interests HTTP: optional selection, privacy, CSRF and switched-cookie ownership',async()=>{
    await clearLimits();const a=await verifiedUser(),b=await verifiedUser(),field='00000000-0000-4000-8100-000000000005';
    assert.equal((await request('/api/me/fields')).status,401);assert.equal((await request('/api/me/rooms')).status,401);
    const original=await interests(a.jar);assert.deepEqual(original.data,{version:0,fields:[]});
    for(const path of ['/api/me/fields?accountId='+b.accountId,'/api/me/rooms?accountId='+b.accountId])assert.equal((await request(path,undefined,a.jar)).status,400);
    const body={fieldIds:[field],version:0};assert.equal((await changeInterests(a.jar,original.context,{...body,accountId:b.accountId})).status,400);
    assert.equal((await changeInterests(a.jar,original.context,body,{origin:'https://evil.example'})).status,403);
    assert.equal((await changeInterests(a.jar,'forged',body)).status,409);assert.equal((await changeInterests(b.jar,original.context,body)).status,409);
    const result=await changeInterests(a.jar,original.context,body);assert.equal(result.status,200);assert.equal(result.headers.get('cache-control'),'private, no-store');assert.match(result.headers.get('vary')??'',/Cookie/i);assert.equal(result.headers.get('x-robots-tag'),'noindex, nofollow');const saved=await result.json();assert.equal(saved.version,1);assert.equal(saved.fields[0].slug,'arts-performance');
    assert.equal((await(await changeInterests(a.jar,original.context,body)).json()).version,1);assert.equal((await interests(b.jar)).data.fields.length,0);
    const html=await(await request('/settings/interests',undefined,a.jar)).text();assert.ok(!html.includes(a.accountId)&&!html.includes(a.email)&&!html.includes(original.context));
    const payload=JSON.stringify(saved);for(const value of [a.accountId,a.email,b.accountId,original.context])assert.ok(!payload.includes(value));
  });
  await t.test('Following HTTP pages bind account, search and revision; duplicate Rooms stay absent',async()=>{
    await clearLimits();const a=await verifiedUser(),b=await verifiedUser(),original=await interests(a.jar),technology='00000000-0000-4000-8100-000000000001',arts='00000000-0000-4000-8100-000000000005';
    assert.deepEqual((await(await request('/api/me/rooms',undefined,a.jar)).json()).items,[]);
    assert.equal((await changeInterests(a.jar,original.context,{fieldIds:[technology,arts],version:0})).status,200);
    const first=await(await request('/api/me/rooms?limit=2',undefined,a.jar)).json();assert.equal(first.items.length,2);assert.ok(first.nextCursor);
    const second=await(await request('/api/me/rooms?limit=2&cursor='+first.nextCursor,undefined,a.jar)).json();assert.equal(new Set([...first.items,...second.items].map((r:{id:string})=>r.id)).size,4);
    assert.equal((await request('/api/me/rooms?limit=2&cursor='+first.nextCursor,undefined,b.jar)).status,400);
    assert.equal((await request('/api/me/rooms?q=care&cursor='+first.nextCursor,undefined,a.jar)).status,400);
    assert.equal((await changeInterests(a.jar,original.context,{fieldIds:[arts],version:1})).status,200);assert.equal((await request('/api/me/rooms?cursor='+first.nextCursor,undefined,a.jar)).status,409);
    assert.equal((await request('/api/me/rooms?limit=51',undefined,a.jar)).status,400);assert.equal((await request('/api/me/rooms?field=education',undefined,a.jar)).status,400);
    const after=await(await request('/api/me/rooms',undefined,a.jar)).json();assert.equal(after.items.length,3);assert.ok(after.items.every((r:{shared:boolean})=>r.shared));
    const responses=await Promise.all([changeInterests(a.jar,original.context,{fieldIds:[],version:2}),changeInterests(a.jar,original.context,{fieldIds:[technology],version:2})]);assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  });

  await t.test("public field and Room HTTP directories remain bounded, read-only and private-data free",async()=>{
    const first=await request('/api/fields?limit=5');assert.equal(first.status,200);assert.equal(first.headers.get('cache-control'),'no-store');let page=await first.json();const fields=[...page.items];while(page.nextCursor){page=await(await request('/api/fields?limit=5&cursor='+page.nextCursor)).json();fields.push(...page.items);}assert.equal(fields.length,12);assert.equal(new Set(fields.map((field:{id:string})=>field.id)).size,12);
    assert.deepEqual(Object.keys(fields[0]).sort(),['id','slug','name','description','displayOrder'].sort());
    const healthcare=await(await request('/api/rooms?field=healthcare-medicine')).json();assert.equal(healthcare.items.length,3);assert.ok(healthcare.items.every((room:{shared:boolean})=>room.shared));assert.ok(!healthcare.items.some((room:{slug:string})=>room.slug==='dev-room'));
    assert.equal((await(await request('/api/rooms?field=technology-computing')).json()).items.length,4);
    const one=await(await request('/api/rooms?field=education&limit=1')).json();assert.ok(one.nextCursor);assert.equal((await request('/api/rooms?field=arts-performance&cursor='+one.nextCursor)).status,400);
    for(const path of ['/api/fields?limit=51','/api/fields?field=education','/api/rooms?accountId=forged','/api/rooms?field=education&field=arts-performance','/api/rooms?field=Bad','/api/rooms?cursor=invalid'])assert.equal((await request(path)).status,400);
    assert.equal((await request('/api/rooms?field=missing-field')).status,404);
    for(const path of ['/api/fields','/api/rooms'])assert.equal((await request(path,{name:'Unauthorized field'})).status,405);
    const result=await(await request('/api/explore?q=Healthcare&type=fields')).json();assert.equal(result.results.length,1);assert.equal(result.results[0].url,'/rooms?field=healthcare-medicine');
    const serialized=JSON.stringify({fields,healthcare,result});for(const key of ['accountId','profileId','email','ownership','insider','password'])assert.ok(!serialized.includes(key));
  });

  await t.test("registration requires real email confirmation and hides account existence", async () => {
    await clearLimits();
    const user = await register();
    const pending = await owner.query("SELECT email_verified FROM identity.accounts WHERE email = $1", [user.email]);
    assert.equal(pending.rows[0].email_verified, false);
    const password = await owner.query("SELECT c.password FROM identity.auth_credentials c JOIN identity.accounts a ON a.id=c.user_id WHERE a.email=$1", [user.email]);
    assert.ok(password.rows[0].password && password.rows[0].password !== user.password);
    assert.equal((await request("/api/auth/sign-in/email", { email: user.email, password: user.password })).status, 401);
    assert.equal((await request("/api/me")).status, 401);
    assert.equal((await request("/api/onboarding", { username: "Cannot_Join" })).status, 401);
    const duplicate = await request("/api/auth/sign-up/email", { email: user.email.toUpperCase(), password: user.password });
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.accounts WHERE email=$1", [user.email])).rows[0].count, "1");
    const absent = await request("/api/auth/request-password-reset", { email: `absent-${randomUUID()}@example.test` });
    assert.equal(duplicate.status, 200); assert.equal(absent.status, 200);
    const existingReset = await request("/api/auth/request-password-reset", { email: user.email });
    assert.deepEqual(await absent.json(), await existingReset.json());
    assert.equal((await request("/api/auth/verify-email", { token: "invalid-fixture-token" })).status, 400);
    assert.equal((await request("/api/auth/verify-email", { token: user.token })).status, 200);
    assert.equal((await owner.query("SELECT email_verified FROM identity.accounts WHERE email = $1", [user.email])).rows[0].email_verified, true);
    assert.equal((await owner.query("SELECT count(*) AS count FROM verification.metadata")).rows[0].count, "0");
  });

  await t.test("invalid credentials have the same response and sign-in requires onboarding", async () => {
    await clearLimits();
    const user = await verifiedUser();
    const lifetime = await owner.query("SELECT EXTRACT(EPOCH FROM (expires_at-created_at))::double precision AS seconds FROM identity.auth_sessions WHERE user_id=$1", [user.accountId]);
    assert.ok(Math.abs(lifetime.rows[0].seconds - 604800) < 2);
    await owner.query("UPDATE identity.auth_sessions SET expires_at=now()+interval '6 days' WHERE user_id=$1", [user.accountId]);
    const expiry = (await owner.query("SELECT expires_at FROM identity.auth_sessions WHERE user_id=$1", [user.accountId])).rows[0].expires_at.getTime();
    assert.equal((await request("/api/me", undefined, user.jar)).status, 200);
    assert.equal((await owner.query("SELECT expires_at FROM identity.auth_sessions WHERE user_id=$1", [user.accountId])).rows[0].expires_at.getTime(), expiry, "Sessions must not silently extend their absolute expiry");
    const wrong = await request("/api/auth/sign-in/email", { email: user.email, password: "wrong-fixture-password" });
    const absent = await request("/api/auth/sign-in/email", { email: "absent@example.test", password: "wrong-fixture-password" });
    assert.equal(wrong.status, 401); assert.equal(absent.status, 401);
    assert.deepEqual(await wrong.json(), await absent.json());
    const state = await request("/api/me", undefined, user.jar);
    assert.deepEqual(await state.json(), { onboardingRequired: true });
    const page = await request("/me", undefined, user.jar);
    assert.equal(page.status, 307); assert.equal(page.headers.get("location"), "/onboarding");
  });

  await t.test("onboarding rejects forged IDs and returns only the current public profile", async () => {
    await clearLimits();
    const one = await verifiedUser();
    const two = await verifiedUser();
    assert.equal((await request("/api/onboarding", { username: "Private_One", accountId: two.accountId }, one.jar)).status, 400);
    assert.equal((await request("/api/onboarding", { username: "Unlinked" }, one.jar)).status, 400);
    const result = await request("/api/onboarding", { username: "Private_One" }, one.jar);
    assert.equal(result.status, 200);
    const profile = await result.json();
    assert.deepEqual(Object.keys(profile).sort(), ["id", "username"]);
    assert.equal(profile.username, "Private_One");
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.account_profiles WHERE account_id=$1", [two.accountId])).rows[0].count, "0");
    const own = await request(`/api/me?accountId=${two.accountId}`, undefined, one.jar);
    assert.deepEqual(await own.json(), profile);
    const repeated = await request("/api/onboarding", { username: "Different_Name" }, one.jar);
    assert.deepEqual(await repeated.json(), profile);
    assert.equal((await request("/api/auth/get-session", undefined, one.jar)).status, 404);
    const page = await request("/me", undefined, one.jar);
    const html = await page.text();
    assert.equal(page.status, 200); assert.ok(html.includes("Private_One"));
    assert.ok(!html.includes(one.email) && !html.includes(one.accountId));
  });

  await t.test("concurrent normalized usernames have one winner and no orphan profile", async () => {
    await clearLimits();
    const one = await verifiedUser(); const two = await verifiedUser();
    const results = await Promise.all([
      request("/api/onboarding", { username: "Concurrent_Name" }, one.jar),
      request("/api/onboarding", { username: "concurrent_name" }, two.jar),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const count = await owner.query("SELECT count(*) AS count FROM community.profiles WHERE username_normalized = 'concurrent_name'");
    assert.equal(count.rows[0].count, "1");
    const mapping = await owner.query("SELECT count(*) AS count FROM identity.account_profiles WHERE account_id = ANY($1::uuid[])", [[one.accountId, two.accountId]]);
    assert.equal(mapping.rows[0].count, "1");
    const loser = results[0].status === 409 ? one : two;
    assert.equal((await request("/api/onboarding", { username: "Recovered_Name" }, loser.jar)).status, 200);
  });

  await t.test("mapping failures roll back profile creation and a retry succeeds", async () => {
    await clearLimits();
    const user = await verifiedUser();
    await owner.query("CREATE FUNCTION identity.integration_fail_mapping() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic onboarding failure'; END; $$; CREATE TRIGGER integration_fail_mapping BEFORE INSERT ON identity.account_profiles FOR EACH ROW EXECUTE FUNCTION identity.integration_fail_mapping()");
    try {
      assert.equal((await request("/api/onboarding", { username: "Rollback_Name" }, user.jar)).status, 503);
      assert.equal((await owner.query("SELECT count(*) AS count FROM community.profiles WHERE username_normalized='rollback_name'")).rows[0].count, "0");
      assert.equal((await owner.query("SELECT count(*) AS count FROM identity.account_profiles WHERE account_id=$1", [user.accountId])).rows[0].count, "0");
    } finally {
      await owner.query("DROP TRIGGER integration_fail_mapping ON identity.account_profiles; DROP FUNCTION identity.integration_fail_mapping()");
    }
    assert.equal((await request("/api/onboarding", { username: "Rollback_Name" }, user.jar)).status, 200);
  });

  await t.test("simultaneous retries for one account commit one profile and return the same result", async () => {
    await clearLimits();
    const user = await verifiedUser();
    const responses = await Promise.all([
      request("/api/onboarding", { username: "Retry_First" }, user.jar),
      request("/api/onboarding", { username: "Retry_Second" }, user.jar),
    ]);
    assert.ok(responses.every((response) => response.status === 200));
    assert.deepEqual(await responses[0].json(), await responses[1].json());
    assert.equal((await owner.query("SELECT count(*) AS count FROM community.profiles WHERE username_normalized IN ('retry_first','retry_second')")).rows[0].count, "1");
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.account_profiles WHERE account_id=$1", [user.accountId])).rows[0].count, "1");
  });

  await t.test("an existing session loses access if email verification is revoked", async () => {
    await clearLimits();
    const user = await verifiedUser();
    const session = await owner.query("SELECT id, ip_address, user_agent FROM identity.auth_sessions WHERE user_id=$1", [user.accountId]);
    assert.equal(session.rows[0].ip_address, null); assert.equal(session.rows[0].user_agent, null);
    await owner.query("UPDATE identity.accounts SET email_verified=false WHERE id=$1", [user.accountId]);
    assert.equal((await request("/api/me", undefined, user.jar)).status, 401);
    assert.equal((await request("/api/onboarding", { username: "No_Verification" }, user.jar)).status, 401);
    const onboarding = new Client({ connectionString: databaseUrl("test", "onboarding") });
    try {
      await onboarding.connect();
      await assert.rejects(onboarding.query("SELECT * FROM identity.complete_onboarding($1, 'No_Verification')", [session.rows[0].id]), (error: unknown) => {
        assert.ok(error instanceof Error && "code" in error); assert.equal(error.code, "28000"); return true;
      });
    } finally { await onboarding.end(); }
  });

  await t.test("expired, revoked, forged, and logged-out sessions cannot authorize requests", async () => {
    await clearLimits();
    const user = await verifiedUser();
    await owner.query("UPDATE identity.auth_sessions SET expires_at = now() - interval '1 minute' WHERE user_id=$1", [user.accountId]);
    assert.equal((await request("/api/me", undefined, user.jar)).status, 401);
    await clearLimits();
    const sessions = [new CookieJar(), new CookieJar()];
    for (const jar of sessions) assert.equal((await request("/api/auth/sign-in/email", { email: user.email, password: user.password }, jar)).status, 200);
    assert.equal((await request("/api/auth/revoke-sessions", {}, sessions[0])).status, 200);
    assert.equal((await request("/api/me", undefined, sessions[1])).status, 401);
    const jar = new CookieJar();
    assert.equal((await request("/api/auth/sign-in/email", { email: user.email, password: user.password }, jar)).status, 200);
    const copied = jar.copy();
    assert.equal((await request("/api/auth/sign-out", {}, jar)).status, 200);
    assert.equal((await request("/api/me", undefined, copied)).status, 401);
    const forged = new CookieJar(); forged.values.set("better-auth.session_token", `${user.accountId}.forged`);
    assert.equal((await request("/api/me", undefined, forged)).status, 401);
  });

  await t.test("password reset expires, cannot replay, and revokes existing sessions", async () => {
    await clearLimits();
    const user = await verifiedUser();
    assert.equal((await request("/api/auth/request-password-reset", { email: user.email })).status, 200);
    const expired = await mailToken("reset", user.email);
    await owner.query("UPDATE identity.auth_verification_tokens SET expires_at=now()-interval '1 minute' WHERE value=$1", [user.accountId]);
    const nextPassword = `Changed-${randomBytes(20).toString("hex")}`; sensitive.push(nextPassword);
    assert.equal((await request("/api/auth/reset-password", { token: expired, newPassword: nextPassword })).status, 400);
    assert.equal((await request("/api/auth/request-password-reset", { email: user.email })).status, 200);
    const token = await mailToken("reset", user.email);
    const values = await owner.query("SELECT identifier FROM identity.auth_verification_tokens WHERE value=$1", [user.accountId]);
    assert.ok(values.rows.every((row) => !String(row.identifier).includes(token)), "Reset token identifiers must be library-hashed at rest");
    assert.equal((await request("/api/auth/reset-password", { token, newPassword: nextPassword })).status, 200);
    assert.equal((await request("/api/auth/reset-password", { token, newPassword: nextPassword })).status, 400);
    assert.equal((await request("/api/me", undefined, user.jar)).status, 401);
    assert.equal((await request("/api/auth/sign-in/email", { email: user.email, password: user.password })).status, 401);
    assert.equal((await request("/api/auth/sign-in/email", { email: user.email, password: nextPassword })).status, 200);
  });

  await t.test("CSRF, forged verification fields, and client IP spoofing cannot bypass protection", async () => {
    await clearLimits();
    emails.push("forged@example.test");
    assert.equal((await request("/api/auth/sign-up/email", { email: "forged@example.test", password: "Fixture-password-123", emailVerified: true })).status, 400);
    assert.equal((await request("/api/auth/sign-in/email", { email: "absent@example.test", password: "Fixture-password-123" }, undefined, { origin: "https://evil.example" })).status, 403);
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal((await request("/api/auth/sign-in/email", { email: "absent@example.test", password: "Fixture-password-123" }, undefined, { "x-forwarded-for": `192.0.2.${attempt + 1}` })).status, 401);
    }
    assert.equal((await request("/api/auth/sign-in/email", { email: "absent@example.test", password: "Fixture-password-123" }, undefined, { "x-forwarded-for": "198.51.100.1" })).status, 429);
    assert.equal((await request("/api/auth/update-user", { emailVerified: true })).status, 404);
    assert.equal((await request("/api/auth/constructor", {})).status, 404);
    assert.equal((await request("/api/auth/toString", {})).status, 404);
  });

  await t.test("auth quotas are atomic per normalized target without a trusted IP and keep private inputs out of stored keys", async () => {
    const user = await verifiedUser();
    await clearLimits();
    const target = "auth-quota@example.test";
    const attempts = await Promise.all(Array.from({ length: 7 }, (_, attempt) =>
      request("/api/auth/sign-in/email", {
        email: attempt % 2 ? target.toUpperCase() : target, password: user.password,
      }, undefined, {
        "x-real-ip": attempt % 2 ? "192.0.2.1, 198.51.100.1" : "fe80::1%fixture",
        "cf-connecting-ip": `198.51.100.${attempt + 1}`,
      })));
    assert.deepEqual(attempts.map(response => response.status).sort(), [401, 401, 401, 401, 401, 429, 429]);
    assert.ok(attempts.filter(response => response.status === 429).every(response => response.headers.get("retry-after") === "60"));
    const [bucket] = (await owner.query("SELECT key, count, last_request FROM identity.auth_rate_limits")).rows;
    assert.match(bucket.key, /^subject-v1:[a-f0-9]{64}$/);
    assert.equal(bucket.count, 5);
    const limited = await request("/api/auth/sign-in/email", { email: target, password: user.password });
    assert.equal(limited.status, 429);
    assert.deepEqual((await owner.query("SELECT count, last_request FROM identity.auth_rate_limits WHERE key=$1", [bucket.key])).rows[0],
      { count: bucket.count, last_request: bucket.last_request }, "Rejected attempts must not extend the throttle");
    assert.equal((await request("/api/auth/sign-in/email", { email: user.email, password: user.password })).status, 200);
    await owner.query("UPDATE identity.auth_rate_limits SET last_request=last_request-61000 WHERE key=$1", [bucket.key]);
    assert.equal((await request("/api/auth/sign-in/email", { email: target, password: user.password })).status, 401);
    assert.equal((await owner.query("SELECT count FROM identity.auth_rate_limits WHERE key=$1", [bucket.key])).rows[0].count, 1);
  });

  await t.test("a forwarded address from the configured edge adds a client quota across login targets", async () => {
    await clearLimits();
    const password = "Synthetic-only-password";
    const headers = { "x-real-ip": "192.0.2.1" };
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal((await request("/api/auth/sign-in/email", { email: `quota-${attempt}@example.test`, password }, undefined, headers)).status, 401);
    }
    const body = { email: "quota-different@example.test", password };
    assert.equal((await request("/api/auth/sign-in/email", body, undefined, headers)).status, 429);
    assert.equal((await request("/api/auth/sign-in/email", body, undefined, { "x-real-ip": "192.0.2.2" })).status, 401);
  });

  await t.test("application pages reject framing and Insider keeps its private response headers", async () => {
    for (const path of ["/", "/sign-in", "/sign-up", "/reset-password", "/rooms", "/insider"]) {
      const response = await request(path);
      assert.equal(response.headers.get("x-frame-options"), "DENY");
      assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'none'");
      if (path === "/insider") {
        assert.equal(response.status, 307);
        assert.equal(response.headers.get("referrer-policy"), "no-referrer");
        assert.match(response.headers.get("x-robots-tag") ?? "", /noindex/);
      }
    }
    const response = await request("/api/insider");
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
  });

  async function poster() {
    await clearLimits();
    const user = await verifiedUser();
    const response = await request("/api/onboarding", { username: `Post_${randomUUID().slice(0, 12).replaceAll("-", "_")}` }, user.jar);
    assert.equal(response.status, 200);
    return { ...user, profile: await response.json() as { id: string; username: string } };
  }
  const postInput = { roomSlug: "dev-room", title: "Synthetic HTTP fixture", body: "Test content; removed after the suite." };
  const post = (jar?: CookieJar, body: object = postInput, key = randomUUID(), extra: Record<string, string> = {}) => request("/api/posts", body, jar, { "Idempotency-Key": key, ...extra });

  await t.test("public feeds start empty; guests, unverified accounts, and incomplete onboarding cannot publish", async () => {
    const empty = await request("/api/posts");
    assert.equal(empty.status, 200); assert.deepEqual(await empty.json(), { posts: [], nextCursor: null });
    assert.equal(empty.headers.get("cache-control"), "no-store");
    assert.equal((await post()).status, 401);
    await clearLimits();
    const pending = await verifiedUser();
    assert.equal((await post(pending.jar)).status, 403);
    await owner.query("UPDATE identity.accounts SET email_verified=false WHERE id=$1", [pending.accountId]);
    assert.equal((await post(pending.jar)).status, 401);
    const page = await request("/feed");
    const html = await page.text(); assert.equal(page.status, 200); assert.ok(html.includes("No posts yet.")); assert.ok(html.includes("Sign in"));
    assert.equal((await request("/rooms")).status, 200);
    assert.equal((await request("/rooms/dev-room")).status, 200);
    assert.equal((await request("/rooms/nonexistent-room")).status, 404);
  });

  await t.test("authenticated posts persist across sessions, use server authorship, and expose only public DTOs", async () => {
    const one = await poster(); const two = await poster();
    for (const key of ["accountId", "authorId", "profileId", "sessionId", "verified", "permissions"]) assert.equal((await post(one.jar, { ...postInput, [key]: two.accountId })).status, 400);
    assert.equal((await post(one.jar, postInput, randomUUID(), { origin: "https://evil.example" })).status, 403);
    const submitted = await post(one.jar);
    assert.equal(submitted.status, 201);
    const result = await submitted.json();
    assert.deepEqual(result.post.author, one.profile); assert.equal(result.replayed, false);
    assert.deepEqual(Object.keys(result.post).sort(), ["id", "title", "body", "createdAt", "updatedAt", "author", "room", "company", "likeCount", "replyCount"].sort());
    assert.ok(Math.abs(Date.now() - Date.parse(result.post.createdAt)) < 15000, `Creation timestamp ${result.post.createdAt} differs from ${new Date().toISOString()}`);
    const jar = new CookieJar();
    assert.equal((await request("/api/auth/sign-in/email", { email: one.email, password: one.password }, jar)).status, 200);
    const publicFeed = await request("/api/posts", undefined, jar);
    const text = await publicFeed.text();
    for (const forbidden of [...emails, one.accountId, two.accountId, "account_id", "password", "session", "ownership", "verification", "email"]) assert.ok(!text.includes(forbidden), `Public feed leaked ${forbidden.startsWith("integration-") ? "email" : "a private field"}`);
    assert.equal(JSON.parse(text).posts[0].id, result.post.id);
    const page = await request("/rooms/dev-room", undefined, jar);
    const html = await page.text(); assert.equal(page.status, 200); assert.ok(html.includes(one.profile.username)); assert.ok(html.includes(postInput.body)); assert.ok(!html.includes(one.email) && !html.includes(one.accountId));
    assert.equal((await request(`/api/posts/${result.post.id}`, { body: "tampered" }, two.jar)).status, 405);
    assert.equal((await owner.query("SELECT profile_id FROM community.posts WHERE id=$1", [result.post.id])).rows[0].profile_id, one.profile.id);
    const markup = "<img src=x onerror=alert(1)>";
    assert.equal((await post(one.jar, { ...postInput, body: markup })).status, 201);
    const escaped = await (await request("/rooms/dev-room")).text();
    assert.ok(escaped.includes("&lt;img") && !escaped.includes(markup), "Post text must render escaped, never as HTML");
  });

  await t.test("invalid/oversized text, missing keys, and unavailable Rooms fail without creating posts", async () => {
    const user = await poster();
    for (const body of ["", " \n\t\u00a0", "a".repeat(5001), "a\0b", "\ud800"]) assert.equal((await post(user.jar, { ...postInput, body })).status, 400);
    assert.equal((await post(user.jar, { ...postInput, title: "a".repeat(151) })).status, 400);
    assert.equal((await request("/api/posts", postInput, user.jar)).status, 400);
    assert.equal((await post(user.jar, { ...postInput, body: "a".repeat(70000) })).status, 413);
    const streamed = await fetch(`${origin}/api/posts`, {
      method: "POST", headers: { origin, cookie: user.jar.header(), "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
      body: new ReadableStream({ start(controller) { controller.enqueue(Buffer.from(JSON.stringify({ ...postInput, body: "a".repeat(70000) }))); controller.close(); } }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    assert.equal(streamed.status, 413, "Chunked requests cannot bypass the byte limit");
    assert.equal((await post(user.jar, { ...postInput, roomSlug: "nonexistent-room" })).status, 404);
    await owner.query("UPDATE community.rooms SET is_open=false WHERE slug='dev-room'");
    try {
      assert.equal((await post(user.jar)).status, 403);
      assert.equal((await request("/api/rooms/dev-room/posts")).status, 404);
      assert.equal((await request("/rooms/dev-room")).status, 404);
      assert.equal((await (await request("/api/posts")).json()).posts.length, 0, "Closed Room content is hidden from the global feed");
    } finally { await owner.query("UPDATE community.rooms SET is_open=true WHERE slug='dev-room'"); }
    assert.equal((await owner.query("SELECT count(*) AS count FROM community.posts WHERE profile_id=$1", [user.profile.id])).rows[0].count, "0");
    const unicode = await post(user.jar, { ...postInput, body: "🙂".repeat(5000) }); assert.equal(unicode.status, 201);
  });

  await t.test("concurrent retries create one post, detect changed payloads, and safely handle deletion and receipt expiry", async () => {
    const user = await poster(); const other = await poster(); const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 4 }, () => post(user.jar, postInput, key)));
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 200, 200, 201]);
    const results = await Promise.all(responses.map((r) => r.json()));
    assert.equal(new Set(results.map((r) => r.post.id)).size, 1);
    assert.equal((await post(user.jar, { ...postInput, body: "Changed" }, key)).status, 409);
    const otherResult = await post(other.jar, postInput, key); assert.equal(otherResult.status, 201);
    assert.deepEqual((await otherResult.json()).post.author, other.profile, "Idempotency keys never select another actor");
    await owner.query("DELETE FROM community.posts WHERE id=$1", [results[0].post.id]);
    assert.equal((await post(user.jar, postInput, key)).status, 410);
    await owner.query("UPDATE identity.post_submissions SET created_at=now()-interval '25 hours', expires_at=now()-interval '1 hour' WHERE account_id=$1 AND request_id=$2", [user.accountId, key]);
    assert.equal((await post(user.jar, postInput, key)).status, 201, "The retry horizon is explicitly bounded to 24h");
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.post_submissions WHERE account_id=$1", [user.accountId])).rows[0].count, "1");
  });

  await t.test("per-account limits hold under concurrent posting and across sessions; retries do not consume quota", async () => {
    const user = await poster(); const jar = new CookieJar();
    assert.equal((await request("/api/auth/sign-in/email", { email: user.email, password: user.password }, jar)).status, 200);
    const requests = Array.from({ length: 6 }, (_, i) => ({ key: randomUUID(), body: { ...postInput, title: `Concurrent fixture ${i}` } }));
    const responses = await Promise.all(requests.map((entry, i) => post(i % 2 ? jar : user.jar, entry.body, entry.key)));
    assert.deepEqual(responses.map((r) => r.status).sort(), [201, 201, 201, 201, 201, 429]);
    const winner = requests[responses.findIndex((r) => r.status === 201)];
    assert.equal((await post(user.jar, winner.body, winner.key)).status, 200);
    const limited = await post(jar); assert.equal(limited.status, 429); assert.equal(limited.headers.get("retry-after"), "60");
    assert.equal((await owner.query("SELECT count FROM identity.posting_limits WHERE account_id=$1", [user.accountId])).rows[0].count, 5);
    await owner.query("UPDATE identity.posting_limits SET window_started_at=now()-interval '61 seconds' WHERE account_id=$1", [user.accountId]);
    assert.equal((await post(user.jar)).status, 201);
  });

  await t.test("failed publishing rolls back both post and quota and retries safely", async () => {
    const user = await poster(); const key = randomUUID();
    await owner.query("CREATE FUNCTION community.integration_fail_post() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic publishing failure'; END; $$; CREATE TRIGGER integration_fail_post BEFORE INSERT ON community.posts FOR EACH ROW EXECUTE FUNCTION community.integration_fail_post()");
    try {
      assert.equal((await post(user.jar, postInput, key)).status, 503);
      assert.equal((await owner.query("SELECT count(*) AS count FROM identity.posting_limits WHERE account_id=$1", [user.accountId])).rows[0].count, "0");
      assert.equal((await owner.query("SELECT count(*) AS count FROM identity.post_submissions WHERE account_id=$1", [user.accountId])).rows[0].count, "0");
    } finally { await owner.query("DROP TRIGGER integration_fail_post ON community.posts; DROP FUNCTION community.integration_fail_post()"); }
    assert.equal((await post(user.jar, postInput, key)).status, 201);
  });

  await t.test("expired, revoked, unverified, and forged sessions fail at HTTP and database publishing boundaries", async () => {
    const user = await poster();
    const session = (await owner.query("SELECT id FROM identity.auth_sessions WHERE user_id=$1", [user.accountId])).rows[0].id;
    const writer = new Client({ connectionString: databaseUrl("test", "writer") }); await writer.connect();
    const sql = "SELECT * FROM community.publish_post($1, 'dev-room', 'Boundary fixture', 'Synthetic test body', $2)";
    const denied = (code: string) => (error: unknown) => { assert.ok(error instanceof Error && "code" in error); assert.equal(error.code, code); return true; };
    try {
      await assert.rejects(writer.query(sql, [user.accountId, randomUUID()]), denied("28000"));
      const published = await writer.query(sql, [session, randomUUID()]);
      assert.equal((await owner.query("SELECT profile_id FROM community.posts WHERE id=$1", [published.rows[0].id])).rows[0].profile_id, user.profile.id);
      await owner.query("UPDATE identity.accounts SET email_verified=false WHERE id=$1", [user.accountId]);
      assert.equal((await post(user.jar)).status, 401); await assert.rejects(writer.query(sql, [session, randomUUID()]), denied("28000"));
      await owner.query("UPDATE identity.accounts SET email_verified=true WHERE id=$1", [user.accountId]);
      await owner.query("UPDATE identity.auth_sessions SET expires_at=now()-interval '1 second' WHERE id=$1", [session]);
      await assert.rejects(writer.query(sql, [session, randomUUID()]), denied("28000")); assert.equal((await post(user.jar)).status, 401);
      await owner.query("UPDATE identity.auth_sessions SET expires_at=now()+interval '1 hour' WHERE id=$1", [session]);
      assert.equal((await request("/api/auth/sign-out", {}, user.jar.copy())).status, 200);
      assert.equal((await post(user.jar)).status, 401); await assert.rejects(writer.query(sql, [session, randomUUID()]), denied("28000"));
      const forged = new CookieJar(); forged.values.set("better-auth.session_token", `${user.accountId}.forged`); assert.equal((await post(forged)).status, 401);
    } finally { await writer.end(); }
  });

  await t.test("cursor feeds have deterministic tie ordering, no duplicates, bounded pages, and safe invalid-cursor handling", async () => {
    const user = await poster();
    for (let i = 0; i < 3; i++) assert.equal((await post(user.jar, { ...postInput, roomSlug: i === 2 ? "next-move" : "dev-room" })).status, 201);
    await owner.query("UPDATE community.posts SET created_at='2026-01-01T00:00:00.123Z' WHERE profile_id=$1", [user.profile.id]);
    for (const path of ["/api/posts", "/api/rooms/dev-room/posts"]) {
      const expected = (await owner.query("SELECT p.id FROM community.posts p JOIN community.rooms r ON r.id=p.room_id WHERE r.is_open AND NOT p.is_reply AND p.hidden_at IS NULL AND p.deleted_at IS NULL AND p.purged_at IS NULL AND community.public_item_visible(p.id) AND ($1::text IS NULL OR r.slug=$1) ORDER BY p.created_at DESC, p.id DESC", [path === "/api/posts" ? null : "dev-room"])).rows.map((r) => r.id);
      let cursor: string | null = null; const seen: string[] = [];
      do {
        const response = await request(`${path}?limit=2${cursor ? `&cursor=${cursor}` : ""}`); assert.equal(response.status, 200);
        const result = await response.json(); assert.ok(result.posts.length <= 2);
        seen.push(...result.posts.map((p: { id: string }) => p.id)); cursor = result.nextCursor;
        assert.ok(seen.length <= expected.length, "Pagination must terminate");
      } while (cursor);
      assert.deepEqual(seen, expected); assert.equal(new Set(seen).size, seen.length);
    }
    const first = await (await request("/api/posts?limit=1")).json();
    assert.ok(first.nextCursor);
    const inserted = await (await post(user.jar)).json();
    const nextPage = await (await request(`/api/posts?cursor=${first.nextCursor}`)).json();
    assert.ok(!nextPage.posts.some((p: { id: string }) => p.id === inserted.post.id), "Newer inserts cannot shift older cursor pages");
    await owner.query("DELETE FROM community.posts WHERE id=$1", [first.posts[0].id]);
    assert.equal((await request(`/api/posts?cursor=${first.nextCursor}&limit=1`)).status, 200, "Deleted cursor anchors remain valid positions");
    assert.equal((await request(`/api/rooms/dev-room/posts?cursor=${first.nextCursor}`)).status, 400);
    for (const query of ["cursor=bad", "limit=51", "limit=0", "limit=1&limit=2", "accountId=forged"]) assert.equal((await request(`/api/posts?${query}`)).status, 400);
    const roomFeed = await (await request("/api/rooms/next-move/posts")).json(); assert.ok(roomFeed.posts.every((p: { room: { slug: string } }) => p.room.slug === "next-move"));
  });

  await t.test("writer credentials can only execute the session-bound function and cannot inspect or directly mutate data", async () => {
    const writer = new Client({ connectionString: databaseUrl("test", "writer") }); const content = new Client({ connectionString: databaseUrl("test", "content") });
    await writer.connect(); await content.connect();
    try {
      const forbidden = ["SELECT * FROM identity.accounts", "SELECT * FROM identity.account_profiles", "SELECT * FROM identity.auth_sessions", "SELECT * FROM identity.post_submissions", "SELECT * FROM identity.posting_limits", "SELECT * FROM verification.metadata", "SELECT * FROM community.posts", "INSERT INTO community.posts DEFAULT VALUES", "UPDATE community.posts SET title='forged'", "DELETE FROM community.posts", "INSERT INTO community.profiles DEFAULT VALUES", "UPDATE community.rooms SET is_open=false", "CREATE TABLE community.forged(id int)", `SET ROLE ${databaseName("test")}_owner`, "SELECT * FROM identity.complete_onboarding(NULL, 'Forged_Name')"];
      for (const sql of forbidden) await assert.rejects(writer.query(sql), (error: unknown) => { assert.ok(error instanceof Error && "code" in error); assert.equal(error.code, "42501"); return true; });
      await assert.rejects(content.query("SELECT * FROM community.publish_post(NULL, 'dev-room', 'Bad', 'Bad', NULL)"), (error: unknown) => { assert.ok(error instanceof Error && "code" in error); assert.equal(error.code, "42501"); return true; });
      const fn = (await owner.query("SELECT prosecdef, proconfig, pg_get_function_arguments(oid) AS args FROM pg_proc WHERE oid='community.publish_post(uuid,text,text,text,uuid)'::regprocedure")).rows[0];
      assert.equal(fn.prosecdef, true); assert.deepEqual(fn.proconfig, ["search_path=pg_catalog"]); assert.ok(!fn.args.includes("account") && !fn.args.includes("author"));
    } finally { await writer.end(); await content.end(); }
  });

  const report = (id: string, jar?: CookieJar, body: object = { reason: "spam" }) => request(`/api/posts/${id}/reports`, body, jar);
  const decision = (id: string, jar: CookieJar, body: object) => request(`/api/moderation/posts/${id}/actions`, body, jar);
  async function removePost(id: string, jar?: CookieJar, body: object = {}) {
    return fetch(`${origin}/api/posts/${id}`, { method: "DELETE", headers: { origin, cookie: jar?.header() ?? "", "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "manual" });
  }
  async function moderator() {
    const user = await poster();
    execFileSync(process.execPath, ["--import", "tsx", "scripts/manage-moderators.ts", "test", "grant", user.profile.id, "TEST-MODERATOR"], { stdio: "pipe" });
    return user;
  }
  async function fixturePosts(user: Awaited<ReturnType<typeof poster>>, count: number, room = "dev-room") {
    return (await owner.query("INSERT INTO community.posts(profile_id,room_id,title,body) SELECT $1,r.id,'Synthetic moderation fixture '||n,'Isolated test text; removed after testing.' FROM community.rooms r CROSS JOIN generate_series(1,$2) n WHERE r.slug=$3 RETURNING id", [user.profile.id, count, room])).rows.map((r) => r.id as string);
  }

  await t.test("reports validate all categories, require onboarded sessions, deduplicate concurrent submissions, and stay private", async () => {
    const author = await poster(); const reporter = await poster(); const other = await poster();
    const ids = await fixturePosts(author, 8);
    assert.equal((await report(ids[0])).status, 401);
    await clearLimits(); const pending = await verifiedUser();
    assert.equal((await report(ids[0], pending.jar)).status, 403);
    await owner.query("UPDATE identity.accounts SET email_verified=false WHERE id=$1", [reporter.accountId]);
    assert.equal((await report(ids[0], reporter.jar)).status, 401);
    await owner.query("UPDATE identity.accounts SET email_verified=true WHERE id=$1", [reporter.accountId]);
    for (const reason of ["invalid", "constructor", "toString", null]) assert.equal((await report(ids[0], reporter.jar, { reason })).status, 400);
    for (const explanation of ["x".repeat(1001), "\ud800", "bad\0text"]) assert.equal((await report(ids[0], reporter.jar, { reason: "other", explanation })).status, 400);
    assert.equal((await report(ids[0], reporter.jar, { reason: "spam", reporterId: other.accountId })).status, 400);
    const reasons = ["harassment", "hate_abuse", "spam", "privacy", "impersonation", "misinformation", "other"];
    for (const [i, reason] of reasons.entries()) assert.equal((await report(ids[i], reporter.jar, { reason, explanation: "Synthetic report context" })).status, 201);
    const retries = await Promise.all(Array.from({ length: 4 }, () => report(ids[7], reporter.jar)));
    assert.deepEqual(retries.map((r) => r.status).sort(), [200, 200, 200, 201]);
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.post_reports WHERE account_id=$1", [reporter.accountId])).rows[0].count, "8");
    const otherReport = await report(ids[0], other.jar); assert.equal(otherReport.status, 201);
    assert.deepEqual(await otherReport.json(), { received: true, duplicate: false });
    const publicFeed = await (await request("/api/posts")).text();
    for (const value of [reporter.accountId, reporter.email, reporter.profile.id, "Synthetic report context", "explanation", "reporter", "accountId"]) assert.ok(!publicFeed.includes(value));
    assert.equal((await owner.query("SELECT hidden_at FROM community.posts WHERE id=$1", [ids[0]])).rows[0].hidden_at, null, "Reports never automatically hide content");
    const html = await (await request("/feed", undefined, reporter.jar)).text();
    assert.ok(html.includes("Submit report")); assert.ok(!html.includes("Delete your post")); assert.ok(!html.includes('href="/moderation"'));
  });

  await t.test("report abuse limits are account-scoped and duplicate retries consume no quota", async () => {
    const user = await poster(); const author = await poster(); const ids = await fixturePosts(author, 11);
    for (const id of ids.slice(0, 10)) assert.equal((await report(id, user.jar)).status, 201);
    for (let i = 0; i < 3; i++) assert.equal((await report(ids[0], user.jar)).status, 200);
    const limited = await report(ids[10], user.jar); assert.equal(limited.status, 429); assert.equal(limited.headers.get("retry-after"), "3600");
    assert.equal((await owner.query("SELECT count FROM identity.reporting_limits WHERE account_id=$1", [user.accountId])).rows[0].count, 10);
    await owner.query("UPDATE identity.reporting_limits SET window_started_at=now()-interval '61 minutes' WHERE account_id=$1", [user.accountId]);
    assert.equal((await report(ids[10], user.jar)).status, 201);
  });

  await t.test("moderator access is operator-assigned, audited, revocable, and never derived from client flags", async () => {
    const ordinary = await poster(); const mod = await moderator(); const [id] = await fixturePosts(ordinary, 1);
    assert.equal((await request("/api/moderation/queue")).status, 401);
    assert.equal((await request("/api/moderation/queue", undefined, ordinary.jar, { "x-moderator": "true" })).status, 403);
    assert.equal((await decision(id, ordinary.jar, { action: "hide", version: 0 })).status, 403);
    assert.equal((await decision(id, ordinary.jar, { action: "hide", version: 0, isModerator: true })).status, 400);
    assert.equal((await request("/moderation", undefined, ordinary.jar)).status, 404);
    assert.equal((await request("/moderation")).status, 307);
    assert.equal((await request("/api/moderation/queue", undefined, mod.jar)).status, 200);
    const html = await (await request("/moderation", undefined, mod.jar)).text(); assert.ok(html.includes("Pending reports")); assert.ok(!html.includes(ordinary.email));
    assert.ok((await (await request("/me", undefined, mod.jar)).text()).includes('href="/moderation"'));
    assert.ok(!(await (await request("/me", undefined, ordinary.jar)).text()).includes('href="/moderation"'));
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.moderator_access_events WHERE profile_id=$1", [mod.profile.id])).rows[0].count, "1");
    execFileSync(process.execPath, ["--import", "tsx", "scripts/manage-moderators.ts", "test", "revoke", mod.profile.id, "TEST-REVOKE"], { stdio: "pipe" });
    assert.equal((await request("/api/moderation/queue", undefined, mod.jar)).status, 403);
    assert.equal((await decision(id, mod.jar, { action: "hide", version: 0 })).status, 403);
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.moderator_access_events WHERE profile_id=$1", [mod.profile.id])).rows[0].count, "2");
  });

  await t.test("moderators dismiss, hide, review retained content, and restore without seeing reporter identity", async () => {
    const author = await poster(); const reporter = await poster(); const mod = await moderator(); const [id] = await fixturePosts(author, 1);
    assert.equal((await report(id, reporter.jar, { reason: "privacy", explanation: "Synthetic privacy context" })).status, 201);
    const queue = await request("/api/moderation/queue?limit=50", undefined, mod.jar);
    const queueText = await queue.text();
    for (const value of [reporter.accountId, reporter.email, reporter.profile.id, "account_id", "accountId", "password", "session", "verification"]) assert.ok(!queueText.includes(value));
    const entry = JSON.parse(queueText).items.find((item: { postId: string }) => item.postId === id); assert.ok(entry);
    const reviewPath = `/api/moderation/posts/${id}`;
    assert.equal((await decision(id, mod.jar, { action: "dismiss", reportId: entry.id, version: 0 })).status, 200);
    assert.equal((await report(id, reporter.jar)).status, 201, "Resolved reports permit a new active concern within quota");
    assert.equal((await decision(id, mod.jar, { action: "hide", version: 1 })).status, 200);
    const hidden = await (await request(reviewPath, undefined, mod.jar)).json(); assert.ok(hidden.post.hiddenAt); assert.equal(hidden.post.body, "Isolated test text; removed after testing.");
    assert.deepEqual(Object.keys(hidden.reports[0]).sort(), ["createdAt", "explanation", "id", "reason", "status"]);
    assert.ok(hidden.reports.every((r: { status: string }) => r.status !== "pending"));
    const content = new Client({ connectionString: databaseUrl("test", "content") }); await content.connect();
    try { assert.equal((await content.query("SELECT body FROM community.posts WHERE id=$1", [id])).rowCount, 0, "RLS denies retained text, including direct SQL"); } finally { await content.end(); }
    assert.ok(!(await (await request("/api/posts?limit=50")).text()).includes(id));
    assert.ok((await (await request("/api/moderation/queue?view=hidden", undefined, mod.jar)).text()).includes(id));
    const html = await (await request(`/moderation/posts/${id}`, undefined, mod.jar)).text(); assert.ok(html.includes("Restore post")); assert.ok(!html.includes(reporter.accountId) && !html.includes(reporter.email));
    assert.equal((await decision(id, mod.jar, { action: "restore", version: 2 })).status, 200);
    const restored = await (await request(reviewPath, undefined, mod.jar)).json(); assert.equal(restored.post.hiddenAt, null);
    assert.deepEqual(restored.history.map((e: { action: string }) => e.action).reverse(), ["dismiss", "hide", "restore"]);
    assert.equal((await owner.query("SELECT moderation_version FROM community.posts WHERE id=$1", [id])).rows[0].moderation_version, 3);
    const page = await (await request("/api/moderation/queue?view=history&limit=1", undefined, mod.jar)).json(); assert.ok(page.nextCursor);
    assert.equal((await request(`/api/moderation/queue?view=history&limit=1&cursor=${page.nextCursor}`, undefined, mod.jar)).status, 200);
    assert.equal((await request(`/api/moderation/queue?view=hidden&cursor=${page.nextCursor}`, undefined, mod.jar)).status, 400);
  });

  await t.test("only authors can delete; deletion is idempotent, redacts text, hides feeds, and prevents restoration/retry resurrection", async () => {
    const author = await poster(); const other = await poster(); const mod = await moderator(); const key = randomUUID();
    const original = await (await post(author.jar, postInput, key)).json(); const id = original.post.id;
    assert.equal((await removePost(id)).status, 401);
    assert.equal((await removePost(id, other.jar)).status, 404);
    assert.equal((await removePost(id, other.jar, { accountId: author.accountId })).status, 400);
    assert.equal((await report(id, other.jar, { reason: "privacy", explanation: "Quoted text to redact" })).status, 201);
    assert.equal((await decision(id, mod.jar, { action: "hide", version: 0 })).status, 200);
    const own = await (await request("/api/me/posts", undefined, author.jar)).json();
    assert.equal(own.posts[0].id, id); assert.ok(own.posts[0].hiddenAt);
    assert.ok(!(await (await request("/api/me/posts", undefined, other.jar)).text()).includes(id));
    assert.equal((await request(`/api/me/posts?accountId=${author.accountId}`, undefined, other.jar)).status, 400);
    assert.equal((await request("/api/me/posts")).status, 401);
    const ownHtml = await (await request("/my-posts", undefined, author.jar)).text();
    assert.ok(ownHtml.includes("Delete your post") && ownHtml.includes(postInput.body)); assert.ok(!ownHtml.includes(author.accountId));
    assert.equal((await removePost(id, author.jar)).status, 200); assert.equal((await removePost(id, author.jar)).status, 200);
    const saved = (await owner.query("SELECT title,body,deleted_at,purged_at,created_at,moderation_version FROM community.posts WHERE id=$1", [id])).rows[0];
    assert.equal(saved.title, "[deleted]"); assert.equal(saved.body, "[deleted]"); assert.ok(saved.deleted_at && saved.purged_at); assert.equal(saved.created_at.toISOString(), original.post.createdAt);
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.moderation_events WHERE post_id=$1 AND action='author_delete'", [id])).rows[0].count, "1");
    assert.ok((await owner.query("SELECT explanation FROM identity.post_reports WHERE post_id=$1", [id])).rows.every((r) => r.explanation === null));
    assert.equal((await decision(id, mod.jar, { action: "restore", version: saved.moderation_version })).status, 410);
    assert.equal((await post(author.jar, postInput, key)).status, 410);
    assert.equal((await report(id, other.jar)).status, 404);
    assert.ok(!(await (await request("/api/posts?limit=50")).text()).includes(id));
    const content = new Client({ connectionString: databaseUrl("test", "content") }); await content.connect();
    try { assert.equal((await content.query("SELECT * FROM community.posts WHERE id=$1", [id])).rowCount, 0); } finally { await content.end(); }
  });

  await t.test("concurrent moderation decisions serialize with version conflicts and cannot resurrect author-deleted posts", async () => {
    const author = await poster(); const one = await moderator(); const two = await moderator(); const ids = await fixturePosts(author, 2);
    const responses = await Promise.all([decision(ids[0], one.jar, { action: "hide", version: 0 }), decision(ids[0], two.jar, { action: "hide", version: 0 })]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.moderation_events WHERE post_id=$1", [ids[0]])).rows[0].count, "1");
    const raced = await Promise.all([removePost(ids[1], author.jar), decision(ids[1], one.jar, { action: "hide", version: 0 })]);
    assert.equal(raced[0].status, 200); assert.ok([200, 409, 410].includes(raced[1].status));
    const state = (await owner.query("SELECT body,deleted_at,purged_at FROM community.posts WHERE id=$1", [ids[1]])).rows[0]; assert.equal(state.body, "[deleted]"); assert.ok(state.deleted_at && state.purged_at);
  });

  await t.test("cursor pagination remains valid when an anchor is deleted and the following post is hidden", async () => {
    const author = await poster(); const mod = await moderator(); const ids = await fixturePosts(author, 3, "waiting-room");
    const page = await (await request("/api/rooms/waiting-room/posts?limit=1")).json(); assert.ok(page.nextCursor);
    const ordered = (await owner.query("SELECT id FROM community.posts WHERE id=ANY($1::uuid[]) ORDER BY created_at DESC,id DESC", [ids])).rows.map((r) => r.id);
    assert.equal(page.posts[0].id, ordered[0]);
    const ownPage = await (await request("/api/me/posts?limit=1", undefined, author.jar)).json();
    assert.ok(ownPage.nextCursor);
    const ownNext = await (await request(`/api/me/posts?limit=1&cursor=${ownPage.nextCursor}`, undefined, author.jar)).json();
    assert.equal(ownNext.posts[0].id, ordered[1]);
    assert.equal((await removePost(ordered[0], author.jar)).status, 200);
    assert.equal((await decision(ordered[1], mod.jar, { action: "hide", version: 0 })).status, 200);
    const remaining = await (await request(`/api/rooms/waiting-room/posts?limit=1&cursor=${page.nextCursor}`)).json();
    assert.deepEqual(remaining.posts.map((p: { id: string }) => p.id), [ordered[2]]); assert.equal(remaining.nextCursor, null);
  });

  await t.test("safety functions reject expired/revoked sessions and audit records cannot be rewritten or truncated", async () => {
    const user = await moderator(); const [id] = await fixturePosts(user, 1);
    const session = (await owner.query("SELECT id FROM identity.auth_sessions WHERE user_id=$1", [user.accountId])).rows[0].id;
    assert.equal((await decision(id, user.jar, { action: "hide", version: 0 })).status, 200);
    const errorCode = (code: string) => (error: unknown) => { assert.ok(error instanceof Error && "code" in error); assert.equal(error.code, code); return true; };
    await assert.rejects(owner.query("UPDATE identity.moderation_events SET action='restore' WHERE post_id=$1", [id]), errorCode("55000"));
    await assert.rejects(owner.query("DELETE FROM identity.moderation_events WHERE post_id=$1", [id]), errorCode("55000"));
    await assert.rejects(owner.query("TRUNCATE identity.moderation_events"), errorCode("55000"));
    await assert.rejects(owner.query("UPDATE identity.moderator_access_events SET enabled=false WHERE profile_id=$1", [user.profile.id]), errorCode("55000"));
    await owner.query("UPDATE identity.auth_sessions SET expires_at=now()-interval '1 second' WHERE id=$1", [session]);
    const safety = new Client({ connectionString: databaseUrl("test", "safety") }); const moderation = new Client({ connectionString: databaseUrl("test", "moderation") });
    await safety.connect(); await moderation.connect();
    try {
      await assert.rejects(safety.query("SELECT community.delete_own_post($1,$2)", [session, id]), errorCode("28000"));
      await assert.rejects(moderation.query("SELECT community.moderation_access($1)", [session]), errorCode("28000"));
      assert.equal((await removePost(id, user.jar)).status, 401); assert.equal((await report(id, user.jar)).status, 401); assert.equal((await request("/api/moderation/queue", undefined, user.jar)).status, 401);
    } finally { await safety.end(); await moderation.end(); }
  });

  await t.test("all runtime roles are denied report identities, membership assignment, private helper output, and audit writes", async () => {
    for (const access of ["content", "writer", "auth", "identity", "onboarding", "safety", "moderation"] as const) {
      const db = new Client({ connectionString: databaseUrl("test", access) }); await db.connect();
      try {
        const queries = ["SELECT * FROM identity.post_reports", "SELECT * FROM identity.moderator_memberships", "SELECT * FROM identity.moderation_events", "SELECT * FROM identity.moderator_access_events", "SELECT * FROM identity.community_actor(NULL,true)", "SELECT identity.set_moderator(NULL,true,'TEST-FORGED')", "SELECT identity.prune_community_retention(1000)", "UPDATE identity.moderation_events SET action='restore'", "ALTER TABLE identity.moderation_events DISABLE TRIGGER audit_immutable"];
        if (access !== "moderation") queries.push("SELECT community.moderation_access(NULL)");
        if (access !== "safety") queries.push("SELECT community.delete_own_post(NULL,NULL)", "SELECT * FROM community.own_posts(NULL,NULL,NULL,20)");
        for (const sql of queries) await assert.rejects(db.query(sql), (error: unknown) => { assert.ok(error instanceof Error && "code" in error); assert.equal(error.code, "42501"); return true; });
        if (access === "moderation" || access === "safety") {
          for (const table of ["identity.accounts", "identity.auth_credentials", "identity.auth_sessions", "identity.auth_verification_tokens", "identity.account_profiles", "verification.metadata", "community.posts"]) await assert.rejects(db.query(`SELECT * FROM ${table}`), (error: unknown) => { assert.ok(error instanceof Error && "code" in error); assert.equal(error.code, "42501"); return true; });
        }
      } finally { await db.end(); }
    }
  });

  const accountDeletion = (jar?: CookieJar, password = "Synthetic-incorrect-password", key = randomUUID(), extra: object = {}, extraHeaders: Record<string, string> = {}) => request("/api/account/delete", { password, confirmation: "DELETE", ...extra }, jar, { "Idempotency-Key": key, ...extraHeaders });

  await t.test("concurrent account registrations preserve database pool availability",async()=>{
    await clearLimits();const users=await Promise.all(Array.from({length:5},()=>register()));assert.equal(new Set(users.map(u=>u.email)).size,5);
  });

  await t.test("account deletion rejects unauthenticated, forged, stale, CSRF and failed-password attempts with per-account limits", async () => {
    const one = await poster(); const two = await poster();
    assert.equal((await accountDeletion()).status, 401);
    assert.equal((await accountDeletion(one.jar, one.password, randomUUID(), { accountId: two.accountId })).status, 400);
    assert.equal((await accountDeletion(one.jar, one.password, randomUUID(), { confirmation: "delete" })).status, 400);
    assert.equal((await accountDeletion(one.jar, one.password, randomUUID(), {}, { origin: "https://evil.example" })).status, 403);
    assert.equal((await accountDeletion(one.jar, two.password)).status, 401);
    await owner.query("UPDATE identity.auth_sessions SET created_at=now()-interval '16 minutes' WHERE user_id=$1", [one.accountId]);
    assert.equal((await accountDeletion(one.jar, one.password)).status, 412);
    await owner.query("UPDATE identity.auth_sessions SET created_at=now() WHERE user_id=$1", [one.accountId]);
    await owner.query("DELETE FROM identity.deletion_attempts WHERE account_id=$1", [one.accountId]);
    for (let i = 0; i < 5; i++) assert.equal((await accountDeletion(one.jar)).status, 401);
    const limited = await accountDeletion(one.jar, one.password); assert.equal(limited.status, 429); assert.equal(limited.headers.get("retry-after"), "60");
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.accounts WHERE id=ANY($1::uuid[])", [[one.accountId,two.accountId]])).rows[0].count, "2");
    const html = await (await request("/settings/account", undefined, one.jar)).text(); assert.ok(html.includes("Confirm account deletion")); assert.ok(!html.includes(one.email) && !html.includes(one.accountId));
    assert.equal((await request("/api/auth/delete-user", { password: one.password }, one.jar)).status, 404, "Native hard deletion stays disabled");
  });

  await t.test("successful account deletion atomically removes identity/content and unlinks retained moderation/reporter records", async () => {
    const user = await moderator(); const other = await poster(); const cookie = user.jar.copy(); const key = randomUUID();
    const prefs=await interests(user.jar);assert.equal((await changeInterests(user.jar,prefs.context,{fieldIds:['00000000-0000-4000-8100-000000000005'],version:0})).status,200);
    const unrelatedPrefs=await interests(other.jar);assert.equal((await changeInterests(other.jar,unrelatedPrefs.context,{fieldIds:['00000000-0000-4000-8100-000000000006'],version:0})).status,200);
    const own = (await (await post(user.jar)).json()).post; const [otherPost] = await fixturePosts(other,1);
    await report(own.id, other.jar, { reason:"privacy",explanation:"Synthetic quoted private context" });
    await report(otherPost,user.jar,{reason:"spam",explanation:"Synthetic reporter context"});
    await decision(own.id,user.jar,{action:"hide",version:0}); await decision(otherPost,user.jar,{action:"hide",version:0});
    const visible=(await(await post(user.jar)).json()).post;
    await report(visible.id,other.jar,{reason:"privacy",explanation:"Synthetic visible-post context"});
    const head=await(await request("/api/posts?limit=1")).json();assert.equal(head.posts[0].id,visible.id);
    await owner.query("INSERT INTO verification.metadata(account_id) VALUES($1)",[user.accountId]);
    const second = new CookieJar(); assert.equal((await request("/api/auth/sign-in/email",{email:user.email,password:user.password},second)).status,200);
    assert.equal((await request("/api/auth/request-password-reset",{email:user.email})).status,200);const reset=await mailToken("reset",user.email);
    await owner.query("INSERT INTO identity.auth_verification_tokens(identifier,value,expires_at) VALUES($1,$2,now()+interval '1 hour')",[randomUUID(),user.accountId.toUpperCase()]);
    const result=await accountDeletion(user.jar,user.password,key);assert.equal(result.status,200);assert.deepEqual(await result.json(),{deleted:true,replayed:false});
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.accounts WHERE id=$1",[user.accountId])).rows[0].count,"0");
    for(const table of ["auth_credentials","auth_sessions"])assert.equal((await owner.query(`SELECT count(*) AS count FROM identity.${table} WHERE user_id=$1`,[user.accountId])).rows[0].count,"0");
    for(const table of ["account_profiles","post_submissions","posting_limits","reporting_limits","moderator_memberships","deletion_attempts","field_follows","field_preferences"])assert.equal((await owner.query(`SELECT count(*) AS count FROM identity.${table} WHERE account_id=$1`,[user.accountId])).rows[0].count,"0");
    assert.equal((await interests(other.jar)).data.fields.length,1);assert.equal((await request('/api/me/fields',undefined,cookie)).status,401);
    assert.equal((await owner.query("SELECT count(*) AS count FROM verification.metadata WHERE account_id=$1",[user.accountId])).rows[0].count,"0");
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.auth_verification_tokens WHERE lower(value)=$1",[user.accountId])).rows[0].count,"0");
    assert.equal((await owner.query("SELECT count(*) AS count FROM community.profiles WHERE id=$1",[user.profile.id])).rows[0].count,"0");
    assert.equal((await owner.query("SELECT count(*) AS count FROM community.posts WHERE id=$1",[own.id])).rows[0].count,"0");
    assert.equal((await owner.query("SELECT count(*) AS count FROM community.posts WHERE id=$1",[visible.id])).rows[0].count,"0");
    const publicPage=await(await request(`/api/posts?limit=1&cursor=${head.nextCursor}`)).json();assert.ok(!JSON.stringify(publicPage).includes(user.profile.username));
    const reports=(await owner.query("SELECT account_id,post_id,explanation,status FROM identity.post_reports WHERE post_id=$1 OR post_id IS NULL",[otherPost])).rows;
    assert.ok(reports.some(r=>r.post_id===null&&r.status==='deleted'));assert.ok(reports.every(r=>r.explanation===null));
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.post_reports WHERE account_id=$1",[user.accountId])).rows[0].count,"0");
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.moderation_events WHERE actor_profile_id=$1 OR post_id=$2",[user.profile.id,own.id])).rows[0].count,"0");
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.moderator_access_events WHERE profile_id=$1",[user.profile.id])).rows[0].count,"0");
    assert.equal((await request("/api/me",undefined,second)).status,401);assert.equal((await request("/api/me",undefined,cookie)).status,401);
    assert.equal((await request("/api/auth/reset-password",{token:reset,newPassword:"Changed-synthetic-password"})).status,400);
    const ledger=(await owner.query("SELECT * FROM identity.deletion_ledger WHERE account_digest=identity.lifecycle_digest('account',$1)",[user.accountId])).rows[0];assert.ok(ledger);
    const retained=JSON.stringify(ledger);assert.ok(!retained.includes(user.accountId)&&!retained.includes(user.email)&&!retained.includes(user.profile.id));
    assert.equal((await accountDeletion(cookie,user.password,key)).status,200,"Lost-response retries use the committed cookie-bound receipt");
    assert.equal((await accountDeletion(other.jar,user.password,key)).status,401,"A borrowed retry key cannot authorize another account");
    const reviewer=await moderator();const history=await (await request("/api/moderation/queue?view=history&limit=50",undefined,reviewer.jar)).json();assert.ok(history.items.some((e:{postId:string|null})=>e.postId===null));
    assert.equal((await request("/moderation?view=history",undefined,reviewer.jar)).status,200);
  });

  await t.test("incomplete onboarding can be deleted; concurrent retries commit once and preserve unrelated accounts", async () => {
    await clearLimits();const user=await verifiedUser(); const other=await poster();const key=randomUUID();const original=user.jar.copy();const copies=Array.from({length:3},()=>user.jar.copy());
    const results=await Promise.all(copies.map(jar=>accountDeletion(jar,user.password,key)));assert.ok(results.every(r=>r.status===200));
    const receipts=await Promise.all(results.map(result=>result.json()));
    assert.equal(receipts.filter(receipt=>receipt.deleted && !receipt.replayed).length,1);
    assert.ok(copies.every(jar=>!jar.header().includes("better-auth.session_token=")));
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.deletion_ledger WHERE account_digest=identity.lifecycle_digest('account',$1)",[user.accountId])).rows[0].count,"1");
    assert.equal((await request("/api/me",undefined,original)).status,401);
    assert.equal((await request("/api/me",undefined,other.jar)).status,200);
  });

  await t.test("a committed deletion receipt clears cookies without querying the auth session table", async () => {
    const user = await verifiedUser();
    const key = randomUUID();
    const replay = user.jar.copy();
    assert.equal((await accountDeletion(user.jar, user.password, key)).status, 200);
    await owner.query("BEGIN");
    try {
      await owner.query("LOCK TABLE identity.auth_sessions IN ACCESS EXCLUSIVE MODE");
      const response = await fetch(`${origin}/api/account/delete`, {
        method: "POST", signal: AbortSignal.timeout(5000),
        headers: { origin, cookie: replay.header(), "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({ password: user.password, confirmation: "DELETE" }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { deleted: true, replayed: true });
      for (const name of ["session_token", "session_data", "dont_remember"]) {
        const cookie = response.headers.getSetCookie().find(value => value.startsWith(`better-auth.${name}=`));
        assert.ok(cookie);
        assert.match(cookie, /Max-Age=0/);
        assert.match(cookie, /Path=\/; HttpOnly; SameSite=Lax/);
      }
    } finally { await owner.query("ROLLBACK"); }
    assert.equal((await request("/api/me", undefined, replay)).status, 401);
  });

  await t.test("failed cross-schema deletion rolls back references, content and ledger; a retry completes", async () => {
    const user=await moderator();const other=await poster();const own=(await(await post(user.jar)).json()).post;await report(own.id,other.jar);await decision(own.id,user.jar,{action:"hide",version:0});const key=randomUUID();
    await owner.query("CREATE FUNCTION identity.integration_fail_account() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic account deletion failure'; END; $$; CREATE TRIGGER integration_fail_account BEFORE DELETE ON identity.accounts FOR EACH ROW EXECUTE FUNCTION identity.integration_fail_account()");
    try{
      assert.equal((await accountDeletion(user.jar,user.password,key)).status,503);
      assert.equal((await owner.query("SELECT count(*) AS count FROM identity.accounts WHERE id=$1",[user.accountId])).rows[0].count,"1");
      assert.equal((await owner.query("SELECT body FROM community.posts WHERE id=$1",[own.id])).rows[0].body,postInput.body);
      assert.equal((await owner.query("SELECT count(*) AS count FROM identity.deletion_ledger WHERE account_digest=identity.lifecycle_digest('account',$1)",[user.accountId])).rows[0].count,"0");
      assert.equal((await owner.query("SELECT actor_profile_id FROM identity.moderation_events WHERE post_id=$1",[own.id])).rows[0].actor_profile_id,user.profile.id);
    }finally{await owner.query("DROP TRIGGER integration_fail_account ON identity.accounts; DROP FUNCTION identity.integration_fail_account()");}
    assert.equal((await accountDeletion(user.jar,user.password,key)).status,200);
  });

  await t.test("credential changes and revoked/expired sessions cannot pass the database deletion boundary",async()=>{
    const user=await poster();const session=(await owner.query("SELECT id FROM identity.auth_sessions WHERE user_id=$1",[user.accountId])).rows[0].id;
    const db=new Client({connectionString:databaseUrl('test','lifecycle')});await db.connect();
    const code=(expected:string)=>(e:unknown)=>{assert.ok(e instanceof Error&&'code'in e);assert.equal(e.code,expected);return true;};
    try{
      const credential=(await db.query("SELECT * FROM identity.deletion_attempt($1)",[session])).rows[0];
      const prior=(await owner.query("SELECT password FROM identity.auth_credentials WHERE id=$1",[credential.credential_id])).rows[0].password;
      await owner.query("UPDATE identity.auth_credentials SET password=password||'synthetic-change' WHERE id=$1",[credential.credential_id]);
      await assert.rejects(db.query("SELECT identity.complete_account_deletion($1,$2,$3,$4,'synthetic-cookie')",[session,credential.credential_id,credential.credential_version,randomUUID()]),code('UL409'));
      await owner.query("UPDATE identity.auth_credentials SET password=$2 WHERE id=$1",[credential.credential_id,prior]);
      await owner.query("UPDATE identity.auth_sessions SET expires_at=now()-interval '1 second' WHERE id=$1",[session]);
      assert.equal((await accountDeletion(user.jar,user.password)).status,401);
      await assert.rejects(db.query("SELECT * FROM identity.deletion_attempt($1)",[session]),code('28000'));
      await owner.query("DELETE FROM identity.auth_sessions WHERE id=$1",[session]);
      await assert.rejects(db.query("SELECT * FROM identity.deletion_attempt($1)",[session]),code('28000'));
      await assert.rejects(owner.query("INSERT INTO identity.auth_verification_tokens(identifier,value,expires_at) VALUES($1,$2,now()+interval '1 hour')",[randomUUID(),randomUUID()]),code('23503'));
    }finally{await db.end();}
  });

  await t.test("deleted usernames and emails are reserved safely; old verification links never confirm a later account",async()=>{
    const user=await poster(); const username=user.profile.username;
    assert.equal((await accountDeletion(user.jar,user.password)).status,200);
    await clearLimits();const pending=await verifiedUser();
    assert.equal((await request("/api/onboarding",{username},pending.jar)).status,409);
    const signup=await request("/api/auth/sign-up/email",{email:user.email,password:user.password});assert.equal(signup.status,200);
    assert.equal((await owner.query("SELECT count(*) AS count FROM identity.accounts WHERE email=$1",[user.email])).rows[0].count,"0");
    await owner.query("UPDATE identity.retired_usernames SET expires_at=now()-interval '1 second' WHERE digest=identity.lifecycle_digest('username',$1)",[username.toLowerCase()]);
    assert.equal((await request("/api/onboarding",{username},pending.jar)).status,200);
    await owner.query("UPDATE identity.retired_emails SET expires_at=now()-interval '1 second' WHERE digest=identity.lifecycle_digest('email',$1)",[user.email]);
    await clearLimits();assert.equal((await request("/api/auth/sign-up/email",{email:user.email,password:user.password})).status,200);
    assert.equal((await request("/api/auth/verify-email",{token:user.token})).status,400);
    assert.equal((await owner.query("SELECT email_verified FROM identity.accounts WHERE email=$1",[user.email])).rows[0].email_verified,false);
  });

  await t.test("signed deletion archives support read-only restore checks and idempotent offline reconciliation",async()=>{
    const user=await poster();assert.equal((await accountDeletion(user.jar,user.password)).status,200);
    const file=resolve(capture,'deletion-archive.private');
    execFileSync(process.execPath,['--import','tsx','scripts/privacy-ledger.ts','test','export',file],{stdio:'pipe'});
    const archived=JSON.parse(await readFile(file,'utf8'));assert.ok(!JSON.stringify(archived).includes(user.accountId));
    emails.push("synthetic-restored@example.test");
    await owner.query('BEGIN');try{
      await owner.query('ALTER TABLE identity.accounts DISABLE TRIGGER account_identity_reservation');
      await owner.query("INSERT INTO identity.accounts(id,email) VALUES($1,'synthetic-restored@example.test')",[user.accountId]);
      await owner.query('ALTER TABLE identity.accounts ENABLE TRIGGER account_identity_reservation');await owner.query('COMMIT');
    }catch(e){await owner.query('ROLLBACK');throw e;}
    const output=execFileSync(process.execPath,['--import','tsx','scripts/privacy-ledger.ts','test','check',file],{encoding:'utf8'});assert.equal(JSON.parse(output).matched,1);
    assert.equal((await owner.query('SELECT count(*) AS count FROM identity.accounts WHERE id=$1',[user.accountId])).rows[0].count,'1');
    const tampered=resolve(capture,'tampered-archive.private');await writeFile(tampered,JSON.stringify({...archived,signature:'0'.repeat(64)}),{mode:0o600});
    assert.throws(()=>execFileSync(process.execPath,['--import','tsx','scripts/privacy-ledger.ts','test','reconcile',tampered,'--apply','--isolated-restore'],{stdio:'pipe'}));
    execFileSync(process.execPath,['--import','tsx','scripts/privacy-ledger.ts','test','reconcile',file,'--apply','--isolated-restore'],{stdio:'pipe'});
    const again=execFileSync(process.execPath,['--import','tsx','scripts/privacy-ledger.ts','test','check',file],{encoding:'utf8'});assert.equal(JSON.parse(again).matched,0);
    await rm(file);await rm(tampered);
  });

  await t.test("lifecycle and retention roles cannot read identities, alter audits, set privilege or invoke owner-only purge",async()=>{
    for(const access of ['lifecycle','retention']as const){const db=new Client({connectionString:databaseUrl('test',access)});await db.connect();try{
      const forbidden=['SELECT * FROM identity.accounts','SELECT * FROM identity.auth_credentials','SELECT * FROM identity.lifecycle_keys','SELECT * FROM identity.deletion_ledger','SELECT * FROM verification.metadata','SELECT * FROM community.posts',"SELECT identity.purge_account(NULL,clock_timestamp())","SELECT identity.reconcile_deletions(ARRAY[]::text[],false)",`SET ROLE ${databaseName("test")}_owner`,'UPDATE identity.moderation_events SET actor_profile_id=NULL'];
      if(access==='retention')forbidden.push("SELECT * FROM identity.deletion_attempt(NULL)");else forbidden.push("SELECT identity.run_retention(1,false,'all')");
      for(const sql of forbidden)await assert.rejects(db.query(sql),(e:unknown)=>{assert.ok(e instanceof Error&&'code'in e);assert.equal(e.code,'42501');return true;});
    }finally{await db.end();}}
    const auth=new Client({connectionString:databaseUrl('test','auth')});await auth.connect();try{await assert.rejects(auth.query('DELETE FROM identity.accounts'),(e:unknown)=>{assert.ok(e instanceof Error&&'code'in e);assert.equal(e.code,'42501');return true;});}finally{await auth.end();}
  });

  await t.test("restricted roles enforce separate content, authentication, onboarding, and professional-verification access", async () => {
    for (const access of ["content", "auth", "onboarding"] as const) {
      const client = new Client({ connectionString: databaseUrl("test", access) });
      try {
        await client.connect();
        const forbidden = access === "content"
          ? ["SELECT * FROM identity.accounts", "SELECT * FROM identity.auth_sessions", "SELECT * FROM identity.auth_credentials", "SELECT * FROM identity.auth_verification_tokens", "SELECT * FROM identity.account_profiles", "SELECT * FROM verification.metadata", "SELECT * FROM identity.current_public_profile(NULL)"]
          : access === "auth"
          ? ["SELECT * FROM identity.account_profiles", "SELECT * FROM community.profiles", "SELECT * FROM verification.metadata", "SELECT * FROM identity.current_public_profile(NULL)"]
          : ["SELECT * FROM identity.accounts", "SELECT * FROM identity.auth_sessions", "SELECT * FROM identity.auth_credentials", "SELECT * FROM identity.account_profiles", "INSERT INTO community.profiles DEFAULT VALUES", "SELECT * FROM verification.metadata"];
        for (const sql of forbidden) await assert.rejects(client.query(sql), (error: unknown) => {
          assert.ok(error instanceof Error && "code" in error); assert.equal(error.code, "42501"); return true;
        });
      } finally { await client.end(); }
    }
    const orphan = await owner.query("SELECT count(*) AS count FROM community.profiles p LEFT JOIN identity.account_profiles ap ON ap.profile_id=p.id WHERE ap.profile_id IS NULL");
    assert.equal(orphan.rows[0].count, "0");
  });
  const socialMutation = (path: string, jar: CookieJar | undefined, method: string, body: object = {}, source = origin) => fetch(`${origin}${path}`, { method, headers: { origin: source, cookie: jar?.header() ?? "", "Content-Type":"application/json" }, body: JSON.stringify(body), signal:AbortSignal.timeout(20000) });
  const replyPost = (root: string, jar?: CookieJar, body: object = { body:"Synthetic HTTP reply" }, key=randomUUID()) => request(`/api/posts/${root}/replies`,body,jar,{"Idempotency-Key":key});
  await t.test("social routes require verified onboarded sessions, strict input and CSRF protection",async()=>{
    const user=await poster();const [root]=await fixturePosts(user,1);
    for(const path of [`/api/posts/${root}/like`,`/api/posts/${root}/saved`])assert.equal((await socialMutation(path,undefined,"PUT")).status,401);
    assert.equal((await replyPost(root)).status,401);
    const pending=await verifiedUser();assert.equal((await replyPost(root,pending.jar)).status,403);
    assert.equal((await socialMutation(`/api/posts/${root}/like`,pending.jar,"PUT")).status,403);
    await owner.query("UPDATE identity.accounts SET email_verified=false WHERE id=$1",[user.accountId]);assert.equal((await replyPost(root,user.jar)).status,401);await owner.query("UPDATE identity.accounts SET email_verified=true WHERE id=$1",[user.accountId]);
    for(const field of ["authorId","accountId","sessionId","depth","verified","isModerator"]){assert.equal((await replyPost(root,user.jar,{body:"Valid text",[field]:user.accountId})).status,400);assert.equal((await socialMutation(`/api/posts/${root}/like`,user.jar,"PUT",{[field]:true})).status,400);}
    for(const body of ["", "\u2003", "x".repeat(2001)])assert.equal((await replyPost(root,user.jar,{body})).status,400);
    assert.equal((await replyPost(root,user.jar,{body:"x".repeat(17000)})).status,413);
    assert.equal((await socialMutation(`/api/posts/${root}/saved`,user.jar,"PUT",{},"https://cross-site.example")).status,403);
    assert.equal((await request("/api/posts/not-a-uuid/replies")).status,400);
  });
  await t.test("HTTP replies paginate in stable order, retry once, exclude private fields and stay out of root feeds",async()=>{
    const a=await poster(), b=await poster();const [root,other]=await fixturePosts(a,2);
    const key=randomUUID();const created=await replyPost(root,a.jar,undefined,key);assert.equal(created.status,201);const first=(await created.json()).reply.id;
    const duplicate=await replyPost(root,a.jar,undefined,key);assert.equal(duplicate.status,200);assert.equal((await duplicate.json()).reply.id,first);
    assert.equal((await replyPost(root,a.jar,{body:"changed"},key)).status,409);
    const secondResponse=await replyPost(root,b.jar,{body:"Nested reply",parentId:first});assert.equal(secondResponse.status,201);const second=(await secondResponse.json()).reply.id;
    const thirdResponse=await replyPost(root,a.jar,{body:"Third level",parentId:second});assert.equal(thirdResponse.status,201);const third=(await thirdResponse.json()).reply.id;
    assert.equal((await replyPost(root,a.jar,{body:"Deeper linked reply",parentId:third})).status,201);
    assert.equal((await replyPost(other,a.jar,{body:"Wrong thread",parentId:first})).status,404);
    const firstPage=await (await request(`/api/posts/${root}/replies?limit=1`,undefined,a.jar)).json();assert.equal(firstPage.replies.length,1);assert.ok(firstPage.nextCursor);
    const next=await(await request(`/api/posts/${root}/replies?limit=1&cursor=${firstPage.nextCursor}`,undefined,a.jar)).json();assert.equal(next.replies[0].id,second);
    assert.equal((await request(`/api/posts/${other}/replies?cursor=${firstPage.nextCursor}`)).status,400);
    const all=await(await request(`/api/posts/${root}/replies`,undefined,a.jar)).json();assert.deepEqual(all.replies.map((r:{depth:number})=>r.depth),[1,2,3,3]);
    const details=await(await request(`/api/posts/${root}`,undefined,a.jar)).json();assert.equal(details.post.replyCount,4);
    const feed=await(await request("/api/posts?limit=50")).json();assert.ok(feed.posts.every((p:{id:string})=>![first,second,third].includes(p.id)));
    const text=JSON.stringify(all);for(const privateValue of [a.accountId,b.accountId,a.email,b.email,"accountId","sessionId","password","authProvider"])assert.ok(!text.includes(privateValue));
  });
  await t.test("desired-state HTTP likes are concurrency-safe and saved collections are private with stable pagination",async()=>{
    const a=await poster(), b=await poster();const roots=await fixturePosts(a,3);const path=`/api/posts/${roots[0]}/like`;
    const responses=await Promise.all(Array.from({length:10},()=>socialMutation(path,a.jar,"PUT")));assert.ok(responses.every(r=>r.status===200));
    assert.equal((await socialMutation(path,b.jar,"PUT")).status,200);
    let detail=await(await request(`/api/posts/${roots[0]}`,undefined,a.jar)).json();assert.equal(detail.post.likeCount,2);assert.equal(detail.post.liked,true);
    const removed=await Promise.all(Array.from({length:10},()=>socialMutation(path,a.jar,"DELETE")));assert.ok(removed.every(r=>r.status===200));
    detail=await(await request(`/api/posts/${roots[0]}`,undefined,a.jar)).json();assert.equal(detail.post.likeCount,1);assert.equal(detail.post.liked,false);
    for(const root of roots)assert.equal((await socialMutation(`/api/posts/${root}/saved`,a.jar,"PUT")).status,200);
    assert.equal((await socialMutation(`/api/posts/${roots[0]}/saved`,a.jar,"PUT")).status,200);
    const own=await(await request("/api/me/saved?limit=1",undefined,a.jar)).json();assert.equal(own.entries.length,1);assert.ok(own.nextCursor);
    assert.equal((await socialMutation(`/api/posts/${own.entries[0].id}/saved`,a.jar,"DELETE")).status,200);
    const next=await(await request(`/api/me/saved?limit=1&cursor=${own.nextCursor}`,undefined,a.jar)).json();assert.notEqual(own.entries[0].id,next.entries[0].id);
    if(own.entries[0].id===roots[0]) await socialMutation(`/api/posts/${roots[0]}/saved`,a.jar,"PUT");
    assert.deepEqual((await(await request("/api/me/saved",undefined,b.jar)).json()).entries,[]);
    assert.equal((await request(`/api/me/saved?accountId=${a.accountId}`,undefined,b.jar)).status,400);
    assert.equal((await request("/api/me/saved")).status,401);
    assert.equal((await removePost(roots[0],a.jar)).status,200);
    const unavailable=await(await request("/api/me/saved",undefined,a.jar)).json();assert.equal(unavailable.entries.find((e:{id:string})=>e.id===roots[0]).post,null);
    assert.equal((await socialMutation(`/api/posts/${roots[0]}/saved`,a.jar,"DELETE")).status,200);
    assert.equal((await socialMutation(`/api/posts/${roots[0]}/like`,b.jar,"PUT")).status,404);
    await owner.query("UPDATE identity.interaction_limits SET count=30,window_started_at=now() WHERE account_id=$1",[a.accountId]);
    assert.equal((await socialMutation(`/api/posts/${roots[1]}/like`,a.jar,"PUT")).status,429);
    assert.equal((await socialMutation(`/api/posts/${roots[1]}/saved`,a.jar,"PUT")).status,200,"Desired-state replay does not consume quota");
  });
  await t.test("reply reporting, moderator hide/restore and author deletion preserve unrelated descendants",async()=>{
    const author=await poster(), other=await poster(), mod=await moderator();const [root]=await fixturePosts(author,1);
    const parent=(await(await replyPost(root,author.jar)).json()).reply.id;
    const child=(await(await replyPost(root,other.jar,{body:"Child survives",parentId:parent})).json()).reply.id;
    assert.equal((await request(`/api/replies/${parent}/reports`,{reason:"spam"},other.jar)).status,201);
    assert.equal((await request(`/api/replies/${parent}/reports`,{reason:"spam"},other.jar)).status,200);
    assert.equal((await decision(parent,other.jar,{action:"hide",version:0,isModerator:true})).status,400);
    assert.equal((await decision(parent,other.jar,{action:"hide",version:0})).status,403);
    assert.equal((await decision(parent,mod.jar,{action:"hide",version:0})).status,200);
    let replies=await(await request(`/api/posts/${root}/replies`)).json();assert.equal(replies.replies.find((r:{id:string})=>r.id===parent).author,null);assert.equal(replies.replies.find((r:{id:string})=>r.id===child).body,"Child survives");
    assert.equal((await socialMutation(`/api/replies/${parent}/like`,other.jar,"PUT")).status,404);
    assert.equal((await replyPost(root,other.jar,{body:"Hidden target",parentId:parent})).status,404);
    assert.equal((await decision(parent,mod.jar,{action:"restore",version:1})).status,200);
    assert.equal((await socialMutation(`/api/replies/${parent}`,other.jar,"DELETE")).status,404);
    assert.equal((await socialMutation(`/api/replies/${parent}`,author.jar,"DELETE")).status,200);
    replies=await(await request(`/api/posts/${root}/replies?limit=1`)).json();assert.equal(replies.replies[0].unavailable,true);
    const following=await(await request(`/api/posts/${root}/replies?cursor=${replies.nextCursor}`)).json();assert.equal(following.replies[0].id,child);
    assert.equal((await decision(root,mod.jar,{action:"hide",version:0})).status,200);assert.equal((await request(`/api/posts/${root}/replies`)).status,404);
    assert.equal((await decision(root,mod.jar,{action:"restore",version:1})).status,200);
    assert.equal((await request(`/api/posts/${root}/replies`)).status,200);
  });
  await t.test("expired/revoked sessions and failed deletion cannot mutate social data; account deletion remains atomic",async()=>{
    const a=await poster(), b=await poster();const [root]=await fixturePosts(b,1);
    const authored=(await(await replyPost(root,a.jar)).json()).reply.id;
    const child=(await(await replyPost(root,b.jar,{body:"Unrelated child",parentId:authored})).json()).reply.id;
    assert.equal((await socialMutation(`/api/posts/${root}/like`,a.jar,"PUT")).status,200);assert.equal((await socialMutation(`/api/posts/${root}/saved`,a.jar,"PUT")).status,200);
    await owner.query("UPDATE identity.auth_sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1",[a.accountId]);
    assert.equal((await socialMutation(`/api/posts/${root}/like`,a.jar,"DELETE")).status,401);
    assert.equal((await request("/api/auth/sign-in/email",{email:a.email,password:a.password},a.jar)).status,200);
    const anchor=await(await request(`/api/posts/${root}/replies?limit=1`,undefined,b.jar)).json();assert.ok(anchor.nextCursor);
    // Force a late failure: all new interaction removals and reply detachment must roll back.
    await owner.query("CREATE FUNCTION identity.integration_fail_social() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'Synthetic social deletion interruption'; END$$; CREATE TRIGGER integration_fail_social BEFORE DELETE ON identity.accounts FOR EACH ROW EXECUTE FUNCTION identity.integration_fail_social()");
    const key=randomUUID();
    const {getSessionCookie}=await import('better-auth/cookies');const proofCookie=getSessionCookie(new Headers({cookie:a.jar.header()}));
    async function deletionState(phase:string){
      const row=(await owner.query("SELECT EXISTS(SELECT 1 FROM identity.accounts WHERE id=$1) AS account_exists,(SELECT count(*)::int FROM identity.auth_sessions WHERE user_id=$1 AND expires_at>clock_timestamp()) AS active_sessions,identity.deletion_completed($2,$3) AS proof",[a.accountId,key,proofCookie])).rows[0];
      trace.push({event:'deletion-state',phase,at:Date.now(),...row});
    }
    await deletionState('before-forced-failure');
    try { assert.equal((await request("/api/account/delete",{password:a.password,confirmation:"DELETE"},a.jar,{"Idempotency-Key":key})).status,503);assert.equal((await owner.query("SELECT count(*) AS n FROM identity.saved_posts WHERE account_id=$1",[a.accountId])).rows[0].n,"1");assert.equal((await owner.query("SELECT parent_id FROM community.posts WHERE id=$1",[child])).rows[0].parent_id,authored); }
    finally { await owner.query("DROP TRIGGER integration_fail_social ON identity.accounts; DROP FUNCTION identity.integration_fail_social()"); }
    await deletionState('after-trigger-removal');
    const retry=await request("/api/account/delete",{password:a.password,confirmation:"DELETE"},a.jar,{"Idempotency-Key":key});
    await deletionState('after-retry');
    assert.equal(retry.status,200);
    for(const table of ["item_likes","saved_posts","interaction_limits"])assert.equal((await owner.query(`SELECT count(*) AS n FROM identity.${table} WHERE account_id=$1`,[a.accountId])).rows[0].n,"0");
    const replies=await(await request(`/api/posts/${root}/replies`,undefined,b.jar)).json();assert.ok(replies.replies.some((r:{id:string;parentId:string|null})=>r.id===child&&r.parentId===null));assert.ok(!JSON.stringify(replies).includes(a.profile.id));
    const afterDeletion=await(await request(`/api/posts/${root}/replies?cursor=${anchor.nextCursor}`,undefined,b.jar)).json();assert.equal(afterDeletion.replies[0].id,child);
    assert.equal((await replyPost(root,a.jar)).status,401);
  });

  await t.test("public profile edits are owner-derived, versioned, idempotent and reject forged ownership",async()=>{
    const a=await poster(),b=await poster();
    const original=await(await request('/api/me/profile',undefined,a.jar)).json();assert.equal(original.profile.version,0);assert.deepEqual(Object.keys(original.profile).sort(),['id','username','displayName','bio','version'].sort());
    const body={displayName:'Synthetic public editor',bio:'A deliberately public synthetic bio',version:0};
    assert.equal((await socialMutation('/api/me/profile',a.jar,'PUT',body)).status,200);assert.equal((await socialMutation('/api/me/profile',a.jar,'PUT',body)).status,200);
    for(const key of ['accountId','profileId','username','email','image','avatarUrl','verified','isModerator'])assert.equal((await socialMutation('/api/me/profile',a.jar,'PUT',{...body,[key]:b.accountId})).status,400);
    const bProfile=await(await request('/api/me/profile',undefined,b.jar)).json();assert.equal(bProfile.profile.bio,null);
    assert.equal((await socialMutation('/api/me/profile',undefined,'PUT',body)).status,401);
    assert.equal((await socialMutation('/api/me/profile',a.jar,'PUT',{...body,bio:'x'.repeat(501),version:1})).status,400);
    assert.equal((await socialMutation('/api/me/profile',a.jar,'PUT',{...body,version:1},'https://other.example')).status,403);
    const raced=await Promise.all([socialMutation('/api/me/profile',a.jar,'PUT',{...body,bio:'First edit',version:1}),socialMutation('/api/me/profile',a.jar,'PUT',{...body,bio:'Other edit',version:1})]);assert.deepEqual(raced.map(r=>r.status).sort(),[200,409]);
    assert.equal((await request(`/api/me/profile?accountId=${b.accountId}`,undefined,a.jar)).status,400);
    const pending=await verifiedUser();assert.equal((await request('/api/me/profile',undefined,pending.jar)).status,403);
    await owner.query('UPDATE identity.auth_sessions SET expires_at=now()-interval \'1 second\' WHERE user_id=$1',[a.accountId]);assert.equal((await socialMutation('/api/me/profile',a.jar,'PUT',{...body,version:2})).status,401);
  });
  await t.test("public profiles and search exclude private identity, unavailable content and private activity",async()=>{
    const a=await poster(),b=await poster();const needle=`discovery${randomUUID().replaceAll('-','').slice(0,8)}`;
    const privateInterests=await interests(a.jar);assert.equal((await changeInterests(a.jar,privateInterests.context,{fieldIds:['00000000-0000-4000-8100-000000000005'],version:0})).status,200);
    assert.equal((await socialMutation('/api/me/profile',a.jar,'PUT',{displayName:needle,bio:'Public synthetic profile',version:0})).status,200);
    const ids=await fixturePosts(a,4);await owner.query('UPDATE community.posts SET title=$2 WHERE id=ANY($1::uuid[])',[ids,needle]);
    await owner.query('UPDATE community.posts SET hidden_at=now() WHERE id=$1',[ids[1]]);await owner.query('UPDATE community.posts SET deleted_at=now(),purged_at=now(),title=\'[deleted]\',body=\'[deleted]\' WHERE id=$1',[ids[2]]);
    await socialMutation(`/api/posts/${ids[0]}/saved`,a.jar,'PUT');await report(ids[0],b.jar,{reason:'privacy',explanation:'Private synthetic report context must stay private'});
    const page=await(await request(`/api/profiles/${a.profile.username.toLowerCase()}?limit=1`)).json();assert.equal(page.profile.postCount,2);assert.equal(page.posts.length,1);assert.ok(page.nextCursor);
    assert.deepEqual(Object.keys(page.profile).sort(),['id','username','displayName','bio','joinedAt','postCount'].sort());
    const next=await(await request(`/api/profiles/${a.profile.username}?limit=1&cursor=${page.nextCursor}`)).json();assert.notEqual(next.posts[0].id,page.posts[0].id);
    assert.equal((await request(`/api/profiles/${b.profile.username}?cursor=${page.nextCursor}`)).status,400);
    const search=await(await request(`/api/explore?q=${needle}&type=posts&limit=1`)).json();assert.equal(search.results.length,1);assert.ok(search.nextCursor);
    const following=await(await request(`/api/explore?q=${needle}&type=posts&limit=1&cursor=${search.nextCursor}`)).json();assert.notEqual(following.results[0].id,search.results[0].id);
    assert.equal((await request(`/api/explore?q=other&type=posts&cursor=${search.nextCursor}`)).status,400);
    const people=await(await request(`/api/explore?q=${needle}&type=profiles`)).json();assert.equal(people.results.length,1);assert.equal(people.results[0].url,`/u/${a.profile.username.toLowerCase()}`);
    const rooms=await(await request('/api/explore?q=Dev&type=rooms')).json();assert.ok(rooms.results.some((r:{url:string})=>r.url==='/rooms/dev-room'));
    const json=JSON.stringify({page,search,people});for(const value of [a.accountId,b.accountId,a.email,b.email,'password','authProvider','ownership','verification','Private synthetic report context','arts-performance','fieldIds','field_follows','interests'])assert.ok(!json.includes(value));
    assert.equal((await(await request(`/api/explore?q=${encodeURIComponent(a.email)}&type=profiles`)).json()).results.length,0);
    for(const query of ['q=a','q=','q='+('x'.repeat(81)),'q=valid&type=employers','q=valid&limit=51','q=valid&accountId=forged','q=one&q=two']){const response=await request(`/api/explore?${query}`);assert.equal(response.status,query==='q='?200:400);}
    assert.equal((await request("/api/explore?q=%27%3B%20SELECT&type=posts")).status,200);
    const html=await(await request(`/u/${a.profile.username}`)).text();assert.ok(html.includes(needle));assert.ok(!html.includes(a.email));assert.ok(!html.includes('Private synthetic report context'));
  });
  await t.test("field-filtered discussion search preserves authorship, visibility, cursors and account deletion",async()=>{
    const author=await poster(),needle='field'+randomUUID().replaceAll('-','').slice(0,10),ids:string[]=[];
    for(const roomSlug of ['dev-room','breakroom']){const response=await request('/api/posts',{roomSlug,title:needle,body:'Synthetic field discovery privacy regression'},author.jar,{'Idempotency-Key':randomUUID()});assert.equal(response.status,201);ids.push((await response.json()).post.id);}
    const search=async(field:string,tail='')=>(await request(`/api/explore?q=${needle}&type=posts&field=${field}${tail}`)).json();
    assert.equal((await search('healthcare-medicine')).results.length,1);const all=await search('technology-computing');assert.equal(all.results.length,2);
    const page=await search('technology-computing','&limit=1');assert.ok(page.nextCursor);assert.equal((await search('technology-computing','&limit=1&cursor='+page.nextCursor)).results.length,1);assert.equal((await request(`/api/explore?q=${needle}&field=education&cursor=${page.nextCursor}`)).status,400);
    const privateValues=[author.accountId,author.email,author.password];for(const value of privateValues)assert.ok(!JSON.stringify(all).includes(value));
    await owner.query('UPDATE community.posts SET hidden_at=clock_timestamp() WHERE id=$1',[ids[0]]);assert.equal((await search('technology-computing')).results.length,1);
    assert.equal((await socialMutation(`/api/posts/${ids[1]}`,author.jar,'DELETE')).status,200);assert.equal((await search('technology-computing')).results.length,0);
    const before=(await owner.query('SELECT id,slug,status,version FROM community.fields ORDER BY id')).rows;
    assert.equal((await request('/api/account/delete',{password:author.password,confirmation:'DELETE'},author.jar,{'Idempotency-Key':randomUUID()})).status,200);
    assert.deepEqual((await owner.query('SELECT id,slug,status,version FROM community.fields ORDER BY id')).rows,before);assert.equal((await search('technology-computing')).results.length,0);
    assert.equal((await request('/api/explore?q=Dev&type=rooms&field=healthcare-medicine')).status,200);assert.equal((await(await request('/api/explore?q=Dev&type=rooms&field=healthcare-medicine')).json()).results.length,0);
  });

  await t.test("account deletion and failed deletion keep public profiles and discovery transactionally consistent",async()=>{
    const a=await poster();const needle=`lifecycle${randomUUID().replaceAll('-','').slice(0,8)}`;
    await socialMutation('/api/me/profile',a.jar,'PUT',{displayName:needle,bio:'Synthetic public deletion fixture',version:0});const[postId]=await fixturePosts(a,1);await owner.query('UPDATE community.posts SET title=$2 WHERE id=$1',[postId,needle]);
    await owner.query("CREATE FUNCTION identity.integration_fail_discovery() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'Synthetic profile deletion interruption'; END$$;CREATE TRIGGER integration_fail_discovery BEFORE DELETE ON identity.accounts FOR EACH ROW EXECUTE FUNCTION identity.integration_fail_discovery()");
    const key=randomUUID();try{assert.equal((await request('/api/account/delete',{password:a.password,confirmation:'DELETE'},a.jar,{'Idempotency-Key':key})).status,503);assert.equal((await request(`/api/profiles/${a.profile.username}`)).status,200);assert.equal((await(await request(`/api/explore?q=${needle}&type=profiles`)).json()).results.length,1);}finally{await owner.query('DROP TRIGGER integration_fail_discovery ON identity.accounts;DROP FUNCTION identity.integration_fail_discovery()');}
    assert.equal((await request('/api/account/delete',{password:a.password,confirmation:'DELETE'},a.jar,{'Idempotency-Key':key})).status,200);
    assert.equal((await request(`/api/profiles/${a.profile.username}`)).status,404);const missing=await request(`/u/${a.profile.username}`);assert.ok([200,404].includes(missing.status));const missingHtml=await missing.text();assert.ok(missingHtml.includes('This public profile is unavailable.'));assert.ok(!missingHtml.includes(needle));assert.ok(!missingHtml.includes('Synthetic public deletion fixture'));for(const type of ['posts','profiles'])assert.equal((await(await request(`/api/explore?q=${needle}&type=${type}`)).json()).results.length,0);
  });

  await t.test('company APIs stay read-only and expose only reviewed public facts with scoped discovery',async()=>{
    const curator=new Client({connectionString:databaseUrl('test','curator')});await curator.connect();try{
      for(let i=0;i<3;i++){const fields=companyFields(`synthetic-http-${i}`);
        if(i===0)assert.throws(()=>execFileSync(process.execPath,['--import','tsx','scripts/manage-companies.ts','test','unused.json','REVIEW-HTTP-SYNTHETIC'],{stdio:'pipe'}));
        const result=await owner.query('SELECT * FROM community.curate_company(NULL,$1,0)',[JSON.stringify(fields)]);companyIds.push(result.rows[0].id);await approveSyntheticCompany(curator,fields.slug);}


    }finally{await curator.end();}
    const page=await(await request('/api/companies?limit=1')).json();assert.equal(page.companies.length,1);assert.ok(page.nextCursor);const next=await(await request(`/api/companies?limit=1&cursor=${page.nextCursor}`)).json();assert.notEqual(page.companies[0].id,next.companies[0].id);
    for(const path of ['/api/companies','/api/companies/synthetic-http-0'])assert.equal((await request(path,{name:'forged',sourceType:'official_site'})).status,405);
    const detail=await(await request('/api/companies/synthetic-http-0')).json();assert.ok(detail.company.sourceUrl.startsWith('https://'));assert.equal(detail.company.status,'active');for(const key of ['email','accountId','verification','password','version'])assert.ok(!(key in detail.company));
    const found=await(await request('/api/explore?q=synthetic&type=companies')).json();assert.ok(found.results.some((r:{url:string})=>r.url==='/companies/synthetic-http-0'));
    for(const q of ['q=a','q='+('x'.repeat(81)),'q=valid&limit=99','q=valid&accountId=forged','q=a&q=b','type=posts'])assert.equal((await request(`/api/companies?${q}`)).status,400);
    assert.equal((await request('/api/companies?q=%27%3BSELECT')).status,200);assert.equal((await request(`/api/companies/synthetic-http-0/posts?cursor=${page.nextCursor}`)).status,400);
  });
  await t.test('company posts enforce server authorship, Rooms, idempotency, moderation and deletion lifecycle',async()=>{
    const a=await poster(),b=await poster();const body={roomSlug:'dev-room',companySlug:'synthetic-http-0',title:'Synthetic company experience',body:'Synthetic personal discussion, not a verified fact.'};const key=randomUUID();
    const raced=await Promise.all([request('/api/posts',body,a.jar,{'Idempotency-Key':key}),request('/api/posts',body,a.jar,{'Idempotency-Key':key})]);assert.deepEqual(raced.map(r=>r.status).sort(),[200,201]);const id=(await raced[0].json()).post.id;
    assert.equal((await request('/api/posts',body,a.jar,{'Idempotency-Key':key})).status,200);
    for(const value of [{...body,companySlug:'unknown-company'},{...body,companyName:'forged'},{...body,authorId:b.accountId},{...body,verifiedEmployee:true}])assert.ok([400,404].includes((await request('/api/posts',value,a.jar,{'Idempotency-Key':randomUUID()})).status));
    assert.equal((await request('/api/posts',{...body,companySlug:'synthetic-http-1'},a.jar,{'Idempotency-Key':key})).status,409);
    const feed=await(await request('/api/companies/synthetic-http-0/posts?room=dev-room')).json();assert.equal(feed.posts.length,1);assert.equal(feed.posts[0].author.id,a.profile.id);assert.equal(feed.posts[0].room.slug,'dev-room');assert.equal(feed.posts[0].company.slug,body.companySlug);assert.ok(!JSON.stringify(feed).includes(a.email));assert.ok(!JSON.stringify(feed).includes(a.accountId));
    assert.equal((await(await request('/api/companies/synthetic-http-0/posts?room=waiting-room')).json()).posts.length,0);
    assert.equal((await replyPost(id,b.jar)).status,201);assert.equal((await socialMutation(`/api/posts/${id}/like`,b.jar,'PUT')).status,200);assert.equal((await socialMutation(`/api/posts/${id}/saved`,b.jar,'PUT')).status,200);
    const socialFeed=await(await request('/api/companies/synthetic-http-0/posts')).json();assert.equal(socialFeed.posts[0].replyCount,1);assert.equal(socialFeed.posts[0].likeCount,1);
    const admin=await moderator();await report(id,b.jar,{reason:'other',explanation:'Synthetic safety context'});await decision(id,admin.jar,{action:'hide',version:0});assert.equal((await(await request('/api/companies/synthetic-http-0/posts')).json()).posts.length,0);await decision(id,admin.jar,{action:'restore',version:1});assert.equal((await(await request('/api/companies/synthetic-http-0/posts')).json()).posts.length,1);
    assert.equal((await socialMutation(`/api/posts/${id}`,b.jar,'DELETE')).status,404);assert.equal((await socialMutation(`/api/posts/${id}`,a.jar,'DELETE')).status,200);assert.equal((await(await request('/api/companies/synthetic-http-0/posts')).json()).posts.length,0);
    const live=await request('/api/posts',{...body,title:'Synthetic account purge'},a.jar,{'Idempotency-Key':randomUUID()});assert.equal(live.status,201);
    await owner.query("UPDATE community.companies SET status='inactive' WHERE slug=$1",[body.companySlug]);assert.equal((await request('/api/posts',body,a.jar,{'Idempotency-Key':randomUUID()})).status,403);assert.equal((await(await request('/api/companies/synthetic-http-0/posts')).json()).posts.length,1);
    assert.equal((await request('/api/account/delete',{password:a.password,confirmation:'DELETE'},a.jar,{'Idempotency-Key':randomUUID()})).status,200);assert.equal((await(await request('/api/companies/synthetic-http-0/posts')).json()).posts.length,0);assert.equal((await request('/api/companies/synthetic-http-0')).status,200);
    await owner.query("UPDATE community.companies SET status='withdrawn' WHERE slug=$1",[body.companySlug]);assert.equal((await request('/api/companies/synthetic-http-0')).status,404);assert.ok(!(await(await request('/api/explore?q=synthetic&type=companies')).json()).results.some((r:{url:string})=>r.url.endsWith('synthetic-http-0')));
  });

  await t.test('individual source-review HTTP gates publication; disabled correction intake stores nothing and expiry hides facts only',async()=>{
    const proposed=companyFields('synthetic-http-source-review');const provenance=Object.fromEntries(['name','website','industry','description','aliases'].map(field=>[field,{url:proposed.sourceUrl,checkedAt:proposed.reviewedAt,sourceType:'official_site',locator:'Synthetic source field'}]));
    const base={operatorRef:'SYNTHETIC-HTTP-REVIEW',reason:'PRIVATE-SOURCE-CONTEXT synthetic operator action'};
    const operator=await poster();
    await owner.query("SELECT identity.set_company_curator($1,true,'SYNTHETIC-HTTP-OPERATOR')",[operator.profile.id]);
    async function command(action:string,payload:object){
      await owner.query('UPDATE identity.company_curators SET attempt_count=0 WHERE account_id=$1',[operator.accountId]);
      const response=await request('/api/curation',{command:{action,requestId:action==='read'?null:randomUUID(),payload:action==='read'?payload:{...base,...(action==='approve'?{confirmation:'APPROVE'}:{}),...payload}},password:operator.password},operator.jar);
      assert.equal(response.status,200);return (await response.json()).result;
    }

    const input={id:null,version:0,companyId:null,companyVersion:0,correctionId:null,proposed,provenance,rights:{status:'pending',basis:'PRIVATE-USAGE-CONTEXT pending human assessment',referenceUrl:null}};
    let record=await command('save',input);assert.equal((await request(`/api/companies/${proposed.slug}`)).status,404);record=await command('submit',{id:record.id,version:record.version});
    const missingUsage=await request('/api/curation',{command:{action:'approve',requestId:randomUUID(),payload:{...base,id:record.id,version:record.version,confirmation:'APPROVE'}},password:operator.password},operator.jar);assert.equal(missingUsage.status,400);record=await command('save',{...input,id:record.id,version:record.version,rights:{...input.rights,status:'minimal_facts_only'}});record=await command('submit',{id:record.id,version:record.version});record=await command('approve',{id:record.id,version:record.version});assert.equal((await request(`/api/companies/${proposed.slug}`)).status,404);record=await command('publish',{id:record.id,version:record.version,confirmation:'PUBLISH'});companyIds.push(record.companyId);
    const publicResult=await(await request(`/api/companies/${proposed.slug}`)).json();assert.equal(publicResult.company.sources.length,5);for(const secret of [record.id,'PRIVATE-SOURCE-CONTEXT','PRIVATE-USAGE-CONTEXT','operator_ref','principal','rights'])assert.ok(!JSON.stringify(publicResult).includes(secret));
    const details=await command('read',{kind:'review',id:record.id,limit:20,cursor:null});assert.ok(details.history.some((h:{action:string})=>h.action==='approve'));assert.ok(details.record.current);
    const before=Number((await owner.query('SELECT count(*) AS n FROM identity.company_corrections')).rows[0].n);const rejected=await request(`/api/companies/${proposed.slug}/corrections`,{email:'private@example.test',reason:'Synthetic correction',isCurator:true});assert.equal(rejected.status,503);assert.equal(Number((await owner.query('SELECT count(*) AS n FROM identity.company_corrections')).rows[0].n),before);
    const user=await poster();const response=await post(user.jar,{...postInput,companySlug:proposed.slug});assert.equal(response.status,201);const postId=(await response.json()).post.id;
    await owner.query('UPDATE community.companies SET review_expires_at=clock_timestamp() WHERE id=$1',[record.companyId]);assert.equal((await request(`/api/companies/${proposed.slug}`)).status,404);const preserved=await(await request(`/api/posts/${postId}`)).json();assert.equal(preserved.post.company,null);
    const search=await(await request(`/api/explore?q=http source review&type=companies`)).json();assert.ok(!search.results.some((r:{id:string})=>r.id===record.companyId));assert.equal((await request('/api/account/delete',{password:user.password,confirmation:'DELETE'},user.jar,{'Idempotency-Key':randomUUID()})).status,200);assert.equal((await request(`/api/posts/${postId}`)).status,404);assert.ok((await command('read',{kind:'review',id:record.id,limit:20,cursor:null})).record);
  });

  await t.test('curator HTTP authority, reauthentication, privacy redaction and operator deletion',async()=>{
    const ordinary=await poster(),operator=await poster();
    const read={action:'read',requestId:null,payload:{kind:'reviews',id:null,limit:20,cursor:null}};
    const call=(command:object,password='',jar:CookieJar|undefined=operator.jar,extra:Record<string,string>={})=>request('/api/curation',{command,password},jar,extra);
    assert.equal((await request('/api/curation',{command:read,password:''})).status,401);
    assert.equal((await call(read,'',ordinary.jar)).status,403);
    assert.equal((await request('/api/curation',{command:read,password:'',operatorId:randomUUID(),isCurator:true},ordinary.jar)).status,400);
    await owner.query("SELECT identity.set_company_curator($1,true,'SYNTHETIC-HTTP-GRANT')",[operator.profile.id]);
    assert.equal((await call(read)).status,200);
    assert.equal((await call(read,'',operator.jar,{Origin:'https://forged.example'})).status,403);
    const fields=companyFields('synthetic-private-redaction-http');const provenance=Object.fromEntries(['name','website','industry','description','aliases'].map(field=>[field,{url:fields.sourceUrl,checkedAt:fields.reviewedAt,sourceType:'official_site',locator:'Synthetic private evidence context'}]));
    const save={action:'save',requestId:randomUUID(),payload:{id:null,version:0,companyId:null,companyVersion:0,correctionId:null,proposed:fields,provenance,rights:{status:'pending',basis:'Synthetic private rights context',referenceUrl:null},operatorRef:'SYNTHETIC-PRIVATE',reason:'Synthetic private event context'}};
    assert.equal((await call(save,'wrong synthetic password')).status,401);
    for(let i=0;i<4;i++)assert.equal((await call(save,'wrong synthetic password')).status,401);
    assert.equal((await call(save,operator.password)).status,429);
    await owner.query('UPDATE identity.company_curators SET attempt_count=0 WHERE account_id=$1',[operator.accountId]);
    const response=await call(save,operator.password);assert.equal(response.status,200);const record=(await response.json()).result;
    const redact={action:'redact',requestId:randomUUID(),payload:{kind:'review',id:record.id,version:record.version}};
    assert.equal((await call(redact,ordinary.password,ordinary.jar)).status,403);
    assert.equal((await call(redact,operator.password)).status,200);
    assert.equal((await call(redact,operator.password)).status,200);
    const details=await call({action:'read',requestId:null,payload:{kind:'review',id:record.id,limit:20,cursor:null}});assert.equal(details.status,200);const text=await details.text();for(const value of ['Synthetic private event context','Synthetic private evidence context','Synthetic private rights context',operator.email])assert.ok(!text.includes(value));
    await owner.query("UPDATE identity.auth_sessions SET created_at=clock_timestamp()-interval '16 minutes' WHERE user_id=$1",[operator.accountId]);
    assert.equal((await call(save,operator.password)).status,412);
    await owner.query('UPDATE identity.auth_sessions SET created_at=clock_timestamp() WHERE user_id=$1',[operator.accountId]);
    await owner.query("SELECT identity.set_company_curator($1,false,'SYNTHETIC-HTTP-REVOKE')",[operator.profile.id]);assert.equal((await call(read)).status,403);
    await owner.query("SELECT identity.set_company_curator($1,true,'SYNTHETIC-HTTP-REGRANT')",[operator.profile.id]);
    const operatorId=(await owner.query('SELECT id FROM identity.company_curators WHERE account_id=$1',[operator.accountId])).rows[0].id;
    const cookie=operator.jar.copy();assert.equal((await accountDeletion(operator.jar,operator.password)).status,200);
    assert.deepEqual((await owner.query('SELECT account_id,enabled FROM identity.company_curators WHERE id=$1',[operatorId])).rows[0],{account_id:null,enabled:false});
    assert.equal((await call(read,'',cookie)).status,401);
  });

  const interview=(jar?:CookieJar,input:object=interviewFields(),key=randomUUID(),extra:Record<string,string>={})=>request('/api/interviews',input,jar,{'Idempotency-Key':key,...extra});
  await t.test('interview HTTP publishing requires verified onboarding, exact inputs, CSRF and safe Room/company choices',async()=>{
    assert.deepEqual(await(await request('/api/interviews')).json(),{posts:[],nextCursor:null});
    assert.equal((await interview()).status,401);const a=await poster(),pending=await verifiedUser();assert.equal((await interview(pending.jar)).status,403);
    await owner.query('UPDATE identity.accounts SET email_verified=false WHERE id=$1',[a.accountId]);assert.equal((await interview(a.jar)).status,401);await owner.query('UPDATE identity.accounts SET email_verified=true WHERE id=$1',[a.accountId]);
    for(const changes of [{authorId:a.profile.id},{accountId:a.accountId},{verified:true},{moderationStatus:'public'},{narrative:' '},{narrative:'x'.repeat(5001)},{preparation:'x'.repeat(2001)},{roleTitle:'x'.repeat(101)},{stages:[]},{stages:['interviewer-name']},{topics:['sql','SQL']},{experienceMonth:'2026-01-01'},{outcome:'guaranteed_offer'},{companySlug:'microsoft',unlistedCompany:'Synthetic name'}])assert.equal((await interview(a.jar,{...interviewFields(),...changes})).status,400);
    assert.equal((await interview(a.jar,interviewFields(),randomUUID(),{origin:'https://forged.example'})).status,403);
    assert.equal((await interview(a.jar,{...interviewFields(),narrative:'x'.repeat(70000)})).status,413);
    assert.equal((await interview(a.jar,interviewFields({roomSlug:'does-not-exist'}))).status,404);
    const expired=await poster();await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1",[expired.accountId]);assert.equal((await interview(expired.jar)).status,401);
    const fields=companyFields('synthetic-interview-http');const company=(await owner.query('SELECT * FROM community.curate_company(NULL,$1,0)',[JSON.stringify(fields)])).rows[0];companyIds.push(company.id);
    const input=interviewFields({companySlug:fields.slug,unlistedCompany:null});assert.equal((await interview(a.jar,input)).status,403);await approveSyntheticCompany(owner,fields.slug);
    const created=await interview(a.jar,input);assert.equal(created.status,201);const id=(await created.json()).post.id;assert.equal((await(await request(`/api/posts/${id}`)).json()).post.company.id,company.id);
    await owner.query('UPDATE community.companies SET review_expires_at=clock_timestamp() WHERE id=$1',[company.id]);assert.equal((await interview(a.jar,input)).status,403);assert.equal((await(await request(`/api/interviews?company=${fields.slug}`)).json()).posts.length,0);
    assert.equal((await(await request(`/api/posts/${id}`)).json()).post.company,null);
  });
  await t.test('real HTTP interview retries, public DTOs, structured search and scoped cursor pages persist',async()=>{
    const a=await poster();const input=interviewFields({roleTitle:'Synthetic cursor engineer',topics:['needleinterview'],preparation:'Synthetic searchable prepmarker',outcome:'rejected'}),key=randomUUID();
    await owner.query("CREATE FUNCTION community.fail_interview_fixture() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Synthetic metadata failure';END;$$;CREATE TRIGGER fail_interview_fixture BEFORE INSERT ON community.interview_experiences FOR EACH ROW EXECUTE FUNCTION community.fail_interview_fixture()");
    const before=(await owner.query('SELECT count(*)::int AS n FROM community.posts WHERE profile_id=$1',[a.profile.id])).rows[0].n;try{assert.equal((await interview(a.jar,input,key)).status,400);assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.posts WHERE profile_id=$1',[a.profile.id])).rows[0].n,before);}finally{await owner.query('DROP TRIGGER fail_interview_fixture ON community.interview_experiences;DROP FUNCTION community.fail_interview_fixture()');}
    const pair=await Promise.all([interview(a.jar,input,key),interview(a.jar,input,key)]);assert.deepEqual(pair.map(r=>r.status).sort(),[200,201]);const results=await Promise.all(pair.map(r=>r.json()));const id=results[0].post.id;assert.equal(results[1].post.id,id);
    assert.equal((await interview(a.jar,{...input,preparation:'Changed synthetic preparation'},key)).status,409);
    const payload=await(await request(`/api/posts/${id}`)).json();assert.equal(payload.post.author.id,a.profile.id);assert.equal(payload.post.room.slug,'waiting-room');assert.equal(payload.post.interview.unlistedCompany,input.unlistedCompany);
    for(const secret of [a.accountId,a.email,a.password,'interview_hash','search_document','authProvider'])assert.ok(!JSON.stringify(payload).includes(secret));
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.companies WHERE name=$1',[input.unlistedCompany])).rows[0].n,0);
    for(let i=0;i<2;i++)assert.equal((await interview(a.jar,input)).status,201);
    const query='q=needleinterview&role=cursor&stage=technical&outcome=rejected&limit=2';const first=await(await request(`/api/interviews?${query}`)).json();assert.equal(first.posts.length,2);assert.ok(first.nextCursor);
    const second=await(await request(`/api/interviews?${query}&cursor=${first.nextCursor}`)).json();assert.equal(second.posts.length,1);assert.ok(!first.posts.some((p:{id:string})=>p.id===second.posts[0].id));
    assert.equal((await request(`/api/interviews?${query}&outcome=offer&cursor=${first.nextCursor}`)).status,400);
    for(const bad of ['limit=51','q=a','role=a','stage=forged','outcome=guaranteed','authorId=forged','cursor=invalid'])assert.equal((await request(`/api/interviews?${bad}`)).status,400);
    assert.equal((await(await request('/api/interviews?q=prepmarker')).json()).posts.length,3);
    assert.equal((await fetch(`${origin}/api/posts/${id}`,{method:'PATCH',headers:{origin,cookie:a.jar.header(),'Content-Type':'application/json'},body:JSON.stringify({narrative:'forged edit'})})).status,405);
    const html=await(await request(`/posts/${id}`)).text();for(const label of ['Role and context','Interview process','Topics and skills','Personal narrative','Preparation and advice','Self-reported outcome','not independently verified'])assert.ok(html.includes(label));
    const saved=a.jar.copy();await request('/api/auth/sign-out',{},a.jar);assert.equal((await interview(saved,input)).status,401);
  });
  await t.test('interview replies, likes, saves, reporting, whole-record moderation, deletion and account lifecycle use existing HTTP controls',async()=>{
    const a=await poster(),b=await poster(),mod=await moderator();const input=interviewFields({roleTitle:'Synthetic safetymarker role',topics:['safetyneedle'],preparation:'Synthetic structured moderation context'});
    const created=await interview(a.jar,input);assert.equal(created.status,201);const root=(await created.json()).post.id;
    const reply=await replyPost(root,b.jar,{body:'Synthetic surviving interview reply'});assert.equal(reply.status,201);const replyId=(await reply.json()).reply.id;
    for(const operation of ['like','saved'])assert.equal((await socialMutation(`/api/posts/${root}/${operation}`,b.jar,'PUT')).status,200);
    await report(root,b.jar,{reason:'privacy',explanation:'Synthetic private interview report'});assert.equal((await request(`/api/moderation/posts/${root}`,undefined,b.jar)).status,403);
    const review=await(await request(`/api/moderation/posts/${root}`,undefined,mod.jar)).json();assert.equal(review.post.interview.preparation,input.preparation);assert.ok(!JSON.stringify(review).includes(b.accountId));
    assert.equal((await decision(root,mod.jar,{action:'hide',version:0})).status,200);
    assert.equal((await request(`/api/posts/${root}`)).status,404);assert.equal((await(await request('/api/interviews?q=safetyneedle')).json()).posts.length,0);assert.equal((await(await request('/api/interviews?role=safetymarker')).json()).posts.length,0);
    assert.equal((await decision(root,mod.jar,{action:'restore',version:1})).status,200);assert.equal((await request(`/api/posts/${root}`)).status,200);
    assert.equal((await removePost(root,b.jar)).status,404);assert.equal((await(await request(`/api/posts/${root}`)).json()).post.interview.preparation,input.preparation);
    const disposable=(await(await interview(a.jar,interviewFields({roleTitle:'Synthetic disposable interview'}))).json()).post.id;
    assert.equal((await removePost(disposable,a.jar)).status,200);assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1',[disposable])).rows[0].n,0);
    const survivor=(await(await interview(b.jar,interviewFields({roleTitle:'Synthetic unrelated experience'}))).json()).post.id;
    assert.equal((await accountDeletion(a.jar,a.password)).status,200);assert.equal((await request(`/api/posts/${root}`)).status,404);assert.ok((await(await request(`/api/posts/${survivor}`)).json()).post.interview);
    const retained=(await owner.query('SELECT root_post_id,thread_removed_at FROM community.posts WHERE id=$1',[replyId])).rows[0];assert.equal(retained.root_post_id,null);assert.ok(retained.thread_removed_at);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1',[root])).rows[0].n,0);
  });

  const editFields=(input=interviewFields())=>{const{roomSlug:ignored,...fields}=input;void ignored;return fields;};
  const editRequest=(id:string,jar?:CookieJar,body:object={...editFields(),expectedVersion:0},key=randomUUID(),source=origin)=>fetch(`${origin}/api/interviews/${id}`,{method:'PATCH',headers:{origin:source,cookie:jar?.header()??'','Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  await t.test('interview editing context and PATCH reject guests, forged ownership, invalid values, CSRF and stale sessions',async()=>{
    const a=await poster(),b=await poster(),pending=await verifiedUser();const root=(await(await interview(a.jar)).json()).post.id,path=`/api/interviews/${root}`;
    assert.equal((await request(path)).status,401);assert.equal((await editRequest(root)).status,401);
    assert.equal((await request(path,undefined,b.jar)).status,404);assert.equal((await editRequest(root,b.jar)).status,404);
    assert.equal((await editRequest(root,pending.jar)).status,403);
    const context=await(await request(path,undefined,a.jar)).json();assert.equal(context.id,root);assert.equal(context.version,0);assert.equal(context.room.slug,'waiting-room');assert.deepEqual(context.input,editFields());
    assert.equal((await request(`${path}?accountId=forged`,undefined,a.jar)).status,400);
    for(const changes of [{authorId:a.profile.id},{accountId:a.accountId},{postId:root},{roomSlug:'dev-room'},{moderationStatus:'public'},{verified:true},{expectedVersion:-1},{expectedVersion:'0'},{stages:[]},{narrative:' '},{roleTitle:'x'.repeat(101)},{topics:['sql','SQL']},{experienceMonth:'2026-01-01'},{outcome:'guaranteed_offer'}])assert.equal((await editRequest(root,a.jar,{...editFields(),expectedVersion:0,...changes})).status,400);
    assert.equal((await editRequest(root,a.jar,{...editFields(),expectedVersion:0},randomUUID(),'https://forged.example')).status,403);
    assert.equal((await editRequest(root,a.jar,{...editFields(),narrative:'x'.repeat(70000),expectedVersion:0})).status,413);
    await owner.query('UPDATE identity.accounts SET email_verified=false WHERE id=$1',[a.accountId]);assert.equal((await editRequest(root,a.jar)).status,401);await owner.query('UPDATE identity.accounts SET email_verified=true WHERE id=$1',[a.accountId]);
    await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1",[a.accountId]);assert.equal((await editRequest(root,a.jar)).status,401);
    const revoked=b.jar.copy();await request('/api/auth/sign-out',{},b.jar);assert.equal((await editRequest(root,revoked)).status,401);
  });
  await t.test('real HTTP edits preserve canonical social state, detect races, replay safely, and update public search without historical leakage',async()=>{
    const a=await poster(),b=await poster(),mod=await moderator();const original=interviewFields({narrative:'Synthetic original privatenarrative',preparation:'Synthetic privateoldpreparation',topics:['oldrevisionneedle']});const created=(await(await interview(a.jar,original)).json()).post,id=created.id;
    await replyPost(id,b.jar,{body:'Synthetic reply preserved after editing'});for(const operation of ['like','saved'])await socialMutation(`/api/posts/${id}/${operation}`,b.jar,'PUT');await report(id,b.jar,{reason:'privacy',explanation:'Synthetic private revision report'});
    const inputs=[{...editFields(original),narrative:'Synthetic first winning candidate',preparation:'Synthetic revised advice',topics:['currentrevisionneedle']},{...editFields(original),narrative:'Synthetic second winning candidate',preparation:'Synthetic revised advice',topics:['currentrevisionneedle']}],keys=[randomUUID(),randomUUID()];
    const race=await Promise.all(inputs.map((input,i)=>editRequest(id,a.jar,{...input,expectedVersion:0},keys[i])));assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);const winner=race.findIndex(r=>r.status===200),first=await race[winner].json();assert.equal(first.appliedVersion,1);assert.equal(first.currentVersion,1);assert.equal(first.post.id,id);assert.equal(first.post.createdAt,created.createdAt);assert.ok(first.post.editedAt);assert.equal(first.post.likeCount,1);assert.equal(first.post.replyCount,1);
    assert.equal((await editRequest(id,a.jar,{...inputs[winner],expectedVersion:0},keys[winner])).status,200);
    const next={...inputs[winner],narrative:'Synthetic latest current narrative'};const updated=await editRequest(id,a.jar,{...next,expectedVersion:1});assert.equal(updated.status,200);
    const replay=await(await editRequest(id,a.jar,{...inputs[winner],expectedVersion:0},keys[winner])).json();assert.equal(replay.appliedVersion,1);assert.equal(replay.currentVersion,2);assert.equal(replay.replayed,true);assert.equal(replay.post.body,next.narrative);
    assert.equal((await editRequest(id,a.jar,{...next,expectedVersion:0},keys[winner])).status,409);
    const noop=await(await editRequest(id,a.jar,{...next,expectedVersion:2})).json();assert.equal(noop.changed,false);assert.equal(noop.appliedVersion,2);
    const publicResponse=await request(`/api/posts/${id}`);assert.match(publicResponse.headers.get('cache-control')??'',/no-store/);const publicText=await publicResponse.text();
    for(const privateValue of [a.accountId,a.email,b.accountId,b.email,original.narrative,original.preparation!,'interviewRevision','evidence','expectedVersion','request_hash'])assert.ok(!publicText.includes(privateValue));
    assert.equal((await(await request('/api/interviews?q=oldrevisionneedle')).json()).posts.length,0);assert.equal((await(await request('/api/interviews?q=currentrevisionneedle')).json()).posts.length,1);
    const saved=await(await request('/api/me/saved',undefined,b.jar)).json();assert.ok(saved.entries.some((p:{id:string})=>p.id===id));
    assert.equal((await request(`/api/moderation/posts/${id}`,undefined,a.jar)).status,403);
    const review=await(await request(`/api/moderation/posts/${id}`,undefined,mod.jar)).json();assert.equal(review.post.interviewRevision,2);assert.equal(review.reports[0].interviewRevision,0);assert.equal(review.evidence[0].narrative,original.narrative);assert.equal(review.evidence[0].interview.preparation,original.preparation);
    for(const privateValue of [a.accountId,a.email,b.accountId,b.email,'sessionId','password'])assert.ok(!JSON.stringify(review).includes(privateValue));
    assert.equal((await decision(id,mod.jar,{action:'hide',version:0})).status,409);assert.equal((await decision(id,mod.jar,{action:'hide',version:2})).status,200);
    assert.equal((await editRequest(id,a.jar,{...inputs[winner],expectedVersion:0},keys[winner])).status,403);assert.equal((await request(`/api/interviews/${id}`,undefined,a.jar)).status,403);
    assert.equal((await decision(id,mod.jar,{action:'restore',version:3})).status,200);
    assert.equal((await removePost(id,b.jar)).status,404);assert.equal((await removePost(id,a.jar)).status,200);assert.equal((await editRequest(id,a.jar,{...next,expectedVersion:2})).status,403);
    for(const table of ['interview_report_evidence','interview_edit_requests'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM identity.${table} WHERE post_id=$1`,[id])).rows[0].n,0);
  });
  await t.test('HTTP metadata failure rolls back; publication gates and account deletion also cover editing evidence and retry receipts',async()=>{
    const a=await poster(),b=await poster();const fields=companyFields('synthetic-edit-http'),company=(await owner.query('SELECT * FROM community.curate_company(NULL,$1,0)',[JSON.stringify(fields)])).rows[0];companyIds.push(company.id);await approveSyntheticCompany(owner,fields.slug);
    const input=interviewFields({companySlug:fields.slug,unlistedCompany:null}),root=(await(await interview(a.jar,input)).json()).post.id,key=randomUUID(),payload={...editFields(input),narrative:'Synthetic edited company interview',expectedVersion:0};
    await owner.query("CREATE FUNCTION community.fail_edit_http_fixture() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Synthetic edit failure';END;$$;CREATE TRIGGER fail_edit_http_fixture BEFORE UPDATE ON community.interview_experiences FOR EACH ROW EXECUTE FUNCTION community.fail_edit_http_fixture()");
    try{assert.equal((await editRequest(root,a.jar,payload,key)).status,400);assert.equal((await(await request(`/api/interviews/${root}`,undefined,a.jar)).json()).version,0);assert.equal((await(await request(`/api/posts/${root}`)).json()).post.body,input.narrative);}finally{await owner.query('DROP TRIGGER fail_edit_http_fixture ON community.interview_experiences;DROP FUNCTION community.fail_edit_http_fixture()');}
    await report(root,b.jar,{reason:'other'});assert.equal((await editRequest(root,a.jar,payload,key)).status,200);
    await owner.query('UPDATE community.companies SET review_expires_at=clock_timestamp() WHERE id=$1',[company.id]);assert.equal((await editRequest(root,a.jar,{...payload,expectedVersion:1})).status,403);
    const context=await(await request(`/api/interviews/${root}`,undefined,a.jar)).json();assert.equal(context.companyUnavailable,true);assert.equal(context.input.companySlug,null);assert.equal(context.input.unlistedCompany,null);
    assert.equal((await editRequest(root,a.jar,{...payload,companySlug:null,expectedVersion:1})).status,200);
    const cookie=a.jar.copy();assert.equal((await accountDeletion(a.jar,a.password)).status,200);assert.equal((await editRequest(root,cookie,payload,key)).status,401);assert.equal((await request(`/api/posts/${root}`)).status,404);
    for(const table of ['interview_experiences','interview_report_evidence','interview_edit_requests'])assert.equal((await owner.query(`SELECT count(*)::int AS n FROM ${table==='interview_experiences'?'community':'identity'}.${table} WHERE post_id=$1`,[root])).rows[0].n,0);
  });

  await t.test('a draft contributor precondition rejects a switched cookie without granting authorship or consuming quota',async()=>{
    const a=await poster(),b=await poster(),input=interviewFields(),key=randomUUID();
    assert.equal((await interview(b.jar,input,key,{'x-unlinked-profile':a.profile.id})).status,403);
    assert.equal((await interview(a.jar,input,key,{'x-unlinked-profile':b.profile.id})).status,403);
    assert.equal((await interview(a.jar,input,key,{'x-unlinked-profile':'forged'})).status,400);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM community.posts WHERE profile_id=ANY($1::uuid[])',[[a.profile.id,b.profile.id]])).rows[0].n,0);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.posting_limits WHERE account_id=ANY($1::uuid[])',[[a.accountId,b.accountId]])).rows[0].n,0);
    const created=await interview(a.jar,input,key,{'x-unlinked-profile':a.profile.id});assert.equal(created.status,201);const id=(await created.json()).post.id;
    const edit=await fetch(`${origin}/api/interviews/${id}`,{method:'PATCH',headers:{origin,cookie:b.jar.header(),'Content-Type':'application/json','Idempotency-Key':randomUUID(),'X-Unlinked-Profile':a.profile.id},body:JSON.stringify({...editFields(),expectedVersion:0})});assert.equal(edit.status,403);
    assert.equal((await editRequest(id,b.jar)).status,404);assert.equal((await(await request(`/api/interviews/${id}`,undefined,a.jar)).json()).version,0);
  });

  const insiderFields={title:'InsiderSecretMarker synthetic discussion',category:'culture',body:'Synthetic HTTP Insider narrative',privacyAcknowledged:true};
  let insiderRoot:string,insiderReply:string;
  let insiderUsers:{a:Awaited<ReturnType<typeof poster>>;b:Awaited<ReturnType<typeof poster>>}|undefined;
  await t.test('Insider HTTP authenticates readers, binds aliases privately and rejects forged contributors',async()=>{
    const a=await poster(),b=await poster();insiderUsers={a,b};
    assert.equal((await request('/api/insider')).status,401);
    const page=await request('/insider');assert.equal(page.status,307);assert.match(page.headers.get('x-robots-tag')??'',/noindex/);
    const pending=await verifiedUser();assert.equal((await request('/api/insider',undefined,pending.jar)).status,200);assert.equal((await request('/api/insider',insiderFields,pending.jar,{'Idempotency-Key':randomUUID()})).status,403);
    await owner.query('UPDATE identity.accounts SET email_verified=false WHERE id=$1',[pending.accountId]);assert.equal((await request('/api/insider',undefined,pending.jar)).status,401);
    for(const extra of [{accountId:b.accountId},{authorId:b.profile.id},{alias:'Contributor 99'},{moderator:true}])assert.equal((await request('/api/insider',{...insiderFields,...extra},a.jar,{'Idempotency-Key':randomUUID()})).status,400);
    const key=randomUUID(),r=await request('/api/insider',insiderFields,a.jar,{'Idempotency-Key':key});assert.equal(r.status,201);const published=await r.json();insiderThreads.push(published.id);insiderRoot=published.id;
    const retry=await request('/api/insider',insiderFields,a.jar,{'Idempotency-Key':key});assert.equal((await retry.json()).id,insiderRoot);
    const response=await request(`/api/insider/${insiderRoot}`,undefined,a.jar);assert.equal(response.status,200);assert.match(response.headers.get('cache-control')??'',/no-store/);assert.match(response.headers.get('x-robots-tag')??'',/noindex/);
    const data=await response.json();assert.equal(data.root.alias,'Contributor 1');assert.equal(data.root.isMine,true);
    assert.deepEqual(Object.keys(data.root).sort(),['id','conversationId','parentId','depth','body','alias','age','removed','isMine'].sort());
    const rendered=await(await request(`/insider/${insiderRoot}`,undefined,a.jar)).text();for(const forbidden of [a.profile.id,a.profile.username,a.accountId,a.email])assert.ok(!rendered.includes(forbidden));
    const reply=await request(`/api/insider/${insiderRoot}/replies`,{body:'Synthetic HTTP Insider reply',parentId:insiderRoot,privacyAcknowledged:true},b.jar,{'Idempotency-Key':randomUUID()});assert.equal(reply.status,201);insiderReply=(await reply.json()).id;
    const reader=await(await request(`/api/insider/${insiderRoot}`,undefined,a.jar)).json();assert.equal(reader.items[0].alias,'Contributor 2');for(const forbidden of [a.accountId,b.accountId,a.profile.id,b.profile.id,a.profile.username,b.profile.username])assert.ok(!JSON.stringify(reader).includes(forbidden));
    assert.equal((await request(`/api/insider/${insiderRoot}/reports`,{reason:'privacy'},b.jar)).status,200);
    assert.equal((await request(`/api/insider/${insiderRoot}/reports`,{reason:'privacy'},b.jar)).status,200);
    assert.equal((await request('/api/insider',insiderFields,a.jar,{'Idempotency-Key':randomUUID(),origin:'https://untrusted.example'})).status,403);
  });
  await t.test('all existing content API families and profile/search pages exclude Insider rows and reject their identifiers',async()=>{
    const{a,b}=insiderUsers!;
    const paths=['/api/posts','/api/rooms/dev-room/posts','/api/companies','/api/companies/no-such-company','/api/companies/no-such-company/posts',`/api/explore?q=InsiderSecretMarker`,'/api/interviews',`/api/interviews/${insiderRoot}`,`/api/profiles/${a.profile.username}`,'/api/me','/api/me/profile','/api/me/posts','/api/me/saved','/api/moderation/queue',`/api/moderation/posts/${insiderRoot}`,'/api/curation','/api/auth/get-session','/api/onboarding','/api/account/delete',`/api/posts/${insiderRoot}`,`/api/posts/${insiderRoot}/replies`,`/api/replies/${insiderReply}`];
    for(const path of paths){const r=await request(path,undefined,a.jar);assert.ok(r.status<500,`Existing route failed: ${path}`);const text=await r.text();for(const marker of [insiderRoot,insiderReply,'InsiderSecretMarker','Synthetic HTTP Insider reply'])assert.ok(!text.includes(marker),`Insider leaked from ${path}`);}
    for(const path of [`/u/${a.profile.username}`,'/my-posts','/explore?q=InsiderSecretMarker','/saved','/companies','/feed']){const r=await request(path,undefined,a.jar);const html=await r.text();assert.ok(!html.includes(insiderRoot));assert.ok(!html.includes(insiderFields.title));assert.ok(!html.includes(insiderFields.body));}
    for(const [path,method,value]of [
      [`/api/posts/${insiderRoot}/like`,'PUT',{}],[`/api/posts/${insiderRoot}/saved`,'PUT',{}],[`/api/posts/${insiderRoot}`,'DELETE',{}],[`/api/posts/${insiderRoot}/reports`,'POST',{reason:'privacy'}],
      [`/api/posts/${insiderRoot}/replies`,'POST',{body:'Forged regular reply'}],[`/api/replies/${insiderReply}/like`,'PUT',{}],[`/api/replies/${insiderReply}`,'DELETE',{}],[`/api/replies/${insiderReply}/reports`,'POST',{reason:'privacy'}],
    ] as const){const r=await fetch(`${origin}${path}`,{method,headers:{origin,cookie:b.jar.header(),'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify(value)});assert.ok([400,404].includes(r.status),`Ordinary endpoint accepted Insider ID: ${path}`);}
    const mine=await(await request('/api/insider/mine',undefined,a.jar)).json(),other=await(await request('/api/insider/mine',undefined,b.jar)).json();assert.ok(mine.items.some((x:{id:string})=>x.id===insiderRoot));assert.ok(!other.items.some((x:{id:string})=>x.id===insiderRoot));
  });
  await t.test('Insider HTTP moderator decisions, author deletion and expired/revoked sessions remain isolated',async()=>{
    const{a,b}=insiderUsers!;const moderator=await poster();await owner.query("SELECT identity.set_moderator($1,true,'SYNTHETIC-HTTP-INSIDER')",[moderator.profile.id]);
    assert.equal((await request('/api/insider/moderation',undefined,a.jar)).status,403);assert.equal((await request(`/api/insider/moderation/${insiderRoot}`,{action:'hide',version:0,moderator:true},a.jar)).status,400);
    assert.equal((await request(`/api/insider/moderation/${insiderRoot}`,{action:'hide',version:0},a.jar)).status,403);
    const review=await(await request(`/api/insider/moderation/${insiderRoot}`,undefined,moderator.jar)).json();assert.ok(!JSON.stringify(review).includes(b.accountId));assert.equal(review.reports.length,1);
    assert.equal((await request(`/api/insider/moderation/${insiderRoot}`,{action:'hide',version:0},moderator.jar)).status,200);assert.equal((await request(`/api/insider/${insiderRoot}`,undefined,b.jar)).status,404);
    assert.equal((await request(`/api/insider/moderation/${insiderRoot}`,{action:'restore',version:1},moderator.jar)).status,200);
    const remove=(id:string,jar:CookieJar)=>fetch(`${origin}/api/insider/${id}`,{method:'DELETE',headers:{origin,cookie:jar.header(),'Content-Type':'application/json'},body:'{}'});
    assert.equal((await remove(insiderRoot,b.jar)).status,404);assert.equal((await remove(insiderReply,b.jar)).status,200);
    await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1",[b.accountId]);assert.equal((await request('/api/insider',undefined,b.jar)).status,401);
    const copy=a.jar.copy();assert.equal((await accountDeletion(a.jar,a.password)).status,200);assert.equal((await request('/api/insider/mine',undefined,copy)).status,401);
    const remaining=await(await request(`/api/insider/${insiderRoot}`,undefined,moderator.jar)).json();assert.equal(remaining.root.body,null);assert.equal(remaining.root.alias,null);assert.equal(remaining.closed,true);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.insider_participants WHERE account_id=$1',[a.accountId])).rows[0].n,0);assert.equal((await accountDeletion(moderator.jar,moderator.password)).status,200);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.insider_actions WHERE actor_id=$1',[moderator.accountId])).rows[0].n,0);
  });
  await t.test('adversarial Insider overlap keeps authors unlinked, view headers fresh and public profiles separate',async()=>{
    const a=await poster(),b=await poster(),viewer=await poster();const make=async(jar:CookieJar,title:string)=>{const r=await request('/api/insider',{title,category:'culture',body:'Synthetic 2D2 private narrative marker',privacyAcknowledged:true},jar,{'Idempotency-Key':randomUUID()});assert.equal(r.status,201);const value=await r.json();insiderThreads.push(value.id);return value.id as string;};
    sensitive.push('Synthetic 2D2 private narrative marker');const one=await make(a.jar,'Synthetic 2D2 thread one'),two=await make(b.jar,'Synthetic 2D2 thread two');
    const reply=async(jar:CookieJar,id:string)=>{const r=await request(`/api/insider/${id}/replies`,{body:'Synthetic 2D2 overlapping contributor',parentId:id,privacyAcknowledged:true},jar,{'Idempotency-Key':randomUUID()});assert.equal(r.status,201);return (await r.json()).id as string;};
    const bReply=await reply(b.jar,one),aReply=await reply(a.jar,two);await reply(a.jar,one);
    const r1=await request(`/api/insider/${one}`,undefined,viewer.jar),r2=await request(`/api/insider/${two}`,undefined,viewer.jar),first=await r1.json(),second=await r2.json();
    assert.equal(first.root.alias,'Contributor 1');assert.equal(first.items.find((m:{id:string})=>m.id===bReply).alias,'Contributor 2');assert.equal(second.root.alias,'Contributor 1');assert.equal(second.items.find((m:{id:string})=>m.id===aReply).alias,'Contributor 2');
    for(const [response,page] of [[r1,first],[r2,second]] as const){assert.match(response.headers.get('cache-control')??'',/private.*no-store/);assert.match(response.headers.get('vary')??'',/Cookie/i);assert.match(response.headers.get('x-robots-tag')??'',/noindex/);for(const message of [page.root,...page.items]){assert.deepEqual(Object.keys(message).filter(k=>!['title','category','closed'].includes(k)).sort(),['id','conversationId','parentId','depth','body','alias','age','removed','isMine'].sort());}for(const user of [a,b,viewer])for(const value of [user.accountId,user.email,user.profile.id,user.profile.username])assert.ok(!JSON.stringify(page).includes(value));}
    const token1=r1.headers.get('x-unlinked-insider-context')!,token2=r2.headers.get('x-unlinked-insider-context')!;assert.ok(token1&&token2&&token1!==token2);sensitive.push(token1,token2);
    const context=await request(`/api/insider/${one}?context=${bReply}`,undefined,viewer.jar);assert.equal(context.status,200);const payload=await context.json();assert.equal(payload.items.length,1);assert.equal(payload.items[0].id,bReply);assert.equal(payload.nextCursor,null);
    for(const query of [`context=${aReply}`,`context=${bReply}&cursor=${bReply}`,'context=','context=forged'])assert.equal((await request(`/api/insider/${one}?${query}`,undefined,viewer.jar)).status,400);
    for(const path of [`/u/${a.profile.username}`,`/api/profiles/${a.profile.username}`,'/api/me/posts','/api/me/saved','/api/explore?q=2D2','/api/posts','/api/rooms/dev-room/posts']){const text=await(await request(path,undefined,a.jar)).text();assert.ok(!text.includes(one));assert.ok(!text.includes(two));assert.ok(!text.includes('Synthetic 2D2 private narrative marker'));}
    const html=await(await request(`/insider/${one}`,undefined,a.jar)).text();for(const value of [a.accountId,a.email,a.profile.id,a.profile.username,token1,'Synthetic 2D2 private narrative marker'])assert.ok(!html.includes(value));
  });
  await t.test('Insider view guards reject account-switched reads and mutations without replacing session authorization',async()=>{
    const a=await poster(),b=await poster(),response=await request('/api/insider/mine',undefined,a.jar),token=response.headers.get('x-unlinked-insider-context')!;assert.ok(token);sensitive.push(token);
    const before=(await owner.query('SELECT count(*)::int AS n FROM insider.messages')).rows[0].n;
    for(const path of ['/api/insider','/api/insider/mine']){const r=await request(path,undefined,b.jar,{'X-Unlinked-Insider-Context':token});assert.equal(r.status,409);assert.equal((await r.json()).contextChanged,true);assert.match(r.headers.get('cache-control')??'',/private.*no-store/);}
    const swapped=await request('/api/insider',insiderFields,b.jar,{'Idempotency-Key':randomUUID(),'X-Unlinked-Insider-Context':token});assert.equal(swapped.status,409);assert.equal((await owner.query('SELECT count(*)::int AS n FROM insider.messages')).rows[0].n,before);
    assert.equal((await request('/api/insider',undefined,a.jar,{'X-Unlinked-Insider-Context':'forged'})).status,409);assert.equal((await request('/api/insider',undefined,new CookieJar(),{'X-Unlinked-Insider-Context':token})).status,401);
    assert.equal((await request('/api/insider/mine',undefined,a.jar,{'X-Unlinked-Insider-Context':token})).status,200);
    assert.equal((await request('/api/auth/sign-out',{},a.jar)).status,200);assert.equal((await request('/api/insider/mine',undefined,a.jar,{'X-Unlinked-Insider-Context':token})).status,401);
    const bContext=(await request('/api/insider',undefined,b.jar)).headers.get('x-unlinked-insider-context')!;await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1",[b.accountId]);assert.equal((await request('/api/insider',undefined,b.jar,{'X-Unlinked-Insider-Context':bContext})).status,401);
  });

  const imageBytes=await sharp({create:{width:24,height:16,channels:3,background:'#39281D'}}).png().toBuffer();
  const imageUpload=async(jar?:CookieJar,bytes:Buffer=imageBytes,mime='image/png',key=randomUUID(),extra:Record<string,string>={})=>{const response=await fetch(`${origin}/api/media`,{method:'POST',headers:{origin,'Content-Type':mime,'Idempotency-Key':key,...(jar?{cookie:jar.header()}:{}),...extra},body:new Uint8Array(bytes)});if(response.ok){const value=await response.clone().json();mediaIds.add(value.id);}return response;};
  await t.test('image HTTP uploads require verified onboarded sessions, exact origin and real supported files',async()=>{
    assert.equal((await imageUpload()).status,401);const pending=await verifiedUser();assert.equal((await imageUpload(pending.jar)).status,403);
    const user=await poster();await owner.query('UPDATE identity.accounts SET email_verified=false WHERE id=$1',[user.accountId]);assert.equal((await imageUpload(user.jar)).status,401);await owner.query('UPDATE identity.accounts SET email_verified=true WHERE id=$1',[user.accountId]);
    assert.equal((await imageUpload(user.jar,imageBytes,'image/png',randomUUID(),{origin:'https://foreign.example'})).status,403);
    assert.equal((await imageUpload(user.jar,Buffer.from('<svg onload="attack()"/>'),'image/svg+xml')).status,415);
    for(const [bytes,type,status] of [[imageBytes,'image/jpeg',400],[Buffer.from('MZ synthetic executable'),'image/png',400],[imageBytes.subarray(0,20),'image/png',400],[Buffer.alloc(5*1024*1024+1),'image/png',413]] as const)assert.equal((await imageUpload(user.jar,bytes,type)).status,status);
    const stream=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new Uint8Array(100));controller.close();}});const streamed=await fetch(`${origin}/api/media`,{method:'POST',headers:{origin,cookie:user.jar.header(),'Content-Type':'image/png','Idempotency-Key':randomUUID()},body:stream,duplex:'half'} as RequestInit&{duplex:'half'});assert.equal(streamed.status,411);
    const wide=await sharp({create:{width:8193,height:1,channels:3,background:'#FFFFFF'}}).png().toBuffer();assert.equal((await imageUpload(user.jar,wide)).status,400);
    const big=await sharp({create:{width:5000,height:5000,channels:3,background:'#FFFFFF'}}).png().toBuffer();assert.equal((await imageUpload(user.jar,big)).status,400);
  });
  await t.test('video MIME and disguised container headers cannot create ready image uploads or publish video fields',async()=>{
    const user=await poster();
    // Synthetic signatures only, not playable video or a successful transcoding fixture.
    const mp4Header=Buffer.from('000000186674797069736f6d0000020069736f6d6d703432','hex');
    const webmHeader=Buffer.from('1a45dfa39f4286810142f7810142f2810442f381084282847765626d','hex');
    for(const [bytes,mime,status] of [[mp4Header,'video/mp4',415],[webmHeader,'video/webm',415],[mp4Header,'image/jpeg',400],[webmHeader,'image/png',400]] as const){const r=await imageUpload(user.jar,bytes,mime);assert.equal(r.status,status);assert.match(r.headers.get('cache-control')??'',/no-store/);}
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.media_uploads WHERE account_id=$1 AND state IN('processing','ready','attached')",[user.accountId])).rows[0].n,0);
    for(const field of ['video','videos','attachments'])assert.equal((await post(user.jar,{...postInput,[field]:[{id:randomUUID(),alt:'Unsupported synthetic video'}]})).status,400);
  });
  let imageOwner:Awaited<ReturnType<typeof poster>>,imageOther:Awaited<ReturnType<typeof poster>>,imageModerator:Awaited<ReturnType<typeof moderator>>;
  let imagePost='',imageId='',imageSecond='';
  await t.test('image uploads strip metadata, have private previews, preserve upload retries and publish ordered image-only posts atomically',async()=>{
    imageOwner=await poster();imageOther=await poster();imageModerator=await moderator();
    const source=await sharp({create:{width:24,height:16,channels:3,background:'#39281D'}}).withExif({IFD0:{Artist:'Synthetic secret image metadata'},IFD3:{GPSLatitudeRef:'N',GPSLatitude:'1/1 2/1 3/1'}}).jpeg().toBuffer();const key=randomUUID();
    const upload=await imageUpload(imageOwner.jar,source,'image/jpeg',key);assert.equal(upload.status,201);const image=await upload.json();imageId=image.id;assert.deepEqual(Object.keys(image).sort(),['id','width','height','replayed'].sort());assert.equal((await imageUpload(imageOwner.jar,source,'image/jpeg',key)).status,200);
    assert.equal((await request(`/api/media/${imageId}`)).status,404);assert.equal((await request(`/api/media/${imageId}/preview`,undefined,imageOther.jar)).status,404);
    const preview=await request(`/api/media/${imageId}/preview`,undefined,imageOwner.jar);assert.equal(preview.status,200);assert.match(preview.headers.get('cache-control')??'',/no-store/);const info=await sharp(Buffer.from(await preview.arrayBuffer())).metadata();assert.equal(info.format,'webp');assert.equal(info.exif,undefined);assert.equal(info.xmp,undefined);
    const composerHTML=await(await request('/feed',undefined,imageOwner.jar)).text();assert.match(composerHTML,/<input[^>]*type="file"[^>]*disabled/);
    const second=await imageUpload(imageOwner.jar);assert.equal(second.status,201);imageSecond=(await second.json()).id;
    const input={roomSlug:'dev-room',title:'Synthetic HTTP image-only post',body:'',images:[{id:imageId,alt:'First synthetic rectangle'},{id:imageSecond,alt:'Second synthetic rectangle'}]};
    assert.equal((await post(imageOther.jar,input)).status,403);assert.equal((await post(imageOwner.jar,{...input,authorId:imageOther.profile.id})).status,400);
    assert.equal((await post(imageOwner.jar,{...input,images:[{id:imageId,alt:''}]})).status,400);
    const requestKey=randomUUID(),published=await post(imageOwner.jar,input,requestKey);assert.equal(published.status,201);const value=await published.json();imagePost=value.post.id;assert.deepEqual(value.post.images.map((i:{id:string})=>i.id),[imageId,imageSecond]);assert.equal(value.post.body,'');assert.ok(!JSON.stringify(value).includes(imageOwner.accountId));assert.ok(!JSON.stringify(value).includes('object_key'));
    assert.equal((await post(imageOwner.jar,input,requestKey)).status,200);assert.equal((await post(imageOwner.jar,{...input,images:[{id:imageId,alt:'Changed'}]},requestKey)).status,409);
    for(const path of ['/api/posts','/api/rooms/dev-room/posts',`/api/profiles/${imageOwner.profile.username}`]){const r=await request(path);assert.equal(r.status,200);assert.ok((await r.text()).includes(imageId));}
    for(const path of ['/feed','/rooms/dev-room',`/posts/${imagePost}`,`/u/${imageOwner.profile.username.toLowerCase()}`]){const r=await request(path);assert.equal(r.status,200);const html=await r.text();assert.ok(html.includes(`/api/media/${imageId}`));assert.ok(!html.includes('Synthetic secret image metadata'));}
    assert.equal((await socialMutation(`/api/posts/${imagePost}/like`,imageOther.jar,'PUT')).status,200);assert.equal((await socialMutation(`/api/posts/${imagePost}/saved`,imageOther.jar,'PUT')).status,200);assert.ok((await(await request('/api/me/saved',undefined,imageOther.jar)).text()).includes(imageId));
    assert.equal((await request(`/api/posts/${imagePost}/replies`,{body:'Synthetic reply to an image post'},imageOther.jar,{'Idempotency-Key':randomUUID()})).status,201);
    assert.equal((await request('/api/insider',{title:'Invalid image association',category:'culture',body:'Synthetic text',privacyAcknowledged:true,images:[{id:imageId,alt:'No Insider images'}]},imageOwner.jar,{'Idempotency-Key':randomUUID()})).status,400);
    assert.equal((await request('/api/interviews',{...interviewFields(),images:[{id:imageId,alt:'No interview images'}]},imageOwner.jar,{'Idempotency-Key':randomUUID()})).status,400);
    const publicFile=await request(`/api/media/${imageId}`);assert.equal(publicFile.status,200);assert.equal(publicFile.headers.get('content-type'),'image/webp');assert.match(publicFile.headers.get('cache-control')??'',/no-store/);assert.equal(publicFile.headers.get('x-content-type-options'),'nosniff');
    assert.equal((await request(`/_next/image?url=${encodeURIComponent(`/api/media/${imageId}`)}&w=640&q=75`)).status,400);
    assert.equal((await request(`/api/insider/${imagePost}`,undefined,imageOther.jar)).status,404);
  });
  await t.test('image-specific concerns use whole-post reports and protected moderation; hidden/deleted originals cannot be fetched',async()=>{
    assert.equal((await request(`/api/posts/${imagePost}/reports`,{reason:'privacy',explanation:'Synthetic concern about image 2.'},imageOther.jar)).status,201);
    assert.equal((await request(`/api/moderation/media/${imageId}`,undefined,imageOther.jar)).status,403);
    assert.equal((await request(`/api/moderation/posts/${imagePost}/actions`,{action:'hide',version:0},imageModerator.jar)).status,200);
    assert.equal((await request(`/api/media/${imageId}`)).status,404);assert.equal((await request(`/api/moderation/media/${imageId}`,undefined,imageModerator.jar)).status,200);
    const review=await(await request(`/api/moderation/posts/${imagePost}`,undefined,imageModerator.jar)).json();assert.equal(review.images.length,2);assert.ok(!JSON.stringify(review).includes(imageOther.accountId));
    assert.equal((await request(`/api/moderation/posts/${imagePost}/actions`,{action:'restore',version:1},imageModerator.jar)).status,200);assert.equal((await request(`/api/media/${imageId}`)).status,200);
    const remove=async(jar:CookieJar)=>fetch(`${origin}/api/posts/${imagePost}`,{method:'DELETE',headers:{origin,cookie:jar.header(),'Content-Type':'application/json'},body:'{}'});
    assert.equal((await remove(imageOther.jar)).status,404);assert.equal((await remove(imageOwner.jar)).status,200);assert.equal((await request(`/api/media/${imageId}`)).status,404);assert.equal((await request(`/api/moderation/media/${imageId}`,undefined,imageModerator.jar)).status,404);
  });
  await t.test('image account switching and revoked sessions cannot attach, upload or retrieve another owner preview',async()=>{
    assert.equal((await imageUpload(imageOther.jar,imageBytes,'image/png',randomUUID(),{'X-Unlinked-Profile':imageOwner.profile.id})).status,409);
    const user=await poster();await owner.query("UPDATE identity.auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1",[user.accountId]);assert.equal((await imageUpload(user.jar)).status,401);
    const revoked=await poster();await request('/api/auth/sign-out',{},revoked.jar);assert.equal((await imageUpload(revoked.jar)).status,401);
  });
  await t.test('image account purge immediately unlinks ownership and bytes cleanup is bounded, dry-run first and idempotent',async()=>{
    const user=await poster(),survivor=await poster();const upload=await imageUpload(user.jar);assert.equal(upload.status,201);const id=(await upload.json()).id;const otherUpload=await imageUpload(survivor.jar);assert.equal(otherUpload.status,201);const unrelated=(await otherUpload.json()).id;
    const published=await post(user.jar,{...postInput,images:[{id,alt:'Synthetic deletion image'}]});assert.equal(published.status,201);
    assert.equal((await accountDeletion(user.jar,user.password)).status,200);assert.equal((await request(`/api/media/${id}`)).status,404);assert.equal((await request(`/api/media/${id}/preview`,undefined,user.jar)).status,401);
    assert.deepEqual((await owner.query('SELECT account_id,request_id,input_hash,alt_text,state FROM identity.media_uploads WHERE id=$1',[id])).rows[0],{account_id:null,request_id:null,input_hash:null,alt_text:'',state:'deleted'});
    const run=(apply=false)=>JSON.parse(execFileSync(process.execPath,['--import','tsx','scripts/prune-community-retention.ts','test',...(apply?['--apply']:[]),'--limit=100'],{env:{...process.env,NODE_ENV:'test',AUTH_BASE_URL:origin,MEDIA_STORAGE_PROVIDER:'local',MEDIA_TEST_STORAGE_DIR:mediaRelative},encoding:'utf8'}).trim());
    const dry=run();assert.equal(dry.dryRun,true);assert.ok(dry.counts.eligibleImageObjects>=1);assert.ok((await owner.query('SELECT id FROM identity.media_uploads WHERE id=$1',[id])).rows.length);
    const applied=run(true);assert.ok(applied.counts.erasedImageObjects>=1);assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.media_uploads WHERE id=$1',[id])).rows[0].n,0);assert.equal(run(true).counts.erasedImageObjects,0);
    assert.equal((await request(`/api/media/${unrelated}/preview`,undefined,survivor.jar)).status,200);
  });
  await t.test('upload quotas, globally bounded processing and concurrent retries are enforced through actual HTTP',async()=>{
    const user=await poster(),key=randomUUID();const replies=await Promise.all([imageUpload(user.jar,imageBytes,'image/png',key),imageUpload(user.jar,imageBytes,'image/png',key)]);assert.ok(replies.some(r=>r.status===201));assert.ok(replies.every(r=>[200,201,410].includes(r.status)));assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.media_uploads WHERE account_id=$1 AND request_id=$2',[user.accountId,key])).rows[0].n,1);
    const lock=new Client({connectionString:databaseUrl('test','writer')});await lock.connect();try{await lock.query('SELECT pg_advisory_lock(1936617316,1701737601),pg_advisory_lock(1936617316,1701737602)');assert.equal((await imageUpload(user.jar)).status,429);}finally{await lock.end();}
    for(let i=0;i<8;i++){const r=await imageUpload(user.jar);if(r.status===429)break;assert.equal(r.status,201);}assert.equal((await imageUpload(user.jar)).status,429);
  });

  const videoFixtures=syntheticVideos(true);t.after(()=>rm(videoFixtures,{recursive:true,force:true}));
  const videoBytes=await readFile(resolve(videoFixtures,'brief.mp4'));sensitive.push('unlinked-synthetic-private-metadata');
  const videoOwner=await poster(),videoOther=await poster();let persistentVideo='',videoPost='';
  const videoUpload=(jar:CookieJar|undefined,bytes=videoBytes,key=randomUUID(),extra:Record<string,string>={})=>fetch(`${origin}/api/videos`,{method:'POST',headers:{origin,'Content-Type':'video/mp4','Idempotency-Key':key,...(jar?{cookie:jar.header()}:{}),...extra},body:new Uint8Array(bytes)});
  await t.test('HTTP video admission rejects unauthorized, forged, oversized, wrong-origin and stale-account requests',async()=>{
    assert.equal((await videoUpload(undefined)).status,401);
    assert.equal((await videoUpload(videoOwner.jar,Buffer.from('<svg>fake.mp4</svg>'))).status,400);
    assert.equal((await videoUpload(videoOwner.jar,videoBytes,randomUUID(),{'Content-Type':'video/webm'})).status,415);
    assert.equal((await videoUpload(videoOwner.jar,Buffer.alloc(8*1024*1024+1))).status,413);
    assert.equal((await videoUpload(videoOwner.jar,videoBytes,randomUUID(),{origin:'https://untrusted.example'})).status,403);
    assert.equal((await videoUpload(videoOther.jar,videoBytes,randomUUID(),{'X-Unlinked-Profile':videoOwner.profile.id})).status,409);
  });
  await t.test('HTTP video queue processing, owner previews, mixed publishing, ranges, HEAD and transcripts use real isolated outputs',async()=>{
    const key=randomUUID(),uploaded=await videoUpload(videoOwner.jar,videoBytes,key);assert.equal(uploaded.status,202);const queued=await uploaded.json();persistentVideo=queued.id;mediaIds.add(persistentVideo);
    assert.deepEqual(Object.keys(queued).sort(),['id','state','replayed'].sort());assert.equal(queued.state,'queued');for(const retry of await Promise.all([videoUpload(videoOwner.jar,videoBytes,key),videoUpload(videoOwner.jar,videoBytes,key)])){assert.equal(retry.status,200);assert.equal((await retry.json()).id,persistentVideo);}
    assert.equal((await request(`/api/videos/${persistentVideo}`)).status,404);assert.equal((await request(`/api/videos/${persistentVideo}/status`,undefined,videoOther.jar)).status,404);
    const attachment={id:persistentVideo,kind:'video',alt:'Synthetic moving shapes',transcript:'A synthetic tone. No speech.'};
    assert.equal((await post(videoOwner.jar,{...postInput,attachments:[attachment]})).status,403);
    assert.equal((await processSyntheticVideoJobsAsync(mediaRelative,origin)).processed,1);
    assert.equal((await request(`/api/videos/${persistentVideo}/preview`,undefined,videoOwner.jar)).status,200);assert.equal((await request(`/api/videos/${persistentVideo}/preview`,undefined,videoOther.jar)).status,404);
    const image=await(await imageUpload(videoOwner.jar)).json();mediaIds.add(image.id);
    const input={roomSlug:'dev-room',title:'Synthetic HTTP mixed-media post',body:'',attachments:[{kind:'image',id:image.id,alt:'Synthetic rectangle'},attachment]};
    assert.equal((await post(videoOther.jar,input)).status,403);assert.equal((await post(videoOwner.jar,{...input,accountId:videoOther.accountId})).status,400);
    const receipt=randomUUID(),published=await post(videoOwner.jar,input,receipt);assert.equal(published.status,201);const value=await published.json();videoPost=value.post.id;assert.deepEqual(value.post.attachments.map((m:{id:string})=>m.id),[image.id,persistentVideo]);assert.equal((await post(videoOwner.jar,input,receipt)).status,200);
    const payload=JSON.stringify(value);for(const secret of [videoOwner.accountId,videoOwner.password,'object_key','lease_token','unlinked-synthetic-private-metadata'])assert.ok(!payload.includes(secret));
    const url=`${origin}/api/videos/${persistentVideo}`,full=await fetch(url);assert.equal(full.status,200);const bytes=Buffer.from(await full.arrayBuffer());assert.ok(bytes.length>1000);assert.ok(!bytes.includes(Buffer.from('unlinked-synthetic-private-metadata')));assert.match(full.headers.get('cache-control')??'',/private.*no-store/);
    const range=await fetch(url,{headers:{Range:'bytes=0-1'}});assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,2);assert.equal(range.headers.get('content-range'),`bytes 0-1/${bytes.length}`);
    const suffix=await fetch(url,{headers:{Range:'bytes=-10'}});assert.equal(suffix.status,206);assert.deepEqual(Buffer.from(await suffix.arrayBuffer()),bytes.subarray(-10));
    const head=await fetch(url,{method:'HEAD',headers:{Range:'bytes=0-1'}});assert.equal(head.status,200);const advertised=head.headers.get('content-length');if(advertised!==null)assert.equal(advertised,String(bytes.length));assert.equal(head.headers.get('content-type'),'video/mp4');assert.equal(head.headers.get('accept-ranges'),'bytes');assert.equal((await head.arrayBuffer()).byteLength,0);
    for(const range of ['bytes=999999999-','bytes=0-1,2-3','bytes=-0']){const invalid=await fetch(url,{headers:{Range:range}});assert.equal(invalid.status,416);assert.equal(invalid.headers.get('content-range'),`bytes */${bytes.length}`);}
    const conditional=await fetch(url,{headers:{Range:'bytes=0-1','If-Range':'"unavailable-validator"'}});assert.equal(conditional.status,200);assert.equal((await conditional.arrayBuffer()).byteLength,bytes.length);
    const captions=await request(`/api/videos/${persistentVideo}/captions`);assert.equal(captions.status,200);assert.match(captions.headers.get('content-type')??'',/text\/vtt/);assert.match(await captions.text(),/^WEBVTT/);
    assert.equal((await request(`/api/videos/${persistentVideo}/source`)).status,404);assert.equal((await request(`/_next/image?url=${encodeURIComponent(`/api/videos/${persistentVideo}/poster`)}&w=640&q=75`)).status,400);
    assert.equal((await socialMutation(`/api/posts/${videoPost}/saved`,videoOther.jar,'PUT')).status,200);assert.ok((await(await request('/api/me/saved',undefined,videoOther.jar)).text()).includes(persistentVideo));
    for(const path of ['/feed','/rooms/dev-room',`/posts/${videoPost}`,`/u/${videoOwner.profile.username.toLowerCase()}`]){const html=await(await request(path,undefined,videoOwner.jar)).text();assert.ok(html.includes(`/api/videos/${persistentVideo}`));assert.ok(!html.includes('object_key'));}
    const measurements:Record<string,{p50Ms:number;p95Ms:number;minBytes:number;maxBytes:number}>={};
    for(const [label,path] of Object.entries({feed:'/api/posts',range:`/api/videos/${persistentVideo}`,render:`/posts/${videoPost}`})){
      const times:number[]=[],sizes:number[]=[];
      for(let batch=0;batch<4;batch++)await Promise.all([0,1].map(async()=>{const started=performance.now(),response=await fetch(origin+path,{headers:label==='range'?{Range:'bytes=0-1023'}:{}});assert.equal(response.status,label==='range'?206:200);sizes.push((await response.arrayBuffer()).byteLength);times.push(performance.now()-started);}));
      times.sort((a,b)=>a-b);measurements[label]={p50Ms:Number(times[3].toFixed(2)),p95Ms:Number(times[7].toFixed(2)),minBytes:Math.min(...sizes),maxBytes:Math.max(...sizes)};
    }
    await writeFile('.tmp/video-http-performance.json',JSON.stringify({environment:'isolated local Next development server; warm route',samplesPerOperation:8,concurrency:2,syntheticRootPosts:(await owner.query('SELECT count(*)::int AS n FROM community.posts WHERE NOT is_reply AND deleted_at IS NULL')).rows[0].n,mediaOnMeasuredPost:2,measurements}),{mode:0o600});
    assert.equal((await request('/api/insider',{title:'Invalid media',category:'culture',body:'Synthetic',privacyAcknowledged:true,attachments:[attachment]},videoOwner.jar,{'Idempotency-Key':randomUUID()})).status,400);
    assert.equal((await request('/api/interviews',{...interviewFields(),attachments:[attachment]},videoOwner.jar,{'Idempotency-Key':randomUUID()})).status,400);
  });
  await t.test('HTTP video moderation and account deletion revoke known video, poster, caption and HEAD URLs',async()=>{
    assert.equal((await request(`/api/posts/${videoPost}/reports`,{reason:'privacy',explanation:'Synthetic concern about video.'},videoOther.jar)).status,201);
    assert.equal((await request(`/api/moderation/videos/${persistentVideo}`,undefined,videoOther.jar)).status,403);
    assert.equal((await request(`/api/moderation/posts/${videoPost}/actions`,{action:'hide',version:0},imageModerator.jar)).status,200);
    for(const ending of ['','/poster','/captions'])assert.equal((await request(`/api/videos/${persistentVideo}${ending}`)).status,404);
    assert.equal((await fetch(`${origin}/api/videos/${persistentVideo}`,{method:'HEAD',headers:{Range:'bytes=0-1'}})).status,404);
    assert.equal((await request(`/api/moderation/videos/${persistentVideo}`,undefined,imageModerator.jar)).status,200);
    const review=await(await request(`/api/moderation/posts/${videoPost}`,undefined,imageModerator.jar)).json();assert.equal(review.attachments.length,2);assert.ok(!JSON.stringify(review).includes(videoOther.accountId));
    assert.equal((await request(`/api/moderation/posts/${videoPost}/actions`,{action:'restore',version:1},imageModerator.jar)).status,200);
    assert.equal((await accountDeletion(videoOwner.jar,videoOwner.password)).status,200);
    for(const ending of ['','/poster','/captions'])assert.equal((await request(`/api/videos/${persistentVideo}${ending}`)).status,404);
    assert.equal((await request(`/api/videos/${persistentVideo}/preview`,undefined,videoOwner.jar)).status,401);
    const deleted=(await owner.query('SELECT account_id,request_id,input_hash,state FROM identity.media_uploads WHERE id=$1',[persistentVideo])).rows[0];assert.deepEqual(deleted,{account_id:null,request_id:null,input_hash:null,state:'deleted'});
    const cleanup=JSON.parse(execFileSync(process.execPath,['--import','tsx','scripts/prune-community-retention.ts','test','--apply','--limit=100'],{env:{...process.env,NODE_ENV:'test',AUTH_BASE_URL:origin,MEDIA_STORAGE_PROVIDER:'local',MEDIA_TEST_STORAGE_DIR:mediaRelative},encoding:'utf8'}));assert.ok(cleanup.counts.erasedVideoObjects>=2);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM identity.media_uploads WHERE id=$1',[persistentVideo])).rows[0].n,0);
  });

  await t.test('community activation HTTP requires individual authority, fresh password, account context and independent review',async()=>{
    await clearLimits();const a=await moderator(),b=await poster(),ordinary=await poster();
    assert.equal((await request('/api/community-management')).status,401);
    assert.equal((await request('/api/community-management',undefined,ordinary.jar)).status,403);
    for(const user of [a,b]){await owner.query("SELECT identity.set_community_operator($1,true,'SYNTHETIC-HTTP-ACTIVATION')",[user.profile.id]);activationOperators.add((await owner.query('SELECT id FROM identity.community_operators WHERE account_id=$1',[user.accountId])).rows[0].id);}
    async function view(user:typeof a,id?:string){const response=await request('/api/community-management'+(id?'?id='+id:''),undefined,user.jar);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');assert.equal(response.headers.get('x-robots-tag'),'noindex, nofollow');return {data:await response.json(),context:response.headers.get('x-unlinked-activation-context')!};}
    const av=await view(a),bv=await view(b),data=syntheticRoomData();
    async function command(user:typeof a,context:string,value:ReturnType<typeof roomCommand>,password=user.password,headers:Record<string,string>={}){const response=await request('/api/community-management',{command:value,password},user.jar,{'X-Unlinked-Activation-Context':context,...headers});if(response.ok){const result=await response.clone().json();activationProposals.add(result.record.id);}return response;}
    const create=roomCommand('create',undefined,data);
    assert.equal((await command(a,av.context,create,a.password,{origin:'https://evil.example'})).status,403);
    assert.equal((await command(b,av.context,create)).status,409);
    assert.equal((await command(a,av.context,create,'incorrect synthetic password')).status,401);
    assert.equal((await request('/api/community-management',{command:create,password:a.password,accountId:b.accountId},a.jar,{'X-Unlinked-Activation-Context':av.context})).status,400);
    const created=await command(a,av.context,create);assert.equal(created.status,200);let record=(await created.json()).record;
    assert.equal((await(await command(a,av.context,create)).json()).replayed,true);
    record=(await(await command(a,av.context,roomCommand('submit',record))).json()).record;
    assert.equal((await command(a,av.context,roomCommand('approve',record))).status,403);
    assert.equal((await command(b,bv.context,roomCommand('activate',record))).status,409);
    record=(await(await command(b,bv.context,roomCommand('approve',record))).json()).record;
    await owner.query('UPDATE identity.community_operators SET attempt_count=0,window_started_at=clock_timestamp() WHERE account_id=$1',[a.accountId]);
    record=(await(await command(a,av.context,roomCommand('accept_coverage',record))).json()).record;
    const stale={...record,version:record.version-1};assert.equal((await command(b,bv.context,roomCommand('activate',stale))).status,409);
    record=(await(await command(b,bv.context,roomCommand('activate',record))).json()).record;assert.equal(record.state,'active');
    for(let i=0;i<2;i++)assert.equal((await command(a,av.context,roomCommand('create',undefined,syntheticRoomData()))).status,200);
    const queue=await(await request('/api/community-management?state=all&limit=1',undefined,b.jar)).json();assert.equal(queue.items.length,1);assert.ok(queue.nextCursor);
    const next=await request('/api/community-management?state=all&limit=1&cursor='+queue.nextCursor,undefined,b.jar);assert.equal(next.status,200);assert.notEqual((await next.json()).items[0].id,queue.items[0].id);
    assert.equal((await request('/api/community-management?state=pending&cursor='+queue.nextCursor,undefined,b.jar)).status,400);
    const publicRoom=await(await request('/api/rooms')).json();assert.ok(!JSON.stringify(publicRoom).includes(data.coverage));
    const html=await(await request('/rooms/'+data.slug)).text();assert.ok(html.includes(data.rules));
    const detail=await view(b,record.id),serialized=JSON.stringify(detail.data);for(const value of [a.accountId,b.accountId,a.email,b.email,av.context])assert.ok(!serialized.includes(value));
    assert.equal((await request('/api/community-management?id='+record.id,undefined,ordinary.jar)).status,403);
    const account=(await owner.query('SELECT id FROM identity.auth_sessions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1',[b.accountId])).rows[0].id;
    await owner.query("UPDATE identity.auth_sessions SET created_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[account]);assert.equal((await command(b,bv.context,roomCommand('pause',record))).status,412);
    await owner.query('UPDATE identity.auth_sessions SET created_at=clock_timestamp() WHERE id=$1',[account]);
    assert.equal((await accountDeletion(a.jar,a.password)).status,200);record=(await view(b,record.id)).data;assert.equal(record.state,'paused');assert.equal(record.coverageAccepted,false);assert.ok(!JSON.stringify(record).includes(a.profile.username));
    assert.equal((await request('/api/community-management',undefined,a.jar)).status,401);
  });

  await t.test("Daily Pulse gates scheduling and serializes private votes, suppresses rare results, and forgets deleted voters", async () => {
    const admin = await moderator(), voter = await poster();
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const earlierIds: string[] = [];
    const draft = { action: "save", day: tomorrow, version: null, question: "Synthetic Pulse scheduling?", options: ["One", "Two"] };
    const manage = (body: object, jar?: CookieJar) => request("/api/pulse/manage", body, jar);
    const vote = (body: object, jar?: CookieJar) => request("/api/pulse/vote", body, jar);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM community.pulse_polls")).rows[0].n, 0);
    try {
      assert.equal((await manage(draft)).status, 401);
      assert.equal((await manage(draft, voter.jar)).status, 403);
      assert.equal((await manage(draft, admin.jar)).status, 200);
      assert.equal((await manage(draft, admin.jar)).status, 409);
      assert.equal((await manage({ ...draft, version: 0, question: "Synthetic updated future poll?" }, admin.jar)).status, 200);
      assert.equal((await manage({ ...draft, version: 0 }, admin.jar)).status, 409);
      assert.equal((await manage({ ...draft, day: today, question: "Synthetic cross-profession poll?" }, admin.jar)).status, 200);
      const id = (await owner.query("SELECT id FROM community.pulse_polls WHERE day=$1", [today])).rows[0].id;
      const future = (await owner.query("SELECT id FROM community.pulse_polls WHERE day=$1", [tomorrow])).rows[0].id;
      const open = await request("/pulse", undefined, voter.jar);
      assert.match(open.headers.get("cache-control") ?? "", /private|no-store/);
      assert.match(await open.text(), /Synthetic cross-profession poll/);
      assert.doesNotMatch(await (await request("/pulse")).text(), /Synthetic cross-profession poll/);
      assert.equal((await vote({ pollId: future, choice: 1 }, voter.jar)).status, 404);
      assert.equal((await vote({ pollId: id, choice: 1 })).status, 401);
      assert.equal((await vote({ pollId: id, choice: 3 }, voter.jar)).status, 400);
      assert.equal((await request("/api/pulse/vote", { pollId: id, choice: 1 }, voter.jar, { origin: "https://other.example" })).status, 403);
      const secondSession = new CookieJar();
      assert.equal((await request("/api/auth/sign-in/email", { email: voter.email, password: voter.password }, secondSession)).status, 200);
      const attempts = await Promise.all([vote({ pollId: id, choice: 1 }, voter.jar), vote({ pollId: id, choice: 2 }, secondSession)]);
      assert.deepEqual(attempts.map(result => result.status).sort(), [200, 409]);
      const [recorded] = (await owner.query("SELECT choice FROM identity.pulse_votes WHERE poll_id=$1", [id])).rows;
      assert.equal((await vote({ pollId: id, choice: recorded.choice }, secondSession)).status, 200);
      assert.equal((await accountDeletion(voter.jar, voter.password)).status, 200);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.pulse_votes WHERE poll_id=$1", [id])).rows[0].n, 0);

      const [prior, rare, lowTurnout] = (await owner.query(`
        INSERT INTO community.pulse_polls(day,question,options)
        VALUES (current_date-2,'Synthetic threshold met?',ARRAY['A','B']),
          (current_date-1,'Synthetic rare answer?',ARRAY['A','B']),
          (current_date-3,'Synthetic low turnout?',ARRAY['A','B']) RETURNING id
      `)).rows;
      earlierIds.push(prior.id, rare.id, lowTurnout.id);
      const group = Array.from({ length: 10 }, () => `pulse-${randomUUID()}@example.test`);
      emails.push(...group);
      await owner.query(`
        WITH participants AS (INSERT INTO identity.accounts(email) SELECT unnest($1::text[]) RETURNING id),
        ranked AS (SELECT id, row_number() OVER(ORDER BY id) AS position FROM participants)
        INSERT INTO identity.pulse_votes(poll_id,account_id,choice)
        SELECT $2::uuid,id,CASE WHEN position<=6 THEN 1 ELSE 2 END FROM ranked
        UNION ALL SELECT $3::uuid,id,CASE WHEN position<=9 THEN 1 ELSE 2 END FROM ranked
        UNION ALL SELECT $4::uuid,id,CASE WHEN position<=6 THEN 1 ELSE 2 END FROM ranked WHERE position<=9
        UNION ALL SELECT $5::uuid,id,CASE WHEN position<=6 THEN 1 ELSE 2 END FROM ranked
      `, [group, prior.id, rare.id, lowTurnout.id, id]);
      const live = await (await request("/pulse", undefined, admin.jar)).text();
      assert.doesNotMatch(live, /60%|40%/, "Even a qualifying tally stays private while voting is open");
      const archive = await (await request("/pulse?archive=1", undefined, admin.jar)).text();
      assert.match(archive, /60%/);
      assert.match(archive, /40%/);
      assert.doesNotMatch(archive, /90%|65%/);
      assert.match(archive, /Results are private/);
      assert.ok(group.every(email => !archive.includes(email)));

      const writer = new Client({ connectionString: databaseUrl("test", "writer") });
      await writer.connect();
      try {
        await assert.rejects(writer.query("SELECT * FROM identity.pulse_votes"), { code: "42501" });
        await assert.rejects(writer.query("SELECT * FROM community.pulse_polls"), { code: "42501" });
        await assert.rejects(writer.query("SELECT community.pulse_vote(NULL,NULL,1)"), { code: "28000" });
        await assert.rejects(writer.query("SELECT community.pulse_manage(NULL,NULL,NULL,NULL,NULL)"), { code: "42501" });
      } finally { await writer.end(); }
      assert.equal((await manage({ action: "withdraw", day: today, version: 0 }, admin.jar)).status, 200);
      assert.doesNotMatch(await (await request("/pulse", undefined, admin.jar)).text(), /Synthetic cross-profession poll/);
    } finally {
      await owner.query("DELETE FROM community.pulse_polls WHERE day=ANY($1::date[]) OR id=ANY($2::uuid[])", [[today, tomorrow], earlierIds]);
    }
  });

  await t.test("Weekly Reveal requires moderator approval, protects previews and reconciles deleted activity", async () => {
    const admin = await moderator(), author = await poster(), reader = await poster();
    const title = "Synthetic authentic Weekly Reveal story";
    const calendar = (await owner.query(`
      SELECT (date_trunc('week',now() AT TIME ZONE 'UTC')::date-7)::text AS week,
        ((now() AT TIME ZONE 'UTC')::date)::text AS today
    `)).rows[0];
    const { week, today } = calendar;
    const { id } = (await owner.query(`
      INSERT INTO community.posts(profile_id,room_id,title,body,created_at)
      SELECT $1,id,$2,'Synthetic excerpt for Weekly Reveal.',$3::date FROM community.rooms WHERE slug='dev-room' RETURNING id
    `, [author.profile.id, title, week])).rows[0];
    await owner.query("INSERT INTO community.stories(post_id,category,created_at) VALUES($1,'culture',$2::date)", [id, week]);
    const draft = { action: "save", week, releaseDay: today, version: -1, selections: [{ kind: "story", source: id }] };
    const manage = (body: object, jar?: CookieJar, additional?: Record<string,string>) => request("/api/moderation/weekly-reveal", body, jar, additional);
    const visit = (remove: boolean, jar?: CookieJar, additional?: Record<string,string>) => request("/api/weekly-reveal/visit", { week, remove }, jar, additional);
    const read = (jar?: CookieJar) => request(`/weekly-reveal?week=${week}`, undefined, jar);
    const preview = (jar: CookieJar) => request(`/moderation/weekly-reveal?week=${week}`, undefined, jar);
    try {
      assert.equal((await manage(draft)).status, 401);
      assert.equal((await manage(draft, reader.jar)).status, 403);
      assert.equal((await manage(draft, admin.jar, { origin: "https://other.example" })).status, 403);
      assert.equal((await manage({ ...draft, accountId: admin.accountId }, admin.jar)).status, 400);
      assert.equal((await manage(draft, admin.jar, { "x-unlinked-profile": author.profile.id })).status, 403);
      assert.equal((await manage(draft, admin.jar)).status, 200);
      assert.equal((await manage(draft, admin.jar)).status, 409);
      const draftPage = await preview(admin.jar);
      assert.match(draftPage.headers.get("cache-control") ?? "", /private|no-store/);
      assert.match(await draftPage.text(), /Synthetic excerpt for Weekly Reveal/);
      assert.doesNotMatch(await (await preview(reader.jar)).text(), /Synthetic excerpt for Weekly Reveal/);
      assert.doesNotMatch(await (await read(reader.jar)).text(), /Synthetic excerpt for Weekly Reveal/);
      assert.equal((await visit(false, reader.jar)).status, 404);
      assert.equal((await manage({ action: "approve", week, version: 0 }, admin.jar)).status, 200);
      assert.doesNotMatch(await (await read(reader.jar)).text(), /Synthetic authentic Weekly Reveal story/);
      assert.equal((await manage({ action: "publish", week, version: 0 }, admin.jar)).status, 409);
      assert.equal((await manage({ action: "publish", week, version: 1 }, admin.jar)).status, 200);

      const issue = await read(reader.jar);
      assert.equal(issue.status, 200);
      assert.match(issue.headers.get("cache-control") ?? "", /private|no-store/);
      const memberBody = await issue.text();
      assert.match(memberBody, /Synthetic authentic Weekly Reveal story/);
      assert.doesNotMatch(memberBody, /Daily Pulse results|Community insights|Resolved Open Loops|source_size|first_day/);
      assert.ok(!memberBody.includes(reader.email) && !memberBody.includes(author.email));
      assert.doesNotMatch(await (await read()).text(), /Synthetic authentic Weekly Reveal story/);
      assert.match(await (await request("/weekly-reveal", undefined, reader.jar)).text(), /Previous reveals/);
      for (const path of ["/feed", "/feed?view=discover"]) {
        assert.match(await (await request(path, undefined, reader.jar)).text(), /Weekly Reveal/);
        assert.doesNotMatch(await (await request(path)).text(), /Weekly Reveal/);
      }
      assert.equal((await visit(false)).status, 401);
      assert.equal((await visit(false, reader.jar, { origin: "https://other.example" })).status, 403);
      assert.equal((await visit(false, reader.jar, { "x-unlinked-profile": author.profile.id })).status, 403);
      for (let i = 0; i < 2; i++) assert.equal((await visit(false, reader.jar)).status, 200);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.weekly_reveal_visits WHERE account_id=$1", [reader.accountId])).rows[0].n, 1);
      assert.equal((await accountDeletion(reader.jar, reader.password)).status, 200);
      assert.equal((await visit(false, reader.jar)).status, 401);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM identity.weekly_reveal_visits WHERE account_id=$1", [reader.accountId])).rows[0].n, 0);
      assert.equal((await accountDeletion(author.jar, author.password)).status, 200);
      assert.doesNotMatch(await (await read(admin.jar)).text(), /Synthetic authentic Weekly Reveal story/);
      assert.doesNotMatch(await (await request("/feed", undefined, admin.jar)).text(), /Weekly Reveal/);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM community.weekly_reveal_items WHERE post_id=$1", [id])).rows[0].n, 0);
    } finally {
      await owner.query("DELETE FROM community.weekly_reveals WHERE week=$1", [week]);
    }
  });

  await t.test("Open Loops bind authors and followers, protect moderation, and remove private follows on deletion", async () => {
    const author=await poster(), follower=await poster(), reviewer=await moderator();
    const title="Synthetic interview outcome discussion";
    const { post: { id } } = await (await post(author.jar,{...postInput,title})).json();
    const loop=(body:object,jar?:CookieJar,extra?:Record<string,string>)=>request(`/api/posts/${id}/loop`,body,jar,extra);
    const pending={action:"update",state:"pending",note:"",version:0};
    assert.equal((await loop(pending)).status,401);
    assert.equal((await loop(pending,follower.jar)).status,404);
    assert.equal((await loop(pending,author.jar,{origin:"https://other.example"})).status,403);
    assert.equal((await loop({...pending,actorId:author.accountId},author.jar)).status,400);
    assert.equal((await loop(pending,author.jar)).status,200);
    assert.match(await (await request("/explore?view=pending")).text(),/Synthetic interview outcome discussion/);
    assert.equal((await loop({action:"follow",following:true},follower.jar,{"x-unlinked-profile":reviewer.profile.id})).status,403);
    assert.equal((await loop({action:"follow",following:true},follower.jar)).status,200);
    const outcome={action:"update",state:"resolved",note:"Synthetic resolved outcome note",version:1};
    assert.equal((await loop(outcome,author.jar)).status,200);
    assert.equal((await loop(outcome,author.jar)).status,200,"Retry must not issue another notification");
    assert.equal((await loop({...outcome,note:"Changed retry"},author.jar)).status,409);
    const inbox=await request("/api/me/notifications",undefined,follower.jar);
    assert.match(inbox.headers.get("cache-control")??"",/private|no-store/);
    const context=inbox.headers.get("x-unlinked-discussion-context");
    assert.ok(context);
    sensitive.push(context);
    const privateHtml=await inbox.text();
    assert.match(privateHtml,/Synthetic interview outcome discussion/);
    assert.match(privateHtml,/"unread":true/);
    for(const privateValue of [author.accountId,follower.accountId,reviewer.accountId,author.email,follower.email])assert.ok(!privateHtml.includes(privateValue));
    assert.equal((await request("/api/me/notifications")).status,401);
    assert.equal((await request("/api/me/notifications",undefined,reviewer.jar,{"x-unlinked-discussion-context":context})).status,409);
    assert.doesNotMatch(await(await request("/api/me/notifications",undefined,reviewer.jar)).text(),/Synthetic interview outcome discussion/);
    assert.doesNotMatch(await(await request("/notifications",undefined,follower.jar)).text(),/Synthetic interview outcome discussion/);
    assert.equal((await loop({action:"read",version:2},follower.jar)).status,200);
    assert.match(await(await request("/api/me/notifications",undefined,follower.jar)).text(),/"unread":false/);
    assert.match(await(await request("/explore?view=updates")).text(),/Synthetic interview outcome discussion/);
    assert.match(await(await request("/feed?view=discover",undefined,follower.jar)).text(),/Chronological/);
    assert.equal((await report(id,reviewer.jar)).status,201);
    assert.equal((await loop({...outcome,version:2,note:"Trying to change reported text"},author.jar)).status,409);
    const review=await(await request(`/api/moderation/posts/${id}`,undefined,reviewer.jar)).json();
    assert.match(await(await request(`/moderation/posts/${id}`,undefined,reviewer.jar)).text(),/Synthetic resolved outcome note/);
    assert.equal((await decision(id,reviewer.jar,{action:"hide",version:review.post.version})).status,200);
    assert.doesNotMatch(await(await request("/explore?view=updates")).text(),/Synthetic interview outcome discussion/);
    assert.doesNotMatch(await(await request("/api/me/notifications",undefined,follower.jar)).text(),/Synthetic interview outcome discussion/);
    assert.equal((await accountDeletion(follower.jar,follower.password)).status,200);
    assert.equal((await owner.query("SELECT count(*)::int n FROM identity.discussion_follows WHERE post_id=$1",[id])).rows[0].n,0);
    assert.equal((await accountDeletion(author.jar,author.password)).status,200);
    assert.equal((await owner.query("SELECT count(*)::int n FROM community.open_loops WHERE post_id=$1",[id])).rows[0].n,0);
  });

  await t.test("Stories reuse canonical social controls, reject replay changes, and disappear after moderation", async () => {
    const author = await poster(), reviewer = await moderator();
    const title = "Synthetic workplace short story";
    const story = { roomSlug: "dev-room", title, body: "A synthetic text-only account of changing a shift handoff.", category: "culture" };
    const key = randomUUID();
    const publish = (body: object, jar?: CookieJar) => request("/api/stories", body, jar, { "Idempotency-Key": key });
    assert.equal((await publish(story)).status, 401);
    assert.equal((await publish({ ...story, accountId: reviewer.accountId }, author.jar)).status, 400);
    const created = await publish(story, author.jar);
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.equal((await publish(story, author.jar)).status, 200);
    assert.equal((await publish({ ...story, category: "decisions" }, author.jar)).status, 409);
    assert.equal((await post(author.jar, { roomSlug: story.roomSlug, title, body: story.body }, key)).status, 409);
    assert.equal((await replyPost(id, reviewer.jar)).status, 201);
    assert.equal((await socialMutation(`/api/posts/${id}/like`, reviewer.jar, "PUT")).status, 200);
    assert.equal((await socialMutation(`/api/posts/${id}/saved`, reviewer.jar, "PUT")).status, 200);
    assert.equal((await report(id, reviewer.jar)).status, 201);
    const content = await (await request("/stories?category=culture")).text();
    assert.ok(content.includes(title) && content.includes(author.profile.username));
    assert.ok(!content.includes(author.accountId) && !content.includes(author.email));
    assert.doesNotMatch(await (await request("/stories?category=decisions")).text(), /Synthetic workplace short story/);
    assert.equal((await decision(id, reviewer.jar, { action: "hide", version: 0 })).status, 200);
    assert.doesNotMatch(await (await request("/stories")).text(), /Synthetic workplace short story/);
    assert.equal((await publish(story, author.jar)).status, 410);
    assert.equal((await accountDeletion(author.jar, author.password)).status, 200);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM community.stories WHERE post_id=$1", [id])).rows[0].n, 0);
  });
});
