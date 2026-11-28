-- Averon AI — Supabase PostgreSQL Schema & Row Level Security (RLS)
-- Execute this script in the Supabase SQL Editor before deploying live Supabase mode.

create extension if not exists "pgcrypto";

-- 1. Profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  display_name text not null default 'Averon User',
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Conversations
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null default 'New conversation',
  model text not null default 'gemini-4-hydrogen',
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_conversations_user_updated
  on public.conversations (user_id, updated_at desc);

-- 3. Messages
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system')),
  content text not null,
  attachments jsonb not null default '[]'::jsonb,
  token_estimate integer not null default 0,
  status text not null default 'completed' check (status in ('completed', 'stopped', 'error')),
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_conversation_created
  on public.messages (conversation_id, created_at asc);

create index if not exists idx_messages_user_id
  on public.messages (user_id);

-- 4. User Settings
create table if not exists public.user_settings (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  theme text not null default 'dark' check (theme in ('dark')),
  preferred_model text not null default 'gemini-4-hydrogen',
  response_style text not null default 'balanced' check (response_style in ('concise', 'balanced', 'detailed')),
  updated_at timestamptz not null default now()
);

-- 5. Usage Counters (server-updated daily rate & token accounting)
create table if not exists public.usage_counters (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  usage_date date not null default current_date,
  request_count integer not null default 0,
  estimated_tokens integer not null default 0,
  updated_at timestamptz not null default now(),
  unique (user_id, usage_date)
);

-- 6. Admin Roles (server-verified only; no public insert/update policy)
create table if not exists public.admin_roles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  role text not null check (role in ('admin', 'moderator')),
  granted_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- 7. Feedback & Abuse Reports
create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete set null,
  category text not null check (category in ('bug', 'feedback', 'abuse_report')),
  subject text not null,
  details text not null,
  status text not null default 'open' check (status in ('open', 'reviewed', 'resolved')),
  created_at timestamptz not null default now()
);

-- Updated-at trigger helper (pinned search_path)
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_conversations_updated_at on public.conversations;
create trigger trg_conversations_updated_at
  before update on public.conversations
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_user_settings_updated_at on public.user_settings;
create trigger trg_user_settings_updated_at
  before update on public.user_settings
  for each row execute function public.handle_updated_at();

create or replace function public.touch_conversation_updated_at()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  update public.conversations
    set updated_at = now()
    where id = new.conversation_id;
  return new;
end;
$$;

drop trigger if exists trg_messages_touch_conversation on public.messages;
create trigger trg_messages_touch_conversation
  after insert on public.messages
  for each row execute function public.touch_conversation_updated_at();

-- Auto-create profile & settings on signup (email or Google OAuth)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name, avatar_url)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
      split_part(coalesce(new.email, 'User'), '@', 1)
    ),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;

  insert into public.user_settings (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

insert into public.profiles (id, email, display_name, avatar_url)
select
  u.id,
  coalesce(u.email, ''),
  coalesce(
    nullif(trim(u.raw_user_meta_data ->> 'display_name'), ''),
    nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(u.raw_user_meta_data ->> 'name'), ''),
    split_part(coalesce(u.email, 'User'), '@', 1)
  ),
  u.raw_user_meta_data ->> 'avatar_url'
from auth.users u
on conflict (id) do nothing;

insert into public.user_settings (user_id)
select p.id
from public.profiles p
on conflict (user_id) do nothing;

