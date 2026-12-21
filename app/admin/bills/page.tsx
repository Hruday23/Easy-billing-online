"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { buildWhatsAppBillUrl, formatINR, normalizeSareeId } from "@/lib/format";

/** Invoice line item returned by the joined Supabase query. */
type Item = {
  id: string;
  saree_id: string;
  price: number;
  status: "sold" | "returned";
};

/** Invoice header and associated sarees shown in bill history. */
type Invoice = {
  id: string;
  invoice_number: string;
  public_token: string;
  customer_name: string | null;
  customer_phone: string | null;
  payment_method: string;
  subtotal: number;
  discount: number;
  total: number;
  created_at: string;
  invoice_items: Item[];
};

/** Searchable bill history with item-level returns and WhatsApp resend links. */
export default function BillsPage() {
  const supabase = createClient();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [returnItem, setReturnItem] = useState<{ invoice: Invoice; item: Item } | null>(null);
  const [refundAmount, setRefundAmount] = useState(0);
  const [refundMethod, setRefundMethod] = useState("UPI");
  const [reason, setReason] = useState("");
  const [damaged, setDamaged] = useState(false);
  const [message, setMessage] = useState("");

  /** Loads bill headers and their joined line items from Supabase. */
  async function load() {
    const { data } = await supabase
      .from("invoices")
      .select("id,invoice_number,public_token,customer_name,customer_phone,payment_method,subtotal,discount,total,created_at,invoice_items(id,saree_id,price,status)")
      .order("created_at", { ascending: false })
      .limit(200);
    setInvoices((data || []) as unknown as Invoice[]);
  }

  useEffect(() => { load(); }, []);

  const normalizedSearch = normalizeSareeId(search);
  const filtered = invoices.filter((invoice) =>
    !search ||
    invoice.invoice_number.toLowerCase().includes(search.toLowerCase()) ||
    (invoice.customer_phone || "").includes(search.replace(/\D/g, "")) ||
    invoice.invoice_items.some((item) => item.saree_id === normalizedSearch)
  );

  /** Opens the return dialog with a discount-adjusted suggested refund. */
  function openReturn(invoice: Invoice, item: Item) {
    const itemShare = Number(invoice.subtotal) > 0 ? Number(item.price) / Number(invoice.subtotal) : 0;
    const proRatedRefund = Math.max(0, Number(item.price) - Number(invoice.discount) * itemShare);
    setReturnItem({ invoice, item });
    setRefundAmount(Number(proRatedRefund.toFixed(2)));
    setRefundMethod("UPI");
    setReason("");
    setDamaged(false);
  }

  /** Calls the return_saree RPC and reloads invoice information. */
  async function submitReturn() {
    if (!returnItem) return;
    const { error } = await supabase.rpc("return_saree", {
      p_invoice_id: returnItem.invoice.id,
      p_saree_id: returnItem.item.saree_id,
      p_refund_amount: refundAmount,
      p_refund_method: refundMethod,
      p_reason: reason || null,
      p_mark_damaged: damaged,
    });
    if (error) setMessage(error.message);
    else {
      setMessage("Return completed.");
      setReturnItem(null);
      load();
    }
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-5">
      <h1 className="text-xl font-bold text-emerald-950">Past Bills & Returns</h1>
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Invoice, phone or saree ID" className="mt-4 w-full rounded-lg border bg-white px-3 py-3" />
      {message && <p className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm">{message}</p>}
      <div className="mt-4 space-y-3">
        {filtered.map((invoice) => {
          const billUrl = `${typeof window !== "undefined" ? window.location.origin : ""}/bill/${invoice.public_token}`;
          const waUrl = buildWhatsAppBillUrl({
            phone: invoice.customer_phone || "",
            customerName: invoice.customer_name,
            invoiceNumber: invoice.invoice_number,
            items: invoice.invoice_items.map((item) => ({ sareeId: item.saree_id, price: Number(item.price) })),
            subtotal: Number(invoice.subtotal),
            discount: Number(invoice.discount),
            total: Number(invoice.total),
            paymentMethod: invoice.payment_method,
            billUrl,
          });
          return (
            <article key={invoice.id} className="rounded-xl border bg-white">
              <button onClick={() => setExpanded(expanded === invoice.id ? null : invoice.id)} className="flex w-full items-center justify-between p-4 text-left">
                <div><p className="font-bold">{invoice.invoice_number}</p><p className="text-xs text-stone-500">{invoice.customer_name || "Walk-in"} · {new Date(invoice.created_at).toLocaleDateString("en-IN")}</p></div>
                <p className="font-bold">{formatINR(Number(invoice.total))}</p>
              </button>
              {expanded === invoice.id && (
                <div className="border-t p-4">
                  <div className="space-y-2">
                    {invoice.invoice_items.map((item) => (
                      <div key={item.id} className="flex items-center justify-between rounded-lg bg-stone-50 p-3">
                        <div><span className="font-semibold">{item.saree_id}</span>{item.status === "returned" && <span className="ml-2 rounded bg-red-100 px-2 py-1 text-xs font-bold text-red-700">RETURNED</span>}</div>
                        <div className="flex items-center gap-3"><span>{formatINR(Number(item.price))}</span>{item.status === "sold" && <button onClick={() => openReturn(invoice, item)} className="text-sm font-semibold text-red-700">Return Saree</button>}</div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    {invoice.customer_phone && <a href={waUrl} className="rounded-lg bg-green-600 py-2 text-center text-sm font-bold text-white">Resend on WhatsApp</a>}
                    <a href={`/bill/${invoice.public_token}`} className="rounded-lg border py-2 text-center text-sm font-bold">View Bill</a>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>

      {returnItem && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
          <div className="w-full max-w-md rounded-t-2xl bg-white p-5 sm:rounded-2xl">
            <h2 className="text-lg font-bold">Return {returnItem.item.saree_id}</h2>
            <label className="mt-4 block text-sm font-medium">Refund Amount (₹)</label>
            <input type="number" min="0" step="0.01" value={refundAmount} onChange={(e) => setRefundAmount(Number(e.target.value) || 0)} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-3 block text-sm font-medium">Refund Method</label>
            <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">{["UPI", "Cash", "Exchange Credit"].map((method) => <option key={method}>{method}</option>)}</select>
            <label className="mt-3 block text-sm font-medium">Reason</label>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" checked={damaged} onChange={(e) => setDamaged(e.target.checked)} /> Mark as Damaged instead of back in stock</label>
            <div className="mt-5 grid grid-cols-2 gap-2"><button onClick={() => setReturnItem(null)} className="rounded-lg border py-3 font-semibold">Cancel</button><button onClick={submitReturn} className="rounded-lg bg-red-700 py-3 font-semibold text-white">Complete Return</button></div>
          </div>
        </div>
      )}
    </main>
  );
}
