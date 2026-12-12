-- The curator's own description of each AR image (AR editor, About the pictures), and whether the
-- curator has checked it. Written once per picture, in one language; not shown to visitors. When it is
-- checked, the AI writes the read-aloud texts and the walks from it only (no facts of its own).
-- Safe to run again.
alter table ar_targets add column if not exists description text;
alter table ar_targets add column if not exists about_ok    boolean not null default false;
alter table ar_targets add column if not exists art_type    text;   -- what the exhibit is: painting, statue…
do $$ begin
  if to_regclass('public.tw_targets') is not null then
    alter table tw_targets add column if not exists description text;
    alter table tw_targets add column if not exists about_ok    boolean not null default false;
    alter table tw_targets add column if not exists art_type    text;
  end if;
end $$;
notify pgrst, 'reload schema';
