import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';

// In tests (vitest sets `MODE=test`), fall back to dummy values so importing
// this module never throws when modules are tree-imported by the test runner.
// In dev/prod, missing env still fails fast.
const isTest = import.meta.env.MODE === 'test' || import.meta.env.VITEST;
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL ?? (isTest ? 'http://localhost:54321' : undefined);
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? (isTest ? 'test-anon-key' : undefined);

if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
  throw new Error('Missing Supabase environment variables. Check VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in your .env file.');
}

// Determine the correct redirect URL for auth flows (password reset, OAuth callback)
// In production this must match a URL registered in Supabase Auth → URL Configuration → Redirect URLs
const getRedirectUrl = () => {
  if (typeof window === 'undefined') return undefined;
  // Use the actual origin so reset-password links work on any domain (preview + production)
  return `${window.location.origin}/reset-password`;
};

export const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: localStorage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'pkce', // More secure than implicit flow for SPAs
  },
});

// Export the redirect URL helper for use in auth flows
export { getRedirectUrl };
