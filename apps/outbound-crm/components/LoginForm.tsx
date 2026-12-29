"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";

import { authCallbackUrl, UPDATE_PASSWORD_PATH } from "@/lib/auth-redirect";
import { createClient } from "@/lib/supabase/client";

function looksLikeHtmlJsonParseError(message: string): boolean {
  return (
    message.includes("<!DOCTYPE") ||
    message.includes("Unexpected token '<'") ||
    message.includes("is not valid JSON")
  );
}

export function LoginForm() {
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(searchParams.get("error"));
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [resetPending, setResetPending] = useState(false);

  async function onForgotPassword() {
    setError(null);
    setNotice(null);
    const trimmed = email.trim();
    if (!trimmed) {
      setError("Enter the rep email, then use Forgot password.");
      return;
    }
    setResetPending(true);
    try {
      const supabase = createClient();
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(trimmed, {
        redirectTo: authCallbackUrl(window.location.origin, UPDATE_PASSWORD_PATH),
      });
      if (resetErr) {
        setError(resetErr.message);
        return;
      }
      setNotice("If that email is the rep account, a reset link is on the way. Open it in this same browser.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setResetPending(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setPending(true);
    try {
      const supabase = createClient();
      const { error: signErr } = await supabase.auth.signInWithPassword({ email, password });
      if (signErr) {
        if (looksLikeHtmlJsonParseError(signErr.message)) {
          setError(
            "Sign-in is talking to the wrong server (got a web page instead of Supabase). In Vercel, set NEXT_PUBLIC_SUPABASE_URL to Supabase → Settings → API → Project URL (https://….supabase.co only), not your Vercel URL. Redeploy after saving."
          );
          setPending(false);
          return;
        }
        setError(signErr.message);
        setPending(false);
        return;
      }
      // A full load makes sure the server sees the new session cookie.
      window.location.assign("/queue");
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (looksLikeHtmlJsonParseError(msg)) {
        setError(
          "Sign-in is talking to the wrong server (got a web page instead of Supabase). In Vercel, set NEXT_PUBLIC_SUPABASE_URL to Supabase → Settings → API → Project URL (https://….supabase.co only), not your Vercel URL. Redeploy after saving."
        );
      } else {
        setError(msg);
      }
    }
    setPending(false);
  }

  return (
    <form
      onSubmit={onSubmit}
      className="mx-auto mt-12 max-w-sm space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <h1 className="text-xl font-semibold text-slate-900">LocalLeadLab Outbound CRM</h1>
      <p className="text-sm text-slate-600">Sign in with the rep account (no public sign-up).</p>
      <div>
        <label htmlFor="email" className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-base"
        />
      </div>
      <div>
        <label htmlFor="password" className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-base"
        />
      </div>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {notice ? <p className="text-sm text-slate-600">{notice}</p> : null}
      <button
        type="submit"
        disabled={pending || resetPending}
        className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white disabled:opacity-60"
      >
        {pending ? "Signing in…" : "Sign in"}
      </button>
      <button
        type="button"
        onClick={() => void onForgotPassword()}
        disabled={pending || resetPending}
        className="min-h-[44px] w-full text-sm font-medium text-indigo-600 underline disabled:opacity-60"
      >
        {resetPending ? "Sending reset link…" : "Forgot password"}
      </button>
    </form>
  );
}
