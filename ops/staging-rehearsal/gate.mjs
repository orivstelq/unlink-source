import { stagingPreflight } from "../../scripts/staging-preflight-policy.ts";

// No start override: missing implementations/approvals cannot launch an application.
console.log(JSON.stringify(stagingPreflight(process.env)));
process.exitCode = 1;
