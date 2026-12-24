export const CONFIG = {
  SUPABASE_URL: (import.meta.env.VITE_SUPABASE_URL || '').trim(),
  SUPABASE_KEY: (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim(),
  APPS_SCRIPT_URL: (import.meta.env.VITE_APPS_SCRIPT_URL || '').trim()
};

export function isSupabaseConfigured(): boolean {
  return Boolean(
    CONFIG.SUPABASE_URL.startsWith('http') && CONFIG.SUPABASE_KEY.length > 20
  );
}

export function isDriveConfigured(): boolean {
  return Boolean(
    CONFIG.APPS_SCRIPT_URL.startsWith('https://script.google.com/')
  );
}
