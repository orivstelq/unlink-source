import { rehearsalTlsUrl } from "./database-env";

export function restoreDatabaseUrl(value: string | undefined) {
  if (!value) throw new Error("Explicit restore owner connection required");
  const url = new URL(value);
  const database = url.pathname.slice(1);
  if (!/^unlinked_restore_drill_[a-f0-9]{12}$/.test(database) || !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || (process.env.UNLINKED_DATABASE_REHEARSAL !== undefined ? !rehearsalTlsUrl(url) : url.search !== "") || url.hash ||
    decodeURIComponent(url.username) !== `${database}_owner` || !url.password || url.password.includes("REPLACE_WITH")) throw new Error("Only an explicitly isolated local restore database and its restricted owner are accepted");
  return { connectionString: value, database };
}
