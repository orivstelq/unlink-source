import "dotenv/config";
import {Client} from "pg";
import {databaseUrl} from "./database-env";
import {UUID_PATTERN} from "../src/lib/post-policy";
const[target,action,profile,reference,...extra]=process.argv.slice(2);
if((target!=="development"&&target!=="test")||!["grant","revoke"].includes(action)||!UUID_PATTERN.test(profile??"")||!/^[A-Z0-9][A-Z0-9-]{2,63}$/.test(reference??"")||extra.length)throw new Error("Usage: tsx scripts/manage-community-operators.ts development|test grant|revoke PUBLIC_PROFILE_UUID AUTHORIZATION-TICKET");
const db=new Client({connectionString:databaseUrl(target,"owner")});
try{await db.connect();await db.query("SELECT identity.set_community_operator($1,$2,$3)",[profile,action==="grant",reference]);console.log(`Audited community operator ${action} completed in ${target}; no moderator authority assigned.`);}
catch{throw new Error("Assignment failed. Verify authorized owner access, the confirmed existing account and the external human approval record.");}
finally{await db.end();}
