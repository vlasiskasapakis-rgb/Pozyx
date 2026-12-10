-- Accounts and Digital Twins (app/). Run this once in Supabase → SQL Editor, AFTER schema.sql.
-- Running it again is safe.
--
-- Every user signs in with email and password (Supabase Auth) and sees only their own twins.
-- A twin has its own AR images, their content, the published recognition file, an optional 3D model
-- and the looks recorded by visitors' phones. The older pages (live map, AR editor and app without
-- ?twin=) keep using the older tables and are not affected.
--
-- Who can do what:
--   the owner (signed in):  everything on their own twins
--   visitors (not signed in): read a twin's published AR content and add looks to it
--   nobody else: cannot see or change another user's twins, looks or 3D model

create table if not exists twins (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null,
  description text,
  created_at  timestamptz not null default now()
);

-- true when the signed-in user owns this twin (security definer: it can look at twins whatever the
-- policies of the table that asks)
create or replace function owns_twin(t uuid) returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from twins where id = t and owner = auth.uid()) $$;
create or replace function owns_twin_text(t text) returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from twins where id::text = t and owner = auth.uid()) $$;
create or replace function twin_exists(t uuid) returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from twins where id = t) $$;
-- The visitor app shows the twin's name without being allowed to list twins
create or replace function twin_name(t uuid) returns text
language sql stable security definer set search_path = public as
$$ select name from twins where id = t $$;
grant execute on function owns_twin(uuid), owns_twin_text(text), twin_exists(uuid), twin_name(uuid) to anon, authenticated;

-- The same columns as the older tables, plus the twin they belong to
create table if not exists tw_targets (like ar_targets including all);
alter table tw_targets add column if not exists twin_id uuid not null references twins (id) on delete cascade;
create index if not exists tw_targets_twin on tw_targets (twin_id);

create table if not exists tw_overlays (like ar_overlays including all);
alter table tw_overlays add column if not exists twin_id uuid not null references twins (id) on delete cascade;
alter table tw_overlays drop constraint if exists tw_overlays_target_fk;
alter table tw_overlays add constraint tw_overlays_target_fk foreign key (target_id) references tw_targets (id) on delete cascade;
create index if not exists tw_overlays_twin on tw_overlays (twin_id);
-- a walk's own AR items (mode 'walk:<walk id>'), as supabase/walk_ar.sql
do $$ declare r record; begin
  for r in select conname from pg_constraint where contype = 'c' and conrelid = 'tw_overlays'::regclass and pg_get_constraintdef(oid) ilike '%mode%' loop
    execute format('alter table tw_overlays drop constraint %I', r.conname);
  end loop;
  alter table tw_overlays add constraint tw_overlays_mode_check check (mode in ('generic', 'ai') or mode like 'walk:%');
end $$;

-- marks (kind 'mark'), as supabase/marks.sql
do $$ declare r record; begin
  for r in select conname from pg_constraint where contype = 'c' and conrelid = 'tw_overlays'::regclass and pg_get_constraintdef(oid) ilike '%kind%' loop
    execute format('alter table tw_overlays drop constraint %I', r.conname);
  end loop;
  alter table tw_overlays add constraint tw_overlays_kind_check check (kind in ('text', 'image', 'model', 'audio', 'video', 'mark'));
end $$;

create table if not exists tw_published (
  twin_id              uuid primary key references twins (id) on delete cascade,
  id                   text not null default 'current',
  mind_path            text not null,
  target_ids           text[] not null,
  published_at_unix_ms bigint not null
);

