"use client";

import { Suspense, useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

function Catcher() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (pathname === "/auth/finish" || pathname === "/auth/callback") return;

    const hash = window.location.hash.startsWith("#")
      ? window.location.hash.slice(1)
      : window.location.hash;
    const hashParams = new URLSearchParams(hash);
    const hasHashSession = Boolean(hashParams.get("access_token") && hashParams.get("refresh_token"));
    const hasCode = Boolean(searchParams.get("code"));
    const hasTokenHash = Boolean(searchParams.get("token_hash") && searchParams.get("type"));
    if (!hasHashSession && !hasCode && !hasTokenHash) return;

    const next = new URL("/auth/finish", window.location.origin);
    const type = searchParams.get("type") || hashParams.get("type");
    if (type === "recovery") next.searchParams.set("next", "/update-password");
    const code = searchParams.get("code");
    if (code) next.searchParams.set("code", code);
    const tokenHash = searchParams.get("token_hash");
    if (tokenHash && type) {
      next.pathname = "/auth/callback";
      next.searchParams.set("token_hash", tokenHash);
      next.searchParams.set("type", type);
      window.location.replace(`${next.pathname}${next.search}`);
      return;
    }
    router.replace(`${next.pathname}${next.search}${window.location.hash}`);
  }, [pathname, router, searchParams]);

  return null;
}

/** Sends email-link tokens that landed on Site URL (`/` or `/login`) to the finisher. */
export function AuthLinkCatcher() {
  return (
    <Suspense fallback={null}>
      <Catcher />
    </Suspense>
  );
}
