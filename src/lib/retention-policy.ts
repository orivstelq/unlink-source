export function retentionOptions(args: string[]) {
  const target = args[0] && !args[0].startsWith("--") ? args.shift() : "development";
  if (target !== "development" && target !== "test") throw new Error("Retention target must be development or test");
  let apply = false, limit = 1000, maxBatches = 1;
  const seen = new Set<string>();
  for (const value of args) {
    const [key, raw] = value.split("=");
    if (seen.has(key)) throw new Error("Duplicate retention option"); seen.add(key);
    if (value === "--apply") apply = true;
    else if (key === "--limit" && /^\d{1,4}$/.test(raw ?? "") && Number(raw) >= 1 && Number(raw) <= 1000) limit = Number(raw);
    else if (key === "--max-batches" && /^\d{1,3}$/.test(raw ?? "") && Number(raw) >= 1 && Number(raw) <= 100) maxBatches = Number(raw);
    else throw new Error("Use [development|test] [--apply] [--limit=1..1000] [--max-batches=1..100]");
  }
  return { target, apply, limit, maxBatches } as const;
}
