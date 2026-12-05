import type { NextConfig } from "next";
const artifact = process.env.UNLINKED_ARTIFACT_BUILD;
if (artifact && artifact !== "standalone") throw new Error("Unsupported artifact build profile");
const config: NextConfig = {
  output: artifact === "standalone" ? "standalone" : undefined,
  // Turbopack externalizes this runtime behind an alias omitted from its trace.
  outputFileTracingIncludes: artifact ? { "/*": ["./.next/node_modules/@prisma/client-*/runtime/client.js"] } : undefined,
  // Local uploads, test mail and secrets are runtime data, never build assets.
  outputFileTracingExcludes: { "/*": ["./.tmp/**/*", "./.secrets/**/*", "./.env", "./.env.*", "./tests/**/*"] },
  // Optimizer caches must never bypass live media visibility checks.
  images: { localPatterns: [] },
  // The development badge overlaps mobile contribution controls in local rehearsals.
  devIndicators: false,
  // Rejected query strings can still contain private identifiers. Keep database audits.
  logging: { incomingRequests: false },
  async headers() {
    const siteHeaders = [{ key: "X-Frame-Options", value: "DENY" }];
    if (process.env.NODE_ENV === "production") {
      siteHeaders.push({ key: "Strict-Transport-Security", value: "max-age=31536000" });
    }
    return [
      { source: "/:path*", headers: siteHeaders },
      // Media responses carry their own sandbox CSP.
      { source: "/((?!api/|_next/).*)", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
      ...["/insider/:path*", "/api/insider/:path*"].map(source => ({
        source,
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      })),
    ];
  },
};
// HTTP tests must not share Next.js locks/output with a running developer server.
const run = process.env.UNLINKED_HTTP_TEST_RUN_ID;
if (run) {
  if (artifact) throw new Error("Artifact and HTTP development profiles are separate");
  if (process.env.NODE_ENV !== "development" || process.env.UNLINKED_DATABASE_TARGET !== "test" || !/^[0-9a-f-]{36}$/.test(run)) throw new Error("Invalid isolated HTTP test configuration");
  const directory = `.tmp/next-http-${run}`;
  config.distDir = `${directory}/next`;
  config.typescript = { tsconfigPath: `${directory}/tsconfig.json` };
}
export default config;
