import { Suspense } from "react";

import { AuthFinish } from "@/components/AuthFinish";
import { MissingSupabaseConfig } from "@/components/MissingSupabaseConfig";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export default function AuthFinishPage() {
  if (!isSupabaseConfigured()) {
    return <MissingSupabaseConfig />;
  }

  return (
    <div className="px-4 py-8">
      <Suspense
        fallback={
          <p className="mx-auto mt-12 max-w-sm text-sm text-slate-600">Finishing sign-in…</p>
        }
      >
        <AuthFinish />
      </Suspense>
    </div>
  );
}
