import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccountAccessError, currentPublicProfile } from "@/server/auth/identity";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { listPublicRooms } from "@/server/db/content";
import styles from "../../engagement.module.css";
import { StoryForm } from "./story-form";

export const metadata = { title: "Write a story · Unlink", robots: { index: false, follow: false } };

export default async function NewStory() {
  let profile;
  try { profile = await currentPublicProfile(await headers()); }
  catch (error) {
    if (error instanceof AccountAccessError && error.status === 401) redirect("/sign-in");
    throw error;
  }
  if (!profile) redirect("/onboarding");
  const rooms = await listPublicRooms(runtimeDatabaseTarget());
  return <div className={styles.page}>
    <div className={styles.header}><h1>Write a story</h1><Link href="/stories">Back to Stories</Link></div>
    <p className={styles.intro}>Stories are public under your username. Leave out identifying or confidential details.</p>
    {rooms.length ? <StoryForm key={profile.id} profileId={profile.id} rooms={rooms}/> : <p>No Rooms are open for new stories.</p>}
  </div>;
}
