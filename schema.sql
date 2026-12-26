-- Manhwa Tracker database setup.
-- Paste all of this into Supabase > SQL Editor and press Run. Safe to run again.

create table if not exists public.manhwa_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  anilist_id integer,
  kitsu_id integer,
  title text not null check (char_length(title) between 1 and 300),
  cover_url text check (cover_url ~* '^https://'),
  description text,
  genres text[] not null default '{}',
  release_status text,
  total_chapters integer check (total_chapters >= 0),
  latest_chapter numeric check (latest_chapter >= 0),
  current_chapter numeric not null default 0 check (current_chapter >= 0),
  status text not null default 'plan'
    check (status in ('reading', 'completed', 'plan', 'hold', 'dropped')),
  rating smallint check (rating between 1 and 10),
  notes text check (char_length(notes) <= 5000),
  reading_url text check (reading_url ~* '^https?://'),
  created_at timestamptz not null default now(),
  last_read_at timestamptz not null default now(),
  unique (user_id, anilist_id)
);

-- Titles that come from Kitsu instead of AniList.
alter table public.manhwa_entries add column if not exists kitsu_id integer;
create unique index if not exists manhwa_entries_user_kitsu on public.manhwa_entries (user_id, kitsu_id);

-- Newest chapter found automatically, and its MangaUpdates series number.
alter table public.manhwa_entries add column if not exists auto_chapter numeric;
alter table public.manhwa_entries add column if not exists mu_id bigint;

-- Remember when a chapter was last read.
create or replace function public.touch_last_read()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.current_chapter is distinct from old.current_chapter then
    new.last_read_at = now();
  end if;
  return new;
end $$;

drop trigger if exists touch_last_read on public.manhwa_entries;
create trigger touch_last_read before update on public.manhwa_entries
  for each row execute function public.touch_last_read();

-- Privacy: signed-in people can only see and change their own rows.
alter table public.manhwa_entries enable row level security;
revoke all on public.manhwa_entries from anon, authenticated;
grant select, insert, update, delete on public.manhwa_entries to authenticated;

drop policy if exists "Own entries only" on public.manhwa_entries;
create policy "Own entries only" on public.manhwa_entries
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
