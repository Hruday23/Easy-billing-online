/** Normalizes custom hang-tag codes while preserving their entered characters. */
export function normalizeSareeId(input: string): string {
  return input.trim().toUpperCase();
}

/** Keeps numeric legacy hang tags searchable while allowing numeric custom codes. */
export function sareeIdCandidates(input: string): string[] {
  const code = normalizeSareeId(input);
  if (!isValidSareeId(code)) return [];
  return /^\d+$/.test(code) ? [code, `SR-${code}`] : [code];
}

export function isValidSareeId(input: string): boolean {
  return /^[A-Z0-9._-]+$/.test(normalizeSareeId(input));
}

/**
 * Removes non-digits and keeps the final Indian 10-digit mobile number.
 */
export function normalizePhone(input: string): string {
  const digits = input.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

/** Data required to construct a pre-filled WhatsApp receipt message. */
type WhatsAppBillParams = {
  phone: string;
  customerName?: string | null;
  invoiceNumber: string;
  items: Array<{ sareeId: string; name?: string; price: number; status?: "sold" | "returned" }>;
  subtotal: number;
  discount: number;
  total: number;
  amountPaid?: number;
  balanceDue?: number;
  previousBillsPaid?: number;
  totalReceivedAtSale?: number;
  paymentMethod: string;
  exchangeSummary?: string | null;
  billUrl: string;
};

/**
 * Creates a WhatsApp URL containing a formatted receipt and public bill link.
 * @returns A wa.me URL whose text message is safely URL-encoded.
 */
export function buildWhatsAppBillUrl({
  phone,
  customerName,
  invoiceNumber,
  items,
  subtotal,
  discount,
  total,
  amountPaid,
  balanceDue,
  previousBillsPaid,
  totalReceivedAtSale,
  paymentMethod,
  exchangeSummary,
  billUrl,
}: WhatsAppBillParams): string {
  const normalizedPhone = normalizePhone(phone);
  const lines = [
    "Bharathi Prints",
    "Cash Memo / Receipt",
    `Invoice: ${invoiceNumber}`,
  ];

  if (customerName?.trim()) lines.push(`Customer: ${customerName.trim()}`);
  lines.push("", ...items.map((item, index) =>
    `${index + 1}. ${item.sareeId}${item.name ? ` - ${item.name}` : ""}${item.status === "returned" ? " (RETURNED)" : ""}: ${formatINR(item.price)}`
  ));
  lines.push(
    "",
    `Subtotal: ${formatINR(subtotal)}`,
    `Discount: ${formatINR(discount)}`,
    `Total: ${formatINR(total)}`,
    ...(totalReceivedAtSale !== undefined
      ? [
          `Total received at sale: ${formatINR(totalReceivedAtSale)}`,
          ...(previousBillsPaid ? [`Applied to previous bills: ${formatINR(previousBillsPaid)}`] : []),
          ...(amountPaid !== undefined ? [`Paid toward this bill: ${formatINR(amountPaid)}`] : []),
        ]
      : amountPaid !== undefined ? [`Paid: ${formatINR(amountPaid)}`] : []),
    ...(balanceDue !== undefined ? [`Balance due: ${formatINR(balanceDue)}`] : []),
    `Payment: ${paymentMethod}`,
    ...(exchangeSummary ? [`Exchange: ${exchangeSummary}`] : []),
    "",
    `View / print bill: ${billUrl}`
  );

  return `https://wa.me/91${normalizedPhone}?text=${encodeURIComponent(lines.join("\n"))}`;
}

/**
 * Formats a numeric amount using Indian currency grouping.
 * @example formatINR(2450) returns "₹2,450".
 */
export function formatINR(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount).replace("₹", "₹");
}
