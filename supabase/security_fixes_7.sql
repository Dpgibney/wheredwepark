-- ============================================================
-- Where'd We Park — Security audit fixes (round 6, parking photos)
-- Idempotent: safe to run against an existing project.
-- Run this in the Supabase SQL Editor.
--
-- Run it BEFORE releasing the app version that gives every photo its
-- own name: that version can't save photos without it. Older versions
-- keep working, and keep using parking.jpg.
-- ============================================================

-- ------------------------------------------------------------
-- Let every parking photo have its own file name.
--
--    Anyone with access to a car can make a link to its photo that
--    works for years, and removing them doesn't cancel it. With one
--    fixed name per car, {car_id}/parking.jpg, that link also opened
--    every later photo. The app now saves each photo as
--    {car_id}/{random uuid}.jpg and deletes the one it replaces.
--
--    The fixed name kept each car to a single file. To still stop a car
--    being used as file storage, each person is limited to three files
--    per car, though uploads sent at the same moment can slip a few past.
--    (Counting per person, so that a guest can't use up the owner's
--    share.)
-- ------------------------------------------------------------

drop policy if exists "Users with car access can upload parking images" on storage.objects;
create policy "Users with car access can upload parking images"
  on storage.objects for insert
  with check (bucket_id = 'parking-images'
    and user_has_car_access(((storage.foldername(name))[1])::uuid)
    and (
      name = ((storage.foldername(name))[1])::uuid::text || '/parking.jpg'
      or (
        name ~ ('^' || ((storage.foldername(name))[1])::uuid::text
                || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jpg$')
        and (
          select count(*) from storage.objects o
          where o.bucket_id = 'parking-images'
            and o.owner_id = auth.uid()::text
            and o.name like (storage.foldername(objects.name))[1] || '/%'
        ) < 3
      )
    ));

-- parking_locations_check is the name Postgres gave it in older copies of schema.sql.
alter table parking_locations drop constraint if exists parking_locations_check;
alter table parking_locations drop constraint if exists parking_locations_image_path_format;
alter table parking_locations add constraint parking_locations_image_path_format
  check (image_path is null
    or image_path = car_id::text || '/parking.jpg'
    or image_path ~ ('^' || car_id::text || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jpg$'));
