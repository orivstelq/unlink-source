import { stagingPreflight } from "./staging-preflight-policy";

// Deliberately no dotenv, filesystem, database, provider, or network access.
if (process.argv.length !== 2) {
  console.error(JSON.stringify({ readiness: "NO_GO", error: "This offline check accepts no arguments; inject a sanitized app-only environment." }));
} else {
  console.log(JSON.stringify(stagingPreflight(process.env), null, 2));
}
process.exitCode = 1;
