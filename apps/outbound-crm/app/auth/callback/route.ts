import { NextResponse } from "next/server";

import { authLinkError, safeNextPath } from "@/lib/auth-redirect";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

/**
 * Finish an email link (recovery or magic link).
 * PKCE returns `?code=`. Older templates return `token_hash` + `type`.
 * Implicit tokens arrive in the URL hash and are handled in the browser.
 */
function redirectPath(path: string): NextResponse {
  return new NextResponse(null, { status: 307, headers: { Location: path } });
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const tokenHash = requestUrl.searchParams.get("token_hash");
  const type = requestUrl.searchParams.get("type");
  const nextParam = requestUrl.searchParams.get("next");
  const recovery = type === "recovery" || nextParam === "/update-password";
  const next = safeNextPath(nextParam, recovery ? "/update-password" : "/queue");

  const fail = (reason: string) => {
    return redirectPath(`/login?error=${encodeURIComponent(authLinkError(reason))}`);
  };

  if (!isSupabaseConfigured()) {
    return fail("Sign-in is not configured.");
  }

  const supabase = await createClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return fail(error.message);
    return redirectPath(next);
  }

  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({
      type: type as "recovery" | "magiclink" | "email" | "invite" | "signup" | "email_change",
      token_hash: tokenHash,
    });
    if (error) return fail(error.message);
    return redirectPath(next);
  }

  // Hash tokens never reach the server. Hand them to the client finisher.
  const finish = nextParam ? `/auth/finish?next=${encodeURIComponent(next)}` : "/auth/finish";
  return redirectPath(finish);
}
