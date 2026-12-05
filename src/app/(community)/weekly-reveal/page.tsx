import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { PostInputError } from "@/lib/post-policy";
import { revealVisitOpen, revealWeek } from "@/lib/reveal-policy";
import { AccountAccessError, currentPublicProfile } from "@/server/auth/identity";
import { memberReveals } from "@/server/community/reveals";
import type { Search } from "../feed-view";
import { RevealDate, RevealSections } from "./reveal-view";
import { VisitButtons } from "./visit-buttons";
import styles from "./reveal.module.css";

export const metadata = { title: "Weekly Reveal · Unlink", robots: { index: false, follow: false } };

export default async function WeeklyRevealPage({ searchParams }: { searchParams: Search }) {
  const requestHeaders = await headers();
  const profile = await currentPublicProfile(requestHeaders).catch(error => {
    if (error instanceof AccountAccessError && error.status === 401) redirect("/sign-in");
    throw error;
  });
  if (!profile) redirect("/onboarding");

  const search = await searchParams;
  let week: string | null = null;
  let before: string | null = null;
  try {
    if (Object.keys(search).length > 1 || Object.keys(search).some(key => key !== "week" && key !== "before")) throw new PostInputError();
    if (search.week !== undefined) week = revealWeek(search.week);
    if (search.before !== undefined) before = revealWeek(search.before);
  } catch (error) {
    if (error instanceof PostInputError) notFound();
    throw error;
  }
  const { items, next } = await memberReveals(requestHeaders, { week, before });
  const issue = week ? items[0] : null;
  if (week && !issue) notFound();
  const today = new Date().toISOString().slice(0, 10);

  return <div className={styles.page}>
    <header className={styles.header}>
      <div><h1>Weekly Reveal</h1>{issue && <p>Week of <RevealDate week={issue.week}/></p>}</div>
      <Link href={issue ? "/weekly-reveal" : "/feed?view=discover"} prefetch={false}>{issue ? "Previous reveals" : "Discover"}</Link>
    </header>
    {issue ? <>
      <RevealSections reveal={issue}/>
      <VisitButtons key={`${profile.id}:${issue.week}`} week={issue.week} profileId={profile.id} open={revealVisitOpen(issue.releaseDay, today)}/>
    </> : <section className={styles.section} aria-label="Previous reveals">
      {items.length ? <ol className={styles.entries}>{items.map(item => <li key={item.week}>
        <Link href={`/weekly-reveal?week=${item.week}`} prefetch={false}>Week of <RevealDate week={item.week}/></Link>
      </li>)}</ol> : <p>No weekly reveals to show.</p>}
      {next && <Link rel="next" href={`/weekly-reveal?before=${next}`}>Older reveals</Link>}
    </section>}
  </div>;
}
