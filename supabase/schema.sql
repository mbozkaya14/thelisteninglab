-- The Listening Lab: database schema for Supabase
-- Classes with join codes, student/teacher profiles, lessons with server-side
-- answer keys, transcripts that unlock after a pass, attempts, private audio.

-- Settings only the database can read (holds the teacher sign-up code)
create table if not exists public.app_settings (
  key text primary key,
  value text not null
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

insert into public.app_settings (key, value)
values ('teacher_code', 'T-' || upper(substr(md5(gen_random_uuid()::text), 1, 8)))
on conflict (key) do nothing;

-- Six-character class codes without look-alike characters
create or replace function public.gen_class_code()
returns text language plpgsql volatile set search_path = '' as $$
declare
  chars text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  result text := '';
begin
  for i in 1..6 loop
    result := result || substr(chars, 1 + floor(random() * length(chars))::int, 1);
  end loop;
  return result;
end $$;

create table if not exists public.classes (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  code text not null unique default public.gen_class_code(),
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  full_name text not null default '' check (char_length(full_name) <= 80),
  role text not null default 'student' check (role in ('student', 'teacher')),
  class_id uuid references public.classes (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists profiles_class_id_idx on public.profiles (class_id);

create or replace function public.is_teacher()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role = 'teacher'
  );
$$;

create or replace function public.is_member()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()));
$$;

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
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists lessons_created_by_idx on public.lessons (created_by);

-- Answer keys: teachers only. Students are graded by submit_attempt().
create table if not exists public.lesson_keys (
  lesson_id uuid primary key references public.lessons (id) on delete cascade,
  answers int[] not null default '{}'
);

-- Transcript and language notes: open to a student only after they pass.
create table if not exists public.lesson_transcripts (
  lesson_id uuid primary key references public.lessons (id) on delete cascade,
  transcript text not null default '',
  notes jsonb not null default '[]'::jsonb   -- [{ "phrase", "t", "title", "desc" }]
);

create table if not exists public.attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  lesson_id uuid not null references public.lessons (id) on delete cascade,
  answers int[] not null,
  score int not null,
  total int not null,
  passed boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists attempts_user_idx on public.attempts (user_id, lesson_id);
create index if not exists attempts_lesson_idx on public.attempts (lesson_id);

-- Row level security
alter table public.classes enable row level security;
alter table public.profiles enable row level security;
alter table public.lessons enable row level security;
alter table public.lesson_keys enable row level security;
alter table public.lesson_transcripts enable row level security;
alter table public.attempts enable row level security;

create policy "own or teacher reads profiles" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or (select public.is_teacher()));
create policy "users update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
revoke update on public.profiles from authenticated;
grant update (full_name) on public.profiles to authenticated;

create policy "teacher or member reads class" on public.classes
  for select to authenticated
  using ((select public.is_teacher())
         or id = (select class_id from public.profiles where id = (select auth.uid())));
create policy "teacher creates classes" on public.classes
  for insert to authenticated with check ((select public.is_teacher()));
create policy "teacher updates classes" on public.classes
  for update to authenticated using ((select public.is_teacher())) with check ((select public.is_teacher()));
create policy "teacher deletes classes" on public.classes
  for delete to authenticated using ((select public.is_teacher()));

create policy "members read published lessons" on public.lessons
  for select to authenticated
  using ((published and (select public.is_member())) or (select public.is_teacher()));
create policy "teacher creates lessons" on public.lessons
  for insert to authenticated with check ((select public.is_teacher()));
create policy "teacher updates lessons" on public.lessons
  for update to authenticated using ((select public.is_teacher())) with check ((select public.is_teacher()));
create policy "teacher deletes lessons" on public.lessons
  for delete to authenticated using ((select public.is_teacher()));

create policy "teacher manages keys" on public.lesson_keys
  for all to authenticated using ((select public.is_teacher())) with check ((select public.is_teacher()));

create policy "teacher or passed student reads transcript" on public.lesson_transcripts
  for select to authenticated
  using ((select public.is_teacher()) or exists (
    select 1 from public.attempts a
    where a.lesson_id = lesson_transcripts.lesson_id
      and a.user_id = (select auth.uid()) and a.passed));
create policy "teacher inserts transcripts" on public.lesson_transcripts
  for insert to authenticated with check ((select public.is_teacher()));
create policy "teacher updates transcripts" on public.lesson_transcripts
  for update to authenticated using ((select public.is_teacher())) with check ((select public.is_teacher()));
create policy "teacher deletes transcripts" on public.lesson_transcripts
  for delete to authenticated using ((select public.is_teacher()));

create policy "own or teacher reads attempts" on public.attempts
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_teacher()));
-- No insert policy: attempts are written only by submit_attempt().

