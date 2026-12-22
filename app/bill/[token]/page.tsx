import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { formatINR } from "@/lib/format";
import PrintButton from "./PrintButton";

export const dynamic = "force-dynamic";

/** Public-safe line item returned by get_bill_by_token. */
type BillItem = { saree_id: string; name: string; fabric: string; price: number; status: "sold" | "returned" };
type BillPayment = { amount: number; payment_method: string; paid_at: string };
type BillExchange = {
  old_saree_id: string;
  trade_in_value: number;
  credit_applied: number;
  refund_amount: number;
  refund_method: string;
};
type BillInvoiceExchange = {
  old_saree_id: string;
  new_saree_ids: string[];
  old_item_price: number;
  total_before: number;
  total_after: number;
  refund_amount: number;
  refund_method: string;
  created_at: string;
};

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
    previous_bills_paid: number;
    amount_received_at_sale: number;
    amount_paid: number;
    balance_due: number;
    payments: BillPayment[];
    exchange: BillExchange | null;
    invoice_exchanges: BillInvoiceExchange[];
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
          {Number(bill.amount_received_at_sale) > 0 && (
            <div className="flex justify-between"><span>Total received at sale</span><span>{formatINR(Number(bill.amount_received_at_sale))}</span></div>
          )}
          {Number(bill.previous_bills_paid) > 0 && (
            <div className="flex justify-between"><span>Applied to previous bills</span><span>{formatINR(Number(bill.previous_bills_paid))}</span></div>
          )}
          <div className="flex justify-between"><span>Paid toward this bill</span><span>{formatINR(Number(bill.amount_paid))}</span></div>
          <div className="flex justify-between font-semibold"><span>Balance due on this bill</span><span>{formatINR(Number(bill.balance_due))}</span></div>
          {bill.payments.length > 0 ? (
            <div className="border-t pt-2">
              <p className="font-semibold">Payments received</p>
              {bill.payments.map((payment, index) => (
                <p key={`${payment.paid_at}-${index}`} className="flex justify-between">
                  <span>{payment.payment_method} · {new Date(payment.paid_at).toLocaleDateString("en-IN")}</span>
                  <span>{formatINR(Number(payment.amount))}</span>
                </p>
              ))}
            </div>
          ) : <p className="text-right">{Number(bill.balance_due) > 0 ? "Pay later" : "No payment required"}</p>}
        </div>
        {bill.exchange && (
          <div className="ml-auto mt-4 max-w-xs rounded-lg bg-emerald-50 p-3 text-sm">
            <p className="font-semibold">Exchange</p>
            <p>Old saree: {bill.exchange.old_saree_id}</p>
            <p>Trade-in value: {formatINR(Number(bill.exchange.trade_in_value))}</p>
            <p>Applied to this bill: {formatINR(Number(bill.exchange.credit_applied))}</p>
            {Number(bill.exchange.refund_amount) > 0 && (
              <p>Refunded ({bill.exchange.refund_method}): {formatINR(Number(bill.exchange.refund_amount))}</p>
            )}
          </div>
        )}
        {bill.invoice_exchanges.map((exchange) => (
          <div key={`${exchange.old_saree_id}-${exchange.created_at}`} className="ml-auto mt-4 max-w-xs rounded-lg bg-emerald-50 p-3 text-sm">
            <p className="font-semibold">Exchange</p>
            <p>Returned: {exchange.old_saree_id} ({formatINR(Number(exchange.old_item_price))})</p>
            <p>Replacement: {exchange.new_saree_ids.join(", ")}</p>
            <p>Invoice total: {formatINR(Number(exchange.total_before))} → {formatINR(Number(exchange.total_after))}</p>
            {Number(exchange.refund_amount) > 0 && (
              <p>Refunded ({exchange.refund_method}): {formatINR(Number(exchange.refund_amount))}</p>
            )}
          </div>
        ))}
        <PrintButton />
      </article>
    </main>
  );
}
