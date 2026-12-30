-- Record draft-open and sent-email evidence without rewriting existing leads.
-- Apply after merge. Existing notes such as "Emailed Dec 29" stay the historical record.

alter table public.outbound_leads
  add column if not exists emailed_at timestamptz;

alter table public.outbound_leads
  add column if not exists email_draft_opened_at timestamptz;

comment on column public.outbound_leads.emailed_at is
  'When the owner marked this lead as emailed. Opening a draft does not set this.';

comment on column public.outbound_leads.email_draft_opened_at is
  'When a first-touch draft was opened for review. This is not a send.';

do $$ begin
  alter type outbound_activity_type add value if not exists 'email_draft_opened';
exception
  when duplicate_object then null;
end $$;

do $$ begin
  alter type outbound_activity_type add value if not exists 'email_sent';
exception
  when duplicate_object then null;
end $$;
