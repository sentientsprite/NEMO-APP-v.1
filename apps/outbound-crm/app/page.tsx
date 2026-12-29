import { redirect } from "next/navigation";

import { MissingSupabaseConfig } from "@/components/MissingSupabaseConfig";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

interface HomePageProps {
  searchParams: Promise<{ code?: string; token_hash?: string; type?: string; next?: string }>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  if (!isSupabaseConfigured()) {
    return <MissingSupabaseConfig />;
  }

  const sp = await searchParams;
  if (sp.code || (sp.token_hash && sp.type)) {
    const next = new URLSearchParams();
    if (sp.code) next.set("code", sp.code);
    if (sp.token_hash) next.set("token_hash", sp.token_hash);
    if (sp.type) next.set("type", sp.type);
    if (sp.next) next.set("next", sp.next);
    else if (sp.type === "recovery") next.set("next", "/update-password");
    redirect(`/auth/callback?${next.toString()}`);
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  redirect("/queue");
}
