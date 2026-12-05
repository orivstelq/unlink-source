import Link from "next/link";
import { notFound } from "next/navigation";
import { closedRevealWeek, revealWeek } from "@/lib/reveal-policy";
import { PostInputError } from "@/lib/post-policy";
import { currentPublicProfile } from "@/server/auth/identity";
import { moderatorRevealMetrics, moderatorRevealSources, moderatorReveals } from "@/server/community/reveals";
import type { Search } from "../../feed-view";
import { RevealDate, RevealSections } from "../../weekly-reveal/reveal-view";
import styles from "../../weekly-reveal/reveal.module.css";
import buttons from "../../engagement.module.css";
import { moderatorHeaders } from "../access";
import { RevealEditor } from "./editor";

const path = "/moderation/weekly-reveal";
export const metadata = { title: "Manage Weekly Reveal · Unlink", robots: { index: false, follow: false } };

export default async function RevealModeration({ searchParams }: { searchParams: Search }) {
  const headers = await moderatorHeaders();
  const profile = await currentPublicProfile(headers);
  if (!profile) notFound();

  const search = await searchParams;
  let week: string | null = null;
  let before: string | null = null;
  try {
    if (Object.keys(search).length > 1 || Object.keys(search).some(key => key !== "week" && key !== "before")) throw new PostInputError("Choose one coverage week or an archive page.");
    if (search.week !== undefined) week = revealWeek(search.week);
    if (search.before !== undefined) before = revealWeek(search.before);
  } catch (error) {
    if (error instanceof PostInputError) return <><h1>Weekly Reveal moderation</h1><p role="alert">{error.message}</p><Link href={path}>Choose another week</Link></>;
    throw error;
  }
  const { items, next } = await moderatorReveals(headers, { week, before });
  const draft = week ? items[0] : undefined;
  const candidates = week && (!draft || draft.status === "draft" || draft.status === "approved") ? await moderatorRevealSources(headers, week) : [];
  const counts = week && draft?.status === "published" ? await moderatorRevealMetrics(headers, week) : undefined;
  const metrics = counts ? [
    ["Visit volunteers", counts.volunteers === null ? null : `${counts.volunteers}–${counts.volunteers + 4}`],
    ["Volunteers who returned on another UTC day", counts.return_share === null ? null : `About ${counts.return_share}%`],
    ["Members who posted, replied or voted in a selected poll", counts.participants === null ? null : `${counts.participants}–${counts.participants + 4}`],
    ["Discussions with three or more distinct repliers", counts.meaningful_discussions === null ? null : `${counts.meaningful_discussions}–${counts.meaningful_discussions + 4}`],
    ["Resolved outcomes", counts.resolved_outcomes === null ? null : `${counts.resolved_outcomes}–${counts.resolved_outcomes + 4}`],
  ].filter(([, value]) => value !== null) : [];
  const today = new Date().toISOString().slice(0, 10);
  const status = draft?.status === "published" ? (draft.releaseDay > today ? "Publication scheduled" : "Published")
    : draft?.status === "approved" ? "Approved" : draft?.status === "withdrawn" ? "Withdrawn" : "Draft";

  return <div className={styles.page}>
    <header className={styles.header}><h1>Weekly Reveal moderation</h1><Link href={week ? path : "/moderation"}>{week ? "All issues" : "Moderation"}</Link></header>
    {week ? <>
      <section className={styles.section} aria-labelledby="reveal-edit-heading">
        <h2 id="reveal-edit-heading">Week of <RevealDate week={week}/></h2>
        <p role="status">{status}{draft && <> · Release date <RevealDate week={draft.releaseDay}/> UTC</>}</p>
        {draft && draft.status !== "withdrawn" && draft.sourceCount !== draft.items.length &&
          <p role="alert">{draft.status === "published"
            ? "Some selected sources changed or became unavailable and are omitted from the issue."
            : "Some selected sources changed or became unavailable. Review and save a revised selection before approval."}</p>}
        {draft && draft.status !== "withdrawn" && <div aria-label="Member preview" role="region">
          <p className={styles.hint}>Member preview</p>
          <RevealSections reveal={draft}/>
        </div>}
        <RevealEditor key={`${profile.id}:${week}:${draft?.version ?? -1}`} week={week} draft={draft} candidates={candidates} profileId={profile.id}/>
      </section>
      {metrics.length !== 0 && <section className={styles.section} aria-labelledby="reveal-counts">
        <h2 id="reveal-counts">Grouped engagement</h2>
        <dl className={styles.metrics}>{metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </section>}
    </> : <>
      <form action={path} className={styles.actions}>
        <label className={styles.field}>Coverage week starting Monday (UTC)
          <input className={buttons.button} type="date" name="week" required defaultValue={closedRevealWeek(new Date())}/>
        </label>
        <button className={buttons.button}>Open week</button>
      </form>
      <section className={styles.section} aria-label="Previous and scheduled issues">
        {items.length ? <ol className={styles.entries}>{items.map(issue => <li key={issue.week}>
          <Link href={`${path}?week=${issue.week}`} prefetch={false}>Week of <RevealDate week={issue.week}/></Link>
        </li>)}</ol> : <p>No weekly issues yet.</p>}
        {next && <Link rel="next" href={`${path}?before=${next}`}>Older issues</Link>}
      </section>
    </>}
  </div>;
}
