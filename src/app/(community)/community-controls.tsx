"use client";
import Link from "next/link";
import { ChevronDown, SquarePen } from "lucide-react";
import {VideoAttachment} from './video-attachment';
import type {VideoInput} from '@/lib/video-policy';
import {ImageAttachments} from "./image-attachments";
import type {PostImageInput} from "@/lib/media-policy";
import { useCallback, useLayoutEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { UUID_PATTERN, validatePostInput, type PostInput } from "@/lib/post-policy";
import type { PublicRoom } from "@/types/public";
import styles from "./community.module.css";
import reading from "./reading.module.css";
export type Viewer = "guest" | "onboarding" | "member" | "unavailable";
export function RefreshFeed() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return <button className={`${styles.button} ${styles.secondary}`} disabled={pending} onClick={() => start(() => router.refresh())}>{pending ? "Refreshing…" : "Refresh"}</button>;
}
export function PostComposer({ rooms, selected, viewer, basePath, company, profileId, mediaEnabled=false,videoEnabled=false }: { profileId?:string;mediaEnabled?:boolean;videoEnabled?:boolean; company?: {slug:string;name:string}; rooms: PublicRoom[]; selected?: string; viewer: Viewer; basePath: string }) {
  const router = useRouter();
  const inFlight = useRef(false);
  const retry = useRef<{ input: string; id: string } | null>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const disclosure=useRef<HTMLDetailsElement>(null);
  const formRef=useRef<HTMLFormElement>(null);
  const [images,setImages]=useState<PostImageInput[]>([]),[uploadBusy,setUploadBusy]=useState(false),[imageEpoch,setImageEpoch]=useState(0),[accountChanged,setAccountChanged]=useState(false);
  const [video,setVideo]=useState<VideoInput>(),[videoBusy,setVideoBusy]=useState(false),[videoActive,setVideoActive]=useState(false);
  const videoState=useCallback((value:VideoInput|undefined,busy:boolean,active:boolean)=>{setVideo(value);setVideoBusy(busy);setVideoActive(active);},[]);
  const imageState=useCallback((value:PostImageInput[],busy:boolean)=>{setImages(value);setUploadBusy(busy);},[]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [publishedId, setPublishedId] = useState<string>();
  const changed=useCallback(()=>{formRef.current?.reset();setImageEpoch(n=>n+1);setImages([]);setVideo(undefined);setVideoBusy(false);setVideoActive(false);setUploadBusy(false);setAccountChanged(true);setMessage("Your sign-in changed. Reload before publishing.");setFailed(true);},[]);
  useLayoutEffect(() => {
    const status = notice.current;
    if (!message || !status) return;
    if (failed) {
      status.focus();
      return;
    }
    status.focus({ preventScroll: true });
    const scrollToConfirmation = () => status.scrollIntoView({ block: "start", behavior: "instant" });
    scrollToConfirmation();
    const pane = status.closest("main");
    if (!pane || !publishedId || document.getElementById(`post-${publishedId}`)) return;

    // The refreshed post can arrive after focus moves to the confirmation.
    const observer = new MutationObserver(() => {
      if (!document.getElementById(`post-${publishedId}`)) return;
      observer.disconnect();
      if (document.activeElement === status) scrollToConfirmation();
    });
    const stop = () => observer.disconnect();
    status.addEventListener("blur", stop, {once:true});
    observer.observe(pane, {childList:true, subtree:true});
    return () => {
      stop();
      status.removeEventListener("blur", stop);
    };
  }, [failed, message, publishedId]);
  if (viewer !== "member") return <p className={styles.notice}>{viewer === "guest" ? <><Link href="/sign-in">Sign in</Link> to share a post.</> : viewer === "onboarding" ? <><Link href="/onboarding">Choose your public username</Link> before posting.</> : "Posting is temporarily unavailable. You can still browse public conversations."}</p>;
  if (!rooms.length) return <p>No Rooms are open for posting right now.</p>;
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current||uploadBusy||videoBusy||accountChanged) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    let input: PostInput;
    try { input = validatePostInput({ roomSlug: data.get("roomSlug"), title: data.get("title"), body: data.get("body"), ...(video?{attachments:[...images.map(image=>({...image,kind:'image' as const})),video]}:images.length?{images}:{}), ...(company?{companySlug:company.slug}:{}) }); }
    catch (error) { setFailed(true); setMessage(error instanceof Error ? error.message : "Check your post."); return; }
    const payload = JSON.stringify(input);
    if (!retry.current || retry.current.input !== payload) retry.current = { input: payload, id: crypto.randomUUID() };
    inFlight.current = true; setPending(true); setMessage("");
    try {
      const response = await fetch("/api/posts", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": retry.current.id,...(profileId?{"X-Unlinked-Profile":profileId}:{}) }, body: payload });
      const result = await response.json();
      if(response.status===409&&typeof result.message==="string"&&result.message.startsWith("Your sign-in changed"))changed();
      if (!response.ok) throw new Error(typeof result.message === "string" ? result.message : "Your post could not be confirmed. Retry safely.");
      retry.current = null;
      const postId: unknown = result.post?.id;
      setPublishedId(typeof postId === "string" && UUID_PATTERN.test(postId) ? postId : undefined);
      form.reset(); setImageEpoch(n=>n+1);setImages([]);setVideo(undefined);setVideoBusy(false);setVideoActive(false); setFailed(false); setMessage("Post published.");if(disclosure.current)disclosure.current.open=false;
      router.replace(basePath, { scroll: false }); router.refresh();
    } catch (error) {
      setFailed(true); setMessage(error instanceof Error ? error.message : "Your post could not be confirmed. Retry the same post safely.");
    } finally { inFlight.current = false; setPending(false); }
  }
  return <section aria-labelledby="compose-heading"><details ref={disclosure} className={reading.composer}>
    <summary id="compose-heading"><SquarePen size={17} aria-hidden="true"/>{pending||uploadBusy||videoBusy?"Post in progress":"New post"}<ChevronDown size={16} aria-hidden="true"/></summary><p className={reading.privacy}>Public post under your username. Avoid identifying or confidential details.</p>
    {company&&<p>About {company.name}. Share personal experiences, not confidential or identifying information. Company association does not verify employment.</p>}
    <form ref={formRef} onSubmit={submit} aria-busy={pending||uploadBusy||videoBusy}>
      <label>Room<select name="roomSlug" defaultValue={selected ?? rooms[0].slug} disabled={pending} required>{rooms.map((room) => <option key={room.id} value={room.slug}>{room.name}</option>)}</select></label>
      <label>Title<input name="title" required disabled={pending} aria-describedby="title-limit"/></label><small id="title-limit">Up to 150 characters.</small>
      <label>Post text<textarea name="body" required={!images.length&&!video} disabled={pending} aria-describedby="post-limit"/></label><small id="post-limit">Up to 5,000 characters. Plain text; optional when attachments are ready.</small>
      {mediaEnabled&&profileId&&<fieldset disabled={pending||accountChanged} style={{border:0,padding:0,margin:0}}><ImageAttachments key={`${profileId}-${imageEpoch}`} profileId={profileId} onState={imageState} onAccountChanged={changed} maxImages={videoActive?3:4}/>{videoEnabled&&<VideoAttachment key={`video-${profileId}-${imageEpoch}`} profileId={profileId} imageCount={images.length} disabled={uploadBusy} onState={videoState} onAccountChanged={changed}/>}</fieldset>}
      <button className={styles.button} disabled={pending||uploadBusy||videoBusy||accountChanged} type="submit">{pending ? "Publishing…" : "Publish post"}</button>
    </form>
    </details>{accountChanged&&<button type="button" className={`${styles.button} ${styles.secondary}`} onClick={()=>window.location.reload()}>Reload composer</button>}
    <p className={reading.publishStatus} ref={notice} tabIndex={-1} role={failed ? "alert" : "status"}>{message}</p>
  </section>;
}
