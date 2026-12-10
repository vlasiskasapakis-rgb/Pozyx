-- What each AR image is: title, creator, year and what it shows (the interesting things to see).
-- Filled once per image in the AR editor (About the pictures…, Gemini looks at the picture and
-- searches; the curator checks). Not shown to visitors: Gemini reads them when it writes texts and
-- walks, so the walks need not send the pictures again. Safe to run again.
alter table ar_targets add column if not exists title   text;
alter table ar_targets add column if not exists creator text;
alter table ar_targets add column if not exists year    text;
alter table ar_targets add column if not exists shows   text;
do $$ begin
  if to_regclass('public.tw_targets') is not null then
    alter table tw_targets add column if not exists title   text;
    alter table tw_targets add column if not exists creator text;
    alter table tw_targets add column if not exists year    text;
    alter table tw_targets add column if not exists shows   text;
  end if;
end $$;
notify pgrst, 'reload schema';
