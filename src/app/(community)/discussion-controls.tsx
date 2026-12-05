"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { LOOP_LABELS, discussionInput, type OpenLoop } from "@/lib/discussion-policy";
import controls from "./engagement.module.css";
import styles from "./discussion.module.css";

async function submitDiscussion(id: string, profileId: string, body: Record<string, unknown>) {
  const response = await fetch(`/api/posts/${id}/loop`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Unlinked-Profile": profileId },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const result = await response.json();
    throw new Error(result.message ?? "The discussion change could not be confirmed.");
  }
  return response.json() as Promise<{ version?: number }>;
}

export function FollowDiscussion({ id, profileId, following }: { id: string; profileId: string; following: boolean }) {
  const [active, setActive] = useState(following);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const busy = useRef(false);

  async function change() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFeedback("");
    try {
      await submitDiscussion(id, profileId, { action: "follow", following: !active });
      setActive(!active);
      setFeedback(active ? "Discussion unfollowed." : "Following. Outcome updates will appear in Notifications.");
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not change this follow.");
    } finally { busy.current = false; setPending(false); }
  }
  return <div className={styles.row}>
    <button type="button" className={controls.button} disabled={pending} aria-pressed={active} onClick={change}>Follow discussion</button>
    <span className={styles.feedback} role="status">{feedback}</span>
  </div>;
}

export function LoopEditor({ id, profileId, loop, crossroads }: { id: string; profileId: string; loop: OpenLoop | null; crossroads: boolean }) {
  const router = useRouter();
  const [state, setState] = useState(loop?.state ?? "pending");
  const [expanded, setExpanded] = useState(false);
  const editorId = useId();
  const [note, setNote] = useState(loop?.note ?? "");
  const [version, setVersion] = useState(loop?.version ?? 0);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; failed?: boolean } | null>(null);
  const busy = useRef(false);
  const notice = useRef<HTMLParagraphElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const body = { action: "update", version, state, note: state === "pending" ? "" : note };
    busy.current = true;
    setPending(true);
    setFeedback(null);
    try {
      discussionInput(body);
      const result = await submitDiscussion(id, profileId, body);
      // Identical submissions are safe. Reload canonical state after a successful save.
      if (typeof result.version === "number") setVersion(result.version);
      setFeedback({ text: "Discussion status saved." });
      router.refresh();
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "Could not save the discussion status.", failed: true });
    } finally {
      busy.current = false;
      setPending(false);
      requestAnimationFrame(() => notice.current?.focus());
    }
  }

  return <div>
    <button type="button" className={controls.button} aria-expanded={expanded} aria-controls={editorId} onClick={() => setExpanded(!expanded)}>
      {crossroads ? "Mark this decision as pending" : loop ? "Edit follow-up" : "Add a follow-up"}
    </button>
    <div id={editorId}>{expanded && <form className={styles.form} onSubmit={submit} aria-busy={pending}>
      {crossroads ? <p className={styles.meta}>Publish your outcome from the existing Crossroads editor.</p> : <>
        <label>Discussion status<select aria-label="Discussion status" disabled={pending} value={state} onChange={event => setState(event.target.value as OpenLoop["state"])}>
          {Object.entries(LOOP_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        {state !== "pending" && <label>Follow-up (optional)<textarea name="note" maxLength={1000} value={note} onChange={event => setNote(event.target.value)} disabled={pending}/></label>}
        <p className={styles.meta}>Follow-ups are public. Avoid identifying or confidential details.</p>
      </>}
      <button className={controls.button} disabled={pending}>{crossroads ? "Mark pending" : "Save follow-up"}</button>
    </form>}</div>
    <p className={styles.feedback} ref={notice} tabIndex={-1} role={feedback?.failed ? "alert" : "status"}>{feedback?.text}</p>
  </div>;
}

export function MarkDiscussionRead({ id, profileId, version, unread, onRead }: {
  id: string; profileId: string; version: number; unread: boolean; onRead: () => Promise<unknown>;
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [marked, setMarked] = useState(false);
  const notice = useRef<HTMLSpanElement>(null);
  async function mark() {
    setPending(true);
    setFailed(false);
    try {
      await submitDiscussion(id, profileId, { action: "read", version });
      setMarked(true);
      requestAnimationFrame(() => notice.current?.focus());
      await onRead();
    } catch { setFailed(true); }
    finally { setPending(false); }
  }
  return <div className={styles.row}>
    {unread && !marked && <button type="button" className={controls.button} onClick={mark} disabled={pending}>Mark as read</button>}
    {marked && <span ref={notice} tabIndex={-1} role="status">Marked as read.</span>}
    {failed && <span role="alert">Could not mark this notification as read.</span>}
  </div>;
}
