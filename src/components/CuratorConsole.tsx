"use client";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import styles from "../app/(community)/sensitive.module.css";
const initial = JSON.stringify({ action: "read", requestId: null, payload: { kind: "reviews", id: null, limit: 20, cursor: null } }, null, 2);
const queues={reviews:"Awaiting review and re-review",drafts:"Drafts",approved:"Approved",corrections:"Corrections",due:"Review due"};
type Overview={state:string;version:string;publication:string;expires:string;redaction:string};
export default function CuratorConsole() {
  const id=useId();const [command, setCommand] = useState(initial);
  const [result, setResult] = useState("");const[queue,setQueue]=useState('reviews'),[overview,setOverview]=useState<Overview|null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const password = useRef<HTMLInputElement>(null),editor=useRef<HTMLTextAreaElement>(null),notice=useRef<HTMLParagraphElement>(null);
  const output = useRef<HTMLPreElement>(null);
  const submitting = useRef(false);
  useEffect(() => { if (result) output.current?.focus(); }, [result]);
  useEffect(()=>{if(error)notice.current?.focus();},[error]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (submitting.current) return;
    submitting.current = true; setPending(true); setError(""); setResult("");setOverview(null);
    try {
      const parsed: unknown = JSON.parse(command);
      const response = await fetch("/api/curation", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command: parsed, password: password.current?.value ?? "" }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message ?? "The action was not confirmed.");
      const record=body.result?.record??body.result;
      if(record&&typeof record==='object'&&!Array.isArray(record)&&typeof record.state==='string')setOverview({state:String(record.effectiveState??record.state).replaceAll('_',' '),version:String(record.version??'Not provided'),publication:typeof record.published_at==='string'?record.published_at:Object.hasOwn(record,'published_at')?'Not published':'Read the record to inspect publication',expires:typeof record.expires_at==='string'?record.expires_at:'Not provided in this response',redaction:record.redacted_at?'Redaction recorded':'Check the full result for redaction state'});
      setResult(JSON.stringify(body, null, 2));
    } catch (failure) { setError(failure instanceof SyntaxError ? "Use a valid JSON command." : failure instanceof Error ? failure.message : "The action was not confirmed."); }
    finally { if (password.current) password.current.value = ""; submitting.current = false; setPending(false); }
  }
  return <form method="post" onSubmit={submit} className={`${styles.composer} ${styles.operatorForm}`} aria-busy={pending}>
    <p className={styles.help}>Private operator workspace. Inspect facts and sources before deciding. Approval requires <code>confirmation: &quot;APPROVE&quot;</code>; publication is a separate <code>PUBLISH</code> command. A reference is a ticket, never proof of authority.</p>
    <p ref={notice} tabIndex={-1} role="alert" className={styles.feedback}>{error}</p>
    <fieldset className={styles.queueTools} disabled={pending}><legend>Read a queue</legend><div><label htmlFor={`${id}-queue`}>Queue</label><select id={`${id}-queue`} value={queue} onChange={event=>setQueue(event.target.value)}>{Object.entries(queues).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></div><button type="button" className={`${styles.button} ${styles.secondary}`} onClick={()=>{setCommand(JSON.stringify({action:'read',requestId:null,payload:{kind:queue,id:null,limit:20,cursor:null}},null,2));editor.current?.focus();}}>Prepare read command</button><p className={styles.help}>This replaces the editor without sending a request. Copy unsaved changes first.</p></fieldset>
    <label htmlFor={`${id}-command`}>Review command</label><textarea ref={editor} id={`${id}-command`} aria-describedby="curator-help" className={styles.command} rows={12} maxLength={16384} value={command} onChange={event => setCommand(event.target.value)} spellCheck={false} required />
    <p id="curator-help" className={styles.help}>Use the documented exact fields and saved versions. Reuse the operation UUID after an interrupted response. Do not enter personal information. Reads do not need a password.</p>
    <label htmlFor={`${id}-password`}>Confirm password</label><input id={`${id}-password`} ref={password} type="password" autoComplete="current-password" maxLength={1024} />
    <div className={styles.tools}><button type="submit" disabled={pending} className={styles.button}>{pending ? "Checking…" : "Run explicit command"}</button></div><p role="status">{pending?'Running command…':''}</p>
    {overview&&<section aria-label="Private review summary"><h2>Recorded review state</h2><dl className={styles.facts}><dt>State</dt><dd>{overview.state}</dd><dt>Version</dt><dd>{overview.version}</dd><dt>Publication</dt><dd>{overview.publication}</dd><dt>Evidence valid until</dt><dd>{overview.expires}</dd><dt>Privacy redaction</dt><dd>{overview.redaction}</dd></dl><p className={styles.help}>Approval alone does not publish. Recorded publication is not proof of current public visibility; expiry, redaction and company status still apply.</p></section>}
    {result&&<><h2>Private command result</h2><p className={styles.help}>Full response, including source provenance and action history. Keep this information private.</p><pre ref={output} tabIndex={0} role="region" aria-label="Private command result" className={styles.output}>{result}</pre></>}
  </form>;
}
