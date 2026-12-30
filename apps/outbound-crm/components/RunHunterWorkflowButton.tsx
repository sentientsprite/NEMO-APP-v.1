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
          body: JSON.stringify({ maxLeads: 5 }),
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
            Hunter adds 3–5 active, established local businesses that have room to improve in search. It skips closed, inactive, chain, and lead-gen listings, plus ones you already have.
          </p>
        </div>
        <button
          type="button"
          onClick={onClick}
          disabled={pending}
          className="min-h-[44px] w-full shrink-0 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
        >
          {pending ? "Finding leads… (up to a minute)" : "Run Hunter now"}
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
