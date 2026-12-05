import "dotenv/config";
import { Client } from "pg";
import { databaseUrl } from "./database-env";
import { UUID_PATTERN } from "../src/lib/post-policy";
const [target, action, profileId, reference, ...extra] = process.argv.slice(2);
if ((target !== "development" && target !== "test") || !["grant", "revoke"].includes(action) || !UUID_PATTERN.test(profileId ?? "") || !/^[A-Z0-9][A-Z0-9-]{2,63}$/.test(reference ?? "") || extra.length) throw new Error("Usage: npm run db:curator -- development|test grant|revoke PUBLIC_PROFILE_UUID AUTHORIZATION-TICKET");
const db = new Client({ connectionString: databaseUrl(target, "owner") });
try {
 await db.connect();
 await db.query("SELECT identity.set_company_curator($1::uuid,$2::boolean,$3::text)", [profileId, action === "grant", reference]);
 console.log(`Audited curator ${action} completed in Unlinked ${target}`);
} catch { throw new Error("Curator assignment failed. Verify owner authorization, confirmed existing account, target and ticket."); }
finally { await db.end(); }
