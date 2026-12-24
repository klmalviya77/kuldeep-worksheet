import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { CONFIG, isSupabaseConfigured } from '../config';

let client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase env variables (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) are missing.');
  }
  if (!client) {
    client = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_KEY);
  }
  return client;
}

export async function getSession(): Promise<Session | null> {
  const sb = getSupabaseClient();
  const { data, error } = await sb.auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function getAccessToken(): Promise<string> {
  const session = await getSession();
  if (!session?.access_token) {
    throw new Error('Not logged in. Please sign in again.');
  }
  return session.access_token;
}

export async function signInWithEmail(email: string, password: string): Promise<void> {
  const sb = getSupabaseClient();
  const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw error;
}

export async function signOut(): Promise<void> {
  const sb = getSupabaseClient();
  const { error } = await sb.auth.signOut();
  if (error) throw error;
}
