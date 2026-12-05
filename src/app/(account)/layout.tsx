import { AppHeader } from "@/components/app-header";
import Link from "next/link";
import { authSettings } from "../../lib/auth-policy";
import styles from "./account.module.css";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  let configured = true;
  try { authSettings(process.env); } catch { configured = false; }
  return <div className={styles.shell}>
    <AppHeader contentClassName={styles.main}>
      <noscript><p>JavaScript is required to submit account forms.</p></noscript>
      {configured ? children : <><h1>Accounts are unavailable</h1><p>Try again later or <Link href="/feed">browse public discussions</Link>.</p></>}
    </AppHeader>
  </div>;
}
