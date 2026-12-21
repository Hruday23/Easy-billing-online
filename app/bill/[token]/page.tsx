import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { formatINR } from "@/lib/format";
import PrintButton from "./PrintButton";

export const dynamic = "force-dynamic";

/** Public-safe line item returned by get_bill_by_token. */
type BillItem = { saree_id: string; name: string; fabric: string; price: number; status: "sold" | "returned" };

/**
 * Displays a public, read-only cash memo matched by a secret public token.
 * No customer phone number is fetched or rendered on this page.
 */
export default async function PublicBillPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_bill_by_token", { p_token: token });
  if (error || !data) notFound();
  const bill = data as {
    invoice_number: string;
    customer_name: string | null;
    payment_method: string;
    subtotal: number;
    discount: number;
    total: number;
    created_at: string;
    items: BillItem[];
  };

  return (
    <main className="min-h-screen bg-stone-100 px-4 py-8">
      <article className="print-page mx-auto max-w-3xl rounded-xl border bg-white p-6 shadow-sm">
        <header className="border-b pb-5 text-center">
          <h1 className="text-3xl font-bold text-emerald-900">Bharathi Prints</h1>
          <p className="mt-2 text-sm font-semibold uppercase tracking-widest">Cash Memo / Receipt</p>
        </header>
        <div className="mt-5 grid grid-cols-2 gap-4 text-sm">
          <div><span className="text-stone-500">Invoice</span><p className="font-bold">{bill.invoice_number}</p></div>
          <div className="text-right"><span className="text-stone-500">Date</span><p className="font-bold">{new Date(bill.created_at).toLocaleString("en-IN")}</p></div>
          <div className="col-span-2"><span className="text-stone-500">Customer</span><p className="font-bold">{bill.customer_name || "Walk-in Customer"}</p></div>
        </div>
        <table className="mt-6 w-full border-collapse text-sm">
          <thead><tr className="border-b text-left"><th className="py-2">Code</th><th>Description</th><th className="text-right">Price</th></tr></thead>
          <tbody>
            {bill.items.map((item) => (
              <tr key={item.saree_id} className="border-b">
                <td className="py-3 font-semibold">{item.saree_id}{item.status === "returned" && <span className="ml-2 rounded bg-red-100 px-2 py-1 text-xs text-red-700">RETURNED</span>}</td>
                <td>{item.name}<span className="block text-xs text-stone-500">{item.fabric}</span></td>
                <td className="text-right font-semibold">{formatINR(Number(item.price))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="ml-auto mt-5 max-w-xs space-y-2 text-sm">
          <div className="flex justify-between"><span>Subtotal</span><span>{formatINR(Number(bill.subtotal))}</span></div>
          <div className="flex justify-between"><span>Discount</span><span>-{formatINR(Number(bill.discount))}</span></div>
          <div className="flex justify-between border-t pt-2 text-lg font-bold"><span>Total</span><span>{formatINR(Number(bill.total))}</span></div>
          <div className="flex justify-between"><span>Payment</span><span>{bill.payment_method}</span></div>
        </div>
        <PrintButton />
      </article>
    </main>
  );
}
