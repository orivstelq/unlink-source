import "dotenv/config";
import {cleanupImages} from "./media-cleanup";
import {cleanupVideos} from './process-videos';
import { Client } from "pg";
import { databaseUrl } from "./database-env";
import { retentionOptions } from "../src/lib/retention-policy";
import type { RetentionResult } from "../src/lib/retention-status";
export async function runRetention(args: string[], scope: "all" | "receipts"): Promise<RetentionResult> {
  const options = retentionOptions([...args]);
  const started = Date.now();
  const result: RetentionResult = { status: "failed", target: options.target, dryRun: !options.apply, scope,
    startedAt: new Date(started).toISOString(), finishedAt: "", durationMs: 0, batches: 0, counts: {}, bounded: false };
  const db = new Client({ connectionString: databaseUrl(options.target, "retention"), application_name: "unlinked-retention", connectionTimeoutMillis: 5000, statement_timeout: 30000, query_timeout: 35000 });
  try {
    await db.connect();
    // Hold a session lock across batch commits; the existing function also locks each batch.
    if (!(await db.query("SELECT pg_try_advisory_lock(1936617316,1701737589) AS locked")).rows[0].locked) { result.status = "busy"; return result; }
    if(scope==='all'&&!(await db.query("SELECT pg_try_advisory_lock(1936617316,1701737600) AS locked")).rows[0].locked){result.status='busy';return result;}
    for (let batch = 0; batch < (options.apply ? options.maxBatches : 1); batch++) {
      if (Date.now() - started >= 60000) { result.bounded = true; break; }
      await db.query(options.apply ? "BEGIN" : "BEGIN READ ONLY");
      try {
        const value = (await db.query("SELECT identity.run_retention($1,$2,$3) AS result", [options.limit, !options.apply, scope])).rows[0].result as { status: string; counts: Record<string, number> };
        if (value.status === "busy") { await db.query("ROLLBACK"); result.status = "busy"; return result; }
        await db.query("COMMIT"); result.batches++;
        for (const [key, count] of Object.entries(value.counts)) result.counts[key] = (result.counts[key] ?? 0) + count;
        let erasedImages=0;
        if(scope==='all'){
          const images=await cleanupImages(db,options.target,options.limit,!options.apply);
          erasedImages=images.erasedImageObjects+images.expiredImageReceipts;
          for(const [key,count] of Object.entries(images))result.counts[key]=(result.counts[key]??0)+count;
          if(images.erasedImageObjects>=options.limit||images.expiredImageReceipts>=options.limit)result.bounded=true;
          const videos=await cleanupVideos(db,options.target,options.limit,!options.apply);
          erasedImages+=videos.erasedVideoObjects+videos.expiredVideoRecords;
          for(const [key,count] of Object.entries(videos))result.counts[key]=(result.counts[key]??0)+count;
          if(videos.erasedVideoObjects>=options.limit||videos.expiredVideoRecords>=options.limit)result.bounded=true;
        }
        if (Object.values(value.counts).every((count) => count === 0)&&erasedImages===0) break;
        if (options.apply && batch + 1 === options.maxBatches) result.bounded = true;
      } catch (error) { await db.query("ROLLBACK"); throw error; }
    }
    result.status = "completed";
  } catch { result.status = "failed"; }
  finally { await db.end(); result.finishedAt = new Date().toISOString(); result.durationMs = Date.now() - started; }
  return result;
}
export async function runRetentionCli(args: string[], scope: "all" | "receipts") {
  try {
    const result = await runRetention(args, scope); console.log(JSON.stringify(result));
    process.exitCode = result.status === "completed" ? 0 : result.status === "busy" ? 75 : 1;
  } catch { console.error(JSON.stringify({ status: "failed", message: "Retention failed; verify options, restricted credentials, migrations and database availability. Completed batches remain committed; retry safely." })); process.exitCode = 1; }
}
