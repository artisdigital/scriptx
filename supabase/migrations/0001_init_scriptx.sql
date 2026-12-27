-- ============================================================================
-- ScriptX Database Schema (Supabase / PostgreSQL 15+)
-- Tables: users, credits, credit_ledger, transcripts, hook_vault,
--         batch_jobs, batch_items, ip_rate_limits
-- ============================================================================

create extension if not exists "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. Enums
-- ----------------------------------------------------------------------------
do $$ begin
  create type public.video_platform as enum (
    'tiktok',
    'instagram',
    'youtube',
    'facebook',
    'upload'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.plan_tier as enum (
    'free',
    'creator',
    'agency'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.batch_status as enum (
    'queued',
    'processing',
    'completed',
    'partial',
    'failed'
  );
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------------
-- 2. Users (profile mirror of auth.users)
-- ----------------------------------------------------------------------------
create table if not exists public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  email text unique not null,
  full_name text,
  avatar_url text,
  plan public.plan_tier not null default 'free',
  billing_customer_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 3. Credits & Append-Only Credit Ledger
-- ----------------------------------------------------------------------------
create table if not exists public.credits (
  user_id uuid primary key references public.users (id) on delete cascade,
  balance integer not null default 15 check (balance >= 0),
  monthly_allowance integer not null default 15 check (monthly_allowance >= 0),
  lifetime_used integer not null default 0 check (lifetime_used >= 0),
  period_resets_at timestamptz not null default (date_trunc('month', now()) + interval '1 month'),
  updated_at timestamptz not null default now()
);

create table if not exists public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  delta integer not null, -- negative = spend, positive = top-up / refund
  reason text not null,   -- e.g. 'extract_url', 'batch_item', 'monthly_reset', 'cache_hit_free'
  reference_id uuid,      -- optional transcript_id or batch_job_id
  created_at timestamptz not null default now()
);

create index if not exists idx_credit_ledger_user_created
  on public.credit_ledger (user_id, created_at desc);

-- ----------------------------------------------------------------------------
-- 4. Transcripts (Globally Cached by Normalized URL SHA-256 Hash = $0 Dupes)
-- ----------------------------------------------------------------------------
create table if not exists public.transcripts (
  id uuid primary key default gen_random_uuid(),
  normalized_url_hash text unique not null, -- SHA-256 hex of canonicalized URL (or file SHA-256)
  source_url text,
  canonical_url text,
  platform public.video_platform not null,
  title text not null default 'Untitled Short-Form Video',
  author_handle text,
  thumbnail_url text,
  duration_seconds numeric(8, 2) not null default 0,
  language text not null default 'en',
  full_text text not null,
  -- Word-level timestamps from Groq whisper-large-v3-turbo:
  -- [{"word": "Stop", "start": 0.0, "end": 0.28}, ...]
  words jsonb not null default '[]'::jsonb,
  -- Phrase segments for readable display & SRT/VTT export:
  -- [{"id": 0, "start": 0.0, "end": 2.9, "text": "...", "section": "Hook"}]
  segments jsonb not null default '[]'::jsonb,
  -- Structured Viral X-Ray AI Analysis JSON:
  -- {
  --   "hook": { "text": "...", "type": "Pattern Interrupt", "score": 94, "reason": "..." },
  --   "pacing_wpm": 178,
  --   "pacing_verdict": "High-Retention Sweet Spot",
  --   "viral_score": 91,
  --   "sections": [{ "label": "Hook", "start": 0, "end": 3.1, "summary": "...", "text": "..." }],
  --   "retention_triggers": ["Open loop at 0:02", "Visual proof pivot at 0:11"]
  -- }
  analysis jsonb not null default '{}'::jsonb,
  -- Cached default remix scripts:
  -- [{"angle": "...", "hook": "...", "body": "...", "cta": "...", "estimated_seconds": 32}]
  remix_scripts jsonb not null default '[]'::jsonb,
  cache_hit_count integer not null default 0,
  extraction_cost_usd numeric(10, 6) not null default 0,
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_transcripts_platform_created
  on public.transcripts (platform, created_at desc);

create index if not exists idx_transcripts_created_by
  on public.transcripts (created_by, created_at desc);

-- ----------------------------------------------------------------------------
-- 5. Hook Vault (Creator Library of High-Performing Viral Hooks)
-- ----------------------------------------------------------------------------
create table if not exists public.hook_vault (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  transcript_id uuid references public.transcripts (id) on delete set null,
  platform public.video_platform not null,
  source_url text,
  hook_text text not null,
  hook_type text not null,         -- e.g. 'Contrarian Claim', 'Curiosity Gap', 'Negative Warning'
  hook_score integer not null check (hook_score between 0 and 100),
  pacing_wpm integer,
  niche_tags text[] not null default '{}',
  notes text,
  is_favorite boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_hook_vault_user_created
  on public.hook_vault (user_id, created_at desc);

create index if not exists idx_hook_vault_tags
  on public.hook_vault using gin (niche_tags);

-- ----------------------------------------------------------------------------
-- 6. Batch Processing Jobs (Up to 25 URLs per job)
-- ----------------------------------------------------------------------------
create table if not exists public.batch_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.users (id) on delete set null,
  ip_hash text,
  status public.batch_status not null default 'queued',
  total_urls integer not null check (total_urls between 1 and 25),
  completed_urls integer not null default 0,
  failed_urls integer not null default 0,
  cached_hits integer not null default 0,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table if not exists public.batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_job_id uuid not null references public.batch_jobs (id) on delete cascade,
  position integer not null,
  source_url text not null,
  normalized_url_hash text not null,
  platform public.video_platform not null,
  status text not null default 'queued' check (status in ('queued', 'processing', 'completed', 'failed')),
  transcript_id uuid references public.transcripts (id) on delete set null,
  was_cached boolean not null default false,
  error_message text,
  updated_at timestamptz not null default now()
);

create index if not exists idx_batch_items_job_pos
  on public.batch_items (batch_job_id, position asc);

-- ----------------------------------------------------------------------------
-- 7. Anonymous IP Rate Limiting (3 Free Runs / Day)
-- ----------------------------------------------------------------------------
create table if not exists public.ip_rate_limits (
  ip_hash text not null,
  usage_date date not null default (now() at time zone 'utc')::date,
  runs_count integer not null default 0 check (runs_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (ip_hash, usage_date)
);

-- ----------------------------------------------------------------------------
-- 8. Helper Triggers & Atomic RPC Functions
-- ----------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_users_updated_at on public.users;
create trigger trg_users_updated_at
  before update on public.users
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_credits_updated_at on public.credits;
create trigger trg_credits_updated_at
  before update on public.credits
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_transcripts_updated_at on public.transcripts;
create trigger trg_transcripts_updated_at
  before update on public.transcripts
  for each row execute function public.touch_updated_at();

-- Automatically provision profile + starter credits on Supabase Auth signup
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.users (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;

  insert into public.credits (user_id, balance, monthly_allowance)
  values (new.id, 15, 15)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- Atomic credit deduction (skips cost when URL hash already cached)
create or replace function public.consume_user_credits(
  p_user_id uuid,
  p_amount integer,
  p_reason text,
  p_reference_id uuid default null
)
returns table (allowed boolean, remaining_balance integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance integer;
begin
  if p_amount <= 0 then
    select balance into v_balance from public.credits where user_id = p_user_id;
    return query select true, coalesce(v_balance, 0);
    return;
  end if;

  select balance into v_balance
  from public.credits
  where user_id = p_user_id
  for update;

  if v_balance is null or v_balance < p_amount then
    return query select false, coalesce(v_balance, 0);
    return;
  end if;

  update public.credits
  set balance = balance - p_amount,
      lifetime_used = lifetime_used + p_amount
  where user_id = p_user_id
  returning balance into v_balance;

  insert into public.credit_ledger (user_id, delta, reason, reference_id)
  values (p_user_id, -p_amount, p_reason, p_reference_id);

  return query select true, v_balance;
end;
$$;

-- Atomic IP daily rate-limit check (3 free runs/day)
create or replace function public.consume_ip_daily_run(
  p_ip_hash text,
  p_daily_limit integer default 3
)
returns table (allowed boolean, runs_used integer, runs_remaining integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'utc')::date;
  v_count integer;
begin
  insert into public.ip_rate_limits (ip_hash, usage_date, runs_count)
  values (p_ip_hash, v_today, 0)
  on conflict (ip_hash, usage_date) do nothing;

  select runs_count into v_count
  from public.ip_rate_limits
  where ip_hash = p_ip_hash and usage_date = v_today
  for update;

  if v_count >= p_daily_limit then
    return query select false, v_count, 0;
    return;
  end if;

  update public.ip_rate_limits
  set runs_count = runs_count + 1,
      updated_at = now()
  where ip_hash = p_ip_hash and usage_date = v_today
  returning runs_count into v_count;

  return query select true, v_count, greatest(p_daily_limit - v_count, 0);
end;
$$;

-- Increment cache hit counter when returning an existing cached transcript ($0 cost)
create or replace function public.record_transcript_cache_hit(p_transcript_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.transcripts
  set cache_hit_count = cache_hit_count + 1
  where id = p_transcript_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- 9. Row Level Security (RLS)
-- ----------------------------------------------------------------------------
alter table public.users enable row level security;
alter table public.credits enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.transcripts enable row level security;
alter table public.hook_vault enable row level security;
alter table public.batch_jobs enable row level security;
alter table public.batch_items enable row level security;
alter table public.ip_rate_limits enable row level security;

-- Users read/update own profile
create policy "users_select_own" on public.users
  for select using (auth.uid() = id);
create policy "users_update_own" on public.users
  for update using (auth.uid() = id);

-- Credits read-only for owner (mutations via service_role / RPC only)
create policy "credits_select_own" on public.credits
  for select using (auth.uid() = user_id);
create policy "credit_ledger_select_own" on public.credit_ledger
  for select using (auth.uid() = user_id);

-- Cached public URL transcripts are readable; writes go through server service_role
create policy "transcripts_select_authenticated" on public.transcripts
  for select using (platform <> 'upload' or created_by = auth.uid());

-- Hook Vault CRUD scoped strictly to owner
create policy "hook_vault_select_own" on public.hook_vault
  for select using (auth.uid() = user_id);
create policy "hook_vault_insert_own" on public.hook_vault
  for insert with check (auth.uid() = user_id);
create policy "hook_vault_update_own" on public.hook_vault
  for update using (auth.uid() = user_id);
create policy "hook_vault_delete_own" on public.hook_vault
  for delete using (auth.uid() = user_id);

-- Batch jobs & items scoped to owner
create policy "batch_jobs_select_own" on public.batch_jobs
  for select using (auth.uid() = user_id);
create policy "batch_items_select_own" on public.batch_items
  for select using (
    exists (
      select 1 from public.batch_jobs j
      where j.id = batch_items.batch_job_id and j.user_id = auth.uid()
    )
  );
