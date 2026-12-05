import { authSettings } from "@/lib/auth-policy";
import { json } from "@/server/auth/http";
import { getAuthDatabase, getContentDatabase } from "@/server/db/clients";
import { managedRuntimeConnection, managedRuntimeRoles } from "../../../../scripts/database-env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { target } = authSettings(process.env);
    if (target === "managed") {
      for (const role of managedRuntimeRoles) managedRuntimeConnection(role);
    }
    const [content, auth] = await Promise.all([getContentDatabase(target), getAuthDatabase(target)]);
    await Promise.all([
      content.$queryRaw`SELECT 1 FROM community.rooms LIMIT 0`,
      auth.$queryRaw`SELECT 1 FROM identity.auth_sessions LIMIT 0`,
    ]);
    return json({ status: "ready" });
  } catch {
    return json({ status: "unavailable" }, 503);
  }
}
