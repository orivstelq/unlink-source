import { spawn } from "node:child_process";
const run = process.env.UNLINKED_E2E_RUN_ID;
if (!run || !/^[0-9a-f-]{36}$/.test(run)) throw new Error("Isolated browser runner required");
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", process.env.UNLINKED_E2E_PORT!], {
  env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", UNLINKED_HTTP_TEST_RUN_ID: run,
    UNLINKED_DATABASE_TARGET: "test", AUTH_BASE_URL: `http://127.0.0.1:${process.env.UNLINKED_E2E_PORT}`,
    AUTH_MAIL_TRANSPORT: "capture", AUTH_EMAIL_FROM: "Unlinked <fixture@unlinked.example>", AUTH_TRUSTED_IP_HEADER: "" },
  stdio: "ignore",
});
process.once("SIGTERM", () => server.kill("SIGTERM")); process.once("SIGINT", () => server.kill("SIGTERM"));
server.once("exit", (code) => { process.exitCode = code ?? 1; });
