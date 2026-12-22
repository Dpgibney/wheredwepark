// What the app in this repo sends. Keep it in step with the app's code: the check
// fails when the app sends something that isn't here. On release, copy this file
// to <version>.mjs, put the version and commit at its top, and don't edit that
// copy again.

import { randomUUID } from 'node:crypto';

export const version = 'next (not released)';

// Home
export const cars = (supabase) =>
  supabase
    .from('cars')
    .select('id, name, license_plate, owner_id, emoji, parking_locations(latitude, longitude, updated_at)')
    .order('created_at', { ascending: false });

export const invites = (supabase, me) =>
  supabase
    .from('car_shares')
    .select('id, car_id, cars(name, emoji, profiles(display_name, email))')
    .eq('shared_with_user_id', me)
    .eq('status', 'pending');

export const pendingCarIds = (supabase, me) =>
  supabase.from('car_shares').select('car_id').eq('shared_with_user_id', me).eq('status', 'pending');

export const acceptInvite = (supabase, inviteId) =>
  supabase.from('car_shares').update({ status: 'accepted' }).eq('id', inviteId);

export const declineInvite = (supabase, inviteId) =>
  supabase.from('car_shares').delete().eq('id', inviteId);

// Vehicles
export const countCars = (supabase, me) =>
  supabase.from('cars').select('*', { count: 'exact', head: true }).eq('owner_id', me);

export const addCar = (supabase, me, { name, plate, emoji }) =>
  supabase.from('cars').insert({ owner_id: me, name, license_plate: plate, emoji });

export const car = (supabase, id) =>
  supabase
    .from('cars')
    .select('id, name, license_plate, owner_id, emoji, parking_locations(latitude, longitude, updated_at, notes, image_path, profiles(display_name))')
    .eq('id', id)
    .single();

export const editCar = (supabase, id, { name, plate, emoji }) =>
  supabase.from('cars').update({ name, license_plate: plate, emoji }).eq('id', id);

export const deleteCar = (supabase, id) => supabase.from('cars').delete().eq('id', id);

// Parking spot
export const park = (supabase, me, carId, { latitude, longitude }) =>
  supabase.from('parking_locations').upsert(
    { car_id: carId, latitude, longitude, updated_by_user_id: me, updated_at: new Date().toISOString() },
    { onConflict: 'car_id' }
  );

// The Siri shortcut (plugins/with-park-intent/swift/SupabaseParkClient.swift)
export const siriPark = (url, token, me, carId, { latitude, longitude }) =>
  fetch(`${url}/parking_locations?on_conflict=car_id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates',
    },
    body: JSON.stringify({
      car_id: carId,
      latitude,
      longitude,
      updated_by_user_id: me,
      updated_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    }),
  });

export const saveNote = (supabase, carId, notes) =>
  supabase.from('parking_locations').update({ notes }).eq('car_id', carId);

// Photo
async function deletePhotos(supabase, carId, keep) {
  const bucket = supabase.storage.from('parking-images');
  const { data: files, error } = await bucket.list(carId);
  if (error) return { error };
  const paths = files.map(file => `${carId}/${file.name}`).filter(path => path !== keep);
  return paths.length === 0 ? {} : bucket.remove(paths);
}

export async function addPhoto(supabase, carId) {
  const path = `${carId}/${randomUUID()}.jpg`;
  const { error: uploadError } = await supabase.storage
    .from('parking-images')
    .upload(path, 'photo', { contentType: 'image/jpeg' });
  if (uploadError) return { error: uploadError };
  const { error } = await supabase.from('parking_locations').update({ image_path: path }).eq('car_id', carId);
  return error ? { error } : deletePhotos(supabase, carId, path);
}

export const photoLink = (supabase, path) =>
  supabase.storage.from('parking-images').createSignedUrl(path, 3600);

export async function removePhoto(supabase, carId) {
  const { error } = await deletePhotos(supabase, carId);
  if (error) return { error };
  return supabase.from('parking_locations').update({ image_path: null }).eq('car_id', carId);
}

// "Notify me when this car is parked"
export const alerts = (supabase, carId) =>
  supabase.from('car_notification_prefs').select('notify_on_park').eq('car_id', carId).maybeSingle();

export const setAlerts = (supabase, me, carId, on) =>
  supabase
    .from('car_notification_prefs')
    .upsert({ user_id: me, car_id: carId, notify_on_park: on }, { onConflict: 'user_id,car_id' });

export const registerPush = (supabase, token, platform, secret) =>
  supabase.rpc('register_push_token', { p_token: token, p_platform: platform, p_device_secret: secret });

export const unregisterPush = (supabase, token) =>
  supabase.rpc('unregister_push_token', { p_token: token });

// Sharing
export const invite = (supabase, carId, email) =>
  supabase.rpc('invite_to_car', { p_car_id: carId, p_email: email });

export const shares = (supabase, carId) =>
  supabase
    .from('car_shares')
    .select('id, shared_with_user_id, status, invited_email, profiles(display_name, email)')
    .eq('car_id', carId)
    .order('created_at', { ascending: true });

export const removeShare = (supabase, carId, share) =>
  supabase
    .from('car_shares')
    .delete()
    .eq('car_id', carId)
    .eq('shared_with_user_id', share.shared_with_user_id);

export const leave = (supabase, me, carId) =>
  supabase
    .from('car_shares')
    .delete({ count: 'exact' })
    .eq('car_id', carId)
    .eq('shared_with_user_id', me);

// Settings
export const myName = (supabase, me) =>
  supabase.from('profiles').select('display_name').eq('id', me).single();

export const rename = (supabase, me, name) =>
  supabase.from('profiles').update({ display_name: name }).eq('id', me);

// Before sign-in: is this build still supported?
export const minVersion = (supabase, platform) =>
  supabase
    .from('app_min_versions')
    .select('min_build, store_url')
    .eq('platform', platform)
    .maybeSingle();
