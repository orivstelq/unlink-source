export type RetentionResult = {
  status: "completed" | "busy" | "failed"; target: "development" | "test"; dryRun: boolean;
  scope: "all" | "receipts"; startedAt: string; finishedAt: string; durationMs: number;
  batches: number; counts: Record<string, number>; bounded: boolean;
};
export type RetentionStatus = { version: 1; target: "development" | "test"; lastRun: RetentionResult; lastApplyRun: RetentionResult | null; lastApplySuccess: string | null; lastPreviewSuccess: string | null };
export function nextRetentionStatus(previous: RetentionStatus | undefined, result: RetentionResult): RetentionStatus {
  if (previous && (previous.version !== 1 || previous.target !== result.target)) throw new Error("Wrong status target");
  return { version: 1, target: result.target, lastRun: result,
    lastApplyRun: !result.dryRun ? result : previous?.lastApplyRun ?? null,
    lastApplySuccess: result.status === "completed" && !result.dryRun ? result.finishedAt : previous?.lastApplySuccess ?? null,
    lastPreviewSuccess: result.status === "completed" && result.dryRun ? result.finishedAt : previous?.lastPreviewSuccess ?? null };
}
export function retentionHealth(status: RetentionStatus | undefined, target: "development" | "test", maxAgeSeconds: number, now = Date.now()) {
  if (!status || status.version !== 1 || status.target !== target || !Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 60 || maxAgeSeconds > 604800) return "unknown";
  const success = status.lastApplySuccess ? Date.parse(status.lastApplySuccess) : NaN;
  if (!Number.isFinite(success) || success > now || now - success > maxAgeSeconds * 1000) return "missed";
  return status.lastApplyRun?.status === "completed" ? "healthy" : "failed";
}
