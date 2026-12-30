import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LeadWorkflow } from "@/components/LeadWorkflow";
import { findNextLead, leadHref, queueHref, queueStatus, queueView } from "@/lib/lead-queue";
import { isMobileDevice } from "@/lib/phone";
import { createClient } from "@/lib/supabase/server";
import type { OutboundActivity, OutboundLead } from "@/lib/types";

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; view?: string }>;
}

export default async function LeadDetailPage({ params, searchParams }: PageProps) {
  const { id } = await params;
  const sp = await searchParams;
  const queue = queueStatus(sp.from);
  const view = queueView(sp.view);
  const supabase = await createClient();

  const { data: lead, error } = await supabase.from("outbound_leads").select("*").eq("id", id).single();

  if (error || !lead) notFound();

  const row = lead as OutboundLead;

  const [{ data: activities, error: logErr }, next] = await Promise.all([
    supabase.from("outbound_activities").select("*").eq("lead_id", id).order("created_at", { ascending: false }),
    findNextLead(supabase, row, queue),
  ]);

  const log = (activities ?? []) as OutboundActivity[];
  const mobile = isMobileDevice((await headers()).get("user-agent"));

  return (
    <div className="space-y-3">
      <nav className="flex items-center justify-between gap-3 text-sm font-medium">
        <Link href={queueHref(view === "call" ? queue : "all", view)} className="py-3 text-indigo-600">
          ← Queue
        </Link>
        {next ? (
          <Link href={leadHref(next.id, queue, view)} className="py-3 text-indigo-600">
            Next lead →
          </Link>
        ) : null}
      </nav>
      {logErr ? <p className="text-sm text-rose-700">Couldn&apos;t load this lead&apos;s activity. Reload to try again.</p> : null}
      <LeadWorkflow key={row.id} lead={row} activities={log} mobile={mobile} queue={queue} queueTab={view} next={next} />
    </div>
  );
}
