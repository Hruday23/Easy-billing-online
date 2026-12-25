"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { buildWhatsAppBillUrl, formatINR, normalizeSareeId } from "@/lib/format";

/** Invoice line item returned by the joined Supabase query. */
type Item = {
  id: string;
  saree_id: string;
  price: number;
  status: "sold" | "returned";
};

/** A payment received for an invoice, including any later installments. */
type Payment = {
  id: string;
  amount: number;
  payment_method: string;
  paid_at: string;
};

type PaymentEdit = {
  id: string;
  payment_id: string;
  previous_amount: number;
  new_amount: number;
  previous_method: string;
  new_method: string;
  edited_at: string;
};

/** A return's cash refund and any amount applied against credit due. */
type ReturnEntry = {
  refund_amount: number;
  credit_amount: number;
};

type ExchangeEntry = {
  old_saree_id: string;
  trade_in_value: number;
  credit_applied: number;
  refund_amount: number;
  refund_method: string;
};

type InvoiceExchangeEntry = {
  id: string;
  old_saree_id: string;
  new_saree_ids: string[];
  old_item_price: number;
  total_before: number;
  total_after: number;
  refund_amount: number;
  refund_method: string;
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
  invoice_payments: Payment[];
  invoice_payment_edits: PaymentEdit[];
  returns: ReturnEntry[];
  exchanges: ExchangeEntry | null;
  invoice_exchanges: InvoiceExchangeEntry[];
};

function getInvoiceBalance(invoice: Invoice) {
  const paid = invoice.invoice_payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
  const returnCredits = invoice.returns.reduce((sum, entry) => sum + Number(entry.credit_amount), 0);
  const exchangeRefunds = Number(invoice.exchanges?.refund_amount || 0)
    + invoice.invoice_exchanges.reduce((sum, entry) => sum + Number(entry.refund_amount), 0);
  return {
    paid,
    due: Math.max(0, Number(invoice.total) - paid - returnCredits + exchangeRefunds),
  };
}

