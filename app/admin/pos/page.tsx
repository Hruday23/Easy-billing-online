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
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [sale, setSale] = useState<{ invoiceNumber: string; publicToken: string; waUrl: string } | null>(null);

  const subtotal = cart.reduce((sum, item) => sum + Number(item.price), 0);
  const total = Math.max(0, subtotal - discount);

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
    setLoading(true);
    setMessage("");
    const { data, error } = await supabase.rpc("complete_sale", {
      p_idempotency_key: idempotencyKey,
      p_saree_ids: cart.map((item) => item.id),
      p_customer_name: customerName || null,
      p_customer_phone: normalizePhone(phone) || null,
      p_payment_method: paymentMethod,
      p_discount: discount,
    });
    if (error) {
      setMessage(error.message);
      setLoading(false);
      return;
    }
    const result = data as { invoice_number: string; public_token: string; total: number };
    const billUrl = `${window.location.origin}/bill/${result.public_token}`;
    const waUrl = buildWhatsAppBillUrl({
      phone,
      customerName,
      invoiceNumber: result.invoice_number,
      items: cart.map((item) => ({ sareeId: item.id, name: item.name, price: Number(item.price) })),
      subtotal,
      discount,
      total,
      paymentMethod,
      billUrl,
    });
    setSale({ invoiceNumber: result.invoice_number, publicToken: result.public_token, waUrl });
    setLoading(false);
  }

  /** Clears the sale session and creates a fresh idempotency key. */
  function newSale() {
    setCart([]);
    setCustomerName("");
    setPhone("");
    setDiscount(0);
    setPaymentMethod("UPI");
    setMessage("");
    setSale(null);
    setIdempotencyKey(crypto.randomUUID());
  }

  if (sale) {
    return (
      <main className="mx-auto max-w-lg px-4 py-8">
        <div className="rounded-2xl border border-emerald-200 bg-white p-6 text-center shadow-sm">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-2xl">✓</div>
          <h1 className="mt-4 text-2xl font-bold text-emerald-900">Sale Complete</h1>
          <p className="mt-1 text-stone-600">{sale.invoiceNumber}</p>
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
          <label className="text-sm font-medium">Customer Name</label>
          <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
          <label className="mt-3 block text-sm font-medium">WhatsApp Number</label>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" maxLength={10} className="mt-1 w-full rounded-lg border px-3 py-2" />
          <label className="mt-3 block text-sm font-medium">Discount (₹)</label>
          <input type="number" min="0" value={discount} onChange={(e) => setDiscount(Math.max(0, Number(e.target.value) || 0))} className="mt-1 w-full rounded-lg border px-3 py-2" />
          <label className="mt-3 block text-sm font-medium">Payment Method</label>
          <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">
            {["UPI", "Cash", "Card", "Exchange"].map((method) => <option key={method}>{method}</option>)}
          </select>
          <div className="mt-5 space-y-1 border-t pt-4">
            <div className="flex justify-between text-sm"><span>Subtotal</span><span>{formatINR(subtotal)}</span></div>
            <div className="flex justify-between text-sm"><span>Discount</span><span>-{formatINR(discount)}</span></div>
            <div className="flex justify-between text-xl font-bold"><span>Total</span><span>{formatINR(total)}</span></div>
          </div>
          <button onClick={completeSale} disabled={loading || !cart.length} className="mt-5 w-full rounded-lg bg-emerald-900 py-3 font-bold text-white disabled:opacity-50">
            {loading ? "Completing..." : "Complete Sale"}
          </button>
        </aside>
      </div>
    </main>
  );
}
