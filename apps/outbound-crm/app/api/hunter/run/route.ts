import { NextResponse } from "next/server";

import { HUNTER_RUN_TARGET, runHunterSyncInline } from "@/lib/hunter-sync";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
/** The sync stops searching after 90s so found leads are saved in time. */
export const maxDuration = 120;

/**
 * POST /api/hunter/run
 * Auth required. Runs the Leadfinder inline (same as former server action).
 */
export async function POST(_req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) {
    return NextResponse.json({ ok: false, error: "Sign in required." }, { status: 401 });
  }

  try {
    const result = await runHunterSyncInline(HUNTER_RUN_TARGET);
    const status = result.ok ? 200 : 500;
    return NextResponse.json(result, { status });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: `Hunter sync failed: ${msg}` }, { status: 500 });
  }
}
