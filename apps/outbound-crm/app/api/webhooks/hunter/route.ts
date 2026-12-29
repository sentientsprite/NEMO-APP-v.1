import { NextResponse } from "next/server";

import { INGEST_MISCONFIGURED_DETAIL, ingestLead } from "@/lib/ingest-lead";
import { isSupabaseServiceConfigured } from "@/lib/supabase/env";
import { bearerMatchesSecret } from "@/lib/webhook-auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isSupabaseServiceConfigured()) {
    return NextResponse.json(
      {
        error: "server_misconfigured",
        detail: INGEST_MISCONFIGURED_DETAIL,
      },
      { status: 503 },
    );
  }

  const secret = process.env.HUNTER_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "server_misconfigured", detail: "HUNTER_WEBHOOK_SECRET not set" }, { status: 500 });
  }

  if (!bearerMatchesSecret(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const result = await ingestLead(body);
  return NextResponse.json(result.body, { status: result.status });
}
