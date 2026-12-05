"use client";

import { useState } from "react";
import buttons from "../engagement.module.css";
import styles from "./reveal.module.css";

export function VisitButtons({ week, profileId, open }: { week: string; profileId: string; open: boolean }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);

  async function record(remove: boolean) {
    setPending(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/weekly-reveal/visit", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Unlinked-Profile": profileId },
        body: JSON.stringify({ week, remove }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error((await response.json()).message);
      setFeedback({ error: false, text: remove ? "Your counts for this issue were removed." : "This visit was counted for today." });
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : "Could not update your visit counts." });
    } finally { setPending(false); }
  }

  return <details className={styles.measurement}>
    <summary>Optional visit counts</summary>
    <p>Visits count only when you choose to include them. At most one visit counts per UTC day in the first week. Moderators see only grouped totals.</p>
    <div className={styles.actions}>
      {open && <button className={buttons.button} type="button" disabled={pending} onClick={() => void record(false)}>Count this visit</button>}
      <button className={buttons.button} type="button" disabled={pending} onClick={() => void record(true)}>Remove my counts for this issue</button>
    </div>
    <p role={feedback?.error ? "alert" : "status"} className={styles.feedback}>{feedback?.text}</p>
  </details>;
}
