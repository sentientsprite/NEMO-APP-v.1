"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

type Props = {
  leadId: string;
  rerunLabel?: string;
  /** Website the rep entered on the last run. */
  manualWebsite?: string | null;
  offerWebsite?: boolean;
  /** Report currently shown, used to spot a newer one. */
  reportId?: string | null;
};

const RECOVERY_WINDOW_MS = 100_000;
const POLL_MS = 5_000;

/** The server keeps working if a phone drops the connection. Wait for its result. */
async function waitForNewReport(leadId: string, previous: string | null, startedAt: number): Promise<boolean> {
  while (Date.now() - startedAt < RECOVERY_WINDOW_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    try {
      const res = await fetch(`/api/leads/audit?leadId=${encodeURIComponent(leadId)}`, { cache: "no-store" });
      if (res.status === 401 || res.status === 404) return false;
      const json = (await res.json().catch(() => null)) as { reportId?: string | null } | null;
      if (json?.reportId && json.reportId !== previous) return true;
    } catch {
      /* still offline */
    }
  }
  return false;
}

function fallbackError(status: number): string {
  if (status === 401 || status === 403) return "Your session expired. Sign in again and rerun the audit.";
  if (status === 504 || status === 408) return "The audit took too long to finish. Try again in a minute.";
  return `The audit couldn't be completed (HTTP ${status}). Reload the page and try again.`;
}

export function RunAuditButton({ leadId, rerunLabel = "Run Audit", manualWebsite, offerWebsite, reportId = null }: Props) {
  const router = useRouter();
  const [website, setWebsite] = useState(manualWebsite ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (!pending) return;
    const start = Date.now();
    setSeconds(0);
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(t);
  }, [pending]);

  function runAudit() {
    setError(null);
    startTransition(async () => {
      let res: Response;
      const startedAt = Date.now();
      try {
        res = await fetch("/api/leads/audit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId, website: website.trim() || undefined }),
        });
      } catch {
        // An immediate failure means the request never started.
        if (Date.now() - startedAt > 3_000 && (await waitForNewReport(leadId, reportId, startedAt))) {
          router.refresh();
          return;
        }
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
          <summary className="cursor-pointer py-2">Know their website?</summary>
          <label className="mt-2 flex flex-col gap-1 text-xs text-slate-600">
            Website to audit (optional)
            <input
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              inputMode="url"
              placeholder="example.com"
              className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-base text-slate-900"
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
        {pending ? `Running audit… ${seconds}s` : rerunLabel}
      </button>
      {pending ? (
        <p className="max-w-md text-sm text-slate-600">This can take up to about a minute.</p>
      ) : null}
      {error ? (
        <p role="alert" className="max-w-md text-sm text-rose-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
