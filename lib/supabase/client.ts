import { createBrowserClient } from "@supabase/ssr";

/**
 * Creates a Supabase client for browser Components and event handlers.
 * Build placeholders allow local static generation before environment variables are configured.
 */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || "http://127.0.0.1:54321",
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "build-placeholder-anon-key"
  );
}
