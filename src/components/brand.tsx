import Link from "next/link";
export function Brand({ signedIn = false }: { signedIn?: boolean }) {
  return <Link href={signedIn ? "/feed" : "/"} className="brand" aria-label={signedIn ? "Unlink Feed" : "Unlink homepage"}>
    <svg className="mark" viewBox="0 0 100 100" fill="none" aria-hidden="true"><path d="M31 44C30 29 42 18 56 20C72 21 81 36 76 51" stroke="currentColor" strokeWidth="8" strokeLinecap="round"/><path d="M69 56C70 71 58 82 44 80C28 79 19 64 24 49" stroke="currentColor" strokeWidth="8" strokeLinecap="round"/><path d="M19 29L12 24M28 19L25 12M81 71L88 76M72 81L75 88" stroke="currentColor" strokeWidth="6" strokeLinecap="round"/></svg>
    <span>unlink<span className="period">.</span></span>
  </Link>;
}
