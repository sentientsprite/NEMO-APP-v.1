-- Follow-up date used by the CRM table and bulk edit.
-- Live rows already have this column from the Haunt follow-up work.
-- This statement is additive and does not rewrite existing leads.

alter table public.outbound_leads
  add column if not exists follow_up_due date;

comment on column public.outbound_leads.follow_up_due is
  'Calendar date for the next follow-up. Due-today uses America/Denver.';

create index if not exists outbound_leads_follow_up_due_idx
  on public.outbound_leads (follow_up_due)
  where follow_up_due is not null;