-- Atomic daily usage counter RPC (called server-side with user's authenticated token)
create or replace function public.increment_usage_counter(p_tokens integer default 0)
returns integer
language plpgsql
security definer set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  insert into public.usage_counters (user_id, usage_date, request_count, estimated_tokens)
  values (v_uid, current_date, 1, greatest(0, p_tokens))
  on conflict (user_id, usage_date)
  do update set
    request_count = public.usage_counters.request_count + 1,
    estimated_tokens = public.usage_counters.estimated_tokens + greatest(0, p_tokens),
    updated_at = now()
  returning request_count into v_count;

  return v_count;
end;
$$;

revoke all on function public.increment_usage_counter(integer) from public, anon;
grant execute on function public.increment_usage_counter(integer) to authenticated;

-- Enable Row Level Security across all tables
alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.user_settings enable row level security;
alter table public.usage_counters enable row level security;
alter table public.admin_roles enable row level security;
alter table public.feedback enable row level security;

-- Profiles RLS
drop policy if exists "Users select own profile" on public.profiles;
create policy "Users select own profile"
  on public.profiles for select
  using (auth.uid() = id);

drop policy if exists "Users update own profile" on public.profiles;
create policy "Users update own profile"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Conversations RLS
drop policy if exists "Users select own conversations" on public.conversations;
create policy "Users select own conversations"
  on public.conversations for select
  using (auth.uid() = user_id);

drop policy if exists "Users insert own conversations" on public.conversations;
create policy "Users insert own conversations"
  on public.conversations for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users update own conversations" on public.conversations;
create policy "Users update own conversations"
  on public.conversations for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users delete own conversations" on public.conversations;
create policy "Users delete own conversations"
  on public.conversations for delete
  using (auth.uid() = user_id);

-- Messages RLS
drop policy if exists "Users select own messages" on public.messages;
create policy "Users select own messages"
  on public.messages for select
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = auth.uid()
    )
  );

drop policy if exists "Users insert own messages" on public.messages;
create policy "Users insert own messages"
  on public.messages for insert
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = auth.uid()
    )
  );

drop policy if exists "Users update own messages" on public.messages;
create policy "Users update own messages"
  on public.messages for update
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = auth.uid()
    )
  )
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = auth.uid()
    )
  );

drop policy if exists "Users delete own messages" on public.messages;
create policy "Users delete own messages"
  on public.messages for delete
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = auth.uid()
    )
  );

-- User Settings RLS
drop policy if exists "Users select own settings" on public.user_settings;
create policy "Users select own settings"
  on public.user_settings for select
  using (auth.uid() = user_id);

drop policy if exists "Users update own settings" on public.user_settings;
create policy "Users update own settings"
  on public.user_settings for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Usage Counters RLS (read-only to owner; updates happen via increment_usage_counter RPC)
drop policy if exists "Users select own usage" on public.usage_counters;
create policy "Users select own usage"
  on public.usage_counters for select
  using (auth.uid() = user_id);

-- Admin Roles RLS (read-only for self; no client inserts/updates allowed)
drop policy if exists "Users read own admin role" on public.admin_roles;
create policy "Users read own admin role"
  on public.admin_roles for select
  using (auth.uid() = user_id);

-- Feedback RLS
drop policy if exists "Users insert own feedback" on public.feedback;
create policy "Users insert own feedback"
  on public.feedback for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users select own feedback" on public.feedback;
create policy "Users select own feedback"
  on public.feedback for select
  using (auth.uid() = user_id);

drop policy if exists "Admins manage feedback" on public.feedback;
create policy "Admins manage feedback"
  on public.feedback for all
  using (
    exists (
      select 1 from public.admin_roles ar
      where ar.user_id = auth.uid() and ar.role in ('admin', 'moderator')
    )
  )
  with check (
    exists (
      select 1 from public.admin_roles ar
      where ar.user_id = auth.uid() and ar.role in ('admin', 'moderator')
    )
  );

-- Private storage bucket for uploads (no public access)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'averon-private-uploads',
  'averon-private-uploads',
  false,
  10485760,
  array['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain', 'text/markdown']
)
on conflict (id) do nothing;

drop policy if exists "Users manage own private objects" on storage.objects;
create policy "Users manage own private objects"
  on storage.objects for all
  to authenticated
  using (
    bucket_id = 'averon-private-uploads'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'averon-private-uploads'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
