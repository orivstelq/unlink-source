import { SettingsNavigation } from "./settings-navigation";
import styles from "../account.module.css";
export default function SettingsLayout({children}:{children:React.ReactNode}) {
  return <div className={styles.settings}><SettingsNavigation/><div className={styles.settingsContent}>{children}</div></div>;
}
