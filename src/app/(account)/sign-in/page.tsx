import Link from "next/link";
import { AccountForm } from "../account-forms";
import styles from "../account.module.css";
export default function SignIn() {
  return <><h1>Sign in</h1><p>Use your confirmed email.</p><AccountForm kind="sign-in"/><div className={styles.links}><Link href="/forgot-password">Forgot your password?</Link><Link href="/verify-email">Confirm your email</Link><Link href="/sign-up">Create an account</Link></div></>;
}
