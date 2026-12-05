"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { addUtcDays, REVEAL_SECTIONS, type RevealDraft, type RevealSelection } from "@/lib/reveal-policy";
import buttons from "../../engagement.module.css";
import styles from "../../weekly-reveal/reveal.module.css";

type Source = RevealSelection & { title: string };
type Action = "save" | "approve" | "publish" | "withdraw";

export function RevealEditor({ week, draft, candidates, profileId }: {
  week: string; draft?: RevealDraft; candidates: Source[]; profileId: string;
}) {
  const min = addUtcDays(week, 7);
  const max = addUtcDays(week, 13);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [confirmWithdrawal, setConfirmWithdrawal] = useState(false);
  const busy = useRef(false);
  const router = useRouter();
  const version = draft?.version ?? -1;
  const choices = new Map(candidates.map(source => [`${source.kind}:${source.source}`, source]));
  for (const selected of draft?.selections ?? []) {
    const key = `${selected.kind}:${selected.source}`;
    if (!choices.has(key)) choices.set(key, { ...selected, title: "Previously selected source" });
  }
  const selectedKeys = new Set(draft?.selections.map(source => `${source.kind}:${source.source}`));

  async function mutate(action: Action, fields: object = {}) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFailure("");
    try {
      const response = await fetch("/api/moderation/weekly-reveal", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Unlinked-Profile": profileId },
        body: JSON.stringify({ action, week, version, ...fields }),
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw new Error((await response.json()).message);
      router.refresh();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Could not update this reveal.");
      busy.current = false;
      setPending(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const selections = form.getAll("source").map(key => choices.get(String(key))!).map(({ kind, source }) => ({ kind, source }));
    void mutate("save", { releaseDay: form.get("releaseDay"), selections });
  }

  const canEdit = !draft || draft.status === "draft" || draft.status === "approved";
  const sourcesCurrent = draft && draft.items.length === draft.sourceCount;
  const action = draft?.status === "draft" ? "approve" : draft?.status === "approved" ? "publish" : null;
  return <>
    {canEdit && <form onSubmit={save} className={styles.editor} aria-busy={pending}>
      <label className={styles.field}>Release date (UTC)
        <input type="date" name="releaseDay" required defaultValue={draft?.releaseDay ?? min} min={min} max={max}/>
      </label>
      {choices.size > 0 ? <>
        <p className={styles.hint}>Select up to three sources per section. Saving edits resets approval.</p>
        {Object.entries(REVEAL_SECTIONS).map(([kind, label]) => {
          const group = [...choices.entries()].filter(([, source]) => source.kind === kind);
          return group.length ? <fieldset key={kind} className={styles.choices}>
            <legend>{label}</legend>
            {group.map(([key, source]) => <label key={key}>
              <input type="checkbox" name="source" value={key} defaultChecked={selectedKeys.has(key)} disabled={pending}/>{source.title}
            </label>)}
          </fieldset> : null;
        })}
        <div><button className={buttons.button} disabled={pending} type="submit">Save draft and preview</button></div>
      </> : <p>No eligible sources for this week yet.</p>}
    </form>}
    {draft && draft.status !== "withdrawn" && <div className={styles.actions}>
      {action && <button className={buttons.button} disabled={pending || !sourcesCurrent} type="button" onClick={() => void mutate(action)}>
        {action === "approve" ? "Approve preview" : "Confirm publication"}
      </button>}
      <button className={buttons.button} type="button" disabled={pending} aria-expanded={confirmWithdrawal}
        onClick={() => setConfirmWithdrawal(!confirmWithdrawal)}>{confirmWithdrawal ? "Cancel withdrawal" : "Withdraw reveal"}</button>
      {confirmWithdrawal && <button className={buttons.button} type="button" disabled={pending}
        onClick={() => void mutate("withdraw")}>Confirm withdrawal</button>}
    </div>}
    {failure && <p role="alert">{failure}</p>}
  </>;
}
