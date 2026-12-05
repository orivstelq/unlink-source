import { headers } from "next/headers";
import styles from "../sensitive.module.css";
import CuratorConsole from "@/components/CuratorConsole";
import { runCuratorCommand } from "@/server/auth/curation";
export const metadata = { title: "Company curation · Unlink", robots: { index: false, follow: false } };
export default async function CurationPage() {
  try { await runCuratorCommand(await headers(), { command: { action: "read", requestId: null, payload: { kind: "reviews", id: null, limit: 1, cursor: null } }, password: "" }); }
  catch { return <section className={styles.page}><h1>Curator access unavailable</h1><p>Sign in with an individually authorized operator account. Community membership does not grant curator access.</p></section>; }
  return <section className={styles.page}><h1>Company source review</h1><CuratorConsole /></section>;
}
