import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

type ExportPayment = {
  amount: number;
  payment_method: string;
  paid_at: string;
};

type ExportReturn = {
  refund_amount: number;
  credit_amount: number;
  returned_at: string;
};

type ExportExchange = {
  old_invoice_id: string;
  old_saree_id: string;
  trade_in_value: number;
  credit_applied: number;
  refund_amount: number;
  refund_method: string;
  created_at: string;
};

type ExportInvoiceExchange = {
  id: string;
  old_saree_id: string;
  new_saree_ids: string[];
  old_item_price: number;
  total_before: number;
  total_after: number;
  refund_amount: number;
  refund_method: string;
  created_at: string;
};

type ExportInvoice = {
  id: string;
  invoice_number: string;
  customer_name: string | null;
  customer_phone: string | null;
  total: number;
  created_at: string;
  invoice_items: Array<{ saree_id: string; status: string }>;
  invoice_payments: ExportPayment[];
  returns: ExportReturn[];
  exchanges: ExportExchange | null;
  invoice_exchanges: ExportInvoiceExchange[];
};

function invoiceAmounts(invoice: ExportInvoice) {
  const paid = invoice.invoice_payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
  const exchangeRefunds = Number(invoice.exchanges?.refund_amount || 0)
    + invoice.invoice_exchanges.reduce((sum, exchange) => sum + Number(exchange.refund_amount), 0);
  const refunds = invoice.returns.reduce((sum, item) => sum + Number(item.refund_amount), 0) + exchangeRefunds;
  const credits = invoice.returns.reduce((sum, item) => sum + Number(item.credit_amount), 0);
  return {
    paid,
    refunds,
    credits,
    balance: Math.max(0, Number(invoice.total) - paid - credits + exchangeRefunds),
  };
}

