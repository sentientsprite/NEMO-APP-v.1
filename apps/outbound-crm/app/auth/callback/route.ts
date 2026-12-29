import { NextResponse } from "next/server";

import { safeNextPath } from "@/lib/auth-redirect";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

/**
 * Finish an email link (recovery or magic link).
 * PKCE returns `?code=`. Older templates return `token_hash` + `type`.
 * Implicit tokens arrive in the URL hash and are handled in the browser.
 */
export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const origin = requestUrl.origin;
  const code = requestUrl.searchParams.get("code");
  const tokenHash = requestUrl.searchParams.get("token_hash");
  const type = requestUrl.searchParams.get("type");
  const nextParam = requestUrl.searchParams.get("next");
  const recovery = type === "recovery" || nextParam === "/update-password";
  const next = safeNextPath(nextParam, recovery ? "/update-password" : "/queue");

  const fail = (reason: string) => {
    const login = new URL("/login", origin);
    login.searchParams.set("error", reason);
    return NextResponse.redirect(login);
  };

  if (!isSupabaseConfigured()) {
    return fail("Sign-in is not configured.");
  }

  const supabase = await createClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return fail(error.message);
    return NextResponse.redirect(new URL(next, origin));
  }

  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({
      type: type as "recovery" | "magiclink" | "email" | "invite" | "signup" | "email_change",
      token_hash: tokenHash,
    });
    if (error) return fail(error.message);
    return NextResponse.redirect(new URL(next, origin));
  }

  // Hash tokens never reach the server. Hand them to the client finisher.
  const finish = new URL("/auth/finish", origin);
  if (nextParam) finish.searchParams.set("next", next);
  return NextResponse.redirect(finish);
}
