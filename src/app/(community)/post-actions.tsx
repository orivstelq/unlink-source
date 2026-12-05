"use client";
import Link from "next/link";
import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { REPORT_REASONS, reportInput } from "@/lib/moderation-policy";
import type { Viewer } from "./community-controls";
import styles from "./community.module.css";
import reading from "./reading.module.css";
export function PostActions({ postId, canDelete, viewer, reportable = true, kind = "post", hasImages=false,hasVideo=false,compact=false }: {hasImages?:boolean;hasVideo?:boolean;compact?:boolean; postId: string; canDelete: boolean; viewer: Viewer; reportable?: boolean; kind?: "post" | "reply" }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const busy = useRef(false);
  const id = useId();
  const [mode, setMode] = useState<"report" | "delete">("report");
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [message, setMessage] = useState("");
  function open(next: typeof mode, button: HTMLButtonElement) {
    opener.current = button; setMode(next); setMessage(""); setDone(false);
    dialog.current?.showModal();
    requestAnimationFrame(() => {
      const modal=dialog.current,focused=document.activeElement;
      // Native dialog focus or a user's Tab/click takes precedence over late frame work.
      if(modal?.open&&(focused===document.body||focused===modal||focused===button))modal.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    });
  }
  function close() {
    dialog.current?.close();
    if (done && mode === "delete") { router.refresh(); document.getElementById("feed-heading")?.focus(); }
    else opener.current?.focus();
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy.current) return;
    const data = new FormData(event.currentTarget);
    let input: Record<string, unknown> = {};
    try { if (mode === "report") input = reportInput({ reason: data.get("reason"), explanation: data.get("explanation") }); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Check your report."); requestAnimationFrame(() => notice.current?.focus()); return; }
    // Empty explanations are omitted, preserving the validated optional-field contract.
    if ("explanation" in input && input.explanation === null) delete input.explanation;
    busy.current = true; setPending(true); setMessage("");
    try {
      const response = await fetch(`/api/${kind === "reply" ? "replies" : "posts"}/${postId}${mode === "report" ? "/reports" : ""}`, { method: mode === "report" ? "POST" : "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal: AbortSignal.timeout(20000) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "The request could not be completed.");
      setDone(true); setMessage(mode === "report" ? "Your report was received. It does not automatically hide the post." : "Removed from public feeds. The primary post text has been redacted; limited records and retained backups may remain.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Please try again."); }
    finally { busy.current = false; setPending(false); requestAnimationFrame(() => notice.current?.focus()); }
  }
  return <>
    <div className={compact?reading.inlineControls:styles.tools}>
      {reportable && (viewer === "member" ? <button className={compact?reading.flatButton:`${styles.button} ${styles.secondary}`} onClick={(event) => open("report", event.currentTarget)}>Report</button> : !compact&&viewer === "guest" ? <Link href="/sign-in">Sign in to report</Link> : !compact&&viewer === "onboarding" ? <Link href="/onboarding">Choose a username to report</Link> : null)}
      {canDelete && <button className={compact?reading.flatButton:`${styles.button} ${styles.secondary}`} aria-label={`Delete your ${kind}`} onClick={(event) => open("delete", event.currentTarget)}>{compact?"Delete":`Delete your ${kind}`}</button>}
    </div>
    <dialog className={styles.dialog} ref={dialog} aria-labelledby={`${id}-title`} aria-describedby={`${id}-policy`} onCancel={(event) => { event.preventDefault(); if (!pending) close(); }}>
      <h2 id={`${id}-title`}>{mode === "report" ? `Report this ${kind}` : `Delete your ${kind}?`}</h2>
      <p id={`${id}-policy`}>{mode === "report" ? "Moderators can read your explanation. Your account identity is not shown to them. Avoid including private contact details or credentials." : kind === "reply" ? "Your reply text will be redacted. Other people’s replies remain, with an unavailable-parent marker. Minimal moderation records and backups may remain. This cannot be undone." : "The post and its thread will disappear from public views. Your text is redacted; other people’s replies remain under the closed-thread retention policy. Limited records and backups may remain. This cannot be undone."}</p>
      {(hasImages||hasVideo)&&<p>{hasVideo?mode==='report'?'This report covers the whole post, including every image, video and transcript. Mention the attachment number in your explanation if helpful.':'Attachments become unavailable immediately. Stored media bytes are queued for cleanup; backups and external copies may remain.':mode==='report'?'This report covers the whole post, including every image. Mention the image number in your explanation if helpful.':'Images become unavailable immediately. Stored image bytes are queued for cleanup; backups and external copies may remain.'}</p>}
      {!done && <form onSubmit={submit} aria-busy={pending}>
        {mode === "report" && <><label htmlFor={`${id}-reason`}>Reason</label><select id={`${id}-reason`} name="reason" required disabled={pending} data-initial-focus>{Object.entries(REPORT_REASONS).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select><label htmlFor={`${id}-explanation`}>Explanation (optional)</label><textarea id={`${id}-explanation`} name="explanation" disabled={pending} aria-describedby={`${id}-limit`}/><small id={`${id}-limit`}>Up to 1,000 characters.</small></>}
        <div className={styles.tools}><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={pending} onClick={close} data-initial-focus={mode === "delete" ? true : undefined}>Cancel</button><button className={styles.button} disabled={pending}>{pending ? "Saving…" : mode === "report" ? "Submit report" : hasVideo?'Delete post and attachments':hasImages?"Delete post and images":`Delete ${kind} text`}</button></div>
      </form>}
      <p ref={notice} tabIndex={-1} role={done ? "status" : "alert"}>{message}</p>
      {done && <button className={styles.button} onClick={close}>Done</button>}
    </dialog>
  </>;
}
