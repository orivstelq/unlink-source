import { defineConfig, devices } from "@playwright/test";
// Pinned Playwright 1.65 supports disabling automatic failure DOM snapshots.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
const run = process.env.UNLINKED_E2E_RUN_ID;
const port = process.env.UNLINKED_E2E_PORT;
if (!run || !/^[0-9a-f-]{36}$/.test(run) || !port || !/^\d{4,5}$/.test(port)) throw new Error("Use npm run test:e2e for an isolated server and synthetic fixtures");
export default defineConfig({
  testDir: "./tests/e2e", testMatch: "*.spec.ts", fullyParallel: false, workers: 1,
  forbidOnly: true, preserveOutput: "never", retries: 0, timeout: 120000, globalTimeout: 600000,
  expect: { timeout: 15000 }, outputDir: ".tmp/playwright-results",
  reporter: "./tests/e2e/reporter.ts",
  // Authentication secrets must never appear in traces, recordings or failure attachments.
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "off", screenshot: "off", video: "off", actionTimeout: 15000 },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-webkit", use: { ...devices["iPhone 13"] } },
    ...(process.env.UNLINKED_E2E_DESKTOP_WEBKIT === "1"
      ? [{ name: "desktop-webkit", use: { ...devices["Desktop Safari"] } }]
      : []),
  ],
  webServer: {
    command: "node --import tsx tests/e2e/server.ts", url: `http://127.0.0.1:${port}/sign-in`,
    reuseExistingServer: false, timeout: 120000, stdout: "ignore", stderr: "ignore",
  },
});
