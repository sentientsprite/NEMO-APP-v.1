/** Same-origin path only. Reject protocol-relative and absolute URLs. */
export function safeNextPath(raw: string | null | undefined, fallback = "/queue"): string {
  if (!raw) return fallback;
  const next = raw.trim();
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) {
    return fallback;
  }
  return next;
}

export const LIVE_CRM_ORIGIN = "https://outbound-crm-five.vercel.app";
export const AUTH_CALLBACK_PATH = "/auth/callback";
export const UPDATE_PASSWORD_PATH = "/update-password";

/** Where recovery and magic links should return after Supabase verifies them. */
export function authCallbackUrl(origin: string, next: string): string {
  const url = new URL(AUTH_CALLBACK_PATH, origin);
  url.searchParams.set("next", safeNextPath(next, "/queue"));
  return url.toString();
}
