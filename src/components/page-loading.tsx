import styles from "./page-loading.module.css";

export function PageLoading({message}: {message: string}) {
  return <div className={styles.loading} role="status">
    <p>{message}</p>
    <div className={styles.lines} aria-hidden="true" aria-busy="true"><span/><span/><span/></div>
  </div>;
}
