import Link from "next/link";
import { memberReveals } from "@/server/community/reveals";
import { AccountAccessError } from "@/server/auth/identity";
import { CommunityError } from "@/server/community/errors";
import { RevealDate } from "./reveal-view";
import styles from "./reveal.module.css";

export async function RevealTeaser({ requestHeaders }: { requestHeaders: Headers }) {
  let issue;
  try { [issue] = (await memberReveals(requestHeaders, { latest: true })).items; }
  catch (error) {
    if (error instanceof CommunityError || error instanceof AccountAccessError) return null;
    throw error;
  }
  if (!issue) return null;
  return <section className={styles.teaser} aria-labelledby="reveal-teaser">
    <h2 id="reveal-teaser"><Link href={`/weekly-reveal?week=${issue.week}`} prefetch={false}>Weekly Reveal</Link></h2>
    <p>Week of <RevealDate week={issue.week}/></p>
  </section>;
}
