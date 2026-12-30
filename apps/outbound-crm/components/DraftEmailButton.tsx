"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { markLeadEmailed } from "@/app/actions/leads";

type Props = {
  leadId: string;
  email: string | null;
  alreadyEmailed: boolean;
  compact?: boolean;
  queue?: string;
  view?: string;
};

export function DraftEmailButton({ leadId, email, alreadyEmailed, compact = false, queue = "new", view }: Props) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const hasEmail = Boolean(email?.trim());
  const params = new URLSearchParams();
  if (queue !== "new") params.set("from", queue);
  if (view === "call") params.set("view", "call");
  const draftQuery = params.toString();
  const draftHref = draftQuery ? `/leads/${leadId}/draft?${draftQuery}` : `/leads/${leadId}/draft`;

  function markEmailed() {
    setMessage(null);
    startTransition(async () => {
      const result = await markLeadEmailed(leadId);
      if (!result.ok) {
        setMessage(result.error);
        return;
      }
      setMessage(result.message);
      router.refresh();
    });
  }

  if (!hasEmail) {
    return (
      <p
        className={`rounded-lg border border-violet-200 bg-white px-3 py-2 text-sm text-violet-900 ${
          compact ? "max-w-[14rem] text-center" : ""
        }`}
      >
        This lead has no email address, so a draft can&apos;t be opened.
      </p>
    );
  }

  return (
    <div className={`flex flex-col gap-2 ${compact ? "" : "w-full sm:w-auto"}`}>
      <Link
        href={draftHref}
        className={`inline-flex min-h-[48px] items-center justify-center rounded-xl bg-violet-700 px-4 py-3 text-center text-sm font-bold text-white ${
          compact ? "min-w-[44px]" : "w-full sm:w-auto sm:px-6 sm:text-base"
        }`}
      >
        Draft email
      </Link>
      {!alreadyEmailed && !compact ? (
        <button
          type="button"
          onClick={markEmailed}
          disabled={pending}
          className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 disabled:opacity-60"
        >
          Mark emailed
        </button>
      ) : null}
      {message ? (
        <p role="status" className="text-xs text-slate-700">
          {message}
        </p>
      ) : null}
    </div>
  );
}
