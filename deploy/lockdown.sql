-- ADAPTECH server (deploy/install.sh runs it after schema.sql and accounts.sql; safe to repeat).
-- schema.sql lets anyone (the anon key, no account) add, change and delete rows of the older tables and
-- files in the "ar" bucket: the older pages (live map, sync marker, editor without a twin) need that.
-- This server only runs Digital Twins (accounts.sql): their owners write with their account and visitors
-- only add looks through add_looks(). So anyone may still read, but not write, here.
do $$
declare p record;
begin
  for p in select schemaname, tablename, policyname from pg_policies
           where schemaname = 'public' and policyname in ('pages add', 'pages update', 'pages delete', 'pages undo')
  loop
    execute format('drop policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;
end $$;

drop policy if exists "ar add"    on storage.objects;
drop policy if exists "ar update" on storage.objects;
drop policy if exists "ar delete" on storage.objects;
