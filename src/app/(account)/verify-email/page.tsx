import Link from "next/link";
import { AccountForm } from "../account-forms";
import styles from "../account.module.css";
export default function VerifyEmail() {
  return <><h1>Confirm your email</h1><p>Open the confirmation link we sent, then confirm your email here. Links expire after one hour.</p><AccountForm kind="verify-email"/><p>Confirming your email does not verify employment or professional identity.</p><h2>Need another link?</h2><AccountForm kind="resend"/><div className={styles.links}><Link href="/sign-in">Continue to sign in</Link></div></>;
}
