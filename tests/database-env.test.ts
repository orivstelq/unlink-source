import assert from "node:assert/strict";
import test from "node:test";
import { databaseName, databaseUrl, managedRuntimeConnection, managedRuntimeRoles } from "../scripts/database-env";

test("database configuration rejects missing credentials and unsafe test targets without disclosing input", () => {
  assert.throws(() => databaseUrl("test", "owner", {}), /Missing TEST_MIGRATION_DATABASE_URL/);
  for (const value of [
    "not-a-url",
    "postgresql://unlinked_dev_owner:fixture@localhost/unlinked_dev",
    "postgresql://postgres:fixture@localhost/unlinked_test",
    "postgresql://unlinked_test_owner@localhost/unlinked_test",
    "postgresql://unlinked_test_owner:REPLACE_WITH_PASSWORD@localhost/unlinked_test",
    "postgresql://unlinked_test_owner:fixture@localhost/unlinked_test?dbname=unlinked_dev",
    "postgresql://unlinked_test_owner:fixture@localhost/unlinked_test?user=postgres",
  ]) {
    assert.throws(() => databaseUrl("test", "owner", { TEST_MIGRATION_DATABASE_URL: value }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!error.message.includes(value));
      return true;
    });
  }
});

test("isolated rehearsal routing requires a unique namespace, loopback port and full TLS identity verification", () => {
  const env = {NODE_ENV:"test",UNLINKED_DATABASE_TARGET:"test",UNLINKED_DATABASE_REHEARSAL:"012345abcdef",UNLINKED_REHEARSAL_PORT:"15432",UNLINKED_REHEARSAL_CA:"/private/synthetic/ca.crt"};
  const name=databaseName("test",env);
  const url=new URL(`postgresql://${name}_content:synthetic@127.0.0.1:15432/${name}`);
  url.searchParams.set("sslmode","verify-full");url.searchParams.set("sslrootcert",env.UNLINKED_REHEARSAL_CA);
  const configured={...env,TEST_CONTENT_DATABASE_URL:url.toString()};
  assert.equal(databaseUrl("test","content",configured),url.toString());
  for(const changes of [{NODE_ENV:"production"},{UNLINKED_DATABASE_TARGET:"development"},{UNLINKED_DATABASE_REHEARSAL:"bad"},{UNLINKED_REHEARSAL_PORT:"5432"},{UNLINKED_REHEARSAL_CA:"relative.crt"}]) assert.throws(()=>databaseUrl("test","content",{...configured,...changes}));
  for(const change of ["host","port","database","role","mode","ca","extra"]){
    const wrong=new URL(url);if(change==="host")wrong.hostname="remote.invalid";if(change==="port")wrong.port="5432";if(change==="database")wrong.pathname="/unlinked_test";if(change==="role")wrong.username=`${name}_owner`;if(change==="mode")wrong.searchParams.set("sslmode","require");if(change==="ca")wrong.searchParams.set("sslrootcert","/another.crt");if(change==="extra")wrong.searchParams.set("user","postgres");
    assert.throws(()=>databaseUrl("test","content",{...configured,TEST_CONTENT_DATABASE_URL:wrong.toString()}));
  }
  assert.throws(()=>databaseUrl("test","content",{TEST_CONTENT_DATABASE_URL:url.toString()}));
});

test("test credentials must name the dedicated test role and database", () => {
  const value = "postgresql://unlinked_test_content:fixture@localhost/unlinked_test";
  assert.equal(databaseUrl("test", "content", { TEST_CONTENT_DATABASE_URL: value }), value);
});

test("managed runtime pins each restricted role, project and verified TLS without URI overrides", () => {
  const project = "a".repeat(20);
  const password = "b".repeat(48);
  const ca = "-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----";
  const env = { UNLINKED_DATABASE_TARGET: "managed", UNLINKED_MANAGED_PROJECT_REF: project, UNLINKED_MANAGED_HOST: "pooler.example.test", UNLINKED_MANAGED_DATABASE: "unlinked_fixture", UNLINKED_MANAGED_CA_PEM: ca };
  for (const role of managedRuntimeRoles) {
    const login = `unlinked_fixture_${role}.${project}`;
    const url = `postgresql://${login}:${password}@pooler.example.test:5432/unlinked_fixture`;
    const variable = `${role.toUpperCase()}_DATABASE_URL`;
    assert.deepEqual(managedRuntimeConnection(role, { ...env, [variable]: url }).ssl, {
      ca, servername: "pooler.example.test", rejectUnauthorized: true, minVersion: "TLSv1.3",
    });
    for (const wrong of [url.replace(login, "postgres"), url.replace(login, "unlinked_fixture_owner." + project),
      url.replace(project, "c".repeat(20)), url.replace(":5432", ":6543"), url.replace("/unlinked_fixture", "/postgres"),
      url.replace("pooler.example.test", "wrong.example"), url + "?sslmode=disable", url + "#"]) {
      assert.throws(() => managedRuntimeConnection(role, { ...env, [variable]: wrong }), (error: Error) =>
        error.message.includes(variable) && !error.message.includes(password));
    }
  }
  for (const invalid of [{ UNLINKED_MANAGED_HOST: "" }, { UNLINKED_MANAGED_HOST: "127.0.0.1" },
    { UNLINKED_MANAGED_DATABASE: "unlinked_test" }, { UNLINKED_MANAGED_DATABASE: "postgres" }]) {
    assert.throws(() => databaseName("managed", { ...env, ...invalid }), /Invalid managed database target/);
  }
  for (const role of ["owner", "retention", "mediaworker"] as const) assert.throws(() => managedRuntimeConnection(role, env));
  assert.throws(() => databaseUrl("managed", "content", env));
  assert.throws(() => databaseName("managed", { ...env, UNLINKED_DATABASE_REHEARSAL: "012345abcdef" }));
});
