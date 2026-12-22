"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { normalizePhone, normalizeSareeId, formatINR, buildWhatsAppBillUrl } from "@/lib/format";

/** Product fields used by POS after a saree is looked up. */
type Saree = {
  id: string;
  name: string;
  fabric: string;
  color_design: string | null;
  price: number;
  image_url: string | null;
  status: string;
};

/** Provides the mobile-first cart and atomic sales workflow. */
export default function PosPage() {
  const supabase = createClient();
  const [input, setInput] = useState("");
  const [cart, setCart] = useState<Saree[]>([]);
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [discount, setDiscount] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState("UPI");
  const [amountPaid, setAmountPaid] = useState<number | null>(null);
  const [oldSareeCode, setOldSareeCode] = useState("");
  const [exchangeRefundMethod, setExchangeRefundMethod] = useState("UPI");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [sale, setSale] = useState<{
    invoiceNumber: string;
    publicToken: string;
    waUrl: string;
    amountPaid: number;
    balanceDue: number;
    exchangeSummary: string | null;
    isExchange: boolean;
  } | null>(null);

  const subtotal = cart.reduce((sum, item) => sum + Number(item.price), 0);
  const total = Math.max(0, subtotal - discount);
  const amountCollected = amountPaid ?? total;
  const balanceDue = Math.max(0, total - amountCollected);

  /** Resolves a typed ID, verifies availability, and adds it to the cart. */
  async function addSaree() {
    setMessage("");
    const id = normalizeSareeId(input);
    if (!id) {
      setMessage("Enter a saree number.");
      return;
    }
    if (cart.some((item) => item.id === id)) {
      setMessage(`${id} is already in this cart.`);
      return;
    }
    const { data, error } = await supabase
      .from("sarees")
      .select("id,name,fabric,color_design,price,image_url,status")
      .eq("id", id)
      .maybeSingle();
    if (error || !data) {
      setMessage(`${id} was not found.`);
      return;
    }
    if (data.status !== "available") {
      setMessage(`${id} is ${data.status}. It cannot be added.`);
      return;
    }
    setCart((items) => [...items, data]);
    setInput("");
  }

  /** Calls the complete_sale RPC once and prepares WhatsApp/receipt links. */
  async function completeSale() {
    if (!cart.length) return;
    if (paymentMethod !== "Exchange" && discount > subtotal) {
      setMessage("Discount cannot exceed the subtotal.");
      return;
    }
    if (paymentMethod !== "Exchange" && amountCollected > total) {
      setMessage("Amount paid cannot exceed the bill total.");
      return;
    }
    if (paymentMethod !== "Exchange" && amountCollected < total && !customerName.trim()) {
      setMessage("Customer name is required for partial or pay-later sales.");
      return;
    }
    if (paymentMethod === "Exchange" && !normalizeSareeId(oldSareeCode)) {
      setMessage("Enter the previous saree code to exchange.");
      return;
    }
    setLoading(true);
    setMessage("");
    const { data, error } = paymentMethod === "Exchange"
      ? await supabase.rpc("complete_exchange", {
        p_idempotency_key: idempotencyKey,
        p_old_saree_id: normalizeSareeId(oldSareeCode),
        p_replacement_saree_ids: cart.map((item) => item.id),
        p_refund_method: exchangeRefundMethod,
      })
      : await supabase.rpc("complete_sale", {
        p_idempotency_key: idempotencyKey,
        p_saree_ids: cart.map((item) => item.id),
        p_customer_name: customerName || null,
        p_customer_phone: normalizePhone(phone) || null,
        p_payment_method: paymentMethod,
        p_discount: discount,
        p_amount_paid: amountCollected,
      });
    if (error) {
      setMessage(error.message);
      setLoading(false);
      return;
    }
    const result = data as {
      invoice_number: string;
      public_token: string;
      total: number;
      subtotal?: number;
      discount?: number;
      amount_paid: number;
      balance_due: number;
      customer_name?: string | null;
      customer_phone?: string | null;
      items?: Array<{ saree_id: string; name: string; price: number; status: "sold" | "returned" }>;
      old_saree_id?: string;
      new_saree_ids?: string[];
      old_item_price?: number;
      total_before?: number;
      total_after?: number;
      refund_amount?: number;
      refund_method?: string;
    };
    const exchangeSummary = paymentMethod === "Exchange"
      ? `${result.old_saree_id} replaced with ${(result.new_saree_ids || []).join(", ")}; ` +
        `invoice total ${formatINR(Number(result.total_before))} → ${formatINR(Number(result.total_after))}; ` +
        `balance due ${formatINR(Number(result.balance_due))}` +
        (Number(result.refund_amount) > 0
          ? `; refunded ${formatINR(Number(result.refund_amount))} via ${result.refund_method}`
          : "")
      : null;
    const billUrl = `${window.location.origin}/bill/${result.public_token}`;
    const waUrl = buildWhatsAppBillUrl({
      phone: result.customer_phone || phone,
      customerName: result.customer_name || customerName,
      invoiceNumber: result.invoice_number,
      items: result.items?.map((item) => ({
        sareeId: item.saree_id,
        name: item.name,
        price: Number(item.price),
        status: item.status,
      })) || cart.map((item) => ({ sareeId: item.id, name: item.name, price: Number(item.price) })),
      subtotal: Number(result.subtotal ?? subtotal),
      discount: Number(result.discount ?? discount),
      total: Number(result.total),
      amountPaid: Number(result.amount_paid),
      balanceDue: Number(result.balance_due),
      paymentMethod: paymentMethod === "Exchange"
        ? "Exchange; original payment history retained"
        : amountCollected > 0 ? paymentMethod : "Pay later",
      exchangeSummary,
      billUrl,
    });
    setSale({
      invoiceNumber: result.invoice_number,
      publicToken: result.public_token,
      waUrl,
      amountPaid: Number(result.amount_paid),
      balanceDue: Number(result.balance_due),
      exchangeSummary,
      isExchange: paymentMethod === "Exchange",
    });
    setLoading(false);
  }

  /** Clears the sale session and creates a fresh idempotency key. */
  function newSale() {
    setCart([]);
    setCustomerName("");
    setPhone("");
    setDiscount(0);
    setPaymentMethod("UPI");
    setAmountPaid(null);
    setOldSareeCode("");
    setExchangeRefundMethod("UPI");
    setMessage("");
    setSale(null);
    setIdempotencyKey(crypto.randomUUID());
  }

  if (sale) {
    return (
      <main className="mx-auto max-w-lg px-4 py-8">
        <div className="rounded-2xl border border-emerald-200 bg-white p-6 text-center shadow-sm">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-2xl">✓</div>
          <h1 className="mt-4 text-2xl font-bold text-emerald-900">{sale.isExchange ? "Exchange Complete" : "Sale Complete"}</h1>
          <p className="mt-1 text-stone-600">{sale.invoiceNumber}</p>
          <div className="mt-4 rounded-lg bg-stone-50 p-3 text-left text-sm">
            <p className="flex justify-between"><span>Paid</span><strong>{formatINR(sale.amountPaid)}</strong></p>
            <p className="mt-1 flex justify-between"><span>Balance due</span><strong>{formatINR(sale.balanceDue)}</strong></p>
            {sale.exchangeSummary && <p className="mt-2 border-t pt-2">{sale.exchangeSummary}</p>}
          </div>
          <div className="mt-6 grid gap-3">
            <a href={sale.waUrl} className="rounded-lg bg-green-600 py-3 font-semibold text-white no-print">Send Bill on WhatsApp</a>
            <a href={`/bill/${sale.publicToken}`} className="rounded-lg border py-3 font-semibold no-print">View Printable Bill</a>
            <button onClick={newSale} className="rounded-lg bg-emerald-900 py-3 font-semibold text-white no-print">New Sale</button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-5">
      <h1 className="text-xl font-bold text-emerald-950">POS Billing</h1>
      <div className="mt-4 grid gap-5 md:grid-cols-[1fr_340px]">
        <section>
          <div className="flex gap-2">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addSaree()}
              inputMode="numeric"
              placeholder="Enter saree number"
              className="min-w-0 flex-1 rounded-xl border-2 border-emerald-800 px-4 py-4 text-xl font-semibold outline-none"
            />
            <button onClick={addSaree} className="rounded-xl bg-emerald-800 px-5 font-bold text-white">Add</button>
          </div>
          {message && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-800">{message}</p>}
          <div className="mt-4 space-y-3">
            {cart.map((item) => (
              <div key={item.id} className="flex items-center gap-3 rounded-xl border bg-white p-3">
                {item.image_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.image_url} alt={item.name} className="h-20 w-16 rounded-lg object-cover" />
                ) : (
                  <div className="flex h-20 w-16 items-center justify-center rounded-lg bg-stone-100 text-xs text-stone-400">Photo</div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-bold">{item.id}</p>
                  <p className="truncate text-sm text-stone-600">{item.name} · {item.fabric}</p>
                </div>
                <div className="text-right">
                  <p className="font-bold">{formatINR(Number(item.price))}</p>
                  <button onClick={() => setCart((items) => items.filter((x) => x.id !== item.id))} className="mt-1 text-xs text-red-600">Remove</button>
                </div>
              </div>
            ))}
          </div>
        </section>
        <aside className="h-fit rounded-2xl border bg-white p-4">
          {paymentMethod !== "Exchange" ? (
            <>
              <label className="text-sm font-medium">Customer Name</label>
              <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
              <label className="mt-3 block text-sm font-medium">WhatsApp Number</label>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" maxLength={10} className="mt-1 w-full rounded-lg border px-3 py-2" />
              <label className="mt-3 block text-sm font-medium">Discount (₹)</label>
              <input type="number" min="0" value={discount} onChange={(e) => setDiscount(Math.max(0, Number(e.target.value) || 0))} className="mt-1 w-full rounded-lg border px-3 py-2" />
            </>
          ) : <p className="text-sm text-stone-600">The original invoice and customer details will be updated.</p>}
          <label className="mt-3 block text-sm font-medium">Payment Method</label>
          <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">
            {["UPI", "Cash", "Card", "Exchange"].map((method) => <option key={method}>{method}</option>)}
          </select>
          {paymentMethod === "Exchange" ? (
            <div className="mt-3 space-y-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <div>
                <label className="block text-sm font-medium">Previous saree code</label>
                <input value={oldSareeCode} onChange={(e) => setOldSareeCode(e.target.value)} placeholder="e.g. SR-1001" className="mt-1 w-full rounded-lg border bg-white px-3 py-2" />
                <p className="mt-1 text-xs text-stone-600">The saree must have been sold within the last 30 days.</p>
              </div>
              <p className="text-xs text-stone-600">The replacement price updates the original bill. Existing payments stay recorded, so any loan increases or decreases with the new bill total.</p>
              <div>
                <label className="block text-sm font-medium">Refund method (only if previous payments exceed the revised bill)</label>
                <select value={exchangeRefundMethod} onChange={(e) => setExchangeRefundMethod(e.target.value)} className="mt-1 w-full rounded-lg border bg-white px-3 py-2">
                  {["UPI", "Cash"].map((method) => <option key={method}>{method}</option>)}
                </select>
              </div>
            </div>
          ) : (
            <>
              <label className="mt-3 block text-sm font-medium">Amount Paid Now (₹)</label>
              <input
                type="number"
                min="0"
                max={total}
                step="0.01"
                value={amountCollected}
                onChange={(e) => setAmountPaid(Number(e.target.value) || 0)}
                className="mt-1 w-full rounded-lg border px-3 py-2"
              />
              <div className="mt-2 flex gap-2">
                <button type="button" onClick={() => setAmountPaid(total)} className="flex-1 rounded-lg border px-2 py-2 text-sm font-medium">Paid in full</button>
                <button type="button" onClick={() => setAmountPaid(0)} className="flex-1 rounded-lg border px-2 py-2 text-sm font-medium">Pay later</button>
              </div>
            </>
          )}
          {paymentMethod === "Exchange" ? (
            <p className="mt-5 border-t pt-4 text-sm text-stone-700">Final invoice total and balance due will be recalculated from the original bill and replacement price.</p>
          ) : (
            <div className="mt-5 space-y-1 border-t pt-4">
              <div className="flex justify-between text-sm"><span>Subtotal</span><span>{formatINR(subtotal)}</span></div>
              <div className="flex justify-between text-sm"><span>Discount</span><span>-{formatINR(discount)}</span></div>
              <div className="flex justify-between text-xl font-bold"><span>Total</span><span>{formatINR(total)}</span></div>
              <div className="flex justify-between text-sm"><span>Balance due</span><span>{formatINR(balanceDue)}</span></div>
            </div>
          )}
          <button onClick={completeSale} disabled={loading || !cart.length} className="mt-5 w-full rounded-lg bg-emerald-900 py-3 font-bold text-white disabled:opacity-50">
            {loading ? "Completing..." : paymentMethod === "Exchange" ? "Complete Exchange" : "Complete Sale"}
          </button>
        </aside>
      </div>
    </main>
  );
}
