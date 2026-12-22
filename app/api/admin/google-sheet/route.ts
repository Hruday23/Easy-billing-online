import { createSign } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

type ExportPayment = {
  amount: number;
  payment_method: string;
  paid_at: string;
};

type ExportReturn = {
  saree_id: string;
  refund_amount: number;
  credit_amount: number;
  refund_method: string;
  reason: string | null;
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

type ExportPaymentEdit = {
  payment_id: string;
  previous_amount: number;
  new_amount: number;
  previous_method: string;
  new_method: string;
  edited_at: string;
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
  invoice_payment_edits: ExportPaymentEdit[];
  returns: ExportReturn[];
  exchanges: ExportExchange | null;
  invoice_exchanges: ExportInvoiceExchange[];
};

type SheetData = {
  title: string;
  values: Array<Array<string | number>>;
};

type GoogleError = {
  error?: {
    message?: string;
    error_description?: string;
  };
};

const SHEET_TITLES = [
  "Customer Summary",
  "Bills",
  "Payment Details",
  "Returns",
  "Exchanges",
  "Payment Corrections",
];

function base64Url(value: string | Buffer) {
  return Buffer.from(value).toString("base64url");
}

async function getGoogleAccessToken() {
  const serviceEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const privateKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!serviceEmail || !privateKey) {
    throw new Error("Google Sheets is not configured. Add the service-account email and private key to Vercel environment variables.");
  }

  const now = Math.floor(Date.now() / 1000);
  const unsignedToken = [
    base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" })),
    base64Url(JSON.stringify({
      iss: serviceEmail,
      scope: "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })),
  ].join(".");
  const signer = createSign("RSA-SHA256");
  signer.update(unsignedToken);
  signer.end();
  const assertion = `${unsignedToken}.${signer.sign(privateKey).toString("base64url")}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const body = await response.json() as { access_token?: string; error_description?: string };
  if (!response.ok || !body.access_token) {
    throw new Error(body.error_description || `Google authentication failed (${response.status}).`);
  }
  return body.access_token;
}

async function googleRequest<T>(url: string, accessToken: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const responseText = await response.text();
  let responseBody: unknown;
  try {
    responseBody = JSON.parse(responseText);
  } catch {
    throw new Error(`Google API returned an unreadable response (${response.status}).`);
  }
  if (!response.ok) {
    const googleError = responseBody as GoogleError;
    throw new Error(googleError.error?.message || `Google API request failed (${response.status}).`);
  }
  return responseBody as T;
}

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

function toSheetRows(invoices: ExportInvoice[]): SheetData[] {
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
  const customerRows: SheetData["values"] = [[
    "Customer Name", "Phone", "Bills", "Total Billed (INR)", "Payments (INR)",
    "Refunds (INR)", "Credit Applied (INR)", "Balance Due (INR)",
  ]];
  const billsRows: SheetData["values"] = [[
    "Invoice", "Customer Name", "Phone", "Date", "Saree IDs / Status", "Total (INR)",
    "Paid (INR)", "Refunds (INR)", "Credit Applied (INR)", "Balance Due (INR)",
    "Exchanged Saree", "Old Item Price (INR)", "Exchange Refund (INR)",
  ]];
  const paymentRows: SheetData["values"] = [[
    "Paid At", "Invoice", "Customer Name", "Phone", "Method", "Payment Received (INR)",
    "Returned Sarees", "Refunds (INR)", "Credit Applied (INR)", "Balance Due (INR)",
  ]];
  const returnRows: SheetData["values"] = [[
    "Returned At", "Invoice", "Customer Name", "Phone", "Saree ID",
    "Refund Amount (INR)", "Credit Applied (INR)", "Refund Method", "Reason",
  ]];
  const exchangeRows: SheetData["values"] = [[
    "Date", "Invoice", "Customer Name", "Old Saree Code", "Replacement Sarees",
    "Old Item Price (INR)", "Total Before (INR)", "Total After (INR)",
    "Refund (INR)", "Refund Method",
  ]];
  const correctionRows: SheetData["values"] = [[
    "Edited At", "Invoice", "Customer Name", "Payment ID", "Previous Amount (INR)",
    "Corrected Amount (INR)", "Previous Method", "New Method",
  ]];

  for (const invoice of invoices) {
    const name = invoice.customer_name?.trim() || "Walk-in";
    const phone = invoice.customer_phone || "";
    const key = phone || name.toLocaleLowerCase();
    const amounts = invoiceAmounts(invoice);
    const current = customerTotals.get(key) || {
      name, phone, bills: 0, billed: 0, paid: 0, refunds: 0, credits: 0, balance: 0,
    };
    current.bills += 1;
    current.billed += Number(invoice.total);
    current.paid += amounts.paid;
    current.refunds += amounts.refunds;
    current.credits += amounts.credits;
    current.balance += amounts.balance;
    customerTotals.set(key, current);

    const returnedSarees = invoice.invoice_items
      .filter((item) => item.status === "returned")
      .map((item) => item.saree_id)
      .join(", ");
    const exchangeRefund = Number(invoice.exchanges?.refund_amount || 0)
      + invoice.invoice_exchanges.reduce((sum, exchange) => sum + Number(exchange.refund_amount), 0);
    billsRows.push([
      invoice.invoice_number, name, phone, invoice.created_at,
      invoice.invoice_items.map((item) => `${item.saree_id} (${item.status})`).join(", "),
      Number(invoice.total), amounts.paid, amounts.refunds, amounts.credits, amounts.balance,
      [invoice.exchanges?.old_saree_id, ...invoice.invoice_exchanges.map((exchange) => exchange.old_saree_id)]
        .filter((value): value is string => Boolean(value)).join(", "),
      Number(invoice.exchanges?.trade_in_value || 0)
        + invoice.invoice_exchanges.reduce((sum, exchange) => sum + Number(exchange.old_item_price), 0),
      exchangeRefund,
    ]);

    for (const payment of invoice.invoice_payments) {
      paymentRows.push([
        payment.paid_at, invoice.invoice_number, name, phone, payment.payment_method,
        Number(payment.amount), returnedSarees, amounts.refunds, amounts.credits, amounts.balance,
      ]);
    }
    for (const returned of invoice.returns) {
      returnRows.push([
        returned.returned_at, invoice.invoice_number, name, phone, returned.saree_id,
        Number(returned.refund_amount), Number(returned.credit_amount), returned.refund_method,
        returned.reason || "",
      ]);
    }
    if (invoice.exchanges) {
      exchangeRows.push([
        invoice.exchanges.created_at, invoice.invoice_number, name, invoice.exchanges.old_saree_id, "",
        Number(invoice.exchanges.trade_in_value), "", "", Number(invoice.exchanges.refund_amount),
        invoice.exchanges.refund_method,
      ]);
    }
    for (const exchange of invoice.invoice_exchanges) {
      exchangeRows.push([
        exchange.created_at, invoice.invoice_number, name, exchange.old_saree_id,
        exchange.new_saree_ids.join(", "), Number(exchange.old_item_price),
        Number(exchange.total_before), Number(exchange.total_after),
        Number(exchange.refund_amount), exchange.refund_method,
      ]);
    }
    for (const edit of invoice.invoice_payment_edits) {
      correctionRows.push([
        edit.edited_at, invoice.invoice_number, name, edit.payment_id,
        Number(edit.previous_amount), Number(edit.new_amount), edit.previous_method, edit.new_method,
      ]);
    }
  }

  for (const customer of [...customerTotals.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    customerRows.push([
      customer.name, customer.phone, customer.bills, customer.billed, customer.paid,
      customer.refunds, customer.credits, customer.balance,
    ]);
  }

  return [
    { title: "Customer Summary", values: customerRows },
    { title: "Bills", values: billsRows },
    { title: "Payment Details", values: paymentRows },
    { title: "Returns", values: returnRows },
    { title: "Exchanges", values: exchangeRows },
    { title: "Payment Corrections", values: correctionRows },
  ];
}

export async function POST() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { data: isAdmin, error: adminError } = await supabase.rpc("is_admin");
  if (adminError) {
    console.error("[google-sheets] Admin check failed:", adminError.message);
    return NextResponse.json({ error: "Could not verify admin access." }, { status: 500 });
  }
  if (!isAdmin) {
    return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  }

  const shareEmail = process.env.GOOGLE_SHEETS_SHARE_EMAIL;
  if (!shareEmail) {
    return NextResponse.json({ error: "Set GOOGLE_SHEETS_SHARE_EMAIL in Vercel before connecting Google Sheets." }, { status: 503 });
  }

  try {
    const accessToken = await getGoogleAccessToken();
    const { data: settings, error: settingsError } = await supabase
      .from("google_sheet_settings")
      .select("spreadsheet_id")
      .eq("key", "primary")
      .maybeSingle();
    if (settingsError) {
      throw new Error(`Could not load Google Sheet settings: ${settingsError.message}`);
    }

    let spreadsheetId = settings?.spreadsheet_id as string | undefined;
    let spreadsheetUrl = spreadsheetId
      ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`
      : "";

    if (!spreadsheetId) {
      const created = await googleRequest<{ spreadsheetId?: string; spreadsheetUrl?: string }>(
        "https://sheets.googleapis.com/v4/spreadsheets",
        accessToken,
        {
          properties: { title: "Bharathi Prints Live Billing" },
          sheets: SHEET_TITLES.map((title) => ({ properties: { title } })),
        },
      );
      if (!created.spreadsheetId) {
        throw new Error("Google created a spreadsheet but returned no spreadsheet ID.");
      }
      spreadsheetId = created.spreadsheetId;
      spreadsheetUrl = created.spreadsheetUrl
        || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

      await googleRequest(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}/permissions?sendNotificationEmail=true`,
        accessToken,
        { type: "user", role: "writer", emailAddress: shareEmail },
      );
      const { error: saveSettingsError } = await supabase
        .from("google_sheet_settings")
        .upsert({
          key: "primary",
          spreadsheet_id: spreadsheetId,
          updated_at: new Date().toISOString(),
        }, { onConflict: "key" });
      if (saveSettingsError) {
        throw new Error(`Could not save Google Sheet settings: ${saveSettingsError.message}`);
      }
    }

    const invoices: ExportInvoice[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase
        .from("invoices")
        .select("id,invoice_number,customer_name,customer_phone,total,created_at,invoice_items(saree_id,status),invoice_payments(amount,payment_method,paid_at),invoice_payment_edits(payment_id,previous_amount,new_amount,previous_method,new_method,edited_at),returns(saree_id,refund_amount,credit_amount,refund_method,reason,returned_at),exchanges!exchanges_new_invoice_id_fkey(old_invoice_id,old_saree_id,trade_in_value,credit_applied,refund_amount,refund_method,created_at),invoice_exchanges(id,old_saree_id,new_saree_ids,old_item_price,total_before,total_after,refund_amount,refund_method,created_at)")
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + 999);
      if (error) {
        throw new Error(`Could not load billing data: ${error.message}`);
      }
      const page = (data || []) as unknown as ExportInvoice[];
      invoices.push(...page);
      if (page.length < 1000) break;
    }

    const sheets = toSheetRows(invoices);
    const ranges = sheets.map((sheet) => `'${sheet.title}'!A:Z`);
    await googleRequest(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
      accessToken,
      { ranges },
    );

    for (const sheet of sheets) {
      for (let offset = 0; offset < sheet.values.length; offset += 500) {
        const values = sheet.values.slice(offset, offset + 500);
        await googleRequest(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
          accessToken,
          {
            valueInputOption: "USER_ENTERED",
            data: [{
              range: `'${sheet.title}'!A${offset + 1}`,
              majorDimension: "ROWS",
              values,
            }],
          },
        );
      }
    }

    return NextResponse.json({ url: spreadsheetUrl }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Google Sheets sync failed.";
    console.error("[google-sheets] Sync failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
