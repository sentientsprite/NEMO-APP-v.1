import { MissingSupabaseConfig } from "@/components/MissingSupabaseConfig";
import { UpdatePasswordForm } from "@/components/UpdatePasswordForm";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export default function UpdatePasswordPage() {
  if (!isSupabaseConfigured()) {
    return <MissingSupabaseConfig />;
  }

  return (
    <div className="px-4 py-8">
      <UpdatePasswordForm />
    </div>
  );
}
