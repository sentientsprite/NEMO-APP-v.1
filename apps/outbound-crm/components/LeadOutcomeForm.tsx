"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { recordLeadAction, type LeadActionInput } from "@/app/actions/leads";
import { activityLabel, leadHref, queueHref, queueView, statusLabel, type NextLead } from "@/lib/lead-queue";
import { LADDER_EVENT_TYPES, LEAD_STATUSES } from "@/lib/types";

type Props = {
  leadId: string;
  status: string;
  canCall: boolean;
  queue: string;
  view?: string;
  next: NextLead | null;
};

const chip = "min-h-[44px] rounded-xl px-3 py-2 text-sm font-semibold disabled:opacity-50";

export function LeadOutcomeForm({ leadId, status, canCall, queue, view, next }: Props) {
  const router = useRouter();
  const draftKey = `lead-note:${leadId}`;
  const [note, setNote] = useState("");
  const [advance, setAdvance] = useState(true);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  // Phones often reload a tab after a call, so keep the unsent note.
  useEffect(() => {
    try {
      setNote(localStorage.getItem(draftKey) ?? "");
    } catch {
      /* storage unavailable */
    }
  }, [draftKey]);

  function changeNote(value: string) {
    setNote(value);
    try {
      if (value) localStorage.setItem(draftKey, value);
      else localStorage.removeItem(draftKey);
    } catch {
      /* storage unavailable */
    }
  }

  function submit(action: Omit<LeadActionInput, "leadId" | "note">, moves = false, voicemail = false) {
    setResult(null);
    const typed = note.trim();
    startTransition(async () => {
      try {
        const res = await recordLeadAction({
          ...action,
          leadId,
          note: voicemail ? "Left voicemail" : typed,
          ...(moves && advance ? { advanceFrom: queue, advanceView: view } : {}),
        });
        if (!voicemail && (res.ok || res.noteSaved)) changeNote("");
        if (!res.ok) {
          setResult({ ok: false, text: res.error });
          return;
        }
        setResult({ ok: true, text: res.message });
        if (res.nextHref) router.push(res.nextHref);
      } catch {
        setResult({ ok: false, text: "Couldn't reach the CRM. Your note is still here. Check your connection and try again." });
      }
    });
  }

  const hasNote = Boolean(note.trim());

  return (
    <div className="space-y-4">
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-slate-700">Note</span>
        <textarea
          value={note}
          onChange={(e) => changeNote(e.target.value)}
          rows={3}
          maxLength={5000}
          disabled={pending}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base"
          placeholder="What happened? An outcome button saves this too."
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={pending || !hasNote} onClick={() => submit({})} className={`${chip} bg-indigo-600 px-4 text-white`}>
          Save note
        </button>
        {canCall ? (
          <>
            <button type="button" disabled={pending} onClick={() => submit({ call: true })} className={`${chip} bg-white px-4 text-slate-900 ring-1 ring-slate-300`}>
              Log call
            </button>
            <button
              type="button"
              disabled={pending || hasNote}
              onClick={() => submit({ call: true }, status === "new", true)}
              className={`${chip} bg-slate-800 px-4 text-white`}
            >
              Left voicemail
            </button>
          </>
        ) : null}
      </div>
      {canCall && hasNote ? <p className="text-xs text-slate-600">Save or clear the note to use Left voicemail.</p> : null}

      <div>
        <p className="mb-2 text-sm font-medium text-slate-700">Outcome</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {LEAD_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={s === status}
              disabled={pending || (s === status && !hasNote)}
              onClick={() => submit({ status: s }, true)}
              className={`${chip} ${s === status ? "bg-indigo-100 text-indigo-900 ring-2 ring-indigo-400 disabled:opacity-100" : "bg-slate-100 text-slate-800"}`}
            >
              {statusLabel(s)}
            </button>
          ))}
        </div>
        <label className="mt-2 flex min-h-[44px] items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={advance} onChange={(e) => setAdvance(e.target.checked)} className="h-5 w-5" />
          Go to the next lead after choosing an outcome
        </label>
      </div>

      <div aria-live="polite" className="min-h-[36px]">
        {pending ? <p className="rounded-lg px-3 py-2 text-sm text-slate-600">Saving…</p> : null}
        {result && !pending ? (
          <p role={result.ok ? "status" : "alert"} className={`rounded-lg px-3 py-2 text-sm ${result.ok ? "bg-emerald-50 text-emerald-900" : "bg-rose-50 text-rose-800"}`}>
            {result.text}
          </p>
        ) : null}
      </div>

      <Link
        href={next ? leadHref(next.id, queue, queueView(view)) : queueHref(queueView(view) === "call" ? queue : "all", queueView(view))}
        className="flex min-h-[48px] items-center justify-center rounded-xl bg-slate-900 px-4 py-3 text-center text-sm font-semibold text-white"
      >
        {next ? `Next lead: ${next.name} (${next.remaining} left) →` : "No more leads in this list. Back to queue"}
      </Link>

      <details className="rounded-lg border border-slate-200 px-3">
        <summary className="cursor-pointer py-3 text-sm font-medium text-slate-700">Sales milestones</summary>
        <div className="flex flex-wrap gap-2 pb-3">
          {LADDER_EVENT_TYPES.map((t) => (
            <button key={t} type="button" disabled={pending} onClick={() => submit({ ladder: t })} className={`${chip} bg-teal-700 text-white`}>
              {activityLabel(t)}
            </button>
          ))}
        </div>
      </details>
    </div>
  );
}
