import { runRetentionCli } from "./retention-runner";
await runRetentionCli(process.argv.slice(2), "receipts");
