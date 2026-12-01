-- OlympiadIQ — Question Creator (upload study material → AI practice questions).
-- Run after 021 (credit wallet). Safe to re-run.
--
-- Access model (same as the Question Paper Solver, migration 019):
--   * Students SELECT their own sessions/questions through RLS.
--   * Every write goes through the API routes with the service role, after
--     an ownership check, so the browser can never write rows directly.
--   * Platform admins SELECT everything; generation logs are admin-only.

-- is_platform_admin() is defined in 013/019; recreated defensively (identical).
create or replace function is_platform_admin()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from profiles where id = auth.uid() and role = 'platform_admin'); $$;
revoke execute on function is_platform_admin() from public, anon;
grant execute on function is_platform_admin() to authenticated, service_role;

-- ── Admin settings (single row) ────────────────────────────────────────
create table if not exists qc_settings (
  id               smallint primary key default 1 check (id = 1),
  enabled          boolean not null default true,
  min_questions    integer not null default 5  check (min_questions between 1 and 100),
  max_questions    integer not null default 50 check (max_questions between 1 and 100),
  max_file_mb      integer not null default 10 check (max_file_mb between 1 and 15),
  max_files        integer not null default 5  check (max_files between 1 and 10),
  allowed_formats  text[]  not null default array['jpg','jpeg','png','webp','pdf','doc','docx'],
  allowed_classes  integer[] not null default array[1,2,3,4,5,6,7,8,9,10],
  allowed_types    text[]  not null default array['mcq','msq','tf','fib','match','ar','odd','seq','short','long','num','case','diagram'],
  daily_sets_limit integer not null default 10 check (daily_sets_limit between 1 and 200),
  daily_regen_limit integer not null default 30 check (daily_regen_limit between 0 and 500),
  updated_at       timestamptz not null default now(),
  updated_by       uuid references auth.users(id) on delete set null,
  check (min_questions <= max_questions)
);
insert into qc_settings (id) values (1) on conflict (id) do nothing;

-- ── Sessions (one upload = one session = one question set) ─────────────
create table if not exists qc_sessions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users(id) on delete cascade,
  title            text not null default 'Untitled set' check (length(title) <= 120),
  subject          text check (length(subject) <= 60),
  class_level      integer check (class_level between 1 and 10),
  board            text check (board in ('CBSE','ICSE','SOF','General')),
  topic            text check (length(topic) <= 120),
  summary          text,
  subtopics        jsonb not null default '[]',   -- [{ "name": "...", "notes": "..." }] — the reusable content representation
  has_diagrams     boolean not null default false,
  source_files     jsonb not null default '[]',   -- [{ name, size, ext, path }] (paths cleared once analysed)
  config           jsonb not null default '{}',   -- last generation settings
  total_questions  integer not null default 0,
  status           text not null default 'uploading'
                   check (status in ('uploading','analysing','ready','generating','generated','partial','failed','unreadable')),
  status_message   text,
  saved            boolean not null default false,
  ai_input_tokens  bigint not null default 0,
  ai_output_tokens bigint not null default 0,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists qc_sessions_user_idx on qc_sessions (user_id, created_at desc);
create index if not exists qc_sessions_status_idx on qc_sessions (status);

