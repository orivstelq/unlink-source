import Link from "next/link";
import { pulseDay } from "@/lib/engagement-policy";
import { PostInputError } from "@/lib/post-policy";
import { currentPublicProfile } from "@/server/auth/identity";
import { pulseSchedule } from "@/server/community/engagement";
import type { Search } from "../../feed-view";
import { moderatorHeaders } from "../access";
import styles from "../../engagement.module.css";
import { ScheduleForm } from "./schedule-form";

export const metadata = { title: "Daily Pulse schedule · Unlink", robots: { index: false, follow: false } };

export default async function PulseManagement({ searchParams }: { searchParams: Search }) {
  const requestHeaders = await moderatorHeaders();
  const profile = await currentPublicProfile(requestHeaders);
  if (!profile) return <><h1>Daily Pulse schedule</h1><p>Moderator profile is unavailable.</p></>;
  const search = await searchParams;
  let before: string | null = null;
  try {
    if (Object.keys(search).some(key => key !== "before")) throw new PostInputError();
    if (search.before !== undefined) before = pulseDay(search.before);
  } catch (error) {
    if (!(error instanceof PostInputError)) throw error;
    return <><h1>Daily Pulse schedule</h1><Link href="/moderation/pulse">Open the schedule</Link></>;
  }
  const { polls, next } = await pulseSchedule(requestHeaders, before);
  const today = new Date().toISOString().slice(0, 10);
  return <div className={styles.page}>
    <div className={styles.header}><h1>Daily Pulse schedule</h1><Link href="/moderation">Moderation</Link></div>
    <p className={styles.intro}>Schedule one question per UTC day. Polls can be edited before they open and withdrawn at any time.</p>
    {!before && <section className={styles.poll} aria-labelledby="schedule-new">
      <h2 id="schedule-new">Schedule a poll</h2>
      <p>Choose questions that people in several professions can answer.</p>
      <ScheduleForm today={today} profileId={profile.id}/>
    </section>}
    <section aria-labelledby="poll-schedule">
      <h2 id="poll-schedule">Scheduled and previous polls</h2>
      {polls.length ? polls.map(poll => <article className={styles.poll} key={poll.day}>
        <time className={styles.label} dateTime={poll.day}>{poll.day} UTC</time>
        <h3>{poll.question}</h3>
        <ul>{poll.options.map(option => <li key={option}>{option}</li>)}</ul>
        <ScheduleForm key={`${profile.id}:${poll.version}`} poll={poll} today={today} profileId={profile.id}/>
      </article>) : <p>No polls in this view.</p>}
      {next && <Link className={styles.button} href={`/moderation/pulse?before=${next}`}>Older polls</Link>}
    </section>
  </div>;
}
