import assert from "node:assert/strict";
import test from "node:test";
import { approvedManagedMigrations, managedOwnerUrl } from "../scripts/managed-database";

test("managed migration pins the project, pooler, database, owner and certificate settings", () => {
  const project = "a".repeat(20);
  const url = new URL("postgresql://unlinked_fixture_owner." + project + ":" + "b".repeat(48)
    + "@pooler.example.test:5432/unlinked_fixture");
  url.searchParams.set("sslmode", "verify-full");
  url.searchParams.set("sslrootcert", "/private/fixture/ca.crt");
  const environment = { UNLINKED_MANAGED_PROJECT_REF: project, UNLINKED_MANAGED_HOST: "pooler.example.test", UNLINKED_MANAGED_DATABASE: "unlinked_fixture", UNLINKED_MANAGED_OWNER_URL: url.href };
  assert.equal(managedOwnerUrl(environment).url.href, url.href);
  for (const change of [
    (u: URL) => { u.hostname = "different.invalid"; },
    (u: URL) => { u.port = "6543"; },
    (u: URL) => { u.pathname = "/postgres"; },
    (u: URL) => { u.username = "postgres." + project; },
    (u: URL) => { u.username = "unlinked_fixture_owner." + "c".repeat(20); },
    (u: URL) => { u.searchParams.set("sslmode", "require"); },
    (u: URL) => { u.searchParams.set("sslrootcert", "relative.crt"); },
    (u: URL) => { u.searchParams.append("sslmode", "verify-full"); },
    (u: URL) => { u.searchParams.set("host", "/tmp"); },
  ]) {
    const wrong = new URL(url);
    change(wrong);
    assert.throws(() => managedOwnerUrl({ ...environment, UNLINKED_MANAGED_OWNER_URL: wrong.href }),
      (error: Error) => /must match/.test(error.message) && !error.message.includes(wrong.href));
  }
  assert.throws(() => managedOwnerUrl({ ...environment, UNLINKED_DATABASE_REHEARSAL: "fixture" }), /must match/);
  assert.throws(() => managedOwnerUrl({ ...environment, UNLINKED_MANAGED_PROJECT_REF: "" }), /must match/);
});

test("managed migration manifest matches the 68 approved files", () => {
  assert.equal(approvedManagedMigrations({ verifyHistoricalBaseline: true }).length, 68);
  assert.throws(() => approvedManagedMigrations(), /approved 68-migration manifest/);
});
