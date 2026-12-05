"use client";
import Link from "next/link";
import { Bookmark, Heart } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { InteractionState } from "@/types/social";
import type { Viewer } from "./community-controls";
import styles from "./community.module.css";
import reading from "./reading.module.css";
export function InteractionControls({ id, likeCount, liked, saved, viewer, reply = false, unavailable = false,compact=false }: { id: string; likeCount: number; viewer: Viewer; reply?: boolean; unavailable?: boolean;compact?:boolean } & InteractionState) {
  const router = useRouter(); const busy = useRef(false); const notice = useRef<HTMLParagraphElement>(null);
  const [pending, setPending] = useState(false); const [refreshing, refresh] = useTransition(); const [message, setMessage] = useState("");
  async function desired(kind: "like" | "saved", state: boolean) {
    const removingFromSaved = kind === "saved" && !state && window.location.pathname === "/saved";
    if (busy.current) return; busy.current = true; setPending(true); setMessage("");
    let removed = false;
    try {
      const response = await fetch(`/api/${reply ? "replies" : "posts"}/${id}/${kind}`, { method: state ? "PUT" : "DELETE", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(20000) });
      const result = await response.json(); if (!response.ok) throw new Error(result.message ?? "The operation could not be confirmed. Retry safely.");
      removed = removingFromSaved;
      setMessage(kind === "like" ? state ? "Liked." : "Like removed." : state ? "Saved privately." : "Removed from your saved posts.");
      refresh(() => router.refresh());
    } catch(error) { setMessage(error instanceof Error ? error.message : "Please retry the same operation."); }
    finally { busy.current = false; setPending(false); requestAnimationFrame(() => (removed ? document.getElementById("feed-heading") : notice.current)?.focus()); }
  }
  const button=compact?reading.flatButton:`${styles.button} ${styles.secondary}`;
  return <div className={compact?reading.interactions:undefined}><div className={compact?reading.inlineControls:styles.tools}>
    {!unavailable && <span>{likeCount} {likeCount === 1 ? "like" : "likes"}</span>}
    {viewer === "member" ? <>
      {!unavailable && <button className={button} aria-label={`${liked?"Unlike":"Like"} ${reply?"reply":"post"}`} aria-pressed={liked === true} disabled={pending || refreshing || liked === null} onClick={() => desired("like", !liked)}>{compact && <Heart size={16} aria-hidden="true"/>}{liked ? "Unlike" : "Like"}{!compact&&(reply ? " reply" : " post")}</button>}
      {!reply && <button className={button} aria-label={saved?"Unsave post":"Save post"} aria-pressed={saved === true} disabled={pending || refreshing || saved === null} onClick={() => desired("saved", !saved)}>{compact && <Bookmark size={16} aria-hidden="true"/>}{compact?saved?"Unsave":"Save":saved?"Unsave post":"Save post"}</button>}
      {!reply&&saved===true&&<Link href="/saved">Organize in Saved</Link>}
      {((!unavailable && liked === null) || (!reply && saved === null)) && <span>Interaction state unavailable. Refresh to retry.</span>}
    </> : viewer === "guest" ? <Link href="/sign-in">Sign in to like or save</Link> : viewer === "onboarding" ? <Link href="/onboarding">Choose a username to interact</Link> : <span>Interactions are temporarily unavailable.</span>}
  </div><p className={compact?reading.status:undefined} ref={notice} role="status" tabIndex={-1}>{pending || refreshing ? "Saving…" : message}</p></div>;
}
