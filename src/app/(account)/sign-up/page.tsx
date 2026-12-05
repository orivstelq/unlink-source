import Link from "next/link";
import { AccountForm } from "../account-forms";
import styles from "../account.module.css";
import { requiresBetaInvite } from "@/server/auth/beta-invites";

export const dynamic = "force-dynamic";

export default function SignUp() {
  const inviteRequired = requiresBetaInvite(process.env);
  return <><h1>Create an account</h1>{inviteRequired&&<p>Use the email and code from your invitation.</p>}<AccountForm kind="sign-up" inviteRequired={inviteRequired}/><p className={styles.small}>Use a password with at least 12 characters.</p><div className={styles.links}><Link href="/sign-in">Already have an account? Sign in</Link></div></>;
}
