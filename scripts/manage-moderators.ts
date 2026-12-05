import "dotenv/config";
import { Client } from "pg";
import { databaseUrl } from "./database-env";
import { UUID_PATTERN } from "../src/lib/post-policy";
const [target, action, profileId, reference, ...extra] = process.argv.slice(2);
if ((target !== "development" && target !== "test") || !["grant", "revoke"].includes(action) || !UUID_PATTERN.test(profileId ?? "") || !/^[A-Z0-9][A-Z0-9-]{2,63}$/.test(reference ?? "") || extra.length) {
  throw new Error("Usage: npm run db:moderator -- development|test grant|revoke PUBLIC_PROFILE_UUID REVIEW-TICKET");
}
const db = new Client({ connectionString: databaseUrl(target, "owner") });
try {
  await db.connect();
  await db.query("SELECT identity.set_moderator($1::uuid,$2::boolean,$3::text)", [profileId, action === "grant", reference]);
  console.log(`Audited moderator ${action} completed in Unlinked ${target}`);
} catch { throw new Error("Moderator assignment failed; verify the owner connection, target profile, and review reference"); }
finally { await db.end(); }
