import { Suspense } from "react";

import { LoginForm } from "@/components/LoginForm";
import { MissingSupabaseConfig } from "@/components/MissingSupabaseConfig";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export default function LoginPage() {
  if (!isSupabaseConfigured()) {
    return <MissingSupabaseConfig />;
  }

  return (
    <div className="px-4 py-8">
      <Suspense fallback={<p className="mx-auto mt-12 max-w-sm text-sm text-slate-600">Loading sign-in…</p>}>
        <LoginForm />
      </Suspense>
    </div>
  );
}
