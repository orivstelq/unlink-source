import "server-only";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AccountAccessError } from "@/server/auth/identity";
import { CommunityError } from "@/server/community/errors";
import { requireModerator } from "@/server/community/safety";
export async function moderatorHeaders() {
  const requestHeaders = await headers();
  try { await requireModerator(requestHeaders); }
  catch (error) {
    if (error instanceof AccountAccessError && error.status === 401 || error instanceof CommunityError && error.status === 401) redirect("/sign-in");
    if (error instanceof CommunityError && error.status === 403) notFound();
    throw error;
  }
  return requestHeaders;
}
