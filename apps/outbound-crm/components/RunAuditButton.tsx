"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

type Props = {
  leadId: string;
  rerunLabel?: string;
  /** Website the rep entered on the last run. */
  manualWebsite?: string | null;
  offerWebsite?: boolean;
};

function fallbackError(status: number): string {
  if (status === 401 || status === 403) return "Your session expired. Sign in again and rerun the audit.";
  if (status === 504 || status === 408) return "The audit took too long to finish. Try again in a minute.";
  return `The audit couldn't be completed (HTTP ${status}). Reload the page and try again.`;
}

export function RunAuditButton({ leadId, rerunLabel = "Run Audit", manualWebsite, offerWebsite }: Props) {
  const router = useRouter();
  const [website, setWebsite] = useState(manualWebsite ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function runAudit() {
    setError(null);
    startTransition(async () => {
      let res: Response;
      try {
        res = await fetch("/api/leads/audit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId, website: website.trim() || undefined }),
        });
      } catch {
        setError("Couldn't reach the CRM. Check your connection, or reload the page to sign in again.");
        return;
      }
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: unknown } | null;
      if (!res.ok || !json?.ok) {
        setError(typeof json?.error === "string" && json.error ? json.error : fallbackError(res.status));
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-start gap-2">
      {offerWebsite || manualWebsite ? (
        <details open={Boolean(manualWebsite)} className="w-full max-w-sm text-sm text-slate-700">
          <summary className="cursor-pointer">Know their website?</summary>
          <label className="mt-2 flex flex-col gap-1 text-xs text-slate-600">
            Website to audit (optional)
            <input
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              inputMode="url"
              placeholder="example.com"
              className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm text-slate-900"
              disabled={pending}
            />
          </label>
        </details>
      ) : null}
      <button
        type="button"
        onClick={runAudit}
        disabled={pending}
        className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
      >
        {pending ? "Running audit… (up to a minute)" : rerunLabel}
      </button>
      {error ? (
        <p role="alert" className="max-w-md text-sm text-rose-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
