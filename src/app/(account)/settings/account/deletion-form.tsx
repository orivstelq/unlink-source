"use client";
import Link from "next/link";
import {clearInterviewRecovery} from "@/lib/interview-recovery-client";
import { useEffect, useRef, useState } from "react";
import { deletionInput } from "@/lib/account-lifecycle-policy";
import styles from "../../account.module.css";
export function AccountDeletionForm() {
  const dialog = useRef<HTMLDialogElement>(null); const opener = useRef<HTMLButtonElement>(null); const notice = useRef<HTMLParagraphElement>(null); const success = useRef<HTMLHeadingElement>(null);
  const requestId = useRef<string | null>(null); const busy = useRef(false);
  const [recoveryWarning,setRecoveryWarning]=useState(false);
  const [pending, setPending] = useState(false); const [deleted, setDeleted] = useState(false); const [message, setMessage] = useState("");
  useEffect(() => { if (deleted) success.current?.focus(); }, [deleted]);
  function close() { if (!busy.current) { dialog.current?.close(); opener.current?.focus(); } }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy.current) return;
    const form = event.currentTarget; const data = new FormData(form);
    requestId.current ??= crypto.randomUUID();
    let input;
    try { input = deletionInput({ password: data.get("password"), confirmation: data.get("confirmation") }, requestId.current); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Check your confirmation."); requestAnimationFrame(() => notice.current?.focus()); return; }
    busy.current = true; setPending(true); setMessage("");
    try {
      const response = await fetch("/api/account/delete", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": input.requestId }, body: JSON.stringify({ password: input.password, confirmation: "DELETE" }), signal: AbortSignal.timeout(30000) });
      const result = await response.json(); if (!response.ok) throw new Error(result.message ?? "Deletion could not be confirmed. Retry the same request.");
      form.reset(); setRecoveryWarning(!clearInterviewRecovery(true)); dialog.current?.close(); setDeleted(true); window.dispatchEvent(new Event("unlinked:session-changed"));
    } catch (error) { setMessage(error instanceof Error ? error.message : "Deletion could not be confirmed. Retry the same request safely."); requestAnimationFrame(() => notice.current?.focus()); }
    finally { busy.current = false; setPending(false); }
  }
  if (deleted) return <><h2 ref={success} tabIndex={-1}>Your account has been deleted.</h2><p role="status">Your active account, sessions, profile and authored posts are removed from the primary database. Limited unlinked safety records, protected deletion fingerprints and retained backups may remain.</p><p>Your browser-local preview has not been changed.</p>{recoveryWarning&&<p role="alert">Interview recovery storage could not be cleared in this browser. Clear this site’s data on a shared device.</p>}<Link href="/">Return to Unlink</Link></>;
  return <>
    <button ref={opener} className={styles.button} onClick={() => { setMessage(""); dialog.current?.showModal(); // Opening focus must finish before a user can move to confirmation.
      dialog.current?.querySelector<HTMLInputElement>("input")?.focus(); }}>Delete my account</button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="delete-account-title" aria-describedby="delete-account-warning" onCancel={(event) => { event.preventDefault(); close(); }}>
      <h2 id="delete-account-title">Delete your account?</h2><p id="delete-account-warning">This removes your profile, posts, replies, likes, saved records, credentials and sessions. It cannot be undone. Others’ replies remain under the closed-thread retention policy. Limited unlinked reports/actions and backups may remain. Your username is reserved for 365 days and your email for two hours.</p>
      <form method="post" onSubmit={submit} aria-busy={pending}>
        <label>Current password<input name="password" type="password" autoComplete="current-password" required maxLength={128} disabled={pending}/></label>
        <label>Type DELETE to confirm<input name="confirmation" required autoComplete="off" pattern="DELETE" disabled={pending}/></label>
        <button className={`${styles.button} ${styles.secondary}`} type="button" onClick={close} disabled={pending}>Cancel</button><button className={styles.button} disabled={pending}>{pending ? "Deleting account…" : "Confirm account deletion"}</button>
      </form><p ref={notice} role="alert" tabIndex={-1}>{message}</p>
    </dialog>
  </>;
}
