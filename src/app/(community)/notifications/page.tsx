import Link from "next/link";
import { headers } from "next/headers";
import { AccountAccessError, currentPublicProfile } from "@/server/auth/identity";
import { Inbox } from "./inbox";

export const metadata = { title: "Notifications · Unlink", robots: { index: false, follow: false } };

export default async function Notifications() {
  const requestHeaders = await headers();
  let profile;
  try { profile = await currentPublicProfile(requestHeaders); }
  catch (error) {
    if (error instanceof AccountAccessError && error.status === 401) {
      return <><h1>Notifications</h1><p><Link href="/sign-in">Sign in</Link> to see your discussion updates.</p></>;
    }
    throw error;
  }
  if (!profile) return <><h1>Notifications</h1><p><Link href="/onboarding">Choose a username</Link> to follow discussions.</p></>;
  return <>
    <h1>Notifications</h1>
    <Inbox key={profile.id} profileId={profile.id}/>
  </>;
}
