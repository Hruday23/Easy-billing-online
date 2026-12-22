import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Guards every admin route using Supabase Auth and the admin_users table.
 * Unauthorized users are sent to the login page.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) {
    console.error("[admin auth] Could not verify the Supabase session:", authError.message);
  }
  if (!user) {
    console.warn("[admin auth] Redirecting to /login: no verified Supabase user.");
    redirect("/login");
  }

  const { data: isAdmin, error: adminError } = await supabase.rpc("is_admin");
  if (adminError) {
    console.error("[admin auth] is_admin() RPC failed:", adminError.message);
    redirect("/login?reason=admin-check-failed");
  }
  if (!isAdmin) {
    console.warn("[admin auth] Redirecting to /login: authenticated user is not an admin.");
    redirect("/login?reason=not-admin");
  }

  return (
    <div className="min-h-screen bg-stone-50 pb-20 md:pb-0">
      <header className="no-print sticky top-0 z-30 border-b bg-white px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Link href="/admin/pos" className="shrink-0 font-bold text-emerald-900">Bharathi Prints</Link>
          <nav aria-label="Admin pages" className="-mx-4 flex gap-2 overflow-x-auto px-4 text-sm font-semibold sm:mx-0 sm:px-0">
            <Link className="whitespace-nowrap rounded-lg px-3 py-2 text-stone-800 hover:bg-stone-100" href="/admin/pos">New Sale / Receipt</Link>
            <Link className="whitespace-nowrap rounded-lg px-3 py-2 text-stone-800 hover:bg-stone-100" href="/admin/stock">Stock</Link>
            <Link className="whitespace-nowrap rounded-lg bg-emerald-800 px-3 py-2 text-white hover:bg-emerald-900" href="/admin/stock?add=1">+ Add Saree</Link>
            <Link className="whitespace-nowrap rounded-lg px-3 py-2 text-stone-800 hover:bg-stone-100" href="/admin/bills">Bills</Link>
          </nav>
        </div>
      </header>
      {children}
      <nav className="no-print fixed bottom-0 left-0 right-0 z-40 grid grid-cols-3 border-t bg-white px-2 py-2 md:hidden">
        <Link className="rounded-lg py-2 text-center text-sm font-semibold" href="/admin/pos">POS</Link>
        <Link className="rounded-lg py-2 text-center text-sm font-semibold" href="/admin/stock">Stock</Link>
        <Link className="rounded-lg py-2 text-center text-sm font-semibold" href="/admin/bills">Bills</Link>
      </nav>
    </div>
  );
}
