import { AppHeader } from "@/components/app-header";
import styles from "./community.module.css";
export const dynamic = "force-dynamic";
export const metadata = { referrer: "no-referrer" };
export default function CommunityLayout({ children }: { children: React.ReactNode }) {
  return <div className={styles.shell}>
    <AppHeader contentClassName={styles.main} contextual>{children}</AppHeader>
  </div>;
}
