import Link from "next/link";
import { notFound } from "next/navigation";

import { DraftOpenedRecorder } from "@/components/DraftOpenedRecorder";
import { firstTouchEmail, outreachGmailCompose, outreachMailto } from "@/lib/outreach-mailto";
import { leadHref, queueHref, queueStatus, queueView } from "@/lib/lead-queue";
import { createClient } from "@/lib/supabase/server";
import type { OutboundLead } from "@/lib/types";

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; view?: string }>;
}

export default async function LeadDraftPage({ params, searchParams }: PageProps) {
  const { id } = await params;
  const sp = await searchParams;
  const queue = queueStatus(sp.from);
  const view = queueView(sp.view);
  const supabase = await createClient();
  const { data: lead, error } = await supabase.from("outbound_leads").select("*").eq("id", id).single();
  if (error || !lead) notFound();

  const row = lead as OutboundLead;
  const draft = firstTouchEmail(row);
  const mailto = outreachMailto(row);
  const gmailHref = outreachGmailCompose(row);

  return (
    <div className="space-y-4">
      <nav className="flex items-center justify-between gap-3 text-sm font-medium">
        <Link href={leadHref(row.id, queue, view)} className="py-3 text-indigo-600">
          ← Lead
        </Link>
        <Link href={queueHref(view === "call" ? queue : "all", view)} className="py-3 text-indigo-600">
          Queue
        </Link>
      </nav>

      <section className="rounded-2xl border border-violet-200 bg-white p-5 shadow-sm">
        <h1 className="text-2xl font-bold text-slate-900">Email draft</h1>
        <p className="mt-1 text-sm text-slate-600">
          Review this draft, then open it in your mail app and send it yourself. The CRM does not send email.
        </p>

        {!draft ? (
          <p className="mt-4 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900">
            This lead has no email address, so a draft can&apos;t be opened.
          </p>
        ) : (
          <>
            <DraftOpenedRecorder leadId={row.id} />
            <dl className="mt-4 space-y-3 text-sm">
              <div>
                <dt className="font-semibold text-slate-500">To</dt>
                <dd className="text-base font-semibold text-violet-900">{draft.to}</dd>
              </div>
              <div>
                <dt className="font-semibold text-slate-500">From</dt>
                <dd>{draft.from}</dd>
              </div>
              <div>
                <dt className="font-semibold text-slate-500">Subject</dt>
                <dd className="font-semibold text-slate-900">{draft.subject}</dd>
              </div>
              <div>
                <dt className="font-semibold text-slate-500">Body</dt>
                <dd>
                  <pre className="mt-1 whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-3 font-sans text-sm text-slate-800">
                    {draft.body}
                  </pre>
                </dd>
              </div>
            </dl>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              {mailto ? (
                <a
                  href={mailto}
                  className="inline-flex min-h-[48px] items-center justify-center rounded-xl bg-violet-700 px-6 py-3 text-base font-bold text-white"
                >
                  Open draft in mail app
                </a>
              ) : null}
              {gmailHref ? (
                <a
                  href={gmailHref}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-[48px] items-center justify-center rounded-xl border border-violet-300 bg-white px-6 py-3 text-base font-semibold text-violet-900"
                >
                  Open draft in Gmail
                </a>
              ) : null}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
