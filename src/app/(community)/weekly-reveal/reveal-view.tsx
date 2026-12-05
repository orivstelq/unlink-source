import Link from "next/link";
import { addUtcDays, REVEAL_SECTIONS, type Reveal, type RevealKind } from "@/lib/reveal-policy";
import styles from "./reveal.module.css";

export function RevealDate({ week }: { week: string }) {
  const label = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(week));
  return <time dateTime={week}>{label}</time>;
}

export function RevealSections({ reveal }: { reveal: Reveal }) {
  return (Object.entries(REVEAL_SECTIONS) as [RevealKind, string][]).map(([kind, label]) => {
    const entries = reveal.items.filter(item => item.kind === kind);
    if (!entries.length) return null;
    return <section key={kind} className={styles.section} aria-label={label}>
      <h2>{label}</h2>
      <ul className={styles.entries}>{entries.map(item => <li key={item.source}>
        <h3>{kind === "poll" ? item.title : <Link href={`/posts/${item.source}${kind === "outcome" ? "#outcome" : ""}`} prefetch={false}>{item.title}</Link>}</h3>
        {item.excerpt && <p className={styles.excerpt}>{item.excerpt}</p>}
        {item.options && item.shares && <ul className={styles.shares} aria-label="Rounded percentages">
          {item.options.map((option, index) => <li key={option}><span>{option}</span><span>{item.shares?.[index]}%</span></li>)}
        </ul>}
      </li>)}</ul>
      {kind === "poll" && <Link href={`/pulse?archive=1&before=${addUtcDays(reveal.week, 7)}`} prefetch={false}>Browse Daily Pulse archive</Link>}
    </section>;
  });
}