-- New accounts from this site. Sign-up is open: the first account becomes the teacher,
-- later ones are students. A class code, if sent, places the student in that class
-- (used when classCodes is switched on in js/config.js).
-- Accounts created by other apps in the same project are left alone.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_code text;
  v_class uuid;
  v_role text := 'student';
begin
  if coalesce(new.raw_user_meta_data ->> 'app', '') <> 'listening-lab' then
    return new;
  end if;
  v_code := upper(trim(coalesce(new.raw_user_meta_data ->> 'class_code', '')));
  if not exists (select 1 from public.profiles where role = 'teacher')
     or (v_code <> '' and v_code = (select value from public.app_settings where key = 'teacher_code')) then
    v_role := 'teacher';
  elsif v_code <> '' then
    select id into v_class from public.classes where code = v_code;
    if v_class is null then
      raise exception 'Invalid class code';
    end if;
  end if;
  insert into public.profiles (id, email, full_name, role, class_id)
  values (new.id, new.email,
          left(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 80),
          v_role, v_class);
  return new;
end $$;

drop trigger if exists on_auth_user_created_listening_lab on auth.users;
create trigger on_auth_user_created_listening_lab
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Lets the sign-up form confirm a code before the account is created.
create or replace function public.check_signup_code(p_code text)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  v_code text := upper(trim(coalesce(p_code, '')));
  v_name text;
begin
  if v_code = '' then return null; end if;
  if v_code = (select value from public.app_settings where key = 'teacher_code') then
    return json_build_object('kind', 'teacher', 'name', 'Teacher account');
  end if;
  select name into v_name from public.classes where code = v_code;
  if v_name is null then return null; end if;
  return json_build_object('kind', 'class', 'name', v_name);
end $$;

-- Grades a quiz on the server, records the attempt, returns the score.
create or replace function public.submit_attempt(p_lesson uuid, p_answers int[])
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_key int[];
  v_total int;
  v_score int := 0;
  v_pass_mark int;
  v_passed boolean;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  if not exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'No profile for this account';
  end if;
  select l.pass_mark into v_pass_mark from public.lessons l
   where l.id = p_lesson and (l.published or public.is_teacher());
  if v_pass_mark is null then raise exception 'Lesson not found'; end if;
  select answers into v_key from public.lesson_keys where lesson_id = p_lesson;
  v_total := coalesce(array_length(v_key, 1), 0);
  if v_total = 0 then raise exception 'This lesson has no questions yet'; end if;
  for i in 1..v_total loop
    if p_answers[i] is not distinct from v_key[i] then v_score := v_score + 1; end if;
  end loop;
  v_passed := v_score * 100 >= v_pass_mark * v_total;
  insert into public.attempts (user_id, lesson_id, answers, score, total, passed)
  values (v_uid, p_lesson, coalesce(p_answers, '{}'), v_score, v_total, v_passed);
  return json_build_object('score', v_score, 'total', v_total, 'passed', v_passed);
end $$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.gen_class_code() from public, anon;
grant execute on function public.gen_class_code() to authenticated;  -- used as the column default
revoke execute on function public.submit_attempt(uuid, int[]) from public, anon;
grant execute on function public.submit_attempt(uuid, int[]) to authenticated;
revoke execute on function public.check_signup_code(text) from public;
grant execute on function public.check_signup_code(text) to anon, authenticated;
revoke execute on function public.is_teacher() from public, anon;
grant execute on function public.is_teacher() to authenticated;
revoke execute on function public.is_member() from public, anon;
grant execute on function public.is_member() to authenticated;

-- Table access for the website (row level security still decides which rows)
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.classes to authenticated;
grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;
grant select, insert, update, delete on public.lessons to authenticated;
grant select, insert, update, delete on public.lesson_keys to authenticated;
grant select, insert, update, delete on public.lesson_transcripts to authenticated;
grant select on public.attempts to authenticated;
revoke all on public.classes, public.profiles, public.lessons, public.lesson_keys,
  public.lesson_transcripts, public.attempts, public.app_settings from anon;

-- Private audio bucket: members can listen, only teachers can upload
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('lesson-audio', 'lesson-audio', false, 52428800, array['audio/*'])
on conflict (id) do nothing;

create policy "members read lesson audio" on storage.objects
  for select to authenticated using (bucket_id = 'lesson-audio' and (select public.is_member()));
create policy "teachers upload lesson audio" on storage.objects
  for insert to authenticated with check (bucket_id = 'lesson-audio' and (select public.is_teacher()));
create policy "teachers update lesson audio" on storage.objects
  for update to authenticated using (bucket_id = 'lesson-audio' and (select public.is_teacher()))
  with check (bucket_id = 'lesson-audio' and (select public.is_teacher()));
create policy "teachers delete lesson audio" on storage.objects
  for delete to authenticated using (bucket_id = 'lesson-audio' and (select public.is_teacher()));
