"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { normalizePhone, sareeIdCandidates, formatINR, buildWhatsAppBillUrl } from "@/lib/format";

type CustomerInvoiceRecord = {
  id: string;
  invoice_number: string;
  customer_name: string | null;
  total: number;
  created_at: string;
  invoice_payments: Array<{ amount: number }>;
  returns: Array<{ credit_amount: number }>;
  exchanges: { refund_amount: number } | null;
  invoice_exchanges: Array<{ refund_amount: number }>;
};

type CustomerInvoiceBalance = {
  id: string;
  invoice_number: string;
  customer_name: string | null;
  created_at: string;
  balance_due: number;
};

type PaymentAllocation = "combined" | "previous" | "present" | "split";

type CustomerLookupState = {
  phone: string;
  status: "loading" | "ready" | "error";
  error?: string;
};

function readAmount(value: string | null, fallback: number) {
  if (value === null) return fallback;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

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
  const supabase = useMemo(() => createClient(), []);
  const [input, setInput] = useState("");
  const [cart, setCart] = useState<Saree[]>([]);
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [discount, setDiscount] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState("UPI");
  const [paymentAllocation, setPaymentAllocation] = useState<PaymentAllocation>("present");
  const [amountPaid, setAmountPaid] = useState<string | null>(null);
  const [combinedAmount, setCombinedAmount] = useState<string | null>(null);
  const [previousAmount, setPreviousAmount] = useState<string | null>(null);
  const [splitPreviousAmount, setSplitPreviousAmount] = useState<string | null>(null);
  const [splitCurrentAmount, setSplitCurrentAmount] = useState<string | null>(null);
  const [customerInvoices, setCustomerInvoices] = useState<CustomerInvoiceBalance[]>([]);
  const [customerLookup, setCustomerLookup] = useState<CustomerLookupState | null>(null);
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
    previousBillsPaid: number;
    totalReceivedAtSale: number;
    previousAmountPaid: number;
    previousBalanceDue: number;
    exchangeSummary: string | null;
    isExchange: boolean;
  } | null>(null);

  const subtotal = cart.reduce((sum, item) => sum + Number(item.price), 0);
  const total = Math.max(0, subtotal - discount);
  const normalizedCustomerPhone = normalizePhone(phone);
  const customerLookupReady = normalizedCustomerPhone.length === 10
    && customerLookup?.phone === normalizedCustomerPhone
    && customerLookup.status === "ready";
  const customerLookupLoading = normalizedCustomerPhone.length === 10
    && customerLookup?.phone === normalizedCustomerPhone
    && customerLookup.status === "loading";
  const customerLookupError = normalizedCustomerPhone.length === 10
    && customerLookup?.phone === normalizedCustomerPhone
    && customerLookup.status === "error"
    ? customerLookup.error || "Could not check previous balance."
    : "";
  const previousInvoices = customerLookupReady ? customerInvoices : [];
  const previousBalance = previousInvoices.reduce((sum, invoice) => sum + invoice.balance_due, 0);
  const combinedPayment = readAmount(combinedAmount, previousBalance + total);
  const splitPreviousInput = readAmount(splitPreviousAmount, previousBalance);
  const previousPayment = paymentAllocation === "combined"
    ? Math.min(combinedPayment, previousBalance)
    : paymentAllocation === "previous"
      ? readAmount(previousAmount, previousBalance)
      : paymentAllocation === "split"
        ? Math.min(splitPreviousInput, previousBalance)
        : 0;
  const amountCollected = paymentAllocation === "combined"
    ? Math.max(0, combinedPayment - previousBalance)
    : paymentAllocation === "previous"
      ? 0
      : paymentAllocation === "split"
        ? readAmount(splitCurrentAmount, 0) + Math.max(0, splitPreviousInput - previousBalance)
        : readAmount(amountPaid, total);
  const totalReceived = previousPayment + amountCollected;
  const balanceDue = Math.max(0, total - amountCollected);

  useEffect(() => {
    let active = true;
    if (normalizedCustomerPhone.length !== 10) return;

    const timeout = setTimeout(async () => {
      setCustomerLookup({ phone: normalizedCustomerPhone, status: "loading" });
      const records: CustomerInvoiceRecord[] = [];
      let offset = 0;
      try {
        while (active) {
          const { data, error } = await supabase
            .from("invoices")
            .select("id,invoice_number,customer_name,total,created_at,invoice_payments(amount),returns(credit_amount),exchanges!exchanges_new_invoice_id_fkey(refund_amount),invoice_exchanges(refund_amount)")
            .eq("customer_phone", normalizedCustomerPhone)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(offset, offset + 999);
          if (!active) return;
          if (error) {
            setCustomerInvoices([]);
            setCustomerLookup({
              phone: normalizedCustomerPhone,
              status: "error",
              error: `Could not check previous balance: ${error.message}`,
            });
            return;
          }
          const page = (data || []) as unknown as CustomerInvoiceRecord[];
          records.push(...page);
          if (page.length < 1000) break;
          offset += 1000;
        }

        if (!active) return;
        setCustomerInvoices(records.map((invoice) => {
          const paid = invoice.invoice_payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
          const returnCredits = invoice.returns.reduce((sum, entry) => sum + Number(entry.credit_amount), 0);
          const exchangeRefunds = Number(invoice.exchanges?.refund_amount || 0)
            + invoice.invoice_exchanges.reduce((sum, entry) => sum + Number(entry.refund_amount), 0);
          return {
            id: invoice.id,
            invoice_number: invoice.invoice_number,
            customer_name: invoice.customer_name,
            created_at: invoice.created_at,
            balance_due: Math.max(0, Number(invoice.total) - paid - returnCredits + exchangeRefunds),
          };
        }));
        setCustomerLookup({ phone: normalizedCustomerPhone, status: "ready" });
      } catch (error) {
        if (active) {
          setCustomerInvoices([]);
          setCustomerLookup({
            phone: normalizedCustomerPhone,
            status: "error",
            error: error instanceof Error ? error.message : "Could not check previous balance.",
          });
        }
      }
    }, 350);

    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [normalizedCustomerPhone, supabase]);

  /** Resolves a typed ID, verifies availability, and adds it to the cart. */
  async function addSaree() {
    setMessage("");
    const candidates = sareeIdCandidates(input);
    if (!candidates.length) {
      setMessage("Enter a saree code.");
      return;
    }
    const code = candidates[0];
    let saree: Saree | null = null;
    for (const candidate of candidates) {
      const { data, error } = await supabase
        .from("sarees")
        .select("id,name,fabric,color_design,price,image_url,status")
        .eq("id", candidate)
        .maybeSingle();
      if (error) {
        setMessage(`Could not look up ${code}: ${error.message}`);
        return;
      }
      if (data) {
        saree = data;
        break;
      }
    }
    if (!saree) {
      setMessage(`${code} was not found.`);
      return;
    }
    if (cart.some((item) => item.id === saree.id)) {
      setMessage(`${saree.id} is already in this cart.`);
      return;
    }
    if (saree.status !== "available") {
      setMessage(`${saree.id} is ${saree.status}. It cannot be added.`);
      return;
    }
    const selectedSaree = saree;
    setCart((items) => [...items, selectedSaree]);
    setInput("");
  }

  /** Calls the complete_sale RPC once and prepares WhatsApp/receipt links. */
  async function completeSale() {
    if (!cart.length) return;
    if (paymentMethod !== "Exchange" && discount > subtotal) {
      setMessage("Discount cannot exceed the subtotal.");
      return;
    }
    if (paymentMethod !== "Exchange" && (amountCollected < 0 || amountCollected > total)) {
      setMessage("Amount paid must be between zero and the bill total.");
      return;
    }
    if (paymentMethod !== "Exchange" && (previousPayment < 0 || previousPayment > previousBalance)) {
      setMessage("Previous-bill payment cannot exceed the customer's outstanding balance.");
      return;
    }
    if (paymentMethod !== "Exchange" && previousPayment > 0 && !customerLookupReady) {
      setMessage("Enter the customer's 10-digit WhatsApp number and wait for the previous balance lookup.");
      return;
    }
    if (paymentMethod !== "Exchange" && amountCollected < total && !customerName.trim()) {
      setMessage("Customer name is required for partial or pay-later sales.");
      return;
    }
    let exchangeSareeId: string | undefined;
    if (paymentMethod === "Exchange") {
      const candidates = sareeIdCandidates(oldSareeCode);
      if (!candidates.length) {
        setMessage("Enter the previous saree code to exchange.");
        return;
      }
      for (const candidate of candidates) {
        const { data, error } = await supabase
          .from("sarees")
          .select("id")
          .eq("id", candidate)
          .maybeSingle();
        if (error) {
          setMessage(`Could not look up ${candidate}: ${error.message}`);
          return;
        }
        if (data) {
          exchangeSareeId = data.id;
          break;
        }
      }
      if (!exchangeSareeId) {
        setMessage(`${candidates[0]} was not found.`);
        return;
      }
    }
    setLoading(true);
    setMessage("");
    const { data, error } = paymentMethod === "Exchange"
      ? await supabase.rpc("complete_exchange", {
        p_idempotency_key: idempotencyKey,
        p_old_saree_id: exchangeSareeId ?? "",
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
        p_previous_payment_amount: previousPayment,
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
      previous_amount_paid?: number;
      previous_balance_due?: number;
      amount_received_at_sale?: number;
      previous_bills_paid?: number;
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
      ...(paymentMethod !== "Exchange" ? {
        previousBillsPaid: Number(result.previous_bills_paid ?? result.previous_amount_paid ?? 0),
        totalReceivedAtSale: Number(
          result.amount_received_at_sale
            ?? Number(result.amount_paid) + Number(result.previous_amount_paid || 0),
        ),
      } : {}),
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
      previousBillsPaid: Number(result.previous_bills_paid ?? result.previous_amount_paid ?? 0),
      totalReceivedAtSale: Number(
        result.amount_received_at_sale
          ?? Number(result.amount_paid) + Number(result.previous_amount_paid || 0),
      ),
      previousAmountPaid: Number(result.previous_amount_paid || 0),
      previousBalanceDue: Number(result.previous_balance_due ?? previousBalance),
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
    setPaymentAllocation("present");
    setAmountPaid(null);
    setCombinedAmount(null);
    setPreviousAmount(null);
    setSplitPreviousAmount(null);
    setSplitCurrentAmount(null);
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
            <p className="flex justify-between">
              <span>{sale.isExchange ? "Paid toward updated bill" : "Total received at sale"}</span>
              <strong>{formatINR(sale.isExchange ? sale.amountPaid : sale.totalReceivedAtSale)}</strong>
            </p>
            {!sale.isExchange && sale.previousBillsPaid > 0 && (
              <p className="mt-1 flex justify-between"><span>Applied to previous bills</span><strong>{formatINR(sale.previousBillsPaid)}</strong></p>
            )}
            <p className="mt-1 flex justify-between">
              <span>{sale.isExchange ? "Balance due on updated bill" : "Paid toward today’s bill"}</span>
              <strong>{formatINR(sale.isExchange ? sale.balanceDue : sale.amountPaid)}</strong>
            </p>
            {!sale.isExchange && (
              <p className="mt-1 flex justify-between"><span>Balance due on today’s bill</span><strong>{formatINR(sale.balanceDue)}</strong></p>
            )}
            {!sale.isExchange && sale.previousAmountPaid > 0 && (
              <>
                <p className="mt-1 flex justify-between"><span>Previous balance remaining</span><strong>{formatINR(sale.previousBalanceDue)}</strong></p>
              </>
            )}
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
              <p className="mt-1 text-xs text-stone-600">Enter the 10-digit number to find previous bills and balances.</p>
              {normalizedCustomerPhone.length === 10 && (
                <div className="mt-2 rounded-lg bg-stone-50 p-3 text-sm">
                  {customerLookupLoading ? (
                    <p className="text-stone-600">Checking previous bills…</p>
                  ) : customerLookupError ? (
                    <p role="alert" className="text-red-700">{customerLookupError}</p>
                  ) : customerLookupReady ? (
                    <>
                      <p className="flex justify-between gap-2">
                        <span>Previous balance on this phone</span>
                        <strong>{formatINR(previousBalance)}</strong>
                      </p>
                      {previousInvoices.some((invoice) => invoice.balance_due > 0) ? (
                        <ul className="mt-2 space-y-1 border-t pt-2 text-xs text-stone-600">
                          {previousInvoices.filter((invoice) => invoice.balance_due > 0).map((invoice) => (
                            <li key={invoice.id} className="flex justify-between gap-2">
                              <span>{invoice.invoice_number}{invoice.customer_name ? ` · ${invoice.customer_name}` : ""}</span>
                              <span>{formatINR(invoice.balance_due)}</span>
                            </li>
                          ))}
                        </ul>
                      ) : <p className="mt-1 text-xs text-stone-600">No previous balance due.</p>}
                    </>
                  ) : <p className="text-stone-600">Waiting to check previous bills…</p>}
                </div>
              )}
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
              <label className="mt-3 block text-sm font-medium">Payment allocation</label>
              <select
                value={paymentAllocation}
                onChange={(e) => {
                  setPaymentAllocation(e.target.value as PaymentAllocation);
                  setAmountPaid(null);
                  setCombinedAmount(null);
                  setPreviousAmount(null);
                  setSplitPreviousAmount(null);
                  setSplitCurrentAmount(null);
                }}
                className="mt-1 w-full rounded-lg border px-3 py-2"
              >
                <option value="combined">Previous bills + today’s bill (one total amount)</option>
                <option value="previous" disabled={!customerLookupReady || previousBalance <= 0}>Previous bills only</option>
                <option value="present">Today’s bill only</option>
                <option value="split">Custom split between previous and today’s bills</option>
              </select>
              {paymentAllocation === "combined" ? (
                <>
                  <label className="mt-3 block text-sm font-medium">Total amount received (₹)</label>
                  <input type="number" min="0" max={previousBalance + total} step="0.01" value={combinedAmount ?? String(previousBalance + total)} onChange={(e) => setCombinedAmount(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
                  <p className="mt-1 text-xs text-stone-600">Applied to oldest previous bills first, then today’s bill.</p>
                </>
              ) : paymentAllocation === "previous" ? (
                <>
                  <label className="mt-3 block text-sm font-medium">Amount toward previous bills (₹)</label>
                  <input type="number" min="0" max={previousBalance} step="0.01" value={previousAmount ?? String(previousBalance)} onChange={(e) => setPreviousAmount(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
                  <p className="mt-1 text-xs text-stone-600">Today’s sarees will remain unpaid.</p>
                </>
              ) : paymentAllocation === "split" ? (
                <>
                  <label className="mt-3 block text-sm font-medium">Total amount received, previous bills first (₹)</label>
                  <input type="number" min="0" max={previousBalance + total} step="0.01" value={splitPreviousAmount ?? String(previousBalance)} onChange={(e) => setSplitPreviousAmount(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
                  <label className="mt-3 block text-sm font-medium">Additional amount toward today’s bill (₹)</label>
                  <input type="number" min="0" max={Math.max(0, total - Math.max(0, splitPreviousInput - previousBalance))} step="0.01" value={splitCurrentAmount ?? "0"} onChange={(e) => setSplitCurrentAmount(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
                  <p className="mt-1 text-xs text-stone-600">The total is applied to oldest previous bills first. Any remainder pays today’s bill; the additional amount is also applied to today’s bill.</p>
                </>
              ) : (
                <>
                  <label className="mt-3 block text-sm font-medium">Amount paid toward today’s bill (₹)</label>
                  <input type="number" min="0" max={total} step="0.01" value={amountPaid ?? String(total)} onChange={(e) => setAmountPaid(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
                  <div className="mt-2 flex gap-2">
                    <button type="button" onClick={() => setAmountPaid(String(total))} className="flex-1 rounded-lg border px-2 py-2 text-sm font-medium">Paid in full</button>
                    <button type="button" onClick={() => setAmountPaid("0")} className="flex-1 rounded-lg border px-2 py-2 text-sm font-medium">Pay later</button>
                  </div>
                </>
              )}
            </>
          )}
          {paymentMethod === "Exchange" ? (
            <p className="mt-5 border-t pt-4 text-sm text-stone-700">Final invoice total and balance due will be recalculated from the original bill and replacement price.</p>
          ) : (
            <div className="mt-5 space-y-1 border-t pt-4">
              <div className="flex justify-between text-sm"><span>Subtotal</span><span>{formatINR(subtotal)}</span></div>
              <div className="flex justify-between text-sm"><span>Discount</span><span>-{formatINR(discount)}</span></div>
              <div className="flex justify-between text-xl font-bold"><span>Total</span><span>{formatINR(total)}</span></div>
              <div className="flex justify-between text-sm"><span>Total received</span><span>{formatINR(totalReceived)}</span></div>
              {customerLookupReady && previousBalance > 0 && (
                <>
                  <div className="flex justify-between text-sm"><span>Applied to previous bills</span><span>{formatINR(previousPayment)}</span></div>
                  <div className="flex justify-between text-sm"><span>Previous balance remaining</span><span>{formatINR(Math.max(0, previousBalance - previousPayment))}</span></div>
                </>
              )}
              <div className="flex justify-between text-sm"><span>Paid toward today’s bill</span><span>{formatINR(amountCollected)}</span></div>
              <div className="flex justify-between text-sm font-semibold"><span>Balance due on today’s bill</span><span>{formatINR(balanceDue)}</span></div>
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