/** Searchable bill history with item-level returns and WhatsApp resend links. */
export default function BillsPage() {
  const supabase = useMemo(() => createClient(), []);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [returnItem, setReturnItem] = useState<{ invoice: Invoice; item: Item } | null>(null);
  const [refundAmount, setRefundAmount] = useState("0");
  const [refundMethod, setRefundMethod] = useState("UPI");
  const [returnError, setReturnError] = useState("");
  const [reason, setReason] = useState("");
  const [damaged, setDamaged] = useState(false);
  const [message, setMessage] = useState("");
  const [paymentInvoice, setPaymentInvoice] = useState<Invoice | null>(null);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("UPI");
  const [paymentError, setPaymentError] = useState("");
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [editingPayment, setEditingPayment] = useState<{ invoice: Invoice; payment: Payment } | null>(null);
  const [editedPaymentAmount, setEditedPaymentAmount] = useState("");
  const [editedPaymentMethod, setEditedPaymentMethod] = useState("UPI");
  const [editPaymentError, setEditPaymentError] = useState("");
  const [editPaymentLoading, setEditPaymentLoading] = useState(false);
  const [googleSheetLoading, setGoogleSheetLoading] = useState(false);
  const [googleSheetError, setGoogleSheetError] = useState("");

  const fetchInvoices = useCallback(() => supabase
      .from("invoices")
      .select("id,invoice_number,public_token,customer_name,customer_phone,payment_method,subtotal,discount,total,created_at,invoice_items(id,saree_id,price,status),invoice_payments(id,amount,payment_method,paid_at),invoice_payment_edits(id,payment_id,previous_amount,new_amount,previous_method,new_method,edited_at),returns(refund_amount,credit_amount),exchanges!exchanges_new_invoice_id_fkey(old_saree_id,trade_in_value,credit_applied,refund_amount,refund_method),invoice_exchanges(id,old_saree_id,new_saree_ids,old_item_price,total_before,total_after,refund_amount,refund_method)")
      .order("created_at", { ascending: false })
      .limit(200), [supabase]);

  /** Loads bill headers and their joined line items from Supabase. */
  const load = useCallback(async () => {
    const { data, error } = await fetchInvoices();
    if (error) {
      setMessage(`Could not load bills: ${error.message}`);
      return;
    }
    setInvoices((data || []) as unknown as Invoice[]);
  }, [fetchInvoices]);

  useEffect(() => {
    let active = true;
    fetchInvoices().then(({ data, error }) => {
      if (!active) return;
      if (error) {
        setMessage(`Could not load bills: ${error.message}`);
        return;
      }
      setInvoices((data || []) as unknown as Invoice[]);
    });
    return () => { active = false; };
  }, [fetchInvoices]);

  const normalizedSearch = normalizeSareeId(search);
  const filtered = invoices.filter((invoice) =>
    !search ||
    invoice.invoice_number.toLowerCase().includes(search.toLowerCase()) ||
    (invoice.customer_name || "").toLowerCase().includes(search.toLowerCase()) ||
    (invoice.customer_phone || "").includes(search.replace(/\D/g, "")) ||
    invoice.invoice_items.some((item) => item.saree_id === normalizedSearch)
  );

  function openPayment(invoice: Invoice) {
    setPaymentInvoice(invoice);
    setPaymentAmount(String(getInvoiceBalance(invoice).due));
    setPaymentMethod("UPI");
    setPaymentError("");
  }

  function openEditPayment(invoice: Invoice, payment: Payment) {
    setEditingPayment({ invoice, payment });
    setEditedPaymentAmount(String(payment.amount));
    setEditedPaymentMethod(payment.payment_method);
    setEditPaymentError("");
  }

  async function submitPayment() {
    if (!paymentInvoice) return;
    const amount = Number(paymentAmount);
    const balanceDue = getInvoiceBalance(paymentInvoice).due;
    if (!Number.isFinite(amount) || amount <= 0) {
      setPaymentError("Enter a payment amount greater than zero.");
      return;
    }
    if (amount > balanceDue) {
      setPaymentError(`Payment cannot exceed the remaining balance of ${formatINR(balanceDue)}.`);
      return;
    }
    setPaymentLoading(true);
    setPaymentError("");
    try {
      const { data, error } = await supabase.rpc("record_invoice_payment", {
        p_invoice_id: paymentInvoice.id,
        p_amount: amount,
        p_payment_method: paymentMethod,
      });
      if (error) {
        setPaymentError(error.message);
        return;
      }
      if (!data) {
        setPaymentError("Payment was not recorded. No payment result was returned.");
        return;
      }

      const result = data as { amount_paid: number; balance_due: number };
      setMessage(`Payment recorded. Remaining balance: ${formatINR(Number(result.balance_due))}.`);
      setPaymentInvoice(null);
      await load();
    } catch (error) {
      setPaymentError(error instanceof Error ? error.message : "Could not record payment.");
    } finally {
      setPaymentLoading(false);
    }
  }

  async function submitPaymentEdit() {
    if (!editingPayment) return;
    const amount = Number(editedPaymentAmount);
    const maxAmount = Number(editingPayment.payment.amount) + getInvoiceBalance(editingPayment.invoice).due;
    if (!Number.isFinite(amount) || amount <= 0) {
      setEditPaymentError("Enter a corrected payment amount greater than zero.");
      return;
    }
    if (amount > maxAmount) {
      setEditPaymentError(`Corrected amount cannot exceed ${formatINR(maxAmount)}.`);
      return;
    }
    setEditPaymentLoading(true);
    setEditPaymentError("");
    try {
      const { data, error } = await supabase.rpc("update_invoice_payment", {
        p_payment_id: editingPayment.payment.id,
        p_amount: amount,
        p_payment_method: editedPaymentMethod,
      });
      if (error) {
        setEditPaymentError(error.message);
        return;
      }
      if (!data) {
        setEditPaymentError("Payment was not updated. No result was returned.");
        return;
      }

      const result = data as { amount_paid: number; balance_due: number };
      setMessage(`Payment updated. Remaining balance: ${formatINR(Number(result.balance_due))}.`);
      setEditingPayment(null);
      await load();
    } catch (error) {
      setEditPaymentError(error instanceof Error ? error.message : "Could not update payment.");
    } finally {
      setEditPaymentLoading(false);
    }
  }

  async function openGoogleSheet() {
    setGoogleSheetLoading(true);
    setGoogleSheetError("");
    try {
      const response = await fetch("/api/admin/google-sheet", { method: "POST" });
      const result = await response.json() as { url?: string; error?: string };
      if (!response.ok || !result.url) {
        setGoogleSheetError(result.error || "Could not sync billing data to Google Sheets.");
        return;
      }
      window.location.assign(result.url);
    } catch (error) {
      setGoogleSheetError(error instanceof Error ? error.message : "Could not sync billing data to Google Sheets.");
    } finally {
      setGoogleSheetLoading(false);
    }
  }

  /** Opens the return dialog with a discount-adjusted suggested refund. */
  function openReturn(invoice: Invoice, item: Item) {
    const itemShare = Number(invoice.subtotal) > 0 ? Number(item.price) / Number(invoice.subtotal) : 0;
    const proRatedRefund = Math.max(0, Number(item.price) - Number(invoice.discount) * itemShare);
    setReturnItem({ invoice, item });
    setRefundAmount(proRatedRefund.toFixed(2));
    setRefundMethod("UPI");
    setReturnError("");
    setReason("");
    setDamaged(false);
  }

  /** Calls the return_saree RPC and reloads invoice information. */
  async function submitReturn() {
    if (!returnItem) return;
    setReturnError("");
    const amount = Number(refundAmount);
    if (!Number.isFinite(amount) || amount < 0) {
      setReturnError("Enter a return value of zero or more.");
      return;
    }
    const { data, error } = await supabase.rpc("return_saree", {
      p_invoice_id: returnItem.invoice.id,
      p_saree_id: returnItem.item.saree_id,
      p_refund_amount: amount,
      p_refund_method: refundMethod,
      p_reason: reason || null,
      p_mark_damaged: damaged,
    });
    if (error) setReturnError(error.message);
    else {
      const result = data as { credit_applied: number; refund_amount: number };
      setMessage(
        `Return saved. ${formatINR(Number(result.credit_applied))} applied to balance; ` +
        `${formatINR(Number(result.refund_amount))} refunded.`
      );
      setReturnItem(null);
      load();
    }
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-emerald-950">Past Bills & Returns</h1>
        <button onClick={openGoogleSheet} disabled={googleSheetLoading} className="shrink-0 rounded-lg bg-emerald-800 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">
          {googleSheetLoading ? "Syncing..." : "Open Live Google Sheet"}
        </button>
      </div>
      {googleSheetError && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{googleSheetError}</p>}
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Invoice, phone or saree ID" className="mt-4 w-full rounded-lg border bg-white px-3 py-3" />
      {message && <p className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm">{message}</p>}
      <div className="mt-4 space-y-3">
        {filtered.map((invoice) => {
          const balance = getInvoiceBalance(invoice);
          const billUrl = `${typeof window !== "undefined" ? window.location.origin : ""}/bill/${invoice.public_token}`;
          const waUrl = buildWhatsAppBillUrl({
            phone: invoice.customer_phone || "",
            customerName: invoice.customer_name,
            invoiceNumber: invoice.invoice_number,
            items: invoice.invoice_items.map((item) => ({ sareeId: item.saree_id, price: Number(item.price) })),
            subtotal: Number(invoice.subtotal),
            discount: Number(invoice.discount),
            total: Number(invoice.total),
            amountPaid: balance.paid,
            balanceDue: balance.due,
            paymentMethod: invoice.invoice_payments.length
              ? [...new Set(invoice.invoice_payments.map((payment) => payment.payment_method))].join(", ")
              : "Pay later",
            exchangeSummary: [
              ...(invoice.exchanges ? [
                `Old saree ${invoice.exchanges.old_saree_id}; trade-in ${formatINR(Number(invoice.exchanges.trade_in_value))}; ` +
                `applied ${formatINR(Number(invoice.exchanges.credit_applied))}` +
                (Number(invoice.exchanges.refund_amount) > 0
                  ? `; refunded ${formatINR(Number(invoice.exchanges.refund_amount))}`
                  : ""),
              ] : []),
              ...invoice.invoice_exchanges.map((exchange) =>
                `${exchange.old_saree_id} replaced with ${exchange.new_saree_ids.join(", ")}; ` +
                `invoice total ${formatINR(Number(exchange.total_before))} to ${formatINR(Number(exchange.total_after))}` +
                (Number(exchange.refund_amount) > 0
                  ? `; refunded ${formatINR(Number(exchange.refund_amount))}`
                  : "")
              ),
            ].join(" | ") || null,
            billUrl,
          });
          return (
            <article key={invoice.id} className="rounded-xl border bg-white">
              <button onClick={() => setExpanded(expanded === invoice.id ? null : invoice.id)} className="flex w-full items-center justify-between p-4 text-left">
                <div>
                  <p className="font-bold">{invoice.invoice_number}</p>
                  <p className="text-xs text-stone-500">{invoice.customer_name || "Walk-in"} · {new Date(invoice.created_at).toLocaleDateString("en-IN")}</p>
                  <p className={`mt-1 text-xs font-semibold ${balance.due > 0 ? "text-amber-700" : "text-emerald-700"}`}>
                    {balance.due > 0 ? `Balance due ${formatINR(balance.due)}` : "Paid"}
                  </p>
                </div>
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
                  <div className="mt-4 rounded-lg bg-stone-50 p-3">
                    <h3 className="text-sm font-bold">Payment history</h3>
                    {invoice.invoice_payments.length ? (
                      <ul className="mt-2 space-y-1 text-sm">
                        {invoice.invoice_payments.map((payment) => (
                          <li key={payment.id} className="flex items-center justify-between gap-3">
                            <span>{payment.payment_method} · {new Date(payment.paid_at).toLocaleDateString("en-IN")}</span>
                            <span className="flex items-center gap-3">
                              <strong>{formatINR(Number(payment.amount))}</strong>
                              <button onClick={() => openEditPayment(invoice, payment)} className="text-xs font-semibold text-emerald-800 underline">Edit</button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="mt-1 text-sm text-stone-600">No payments received yet.</p>}
                    <div className="mt-3 flex justify-between border-t pt-2 text-sm font-semibold">
                      <span>Paid {formatINR(balance.paid)}</span>
                      <span>Due {formatINR(balance.due)}</span>
                    </div>
                  </div>
                  {invoice.invoice_payment_edits.length > 0 && (
                    <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                      <h3 className="text-sm font-bold">Payment corrections</h3>
                      <ul className="mt-2 space-y-1 text-xs text-stone-700">
                        {invoice.invoice_payment_edits.map((edit) => (
                          <li key={edit.id}>
                            {formatINR(Number(edit.previous_amount))} → {formatINR(Number(edit.new_amount))}
                            {edit.previous_method !== edit.new_method ? ` · ${edit.previous_method} → ${edit.new_method}` : ""}
                            {" · "}{new Date(edit.edited_at).toLocaleString("en-IN")}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {invoice.exchanges && (
                    <div className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm">
                      <p className="font-semibold">Exchange · old saree {invoice.exchanges.old_saree_id}</p>
                      <p>Trade-in value {formatINR(Number(invoice.exchanges.trade_in_value))}; applied {formatINR(Number(invoice.exchanges.credit_applied))}</p>
                      {Number(invoice.exchanges.refund_amount) > 0 && (
                        <p>Refunded {formatINR(Number(invoice.exchanges.refund_amount))} via {invoice.exchanges.refund_method}</p>
                      )}
                    </div>
                  )}
                  {invoice.invoice_exchanges.map((exchange) => (
                    <div key={exchange.id} className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm">
                      <p className="font-semibold">Exchange · {exchange.old_saree_id} replaced with {exchange.new_saree_ids.join(", ")}</p>
                      <p>Invoice total changed from {formatINR(Number(exchange.total_before))} to {formatINR(Number(exchange.total_after))}.</p>
                      {Number(exchange.refund_amount) > 0 && (
                        <p>Refunded {formatINR(Number(exchange.refund_amount))} via {exchange.refund_method}.</p>
                      )}
                    </div>
                  ))}
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    {balance.due > 0 && <button onClick={() => openPayment(invoice)} className="col-span-2 rounded-lg bg-amber-600 py-2 text-sm font-bold text-white">Record Payment</button>}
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
            {returnError && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{returnError}</p>}
            <label className="mt-4 block text-sm font-medium">Return Value / Credit (₹)</label>
            <input type="number" min="0" step="0.01" value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <p className="mt-1 text-xs text-stone-600">This first reduces any amount due; only the remainder is refunded using the selected method.</p>
            <label className="mt-3 block text-sm font-medium">Refund Method (if money is owed back)</label>
            <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">{["UPI", "Cash", "Exchange Credit"].map((method) => <option key={method}>{method}</option>)}</select>
            <label className="mt-3 block text-sm font-medium">Reason</label>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" checked={damaged} onChange={(e) => setDamaged(e.target.checked)} /> Mark as Damaged instead of back in stock</label>
            <div className="mt-5 grid grid-cols-2 gap-2"><button onClick={() => setReturnItem(null)} className="rounded-lg border py-3 font-semibold">Cancel</button><button onClick={submitReturn} className="rounded-lg bg-red-700 py-3 font-semibold text-white">Complete Return</button></div>
          </div>
        </div>
      )}

      {paymentInvoice && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
          <div className="w-full max-w-md rounded-t-2xl bg-white p-5 sm:rounded-2xl">
            <h2 className="text-lg font-bold">Record payment · {paymentInvoice.invoice_number}</h2>
            <p className="mt-1 text-sm text-stone-600">{paymentInvoice.customer_name}</p>
            <p className="mt-1 text-sm">Balance due: <strong>{formatINR(getInvoiceBalance(paymentInvoice).due)}</strong></p>
            {paymentError && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{paymentError}</p>}
            <label className="mt-4 block text-sm font-medium">Amount received (₹)</label>
            <input type="number" min="0.01" max={getInvoiceBalance(paymentInvoice).due} step="0.01" value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-stone-600">
              <span>Enter any amount up to the balance due.</span>
              <button type="button" onClick={() => setPaymentAmount(String(getInvoiceBalance(paymentInvoice).due))} className="font-semibold text-emerald-800 underline">Use full balance</button>
            </div>
            <label className="mt-3 block text-sm font-medium">Payment method</label>
            <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">
              {["UPI", "Cash", "Card", "Exchange"].map((method) => <option key={method}>{method}</option>)}
            </select>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button onClick={() => setPaymentInvoice(null)} disabled={paymentLoading} className="rounded-lg border py-3 font-semibold">Cancel</button>
              <button onClick={submitPayment} disabled={paymentLoading || !Number.isFinite(Number(paymentAmount)) || Number(paymentAmount) <= 0 || Number(paymentAmount) > getInvoiceBalance(paymentInvoice).due} className="rounded-lg bg-emerald-900 py-3 font-semibold text-white disabled:opacity-50">
                {paymentLoading ? "Saving..." : "Save Payment"}
              </button>
            </div>
          </div>
        </div>
      )}

      {editingPayment && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
          <div className="w-full max-w-md rounded-t-2xl bg-white p-5 sm:rounded-2xl">
            <h2 className="text-lg font-bold">Edit payment · {editingPayment.invoice.invoice_number}</h2>
            <p className="mt-1 text-sm text-stone-600">{editingPayment.invoice.customer_name}</p>
            <p className="mt-1 text-sm">Current balance due: <strong>{formatINR(getInvoiceBalance(editingPayment.invoice).due)}</strong></p>
            <p className="mt-1 text-xs text-stone-600">The correction is saved in payment history.</p>
            {editPaymentError && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{editPaymentError}</p>}
            <label className="mt-4 block text-sm font-medium">Corrected amount paid (₹)</label>
            <input
              type="number"
              min="0.01"
              max={Number(editingPayment.payment.amount) + getInvoiceBalance(editingPayment.invoice).due}
              step="0.01"
              value={editedPaymentAmount}
              onChange={(e) => setEditedPaymentAmount(e.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2"
            />
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-stone-600">
              <span>Enter any corrected amount up to the allowed maximum.</span>
              <button
                type="button"
                onClick={() => setEditedPaymentAmount(String(Number(editingPayment.payment.amount) + getInvoiceBalance(editingPayment.invoice).due))}
                className="font-semibold text-emerald-800 underline"
              >
                Use maximum
              </button>
            </div>
            <label className="mt-3 block text-sm font-medium">Payment method</label>
            <select value={editedPaymentMethod} onChange={(e) => setEditedPaymentMethod(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">
              {["UPI", "Cash", "Card", "Exchange"].map((method) => <option key={method}>{method}</option>)}
            </select>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button onClick={() => setEditingPayment(null)} disabled={editPaymentLoading} className="rounded-lg border py-3 font-semibold">Cancel</button>
              <button
                onClick={submitPaymentEdit}
                disabled={
                  editPaymentLoading
                  || !Number.isFinite(Number(editedPaymentAmount))
                  || Number(editedPaymentAmount) <= 0
                  || Number(editedPaymentAmount) > Number(editingPayment.payment.amount) + getInvoiceBalance(editingPayment.invoice).due
                }
                className="rounded-lg bg-emerald-900 py-3 font-semibold text-white disabled:opacity-50"
              >
                {editPaymentLoading ? "Saving..." : "Save Correction"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