-- Looks: session_id is the visit (one visitor's phone, from opening the app until 2 hours without use)
create table if not exists tw_looks (like looks including all);
alter table tw_looks add column if not exists twin_id uuid not null references twins (id) on delete cascade;
create index if not exists tw_looks_twin on tw_looks (twin_id, start_unix_ms);

-- The optional 3D model of the space (one per twin)
create table if not exists tw_room (like room_model including defaults including generated);
alter table tw_room add column if not exists twin_id uuid references twins (id) on delete cascade;
alter table tw_room alter column twin_id set not null;
alter table tw_room drop constraint if exists tw_room_pkey;
alter table tw_room add constraint tw_room_pkey primary key (twin_id);

alter table twins        enable row level security;
alter table tw_targets   enable row level security;
alter table tw_overlays  enable row level security;
alter table tw_published enable row level security;
alter table tw_looks     enable row level security;
alter table tw_room      enable row level security;

drop policy if exists "own twins" on twins;
create policy "own twins" on twins for all to authenticated using (owner = auth.uid()) with check (owner = auth.uid());

do $$
declare t text;
begin
  foreach t in array array['tw_targets', 'tw_overlays', 'tw_published', 'tw_room'] loop
    execute format('drop policy if exists "owner" on %I', t);
    execute format('drop policy if exists "visitors read" on %I', t);
    execute format('create policy "owner" on %I for all to authenticated using (owns_twin(twin_id)) with check (owns_twin(twin_id))', t);
  end loop;
  -- the visitor app reads the AR content (it is shown to anyone who opens the twin's link anyway)
  foreach t in array array['tw_targets', 'tw_overlays', 'tw_published'] loop
    execute format('create policy "visitors read" on %I for select to anon using (true)', t);
  end loop;
end $$;

drop policy if exists "owner"       on tw_looks;
drop policy if exists "visitors add" on tw_looks;
create policy "owner" on tw_looks for all to authenticated using (owns_twin(twin_id)) with check (owns_twin(twin_id));
create policy "visitors add" on tw_looks for insert to anon with check (twin_exists(twin_id));

-- Visitor categories of a twin (Children, Adults, Seniors…), made by the owner in the AR editor and
-- switched on or off there. An item with an audience is shown only to that category; images without
-- items for a category show it the items for everyone (audience null).
create table if not exists tw_audiences (
  id                 text primary key,
  twin_id            uuid not null references twins (id) on delete cascade,
  name               text not null,
  enabled            boolean not null default true,
  sort               integer not null default 0,
  created_at_unix_ms bigint
);
create index if not exists tw_audiences_twin on tw_audiences (twin_id);
alter table tw_audiences enable row level security;
drop policy if exists "owner"         on tw_audiences;
drop policy if exists "visitors read" on tw_audiences;
create policy "owner" on tw_audiences for all to authenticated using (owns_twin(twin_id)) with check (owns_twin(twin_id));
create policy "visitors read" on tw_audiences for select to anon using (true);
alter table tw_overlays add column if not exists audience text;   -- null: for everyone
alter table tw_looks    add column if not exists audience text;   -- the category the visitor picked (its name)
-- Languages (el, en, it, es): an item with a language is shown only to visitors using that language
-- (null: to all); a category's name in each language; the language of the phone during a look.
alter table tw_overlays  add column if not exists lang text;
-- The languages a twin offers (added one by one by the owner, from el, en, it, es)
create table if not exists tw_languages (
  id                 text primary key,
  twin_id            uuid not null references twins (id) on delete cascade,
  code               text not null check (code in ('el', 'en', 'it', 'es')),
  enabled            boolean not null default true,
  sort               integer not null default 0,
  created_at_unix_ms bigint
);
create index if not exists tw_languages_twin on tw_languages (twin_id);
alter table tw_languages enable row level security;
drop policy if exists "owner"         on tw_languages;
drop policy if exists "visitors read" on tw_languages;
create policy "owner" on tw_languages for all to authenticated using (owns_twin(twin_id)) with check (owns_twin(twin_id));
create policy "visitors read" on tw_languages for select to anon using (true);
-- Which content visitors see, Generic or AI assisted: chosen by the curator in the AR editor
alter table tw_published add column if not exists visitor_mode text not null default 'generic';
alter table tw_audiences add column if not exists names jsonb;   -- {"el": "Παιδιά", "en": "Children", …}
alter table tw_looks     add column if not exists lang text;

-- Visitors add looks through this function. (A plain insert is not enough: the API reads the new rows
-- back, and visitors are rightly not allowed to read looks.) It only adds looks to twins that exist,
-- never changes or shows any; at most 500 per call.
create or replace function add_looks(rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 500 then raise exception 'send 1 to 500 looks'; end if;
  insert into tw_looks (id, twin_id, session_id, session_name, target_id, target_name, mode, audience, lang, start_unix_ms, end_unix_ms,
                        clock_offset_ms, distance_avg_m, distance_min_m, distance_max_m, view_angle_deg, view_angle_h_deg, view_angle_v_deg, path)
  select r.id, r.twin_id, r.session_id, r.session_name, r.target_id, r.target_name, r.mode, r.audience, r.lang, r.start_unix_ms, r.end_unix_ms,
         r.clock_offset_ms, r.distance_avg_m, r.distance_min_m, r.distance_max_m, r.view_angle_deg, r.view_angle_h_deg, r.view_angle_v_deg, r.path
  from jsonb_populate_recordset(null::tw_looks, rows) r
  where r.id is not null and twin_exists(r.twin_id)
  on conflict (id) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on function add_looks(jsonb) to anon, authenticated;

-- Files: twins/<twin id>/... in the "ar" bucket (public to read). Only the owner can add, replace or
-- delete files of a twin.
drop policy if exists "twin files read"   on storage.objects;
drop policy if exists "twin files add"    on storage.objects;
drop policy if exists "twin files update" on storage.objects;
drop policy if exists "twin files delete" on storage.objects;
create policy "twin files read" on storage.objects for select to authenticated using (bucket_id = 'ar');
create policy "twin files add" on storage.objects for insert to authenticated
  with check (bucket_id = 'ar' and (storage.foldername(name))[1] = 'twins' and owns_twin_text((storage.foldername(name))[2]));
create policy "twin files update" on storage.objects for update to authenticated
  using (bucket_id = 'ar' and (storage.foldername(name))[1] = 'twins' and owns_twin_text((storage.foldername(name))[2]))
  with check (bucket_id = 'ar' and (storage.foldername(name))[1] = 'twins' and owns_twin_text((storage.foldername(name))[2]));
create policy "twin files delete" on storage.objects for delete to authenticated
  using (bucket_id = 'ar' and (storage.foldername(name))[1] = 'twins' and owns_twin_text((storage.foldername(name))[2]));

-- Make the API notice the new tables straight away
notify pgrst, 'reload schema';
