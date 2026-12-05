import Link from "next/link";
import { headers } from "next/headers";
import { pulseDay } from "@/lib/engagement-policy";
import { PostInputError } from "@/lib/post-policy";
import { AccountAccessError, currentPublicProfile } from "@/server/auth/identity";
import { pulsePolls } from "@/server/community/engagement";
import type { Search } from "../feed-view";
import styles from "../engagement.module.css";
import { PollCard } from "./poll-card";

export const metadata = { title: "Daily Pulse · Unlink", robots: { index: false, follow: false } };

export default async function PulsePage({ searchParams }: { searchParams: Search }) {
  const requestHeaders = await headers();
  let profile;
  try { profile = await currentPublicProfile(requestHeaders); }
  catch (error) {
    if (error instanceof AccountAccessError && error.status === 401) {
      return <><h1>Daily Pulse</h1><p><Link href="/sign-in">Sign in</Link> to see today’s poll and the archive.</p></>;
    }
    throw error;
  }
  if (!profile) return <><h1>Daily Pulse</h1><p><Link href="/onboarding">Choose a username</Link> to take part.</p></>;
  const search = await searchParams;
  const archive = search.archive === "1";
  let before: string | null = null;
  try {
    if (Object.keys(search).some(key => key !== "archive" && key !== "before") ||
        (search.archive !== undefined && !archive) || (!archive && search.before !== undefined)) throw new PostInputError();
    if (search.before !== undefined) before = pulseDay(search.before);
  } catch (error) {
    if (!(error instanceof PostInputError)) throw error;
    return <><h1>Daily Pulse</h1><p>That poll view is unavailable. <Link href="/pulse">Open today’s poll</Link>.</p></>;
  }
  const { polls, next } = await pulsePolls(requestHeaders, !archive, before);
  return <div className={styles.page}>
    <div className={styles.header}><h1>Daily Pulse</h1></div>
    <nav className={styles.tabs} aria-label="Daily Pulse views">
      <Link href="/pulse" aria-current={!archive ? "page" : undefined}>Today</Link>
      <Link href="/pulse?archive=1" aria-current={archive ? "page" : undefined}>Archive</Link>
    </nav>
    <p className={styles.intro}>{archive
      ? "Results are rounded and published only when enough members voted."
      : "One question across professions. Results appear after midnight UTC if enough members voted."}</p>
    {polls.length ? polls.map(poll => <PollCard key={`${profile.id}:${poll.id}`} poll={poll} profileId={profile.id}/>)
      : <p>{archive ? "There are no earlier polls in this view." : "No poll is scheduled for today."}</p>}
    {next && <Link className={styles.button} href={`/pulse?archive=1&before=${next}`}>Older polls</Link>}
  </div>;
}
