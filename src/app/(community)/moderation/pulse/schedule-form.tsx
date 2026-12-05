"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { PulseSchedule } from "@/lib/engagement-policy";
import styles from "../../engagement.module.css";

export function ScheduleForm({ poll, today, profileId }: { poll?: PulseSchedule; today: string; profileId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; failed?: boolean } | null>(null);
  const busy = useRef(false);
  const notice = useRef<HTMLParagraphElement>(null);

  async function send(data: object, success: string, form?: HTMLFormElement) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/pulse/manage", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Unlinked-Profile": profileId },
        body: JSON.stringify(data), signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        const result = await response.json();
        setFeedback({ text: result.message ?? "The schedule change could not be confirmed.", failed: true });
        return;
      }
      form?.reset();
      setConfirm(false);
      setFeedback({ text: success });
      router.refresh();
    } catch { setFeedback({ text: "The schedule change could not be confirmed. Reload before retrying.", failed: true }); }
    finally {
      busy.current = false;
      setPending(false);
      requestAnimationFrame(() => notice.current?.focus());
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const options = data.getAll("option").map(value => String(value).trim()).filter(Boolean);
    void send({
      action: "save", day: poll?.day ?? data.get("day"), question: data.get("question"),
      version: poll?.version ?? null, options,
    }, poll ? "Schedule updated." : "Poll scheduled.", poll ? undefined : form);
  }

  if (poll?.withdrawn) return <p className={styles.muted}>Withdrawn</p>;
  return <>
    {(!poll || poll.editable) && <form onSubmit={save} className={styles.form} aria-busy={pending}>
      {!poll && <label>Poll date (UTC)<input type="date" name="day" min={today} defaultValue={today} required disabled={pending}/></label>}
      <label>Question<input name="question" maxLength={160} required defaultValue={poll?.question} disabled={pending}/></label>
      {[0, 1, 2, 3].map(index => <label key={index}>Answer {index + 1}{index > 1 ? " (optional)" : ""}
        <input name="option" maxLength={70} required={index < 2} defaultValue={poll?.options[index]} disabled={pending}/>
      </label>)}
      <button className={styles.button} disabled={pending}>{poll ? "Save changes" : "Schedule poll"}</button>
    </form>}
    {poll && <div className={styles.actions}>
      {confirm ? <>
        <p>Remove this poll from all member views?</p>
        <button type="button" className={styles.button} disabled={pending}
          onClick={() => void send({ action: "withdraw", day: poll.day, version: poll.version }, "Poll withdrawn.")}>Confirm withdrawal</button>
        <button type="button" className={styles.button} disabled={pending} onClick={() => setConfirm(false)}>Keep poll</button>
      </> : <button type="button" className={styles.button} onClick={() => setConfirm(true)}>Withdraw poll</button>}
    </div>}
    <p className={styles.feedback} ref={notice} tabIndex={-1} role={feedback?.failed ? "alert" : "status"}>{feedback?.text}</p>
  </>;
}
