-- AR items of a walk: a walk can have its own copy of a picture's AR items, kept with
-- mode = 'walk:<walk id>' next to the AR editor's ('generic'; 'ai' from before). This lets the
-- overlays tables hold them. Safe to run again (deploy/update.sh runs it on every update).
do $$
declare r record;
begin
  for r in
    select c.conrelid::regclass as t, c.conname
    from pg_constraint c
    where c.contype = 'c'
      and c.conrelid in (select x from (values (to_regclass('public.ar_overlays')), (to_regclass('public.tw_overlays'))) v(x) where x is not null)
      and pg_get_constraintdef(c.oid) ilike '%mode%'
  loop
    execute format('alter table %s drop constraint %I', r.t, r.conname);
  end loop;
  if to_regclass('public.ar_overlays') is not null then
    alter table ar_overlays add constraint ar_overlays_mode_check check (mode in ('generic', 'ai') or mode like 'walk:%');
  end if;
  if to_regclass('public.tw_overlays') is not null then
    alter table tw_overlays add constraint tw_overlays_mode_check check (mode in ('generic', 'ai') or mode like 'walk:%');
  end if;
end $$;
