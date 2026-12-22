"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

/** Email/password sign-in form; account creation is intentionally unavailable. */
export default function LoginPage() {
  const supabase = createClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  /** Signs in an existing Supabase Auth user and opens the admin area. */
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError("");
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
    if (signInError) {
      setError(signInError.message);
      setLoading(false);
      return;
    }
    // Send a new request so the server admin guard receives the auth cookie.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/admin/pos";
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-stone-100 px-5">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-bold text-emerald-900">Bharathi Prints</h1>
        <p className="mt-1 text-sm text-stone-500">Admin sign in</p>
        {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <label className="mt-5 block text-sm font-medium text-stone-900">Email</label>
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded-lg border bg-white px-3 py-3 text-black placeholder:text-stone-400" />
        <label className="mt-4 block text-sm font-medium text-stone-900">Password</label>
        <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-lg border bg-white px-3 py-3 text-black placeholder:text-stone-400" />
        <button disabled={loading} className="mt-6 w-full rounded-lg bg-emerald-800 py-3 font-semibold text-white disabled:opacity-60">
          {loading ? "Signing in..." : "Sign in"}
        </button>
      </form>
    </main>
  );
}
