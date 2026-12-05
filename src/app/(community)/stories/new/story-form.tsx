"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { STORY_CATEGORIES, storyInput } from "@/lib/engagement-policy";
import { UUID_PATTERN } from "@/lib/post-policy";
import type { PublicRoom } from "@/types/public";
import styles from "../../engagement.module.css";

export function StoryForm({ rooms, profileId }: { rooms: PublicRoom[]; profileId: string }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; failed?: boolean; postId?: string } | null>(null);
  const busy = useRef(false);
  const retry = useRef<{ body: string; id: string } | null>(null);
  const notice = useRef<HTMLParagraphElement>(null);

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    let body: string;
    try { body = JSON.stringify(storyInput(Object.fromEntries(data))); }
    catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Check your story.", failed: true });
      requestAnimationFrame(() => notice.current?.focus());
      return;
    }
    if (retry.current?.body !== body) retry.current = { body, id: crypto.randomUUID() };
    busy.current = true;
    setPending(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/stories", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": retry.current.id, "X-Unlinked-Profile": profileId },
        body, signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      if (!response.ok || typeof result.id !== "string" || !UUID_PATTERN.test(result.id)) {
        setFeedback({ text: result.message ?? "Your story could not be confirmed. Retry the same submission safely.", failed: true });
        return;
      }
      retry.current = null;
      form.reset();
      setFeedback({ text: "Story published.", postId: result.id });
    } catch { setFeedback({ text: "Your story could not be confirmed. Retry the same submission safely.", failed: true }); }
    finally {
      busy.current = false;
      setPending(false);
      requestAnimationFrame(() => notice.current?.focus());
    }
  }

  return <>
    <form className={styles.form} onSubmit={publish} aria-busy={pending}>
      <label>Room<select name="roomSlug" aria-label="Room" required disabled={pending}>{rooms.map(room => <option value={room.slug} key={room.id}>{room.name}</option>)}</select></label>
      <label>Category<select name="category" aria-label="Category" required defaultValue="" disabled={pending}>
        <option value="" disabled>Choose a category</option>
        {Object.entries(STORY_CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Title<input name="title" maxLength={100} required disabled={pending}/></label>
      <label>Story<textarea name="body" maxLength={1000} required disabled={pending} aria-describedby="story-limit"/></label>
      <p className={styles.muted} id="story-limit">Up to 1,000 characters.</p>
      <button className={styles.button} disabled={pending}>{pending ? "Publishing…" : "Publish story"}</button>
    </form>
    <p className={styles.feedback} ref={notice} tabIndex={-1} role={feedback?.failed ? "alert" : "status"}>{feedback?.text}
      {feedback?.postId && <> <Link href={`/posts/${feedback.postId}`}>Open discussion</Link> · <Link href="/stories">Back to Stories</Link></>}
    </p>
  </>;
}