/** Downloads customer summaries, invoice balances, and payment history as Excel. */
export async function GET() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { data: isAdmin, error: adminError } = await supabase.rpc("is_admin");
  if (adminError) {
    console.error("[export] Admin check failed:", adminError.message);
    return NextResponse.json({ error: "Could not verify admin access." }, { status: 500 });
  }
  if (!isAdmin) {
    return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  }

  const invoices: ExportInvoice[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("invoices")
      .select("id,invoice_number,customer_name,customer_phone,total,created_at,invoice_items(saree_id,status),invoice_payments(amount,payment_method,paid_at),returns(refund_amount,credit_amount,returned_at),exchanges!exchanges_new_invoice_id_fkey(old_invoice_id,old_saree_id,trade_in_value,credit_applied,refund_amount,refund_method,created_at),invoice_exchanges(id,old_saree_id,new_saree_ids,old_item_price,total_before,total_after,refund_amount,refund_method,created_at)")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + 999);

    if (error) {
      console.error("[export] Could not load invoice data:", error.message);
      return NextResponse.json({ error: "Could not load billing data for export." }, { status: 500 });
    }

    const page = (data || []) as unknown as ExportInvoice[];
    invoices.push(...page);
    if (page.length < 1000) break;
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Bharathi Prints";
  workbook.created = new Date();

  const customerSheet = workbook.addWorksheet("Customer Summary");
  customerSheet.columns = [
    { header: "Customer Name", key: "name", width: 28 },
    { header: "Phone", key: "phone", width: 16 },
    { header: "Bills", key: "bills", width: 10 },
    { header: "Total Billed (INR)", key: "billed", width: 18 },
    { header: "Payments + Exchange Credit (INR)", key: "paid", width: 30 },
    { header: "Refunds (INR)", key: "refunds", width: 18 },
    { header: "Credit Applied (INR)", key: "credits", width: 20 },
    { header: "Balance Due (INR)", key: "balance", width: 20 },
  ];

  const customerTotals = new Map<string, {
    name: string;
    phone: string;
    bills: number;
    billed: number;
    paid: number;
    refunds: number;
    credits: number;
    balance: number;
  }>();

  const billsSheet = workbook.addWorksheet("Bills");
  billsSheet.columns = [
    { header: "Invoice", key: "invoice", width: 16 },
    { header: "Customer Name", key: "name", width: 28 },
    { header: "Phone", key: "phone", width: 16 },
    { header: "Date", key: "date", width: 22 },
    { header: "Saree IDs", key: "sarees", width: 32 },
    { header: "Total (INR)", key: "total", width: 16 },
    { header: "Paid (INR)", key: "paid", width: 16 },
    { header: "Refunds (INR)", key: "refunds", width: 16 },
    { header: "Credit Applied (INR)", key: "credits", width: 20 },
    { header: "Balance Due (INR)", key: "balance", width: 20 },
    { header: "Exchanged Saree", key: "exchangeSaree", width: 24 },
    { header: "Old Item Price (INR)", key: "oldItemPrice", width: 20 },
    { header: "Exchange Refund (INR)", key: "exchangeRefund", width: 22 },
  ];

  const paymentsSheet = workbook.addWorksheet("Payment Details");
  paymentsSheet.columns = [
    { header: "Paid At", key: "date", width: 22 },
    { header: "Invoice", key: "invoice", width: 16 },
    { header: "Customer Name", key: "name", width: 28 },
    { header: "Phone", key: "phone", width: 16 },
    { header: "Method", key: "method", width: 18 },
    { header: "Amount (INR)", key: "amount", width: 18 },
  ];
  const exchangesSheet = workbook.addWorksheet("Exchanges");
  exchangesSheet.columns = [
    { header: "Date", key: "date", width: 22 },
    { header: "Invoice", key: "invoice", width: 16 },
    { header: "Customer Name", key: "name", width: 28 },
    { header: "Old Saree Code", key: "oldSaree", width: 20 },
    { header: "Replacement Sarees", key: "newSarees", width: 28 },
    { header: "Old Item Price (INR)", key: "oldItemPrice", width: 20 },
    { header: "Total Before (INR)", key: "totalBefore", width: 20 },
    { header: "Total After (INR)", key: "totalAfter", width: 20 },
    { header: "Refund (INR)", key: "refund", width: 18 },
    { header: "Refund Method", key: "refundMethod", width: 18 },
  ];

  for (const invoice of invoices) {
    const name = invoice.customer_name?.trim() || "Walk-in";
    const phone = invoice.customer_phone || "";
    const key = phone || name.toLocaleLowerCase();
    const amounts = invoiceAmounts(invoice);
    const current = customerTotals.get(key) || {
      name,
      phone,
      bills: 0,
      billed: 0,
      paid: 0,
      refunds: 0,
      credits: 0,
      balance: 0,
    };

    current.bills += 1;
    current.billed += Number(invoice.total);
    current.paid += amounts.paid;
    current.refunds += amounts.refunds;
    current.credits += amounts.credits;
    current.balance += amounts.balance;
    customerTotals.set(key, current);

    billsSheet.addRow({
      invoice: invoice.invoice_number,
      name,
      phone,
      date: new Date(invoice.created_at),
      sarees: invoice.invoice_items.map((item) => `${item.saree_id} (${item.status})`).join(", "),
      total: Number(invoice.total),
      paid: amounts.paid,
      refunds: amounts.refunds,
      credits: amounts.credits,
      balance: amounts.balance,
      exchangeSaree: [
        invoice.exchanges?.old_saree_id,
        ...invoice.invoice_exchanges.map((exchange) => exchange.old_saree_id),
      ].filter(Boolean).join(", "),
      oldItemPrice: Number(invoice.exchanges?.trade_in_value || 0)
        + invoice.invoice_exchanges.reduce((sum, exchange) => sum + Number(exchange.old_item_price), 0),
      exchangeRefund: Number(invoice.exchanges?.refund_amount || 0)
        + invoice.invoice_exchanges.reduce((sum, exchange) => sum + Number(exchange.refund_amount), 0),
    });

    for (const payment of invoice.invoice_payments) {
      paymentsSheet.addRow({
        date: new Date(payment.paid_at),
        invoice: invoice.invoice_number,
        name,
        phone,
        method: payment.payment_method,
        amount: Number(payment.amount),
      });
    }
    if (invoice.exchanges) {
      exchangesSheet.addRow({
        date: new Date(invoice.exchanges.created_at),
        invoice: invoice.invoice_number,
        name,
        oldSaree: invoice.exchanges.old_saree_id,
        newSarees: "",
        oldItemPrice: Number(invoice.exchanges.trade_in_value),
        totalBefore: "",
        totalAfter: "",
        refund: Number(invoice.exchanges.refund_amount),
        refundMethod: invoice.exchanges.refund_method,
      });
    }
    for (const exchange of invoice.invoice_exchanges) {
      exchangesSheet.addRow({
        date: new Date(exchange.created_at),
        invoice: invoice.invoice_number,
        name,
        oldSaree: exchange.old_saree_id,
        newSarees: exchange.new_saree_ids.join(", "),
        oldItemPrice: Number(exchange.old_item_price),
        totalBefore: Number(exchange.total_before),
        totalAfter: Number(exchange.total_after),
        refund: Number(exchange.refund_amount),
        refundMethod: exchange.refund_method,
      });
    }
  }

  for (const customer of [...customerTotals.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    customerSheet.addRow(customer);
  }

  for (const sheet of [customerSheet, billsSheet, paymentsSheet, exchangesSheet]) {
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF065F46" } };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
  }

  const bytes = await workbook.xlsx.writeBuffer();
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="bharathi-prints-customers.xlsx"',
      "Cache-Control": "no-store",
    },
  });
}
