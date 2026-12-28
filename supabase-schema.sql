-- Remote Job Hunter — Stage 1 Persistent Deduplication & Engine Log Schema
-- Designed for single-user dogfooding now and multi-tenant SaaS (Stage 4) later.
-- Run this once in your Supabase SQL Editor, then set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env / hosting.

create table if not exists public.applications (
  id text primary key,
  user_id text not null default 'owner',
  job_id text not null,
  record_type text not null default 'JOB_APP', -- JOB_APP | OUTREACH | FORM_REMINDER
  company text not null,
  normalized_company text not null,
  job_title text not null,
  normalized_title text not null,
  canonical_job_url text,
  apply_url text,
  recipient_email text not null default '',
  corporate_domain text,
  actual_delivered_to text,
  delivery_mode text,
  status text not null, -- SENT | FORM_REMINDER | FAILED | SKIPPED_DUPLICATE | QUEUED | PORTAL
  mx_verified boolean default false,
  message_id text,
  error_message text,
  subject text not null default '',
  cv_attached text not null default '',
  payload jsonb not null default '{}'::jsonb,
  sent_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- Hard database-level deduplication (including LOCKED_SENDING atomic pre-send lock):
-- Mathematically prevents applying twice to the same canonical job URL,
-- while allowing retries if a previous attempt FAILED.
create unique index if not exists applications_unique_canonical_url_idx
  on public.applications (user_id, canonical_job_url)
  where canonical_job_url is not null
    and canonical_job_url <> ''
    and status in ('LOCKED_SENDING', 'SENT', 'FORM_REMINDER', 'PORTAL');

-- Prevents applying twice to the same normalized company + role title
create unique index if not exists applications_unique_company_role_idx
  on public.applications (user_id, normalized_company, normalized_title)
  where normalized_company <> ''
    and normalized_title <> ''
    and status in ('LOCKED_SENDING', 'SENT', 'FORM_REMINDER', 'PORTAL');

-- Prevents emailing the same corporate domain twice for active applications
create unique index if not exists applications_unique_company_domain_idx
  on public.applications (user_id, corporate_domain)
  where corporate_domain is not null
    and corporate_domain <> ''
    and status in ('LOCKED_SENDING', 'SENT', 'FORM_REMINDER', 'PORTAL');

-- Prevents emailing the same exact recipient address twice
create unique index if not exists applications_unique_recipient_email_idx
  on public.applications (user_id, recipient_email)
  where recipient_email is not null
    and recipient_email <> ''
    and status in ('LOCKED_SENDING', 'SENT', 'FORM_REMINDER', 'PORTAL');

create index if not exists applications_user_sent_at_idx
  on public.applications (user_id, sent_at desc);

-- Live Engine Activity & Error Log (visible right inside the web dashboard)
create table if not exists public.engine_logs (
  id text primary key,
  user_id text not null default 'owner',
  level text not null, -- INFO | SUCCESS | WARN | ERROR
  category text not null, -- DISPATCH | DEDUP | MX_VERIFY | FORM_REMINDER | STORAGE
  company text,
  job_title text,
  target text,
  message text not null,
  detail text,
  created_at timestamptz not null default now()
);

create index if not exists engine_logs_user_created_idx
  on public.engine_logs (user_id, created_at desc);

-- Lock down direct public access (server routes use SUPABASE_SERVICE_ROLE_KEY)
alter table public.applications enable row level security;
alter table public.engine_logs enable row level security;
