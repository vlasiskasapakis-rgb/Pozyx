-- Marks: an outline the curator draws around part of a picture (kind = 'mark'), shown over it in AR.
-- This lets the overlays tables hold them. Safe to run again (deploy/update.sh runs it on every update).
do $$
declare r record;
begin
  for r in
    select c.conrelid::regclass as t, c.conname
    from pg_constraint c
    where c.contype = 'c'
      and c.conrelid in (select x from (values (to_regclass('public.ar_overlays')), (to_regclass('public.tw_overlays'))) v(x) where x is not null)
      and pg_get_constraintdef(c.oid) ilike '%kind%'
  loop
    execute format('alter table %s drop constraint %I', r.t, r.conname);
  end loop;
  if to_regclass('public.ar_overlays') is not null then
    alter table ar_overlays add constraint ar_overlays_kind_check check (kind in ('text', 'image', 'model', 'audio', 'video', 'mark'));
  end if;
  if to_regclass('public.tw_overlays') is not null then
    alter table tw_overlays add constraint tw_overlays_kind_check check (kind in ('text', 'image', 'model', 'audio', 'video', 'mark'));
  end if;
end $$;
