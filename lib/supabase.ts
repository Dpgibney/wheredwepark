// Must load before the client: provides crypto.getRandomValues for PKCE.
import '@/lib/crypto-polyfill';
import { Platform } from 'react-native';
import { createClient } from '@supabase/supabase-js';
import * as Application from 'expo-application';
import * as SecureStore from 'expo-secure-store';

// SecureStore adapter so auth tokens are stored encrypted on-device
const SecureStoreAdapter = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

export const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL!;
export const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;

// Requests from iPhones name the app's build on their own ("wheredwepark/46
// CFNetwork/..."). Android's don't, so name it in the same form.
// supabase/app_versions.sql counts people per version from it.
const headers: Record<string, string> =
  Platform.OS === 'android'
    ? { 'User-Agent': `wheredwepark/${Application.nativeBuildVersion} (android)` }
    : {};

// Redeeming the code from an emailed link is the first request the app makes when
// it comes back from the browser, and the phone may have dropped its connection
// in the meantime. iPhones repeat a failed GET by themselves but never a POST like
// this one, and supabase-js deletes its half of the code after a single failure
// (supabase-js issue 2926), so the link would be lost. Repeating the request is
// safe: the server accepts each code only once.
const RETRY_DELAYS_MS = [300, 1000, 3000];

const fetchWithRetry: typeof fetch = async (input, init) => {
  if (String(input).includes('grant_type=pkce')) {
    for (const delay of RETRY_DELAYS_MS) {
      try {
        return await fetch(input, init);
      } catch {
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  return fetch(input, init);
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: { headers, fetch: fetchWithRetry },
  auth: {
    storage: SecureStoreAdapter,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false, // must be false for React Native
    // Email links (password reset, sign-up confirmation) come back with a
    // one-time ?code= that only this install can redeem, instead of session
    // tokens in the URL. See handleUrl in app/_layout.tsx.
    flowType: 'pkce',
  },
});

// Convenience type helpers
export type Tables<T extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][T]['Row'];

// Minimal inline types (expand as needed or generate via `supabase gen types`)
export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: { id: string; email: string; display_name: string | null; created_at: string };
        Insert: { id: string; email: string; display_name?: string | null };
        Update: { display_name?: string | null };
      };
      cars: {
        Row: { id: string; owner_id: string; name: string; license_plate: string | null; emoji: string | null; created_at: string };
        Insert: { owner_id: string; name: string; license_plate?: string | null; emoji?: string | null };
        Update: { name?: string; license_plate?: string | null; emoji?: string | null };
      };
      car_shares: {
        Row: { id: string; car_id: string; shared_with_user_id: string; status: 'pending' | 'accepted'; invited_email: string | null; created_at: string };
        Insert: { car_id: string; shared_with_user_id: string; status?: 'pending' | 'accepted'; invited_email?: string | null };
        Update: { status?: 'pending' | 'accepted' };
      };
      parking_locations: {
        Row: { id: string; car_id: string; latitude: number; longitude: number; updated_by_user_id: string; updated_at: string; notes: string | null; image_path: string | null };
        Insert: { car_id: string; latitude: number; longitude: number; updated_by_user_id: string; notes?: string | null; image_path?: string | null };
        Update: { latitude?: number; longitude?: number; updated_by_user_id?: string; updated_at?: string; notes?: string | null; image_path?: string | null };
      };
      car_notification_prefs: {
        Row: { user_id: string; car_id: string; notify_on_park: boolean };
        Insert: { user_id: string; car_id: string; notify_on_park?: boolean };
        Update: { notify_on_park?: boolean };
      };
      app_min_versions: {
        Row: { platform: 'ios' | 'android'; min_build: number; store_url: string | null; updated_at: string };
        Insert: never;
        Update: never;
      };
    };
  };
}
