-- What visitors do on a walk (walk.html): one row per event, for the walk statistics in app/walks.html.
--   event 'start'  the visitor started the walk (stop_index 0)
--         'arrive' the camera found the picture of stop stop_index
--         'leave'  the visitor moved on from that stop; dur_ms: the time spent there
--         'skip'   the visitor skipped stop stop_index without finding it
--         'finish' the visitor reached the end of the walk
-- run_id groups the events of one visitor's walk. audience is the category's id, lang the language.
-- Visitors add rows only through add_walk_events(); only the twin's owner reads them.
-- Safe to run again (deploy/update.sh runs it on every update).
create table if not exists tw_walk_events (
  id          text primary key,
  twin_id     uuid not null references twins (id) on delete cascade,
  walk_id     text not null,
  run_id      text not null,
  event       text not null check (event in ('start', 'arrive', 'leave', 'skip', 'finish')),
  stop_index  integer,
  target_id   text,
  audience    text,
  lang        text,
  unix_ms     bigint not null,
  dur_ms      bigint,
  uploaded_at timestamptz not null default now()
);
-- where the phone was at a stop (on 'leave'): meters from the picture, left/right and up/down angle
alter table tw_walk_events add column if not exists dist_m real;
alter table tw_walk_events add column if not exists angle_h real;
alter table tw_walk_events add column if not exists angle_v real;
create index if not exists tw_walk_events_walk on tw_walk_events (twin_id, walk_id, unix_ms);
alter table tw_walk_events enable row level security;
drop policy if exists "owner" on tw_walk_events;
create policy "owner" on tw_walk_events for all to authenticated using (owns_twin(twin_id)) with check (owns_twin(twin_id));
grant select, insert, update, delete on tw_walk_events to authenticated;

create or replace function add_walk_events(rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 500 then raise exception 'send 1 to 500 walk events'; end if;
  insert into tw_walk_events (id, twin_id, walk_id, run_id, event, stop_index, target_id, audience, lang, unix_ms, dur_ms, dist_m, angle_h, angle_v)
  select r.id, r.twin_id, r.walk_id, r.run_id, r.event, r.stop_index, r.target_id, r.audience, r.lang, r.unix_ms, r.dur_ms, r.dist_m, r.angle_h, r.angle_v
  from jsonb_populate_recordset(null::tw_walk_events, rows) r
  where r.id is not null and r.walk_id is not null and r.run_id is not null and twin_exists(r.twin_id)
  on conflict (id) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on function add_walk_events(jsonb) to anon, authenticated;
notify pgrst, 'reload schema';
