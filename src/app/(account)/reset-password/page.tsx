import Link from "next/link";
import { AccountForm } from "../account-forms";
import styles from "../account.module.css";
export default function ResetPassword() {
  return <><h1>Choose a new password</h1><p>Choose a new password with at least 12 characters. Reset links expire after one hour and can be used once. Resetting signs out your existing sessions.</p><AccountForm kind="reset-password"/><div className={styles.links}><Link href="/sign-in">Continue to sign in</Link><Link href="/forgot-password">Request a new link</Link></div></>;
}
