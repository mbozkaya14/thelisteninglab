-- The Listening Lab: database setup for Supabase
-- Students use the site without an account. Teachers sign up, add lessons under their
-- own name, can view every teacher's lessons, and can edit only their own.
-- Run this once in the SQL editor of a new Supabase project.

-- Teacher profiles ------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  full_name text not null default '' check (char_length(full_name) <= 80),
  role text not null default 'teacher' check (role in ('student', 'teacher')),
  created_at timestamptz not null default now()
);

create or replace function public.is_teacher()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'teacher');
$$;

-- Every account created from this site is a teacher account.
-- Accounts created by other apps in the same project are left alone.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.raw_user_meta_data ->> 'app', '') <> 'listening-lab' then
    return new;
  end if;
  insert into public.profiles (id, email, full_name, role)
  values (new.id, new.email,
          left(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 80), 'teacher');
  return new;
end $$;
drop trigger if exists on_auth_user_created_listening_lab on auth.users;
create trigger on_auth_user_created_listening_lab
  after insert on auth.users for each row execute function public.handle_new_user();

-- Lessons -----------------------------------------------------------------------
create table if not exists public.lessons (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  description text not null default '',
  level text not null default 'B1' check (level in ('A1','A2','B1','B2','C1','C2')),
  audio_path text,
  questions jsonb not null default '[]'::jsonb,   -- [{ "q": "...", "options": ["...", "..."] }]
  pass_mark int not null default 100 check (pass_mark between 1 and 100),
  published boolean not null default false,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  author_name text not null default '',            -- kept in step with the author's profile
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists lessons_created_by_idx on public.lessons (created_by);

-- Answer keys and transcripts live apart from lessons so students never receive them directly.
create table if not exists public.lesson_keys (
  lesson_id uuid primary key references public.lessons (id) on delete cascade,
  answers int[] not null default '{}'
);
create table if not exists public.lesson_transcripts (
  lesson_id uuid primary key references public.lessons (id) on delete cascade,
  transcript text not null default '',
  notes jsonb not null default '[]'::jsonb         -- [{ "phrase", "t", "title", "desc" }]
);

-- Anonymous quiz results, for teachers' attempt and pass-rate figures
create table if not exists public.attempts (
  id bigint generated always as identity primary key,
  user_id uuid,
  lesson_id uuid not null references public.lessons (id) on delete cascade,
  answers int[],
  score int not null,
  total int not null,
  passed boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists attempts_lesson_idx on public.attempts (lesson_id);

-- Ownership and author name are set by the database, never by the browser
create or replace function public.lesson_before_write()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(new.created_by, (select auth.uid()));
    new.created_at := now();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.author_name := coalesce((select full_name from public.profiles where id = new.created_by), '');
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists lesson_before_write on public.lessons;
create trigger lesson_before_write before insert or update on public.lessons
  for each row execute function public.lesson_before_write();

create or replace function public.profile_name_sync()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.full_name is distinct from old.full_name then
    update public.lessons set author_name = new.full_name where created_by = new.id;
  end if;
  return new;
end $$;
drop trigger if exists profile_name_sync on public.profiles;
create trigger profile_name_sync after update of full_name on public.profiles
  for each row execute function public.profile_name_sync();

create or replace function public.owns_lesson(p_lesson uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.lessons where id = p_lesson and created_by = (select auth.uid()));
$$;

-- Row level security --------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.lessons enable row level security;
alter table public.lesson_keys enable row level security;
alter table public.lesson_transcripts enable row level security;
alter table public.attempts enable row level security;

create policy "own or teacher reads profiles" on public.profiles
  for select to authenticated using (id = (select auth.uid()) or (select public.is_teacher()));
create policy "users update own profile" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "anyone reads published, teachers read all" on public.lessons
  for select to anon, authenticated using (published or (select public.is_teacher()));
create policy "teachers create their own lessons" on public.lessons
  for insert to authenticated with check ((select public.is_teacher()) and created_by = (select auth.uid()));
create policy "authors update their lessons" on public.lessons
  for update to authenticated using (created_by = (select auth.uid()) and (select public.is_teacher()))
  with check (created_by = (select auth.uid()));
create policy "authors delete their lessons" on public.lessons
  for delete to authenticated using (created_by = (select auth.uid()) and (select public.is_teacher()));

create policy "teachers read keys" on public.lesson_keys
  for select to authenticated using ((select public.is_teacher()));
create policy "authors add keys" on public.lesson_keys
  for insert to authenticated with check (public.owns_lesson(lesson_id));
create policy "authors change keys" on public.lesson_keys
  for update to authenticated using (public.owns_lesson(lesson_id)) with check (public.owns_lesson(lesson_id));
create policy "authors remove keys" on public.lesson_keys
  for delete to authenticated using (public.owns_lesson(lesson_id));

create policy "teachers read transcripts" on public.lesson_transcripts
  for select to authenticated using ((select public.is_teacher()));
create policy "authors add transcripts" on public.lesson_transcripts
  for insert to authenticated with check (public.owns_lesson(lesson_id));
create policy "authors change transcripts" on public.lesson_transcripts
  for update to authenticated using (public.owns_lesson(lesson_id)) with check (public.owns_lesson(lesson_id));
create policy "authors remove transcripts" on public.lesson_transcripts
  for delete to authenticated using (public.owns_lesson(lesson_id));

create policy "teachers read attempts" on public.attempts
  for select to authenticated using ((select public.is_teacher()));

-- Grades a quiz for anyone, signed in or not. On a pass it returns the transcript and notes.
create or replace function public.grade_lesson(p_lesson uuid, p_answers int[], p_record boolean default true)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key int[]; v_total int; v_score int := 0; v_pass int; v_passed boolean;
  v_teacher boolean := public.is_teacher();
  v_tr record;
begin
  select l.pass_mark into v_pass from public.lessons l
   where l.id = p_lesson and (l.published or v_teacher);
  if v_pass is null then raise exception 'Lesson not found'; end if;
  select answers into v_key from public.lesson_keys where lesson_id = p_lesson;
  v_total := coalesce(array_length(v_key, 1), 0);
  if v_total = 0 then raise exception 'This lesson has no questions yet'; end if;
  if coalesce(array_length(p_answers, 1), 0) > 50 then raise exception 'Too many answers'; end if;
  for i in 1..v_total loop
    if p_answers[i] is not distinct from v_key[i] then v_score := v_score + 1; end if;
  end loop;
  v_passed := v_score * 100 >= v_pass * v_total;
  if p_record and not v_teacher then
    insert into public.attempts (user_id, lesson_id, answers, score, total, passed)
    values (null, p_lesson, null, v_score, v_total, v_passed);
  end if;
  if v_passed then
    select transcript, notes into v_tr from public.lesson_transcripts where lesson_id = p_lesson;
    return json_build_object('score', v_score, 'total', v_total, 'passed', true,
      'transcript', coalesce(v_tr.transcript, ''), 'notes', coalesce(v_tr.notes, '[]'::jsonb));
  end if;
  return json_build_object('score', v_score, 'total', v_total, 'passed', false);
end $$;

-- Grants ----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select on public.lessons to anon;
grant select, insert, update, delete on public.lessons to authenticated;
grant select, insert, update, delete on public.lesson_keys to authenticated;
grant select, insert, update, delete on public.lesson_transcripts to authenticated;
grant select on public.attempts to authenticated;
grant select on public.profiles to authenticated;
revoke update on public.profiles from authenticated;
grant update (full_name) on public.profiles to authenticated;
revoke all on public.profiles, public.lesson_keys, public.lesson_transcripts, public.attempts from anon;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.lesson_before_write() from public, anon, authenticated;
revoke execute on function public.profile_name_sync() from public, anon, authenticated;
revoke execute on function public.owns_lesson(uuid) from public, anon;
grant execute on function public.owns_lesson(uuid) to authenticated;
revoke execute on function public.grade_lesson(uuid, int[], boolean) from public;
grant execute on function public.grade_lesson(uuid, int[], boolean) to anon, authenticated;
revoke execute on function public.is_teacher() from public;
grant execute on function public.is_teacher() to anon, authenticated;

-- Audio storage ------------------------------------------------------------------------
-- Private bucket: published lessons' audio plays for anyone through short-lived links;
-- each file sits in a folder named after its lesson, and only that lesson's author can change it.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('lesson-audio', 'lesson-audio', false, 52428800, array['audio/*'])
on conflict (id) do nothing;

create policy "anyone plays published audio" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'lesson-audio' and ((select public.is_teacher())
         or exists (select 1 from public.lessons l where l.audio_path = name and l.published)));
create policy "teachers upload to their lessons" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'lesson-audio' and (select public.is_teacher()) and (
    not exists (select 1 from public.lessons l where l.id::text = (storage.foldername(name))[1])
    or exists (select 1 from public.lessons l where l.id::text = (storage.foldername(name))[1] and l.created_by = (select auth.uid()))));
create policy "authors update their audio" on storage.objects
  for update to authenticated
  using (bucket_id = 'lesson-audio' and exists (select 1 from public.lessons l where l.id::text = (storage.foldername(name))[1] and l.created_by = (select auth.uid())))
  with check (bucket_id = 'lesson-audio' and exists (select 1 from public.lessons l where l.id::text = (storage.foldername(name))[1] and l.created_by = (select auth.uid())));
create policy "authors delete their audio" on storage.objects
  for delete to authenticated
  using (bucket_id = 'lesson-audio' and exists (select 1 from public.lessons l where l.id::text = (storage.foldername(name))[1] and l.created_by = (select auth.uid())));
