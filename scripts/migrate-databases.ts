import "dotenv/config";
import { spawnSync } from "node:child_process";
import { databaseUrl } from "./database-env";
import { approvedManagedMigrations, connectManagedOwner, managedConnection, requireEmptyManagedDatabase, verifyManagedMigrations } from "./managed-database";
import { runManagedPrisma } from "./managed-prisma";

const target = process.argv[2] ?? "development";
if (target === "managed") {
  if (process.argv.length !== 3) throw new Error("Unexpected managed migration arguments");
  approvedManagedMigrations();
  const connection = managedConnection();
  const owner = await connectManagedOwner(connection);
  try {
    await requireEmptyManagedDatabase(owner);
    const status = await runManagedPrisma(connection, "status");
    if (!status.includes("Following migrations have not yet been applied:")) {
      throw new Error("Managed Prisma status did not confirm pending migrations");
    }
    console.log("Managed empty target, TLS, owner, project and checksum preflight passed.");
    console.log(await runManagedPrisma(connection, "deploy"));
    await verifyManagedMigrations(owner);
    console.log(await runManagedPrisma(connection, "diff"));
    console.log("All 68 managed migration checksums match and Prisma reports zero schema drift.");
  } finally {
    await owner.end();
  }
  process.exit(0);
}
if (target !== "development" && target !== "test") throw new Error("Migration target must be development or test");
const url = databaseUrl(target, "owner");
const result = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
  env: { ...process.env, MIGRATION_DATABASE_URL: url },
  stdio: "inherit",
});
if (result.error) throw new Error("Could not start the pinned local Prisma migration command");
process.exitCode = result.status ?? 1;
