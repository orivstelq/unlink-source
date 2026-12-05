"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "../account.module.css";
export function SettingsNavigation() {
  const pathname=usePathname();
  return <nav aria-label="Settings" className={styles.settingsNavigation}><p>Settings</p>{[["Profile","/settings/profile"],["Interests","/settings/interests"],["Account","/settings/account"]].map(([label,href])=><Link key={href} href={href} prefetch={false} aria-current={pathname===href?"page":undefined}>{label}</Link>)}</nav>;
}
