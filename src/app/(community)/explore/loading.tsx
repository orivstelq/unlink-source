import { PageLoading } from "@/components/page-loading";
import styles from "../discovery.module.css";

export default function Loading() { return <div className={styles.page}><h1 className={styles.title}>Explore</h1><PageLoading message="Searching public results…"/></div>; }
