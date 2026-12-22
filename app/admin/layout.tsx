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
      <header className="no-print hidden border-b bg-white px-6 py-4 md:block">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <span className="font-bold text-emerald-900">Bharathi Prints</span>
          <nav className="flex gap-6 text-sm font-medium">
            <Link href="/admin/pos">POS</Link>
            <Link href="/admin/stock">Stock</Link>
            <Link href="/admin/bills">Bills</Link>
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
