import Link from "next/link";
import styles from "./page-error.module.css";

export function PageError({title, message, reset, link}: {
  title: string;
  message: string;
  reset: () => void;
  link?: {href: string; label: string};
}) {
  return <section className={styles.panel}>
    <h1>{title}</h1>
    <p role="alert">{message}</p>
    <div className={styles.actions}>
      <button type="button" onClick={reset}>Try again</button>
      {link && <Link href={link.href}>{link.label}</Link>}
    </div>
  </section>;
}
