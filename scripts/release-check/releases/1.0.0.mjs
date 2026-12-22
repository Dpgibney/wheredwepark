// What version 1.0.0 (build 45) sends, copied from its source (commit f01cbe4).
// Don't edit: phones on this version keep sending exactly this. Delete the file
// once nobody uses the version any more (supabase/app_versions.sql).

export const version = '1.0.0 (build 45)';

// Home
export const cars = (supabase) =>
  supabase
    .from('cars')
    .select('id, name, license_plate, owner_id, emoji, parking_locations(latitude, longitude, updated_at)')
    .order('created_at', { ascending: false });

export const invites = (supabase, me) =>
  supabase
    .from('car_shares')
    .select('id, car_id, cars(name, emoji, profiles(display_name))')
    .eq('shared_with_user_id', me)
    .eq('status', 'pending');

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
export async function addPhoto(supabase, carId) {
  const path = `${carId}/parking.jpg`;
  const { error: uploadError } = await supabase.storage
    .from('parking-images')
    .upload(path, 'photo', { contentType: 'image/jpeg', upsert: true });
  if (uploadError) return { error: uploadError };
  return supabase.from('parking_locations').update({ image_path: path }).eq('car_id', carId);
}

export const photoLink = (supabase, path) =>
  supabase.storage.from('parking-images').createSignedUrl(path, 3600);

export async function removePhoto(supabase, carId, path) {
  const { error: storageError } = await supabase.storage.from('parking-images').remove([path]);
  if (storageError) return { error: storageError };
  return supabase.from('parking_locations').update({ image_path: null }).eq('car_id', carId);
}

// Sharing
export const invite = (supabase, carId, email) =>
  supabase.rpc('invite_to_car', { p_car_id: carId, p_email: email });

export const shares = (supabase, carId) =>
  supabase
    .from('car_shares')
    .select('id, shared_with_user_id, status, profiles(display_name, email)')
    .eq('car_id', carId)
    .order('created_at', { ascending: true });

export const removeShare = (supabase, carId, share) =>
  supabase.from('car_shares').delete().eq('id', share.id);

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
