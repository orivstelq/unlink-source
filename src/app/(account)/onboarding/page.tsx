import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccountAccessError, currentPublicProfile } from "../../../server/auth/identity";
import { AccountForm } from "../account-forms";
export default async function Onboarding() {
  let profile;
  try { profile = await currentPublicProfile(await headers()); }
  catch (error) {
    if (error instanceof AccountAccessError && error.status === 401) redirect("/sign-in");
    return <><h1>Your space is taking a moment.</h1><p>Account services are temporarily unavailable. Please try again shortly.</p></>;
  }
  if (profile) redirect("/me");
  return <><h1>Choose a public username</h1><p>This name appears on your public profile and posts.</p><AccountForm kind="onboarding"/><p><Link href="/settings/account">Account settings and deletion</Link></p></>;
}
