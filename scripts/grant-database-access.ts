import "dotenv/config";
import { Client } from "pg";
import { applyDatabaseGrants, applyManagedDatabaseGrants } from "./database-grants";
import { databaseUrl, type DatabaseTarget } from "./database-env";

const argument = process.argv[2];
if (argument === "managed") {
  if (process.argv.length !== 3) throw new Error("Unexpected managed grant arguments");
  await applyManagedDatabaseGrants();
  console.log("Applied the reviewed grants to the 11 managed runtime roles.");
  process.exit(0);
}
const targets: DatabaseTarget[] = [];
if (argument === undefined) targets.push("development", "test");
else if (argument === "development" || argument === "test") targets.push(argument);
else throw new Error("Grant target must be development or test");
for (const target of targets) {
  const connectionString = databaseUrl(target, "owner");
  const database = new URL(connectionString).pathname.slice(1);
  const client = new Client({ connectionString });
  try {
    await client.connect();
    await applyDatabaseGrants(client, database);
    console.log(`Applied restricted content, identity, authentication, onboarding, publishing, safety, and moderation grants in ${database}; professional verification remains owner-only`);
  } catch {
    throw new Error(`Grant setup failed in ${database}; verify migrations and the configured owner credentials`);
  } finally {
    await client.end();
  }
}
