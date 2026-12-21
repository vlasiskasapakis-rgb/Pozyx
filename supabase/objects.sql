-- 3D exhibits (a statue, a vase…): recognised from photos of several sides, not one flat picture.
-- is_object marks one; views = [{ path, w, h }] are the photos of its other sides (its main image is
-- its front); depth_m its depth (width_m and height_m as for the pictures). The published recognition
-- file then has the main image and each view, all for the same exhibit; views_sig tells which photos
-- it was made from. Safe to run again.
alter table ar_targets add column if not exists is_object boolean not null default false;
alter table ar_targets add column if not exists views     jsonb   not null default '[]'::jsonb;
alter table ar_targets add column if not exists depth_m   real;
alter table ar_published add column if not exists views_sig text;
do $$ begin
  if to_regclass('public.tw_targets') is not null then
    alter table tw_targets add column if not exists is_object boolean not null default false;
    alter table tw_targets add column if not exists views     jsonb   not null default '[]'::jsonb;
    alter table tw_targets add column if not exists depth_m   real;
  end if;
  if to_regclass('public.tw_published') is not null then
    alter table tw_published add column if not exists views_sig text;
  end if;
end $$;
notify pgrst, 'reload schema';
