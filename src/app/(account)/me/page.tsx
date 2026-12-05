import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccountAccessError, currentPublicProfile } from "../../../server/auth/identity";
import { requireModerator } from "@/server/community/safety";
import { SignOutButtons } from "../account-forms";
import styles from "../account.module.css";
export default async function Me() {
  let profile;
  try { profile = await currentPublicProfile(await headers()); }
  catch (error) {
    if (error instanceof AccountAccessError && error.status === 401) redirect("/sign-in");
    return <><h1>Your space is taking a moment.</h1><p>Account services are temporarily unavailable. Please try again shortly.</p></>;
  }
  if (!profile) redirect("/onboarding");
  let moderator = false;
  try { await requireModerator(await headers()); moderator = true; } catch { /* Optional link; dashboard reauthorizes every request. */ }
  return <><h1>@{profile.username}</h1><p>You’re signed in as <strong>{profile.username}</strong>.</p>
    <div className={styles.links}><Link href={`/u/${profile.username.toLowerCase()}`}>Your public profile</Link><Link href="/settings/profile">Edit public profile</Link><Link href="/settings/account">Account settings</Link></div>
    <section className={styles.section} aria-labelledby="discovery-heading"><h2 id="discovery-heading">Find conversations</h2><p className={styles.small}>Find Rooms by field or add private interests.</p><div className={styles.links}><Link href="/rooms">Browse Rooms</Link><Link href="/settings/interests" prefetch={false}>Choose private interests</Link></div></section>
    <section className={styles.section} aria-labelledby="activity-heading"><h2 id="activity-heading">Your community activity</h2><div className={styles.links}><Link href="/my-posts">Your posts and replies</Link><Link href="/saved">Saved posts</Link>{moderator && <Link href="/moderation">Moderation</Link>}</div><p className={styles.small}>Insider contributions stay in your private Insider history.</p></section>
    <section className={styles.section} aria-labelledby="sessions-heading"><h2 id="sessions-heading">Sessions</h2><SignOutButtons/></section></>;
}