-- ── Questions ──────────────────────────────────────────────────────────
create table if not exists qc_questions (
  id              uuid primary key default gen_random_uuid(),
  session_id      uuid not null references qc_sessions(id) on delete cascade,
  user_id         uuid not null references auth.users(id) on delete cascade,
  question_number integer not null check (question_number >= 1),
  question_type   text not null check (question_type in ('mcq','msq','tf','fib','match','ar','odd','seq','short','long','num','case','diagram')),
  difficulty      text not null check (difficulty in ('easy','medium','hard')),
  topic           text check (length(topic) <= 120),
  question_text   text not null check (length(question_text) between 1 and 4000),
  options         jsonb,            -- string[] (mcq/msq/odd/seq/case/diagram/ar) or { left: [], right: [] } (match)
  correct_answer  jsonb not null,   -- index | index[] | boolean | string
  explanation     text check (length(explanation) <= 4000),
  marks           integer check (marks between 0 and 20),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists qc_questions_session_idx on qc_questions (session_id, question_number);

-- ── Generation logs (admin-only) ───────────────────────────────────────
create table if not exists qc_generation_logs (
  id              uuid primary key default gen_random_uuid(),
  session_id      uuid references qc_sessions(id) on delete set null,
  user_id         uuid references auth.users(id) on delete set null,
  kind            text not null check (kind in ('analyse','generate','regenerate')),
  status          text not null check (status in ('success','partial','failed')),
  error_message   text,
  requested       integer,
  delivered       integer,
  credits_charged integer not null default 0,
  providers       text[] not null default '{}',
  input_tokens    bigint not null default 0,
  output_tokens   bigint not null default 0,
  est_cost_usd    numeric(10,5) not null default 0,
  duration_ms     integer,
  created_at      timestamptz not null default now()
);
create index if not exists qc_logs_created_idx on qc_generation_logs (created_at desc);
create index if not exists qc_logs_user_idx on qc_generation_logs (user_id, kind, created_at desc);

-- ── updated_at ─────────────────────────────────────────────────────────
create or replace function qc_touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end; $$;
drop trigger if exists qc_sessions_touch on qc_sessions;
create trigger qc_sessions_touch before update on qc_sessions for each row execute function qc_touch_updated_at();
drop trigger if exists qc_questions_touch on qc_questions;
create trigger qc_questions_touch before update on qc_questions for each row execute function qc_touch_updated_at();

-- ── RLS ────────────────────────────────────────────────────────────────
alter table qc_settings enable row level security;
alter table qc_sessions enable row level security;
alter table qc_questions enable row level security;
alter table qc_generation_logs enable row level security;

drop policy if exists qc_settings_read on qc_settings;
create policy qc_settings_read on qc_settings for select to authenticated using (true);

drop policy if exists qc_sessions_read on qc_sessions;
create policy qc_sessions_read on qc_sessions for select to authenticated
  using (user_id = auth.uid() or is_platform_admin());

drop policy if exists qc_questions_read on qc_questions;
create policy qc_questions_read on qc_questions for select to authenticated
  using (user_id = auth.uid() or is_platform_admin());

drop policy if exists qc_logs_read on qc_generation_logs;
create policy qc_logs_read on qc_generation_logs for select to authenticated
  using (is_platform_admin());

-- No INSERT/UPDATE/DELETE policies: writes are service-role only.
revoke insert, update, delete on qc_settings, qc_sessions, qc_questions, qc_generation_logs from anon, authenticated;

-- ── Private storage bucket ─────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit)
values ('question-creator', 'question-creator', false, 20971520)
on conflict (id) do update set public = false, file_size_limit = 20971520;

-- ── Credits: register the feature (free until priced in /admin/credits/pricing)
-- The price is "credits per 10 questions"; a set of N questions costs
-- price × ceil(N / 10), charged as ONE ledger entry by credit_deduct_units.
insert into feature_credit_costs (feature_key, feature_name)
values ('question_creator', 'Question Creator (per 10 questions)')
on conflict (feature_key) do nothing;

-- Same as credit_deduct (021) but charges `p_units` × the feature price in a
-- single atomic credit_apply call (wallet row locked, idempotent key).
create or replace function credit_deduct_units(
  p_user_id uuid,
  p_feature_key text,
  p_units integer,
  p_idempotency_key text,
  p_reference_id text default null,
  p_metadata jsonb default '{}'
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_feature feature_credit_costs%rowtype;
  v_balance bigint;
  v_cost bigint;
  r record;
begin
  if p_units is null or p_units < 1 or p_units > 100 then
    return jsonb_build_object('ok', false, 'error', 'INVALID_UNITS');
  end if;
  select * into v_feature from feature_credit_costs where feature_key = p_feature_key;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'FEATURE_NOT_FOUND');
  end if;

  select coalesce((select balance from credit_wallets where user_id = p_user_id), 0) into v_balance;

  if not v_feature.is_enabled or coalesce(v_feature.credit_cost, 0) = 0 then
    return jsonb_build_object('ok', true, 'status', 'free', 'cost', 0, 'balance', v_balance, 'transaction_id', null);
  end if;

  v_cost := v_feature.credit_cost::bigint * p_units;

  if not credit_is_eligible_student(p_user_id) then
    return jsonb_build_object('ok', false, 'error', 'NOT_ELIGIBLE', 'cost', v_cost, 'balance', v_balance);
  end if;

  begin
    select * into r from credit_apply(
      p_user_id, 'usage', -v_cost, 'usage:' || p_idempotency_key,
      p_feature_key, p_reference_id, v_feature.feature_name,
      coalesce(p_metadata, '{}') || jsonb_build_object('unit_cost', v_feature.credit_cost, 'units', p_units)
    );
  exception when raise_exception then
    if sqlerrm = 'INSUFFICIENT_CREDITS' then
      select coalesce((select balance from credit_wallets where user_id = p_user_id), 0) into v_balance;
      return jsonb_build_object('ok', false, 'error', 'INSUFFICIENT_CREDITS', 'cost', v_cost, 'balance', v_balance);
    end if;
    raise;
  end;

  return jsonb_build_object(
    'ok', true,
    'status', case when r.duplicate then 'duplicate' else 'charged' end,
    'cost', v_cost, 'balance', r.balance, 'transaction_id', r.transaction_id
  );
end;
$$;
revoke execute on function credit_deduct_units(uuid, text, integer, text, text, jsonb) from public, anon, authenticated;
grant execute on function credit_deduct_units(uuid, text, integer, text, text, jsonb) to service_role;
