"use client";

import {clearInterviewRecovery} from "@/lib/interview-recovery-client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PasswordField } from "./password-field";
import styles from "./account.module.css";

type Kind = "sign-up" | "sign-in" | "forgot-password" | "reset-password" | "verify-email" | "resend" | "onboarding";

export function AccountForm({ kind, inviteRequired = false }: { kind: Kind; inviteRequired?: boolean }) {
  const router = useRouter();
  const token = useRef("");
  const notice = useRef<HTMLParagraphElement>(null);
  const [failed,setFailed] = useState(false);
  const [tokenReady,setTokenReady] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  useLayoutEffect(()=>{if(message) notice.current?.focus();},[message]);
  useEffect(() => {
    if (kind !== "verify-email" && kind !== "reset-password") return;
    function captureToken() {
      const incoming = new URLSearchParams(window.location.hash.slice(1)).get("token");
      if (incoming) { token.current = incoming; setTokenReady(true); }
      if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    }
    captureToken();
    // An email link can revisit this mounted page through a fragment-only navigation.
    window.addEventListener("hashchange", captureToken);
    return () => window.removeEventListener("hashchange", captureToken);
  }, [kind]);
  const email = ["sign-up", "sign-in", "forgot-password", "resend"].includes(kind);
  const password = ["sign-up", "sign-in", "reset-password"].includes(kind);
  const labels: Record<Kind, string> = {
    "sign-up": "Create your account", "sign-in": "Sign in", "forgot-password": "Send a reset link",
    "reset-password": "Save your new password", "verify-email": "Confirm this email", "resend": "Send another confirmation", "onboarding": "Make this my username",
  };
  const pendingLabels: Record<Kind, string> = {
    "sign-up": "Creating account…", "sign-in": "Signing in…", "forgot-password": "Sending link…",
    "reset-password": "Saving password…", "verify-email": "Confirming email…", "resend": "Sending confirmation…", "onboarding": "Saving username…",
  };
  return <form method="post" aria-busy={pending} onSubmit={async (event) => {
    event.preventDefault();
    if (pending) return;
    setPending(true); setMessage(""); setFailed(false);
    const form = new FormData(event.currentTarget);
    const body: Record<string, string> = {};
    if (email) body.email = String(form.get("email") ?? "").trim();
    if (password) body[kind === "reset-password" ? "newPassword" : "password"] = String(form.get("password") ?? "");
    if (inviteRequired) body.inviteCode = String(form.get("inviteCode") ?? "").trim();
    if (kind === "onboarding") body.username = String(form.get("username") ?? "");
    if (kind === "verify-email" || kind === "reset-password") body.token = token.current;
    const endpoints: Record<Kind, string> = {
      "sign-up": "/api/auth/sign-up/email", "sign-in": "/api/auth/sign-in/email", "forgot-password": "/api/auth/request-password-reset",
      "reset-password": "/api/auth/reset-password", "verify-email": "/api/auth/verify-email", "resend": "/api/auth/send-verification-email", "onboarding": "/api/onboarding",
    };
    try {
      const response = await fetch(endpoints[kind], { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) { setFailed(true); setMessage(data.message ?? "This request could not be completed."); return; }
      if (kind === "sign-in" || kind === "onboarding") { clearInterviewRecovery(true); router.replace("/me"); router.refresh(); return; }
      if (kind === "sign-up") { router.push("/verify-email"); return; }
      setDone(true);
      setMessage(kind === "verify-email" ? "Your email is confirmed. You can now sign in and choose your public username." : kind === "reset-password" ? "Your password has been updated. Sign in with your new password." : "If this address can receive this email, check your inbox for the next step.");
      if (kind === "reset-password" || kind === "verify-email") token.current = "";
    } catch { setFailed(true); setMessage("We couldn’t reach account services. Please try again."); }
    finally { setPending(false); }
  }}>
    {email && <label>Email<input name="email" type="email" autoComplete="email" maxLength={254} required/></label>}
    {inviteRequired && <label>Invitation code<input name="inviteCode" type="password" autoComplete="off" minLength={64} maxLength={64} required/></label>}
    {password && <PasswordField label={kind === "reset-password" ? "New password" : "Password"} autoComplete={kind === "sign-in" ? "current-password" : "new-password"} minLength={kind === "sign-in" ? 1 : 12}/>}
    {kind === "onboarding" && <label>Public username<input name="username" autoComplete="username" minLength={3} maxLength={30} pattern="[A-Za-z0-9][A-Za-z0-9_]{2,29}" aria-describedby="username-help" required/><span id="username-help">3–30 letters, numbers, or underscores. Usernames are unique regardless of capitalization.</span></label>}
    {(kind === "verify-email" || kind === "reset-password") && !tokenReady && <p className={styles.small}>Open the link from your email to continue.</p>}
    <button className={styles.button} disabled={pending || done || ((kind === "verify-email" || kind === "reset-password") && !tokenReady)}>{pending ? pendingLabels[kind] : labels[kind]}</button>
    {message && <p ref={notice} tabIndex={-1} className={styles.notice} role={failed?"alert":"status"}>{message}</p>}
  </form>;
}

export function SignOutButtons() {
  const router = useRouter();
  const notice=useRef<HTMLParagraphElement>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  useLayoutEffect(()=>{if(message) notice.current?.focus();},[message]);
  async function signOut(everywhere: boolean) {
    setPending(true); setMessage("");
    try {
      const response = await fetch(`/api/auth/${everywhere ? "revoke-sessions" : "sign-out"}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", credentials: "same-origin" });
      if (!response.ok) throw new Error();
      clearInterviewRecovery(true);window.dispatchEvent(new Event("unlinked:session-changed"));
      router.replace("/sign-in"); router.refresh();
    } catch { setMessage("Sign-out could not be completed. Please try again."); }
    finally { setPending(false); }
  }
  return <div className={styles.actions} aria-busy={pending}><button className={styles.button} onClick={() => signOut(false)} disabled={pending}>Sign out</button><button className={`${styles.button} ${styles.secondary}`} onClick={() => signOut(true)} disabled={pending}>Sign out everywhere</button>{message && <p ref={notice} tabIndex={-1} role="alert">{message}</p>}</div>;
}
