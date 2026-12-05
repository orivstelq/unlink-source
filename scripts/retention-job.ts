import { open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { runRetention } from "./retention-runner";
import { nextRetentionStatus, retentionHealth, type RetentionStatus } from "../src/lib/retention-status";

let lock: string | undefined;
let temporary: string | undefined;
try {
  const args = process.argv.slice(2);
  const target = args[0];
  if (target !== "development" && target !== "test") throw new Error("Explicit target required");
  const statusFlags = args.filter((arg) => arg.startsWith("--status-file="));
  if (statusFlags.length !== 1) throw new Error("One private status file required");
  const path = resolve(statusFlags[0].slice("--status-file=".length));
  const local = relative(process.cwd(), path);
  if (!local.startsWith(`..${sep}`) && !local.startsWith(`.tmp${sep}`)) throw new Error("Keep status files outside Git");
  if (await realpath(dirname(path)) !== dirname(path) || ((await stat(dirname(path))).mode & 0o077) !== 0) throw new Error("Use an existing private nonsymlink status directory (0700)");
  let previous: RetentionStatus | undefined;
  try {
    const file = await open(path, "r");
    try { const metadata = await file.stat(); if (!metadata.isFile() || metadata.size > 65536 || metadata.mode & 0o077 || await realpath(path) !== path) throw new Error("Unsafe status file"); previous = JSON.parse(await file.readFile("utf8")) as RetentionStatus; } finally { await file.close(); }
  } catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
  if (previous && (previous.version !== 1 || previous.target !== target)) throw new Error("Status target mismatch");
  if (args.includes("--check")) {
    if (args.length !== 4 || args.filter((arg) => arg === "--check").length !== 1) throw new Error("Invalid check options");
    const raw = args.find((arg) => arg.startsWith("--max-age-seconds="))?.slice(18);
    if (!raw || !/^\d{2,6}$/.test(raw) || Number(raw) < 60 || Number(raw) > 604800) throw new Error("Check requires maximum age 60..604800 seconds");
    const health = retentionHealth(previous, target, Number(raw));
    console.log(JSON.stringify({ status: health, target, lastApplySuccess: previous?.lastApplySuccess ?? null })); process.exitCode = health === "healthy" ? 0 : 1;
  } else {
    const lockPath = `${path}.lock`;
    const handle = await open(lockPath, "wx", 0o600); lock = lockPath; await handle.close();
    const result = await runRetention(args.filter((arg) => !arg.startsWith("--status-file=")), "all");
    // Refresh after locking so two local jobs cannot overwrite last-success history.
    try { previous = JSON.parse(await readFile(path, "utf8")) as RetentionStatus; } catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
    const status = nextRetentionStatus(previous, result);
    temporary = `${path}.${randomUUID()}.tmp`;
    const file = await open(temporary, "wx", 0o600); try { await file.writeFile(JSON.stringify(status)); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path); temporary = undefined;
    console.log(JSON.stringify(result)); process.exitCode = result.status === "completed" ? 0 : result.status === "busy" ? 75 : 1;
  }
} catch (error) {
  const busy = error instanceof Error && "code" in error && error.code === "EEXIST";
  console.error(JSON.stringify({ status: busy ? "busy" : "failed", message: busy ? "Job lock exists; verify the previous process stopped before removing a stale local lock." : "Retention job failed; verify target, options, private status directory and restricted credentials. Earlier batches may have committed." })); process.exitCode = busy ? 75 : 1;
} finally { if (lock) await rm(lock, { force: true }); if (temporary) await rm(temporary, { force: true }); }
