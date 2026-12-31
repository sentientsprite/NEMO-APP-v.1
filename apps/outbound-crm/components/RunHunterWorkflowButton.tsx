"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

export function RunHunterWorkflowButton() {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onClick() {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      try {
        const res = await fetch("/api/hunter/run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ maxLeads: 10 }),
        });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; error?: string } | null;
        if (!res.ok || !json?.ok) {
          setError(
            res.status === 401
              ? "Your session expired. Sign in again and rerun Hunter."
              : res.status === 504
                ? "Hunter took too long. Try again in a moment."
                : json?.error || `Hunter couldn't finish (HTTP ${res.status}). Reload the page and try again.`,
          );
          return;
        }
        setMessage(json.message || "Hunter finished.");
      } catch {
        setError("Lost the connection while Hunter was running. Check the queue before running it again.");
      }
      router.refresh();
    });
  }

  return (
    <div className="rounded-xl border border-indigo-100 bg-indigo-50/80 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-sm font-semibold text-indigo-950 dark:text-indigo-100">Find new leads</p>
          <p className="mt-0.5 text-sm text-indigo-900/80 dark:text-indigo-100">
            Hunter saves at least 10 local businesses when that many qualify, worst first. A listing with a website needs a technical website problem. A missing website still counts as a gap. It skips listings with 50 or more reviews, a Maps-pack spot, or their own site on page 1 of a local category search. Closed, chain, lead-gen, and toll-free listings are skipped too. A healthy site with analytics and no indexing block is not saved. If fewer than 10 qualify, Hunter saves only those and says how many.
          </p>
        </div>
        <button
          type="button"
          onClick={onClick}
          disabled={pending}
          className="min-h-[44px] w-full shrink-0 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
        >
          {pending ? "Finding leads… (up to two minutes)" : "Run Hunter now"}
        </button>
      </div>
      {message ? (
        <p role="status" className="mt-3 rounded-lg bg-white/80 px-3 py-2 text-sm text-emerald-800 ring-1 ring-emerald-200/80">
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 break-words rounded-lg bg-white/80 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200/80">{error}</p>
      ) : null}
    </div>
  );
}
