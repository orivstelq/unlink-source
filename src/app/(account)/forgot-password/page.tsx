import Link from "next/link";
import { AccountForm } from "../account-forms";
import styles from "../account.module.css";
export default function ForgotPassword() {
  return <><h1>Reset your password</h1><p>If an account uses this address, we’ll send a password reset link to its inbox.</p><AccountForm kind="forgot-password"/><div className={styles.links}><Link href="/sign-in">Back to sign in</Link></div></>;
}
