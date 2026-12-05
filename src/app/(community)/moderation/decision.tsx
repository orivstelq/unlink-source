"use client";
import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { ModerationAction } from "@/lib/moderation-policy";
import type { ModerationReview } from "@/types/moderation";
import styles from "../sensitive.module.css";
export function ReviewDecisions({ post, reports }: ModerationReview) {
  const router = useRouter(); const id = useId();
  const dialog = useRef<HTMLDialogElement>(null); const opener = useRef<HTMLButtonElement>(null); const notice = useRef<HTMLParagraphElement>(null); const status = useRef<HTMLParagraphElement>(null); const busy = useRef(false);
  const [decision, setDecision] = useState<{ action: ModerationAction; version: number; reportId?: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false); const [message, setMessage] = useState("");
  function choose(action: ModerationAction, button: HTMLButtonElement, reportId?: string) {
    opener.current = button; setOpen(true); setDecision({ action, version: post.version, ...(reportId ? { reportId } : {}) }); setMessage(""); dialog.current?.showModal();
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>("[data-cancel]")?.focus());
  }
  function close() { setOpen(false); dialog.current?.close(); opener.current?.focus(); }
  async function confirm() {
    if (!decision || busy.current) return; busy.current = true; setPending(true);
    try {
      const response = await fetch(`/api/moderation/posts/${post.id}/actions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(decision), signal: AbortSignal.timeout(20000) });
      const result = await response.json(); if (!response.ok) throw new Error(result.message ?? "Action could not be saved.");
      close(); setMessage("Decision saved in the action history."); router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Please retry."); }
    finally { busy.current = false; setPending(false); requestAnimationFrame(() => (dialog.current?.open ? notice.current : status.current)?.focus()); }
  }
  return <section aria-label="Moderation decisions"><h2>Decision</h2>
    {post.purgedAt ? <p>Post text has been removed and cannot be restored.</p> : <div className={styles.tools}><button className={styles.button} onClick={(event) => choose(post.hiddenAt ? "restore" : "hide", event.currentTarget)}>{post.hiddenAt ? "Restore post" : "Hide post"}</button></div>}
    {!post.purgedAt && reports.filter((r) => r.status === "pending").map((r) => <p key={r.id}><button className={`${styles.button} ${styles.secondary}`} onClick={(event) => choose("dismiss", event.currentTarget, r.id)}>Dismiss report {r.id.slice(0, 8)}</button></p>)}
    <p ref={status} tabIndex={-1} role="status">{!open ? message : ""}</p>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={`${id}-title`} onCancel={(event) => { event.preventDefault(); if (!pending) close(); }}>
      <h2 id={`${id}-title`}>Confirm {decision?.action}</h2><p>{decision?.action === "hide" ? "This removes the post from public feeds. Text remains available for review until restored, author-deleted, or purged under retention policy." : decision?.action === "restore" ? "This returns retained content to open-Room public feeds. It does not reopen resolved reports." : "This resolves the selected report without changing post visibility."}</p>
      <div className={styles.tools}><button className={`${styles.button} ${styles.secondary}`} disabled={pending} onClick={close} data-cancel>Cancel</button><button className={styles.button} disabled={pending} onClick={confirm}>{pending ? "Saving…" : "Confirm decision"}</button></div>
      <p ref={notice} role="alert" tabIndex={-1}>{message}</p>
    </dialog>
  </section>;
}
