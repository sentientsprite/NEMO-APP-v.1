"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { authLinkError, safeNextPath } from "@/lib/auth-redirect";
import { createClient } from "@/lib/supabase/client";

function hashParams(): URLSearchParams {
  if (typeof window === "undefined") return new URLSearchParams();
  const raw = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  return new URLSearchParams(raw);
}

export function AuthFinish() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [message, setMessage] = useState("Finishing sign-in…");

  useEffect(() => {
    let cancelled = false;

    async function finish() {
      const hash = hashParams();
      const errorDescription =
        searchParams.get("error_description") || hash.get("error_description");
      if (errorDescription) {
        router.replace(`/login?error=${encodeURIComponent(errorDescription)}`);
        return;
      }

      const supabase = createClient();
      const code = searchParams.get("code");
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (error) {
          router.replace(`/login?error=${encodeURIComponent(authLinkError(error.message))}`);
          return;
        }
      } else {
        const accessToken = hash.get("access_token");
        const refreshToken = hash.get("refresh_token");
        if (accessToken && refreshToken) {
          const { error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) {
            router.replace(`/login?error=${encodeURIComponent(error.message)}`);
            return;
          }
        } else {
          await supabase.auth.getSession();
        }
      }

      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (cancelled) return;
      if (!user) {
        setMessage("This email link is invalid or has expired. Request a new one from the sign-in page.");
        return;
      }

      const type = searchParams.get("type") || hash.get("type");
      const next = safeNextPath(
        searchParams.get("next"),
        type === "recovery" ? "/update-password" : "/queue"
      );
      router.replace(next);
      router.refresh();
    }

    void finish();
    return () => {
      cancelled = true;
    };
  }, [router, searchParams]);

  return (
    <div className="mx-auto mt-12 max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="text-xl font-semibold text-slate-900">LocalLeadLab Outbound CRM</h1>
      <p className="mt-3 text-sm text-slate-600">{message}</p>
      {message.startsWith("This email link") ? (
        <a href="/login" className="mt-4 inline-block py-2 text-sm font-medium text-indigo-600 underline">Back to sign in</a>
      ) : null}
    </div>
  );
}
