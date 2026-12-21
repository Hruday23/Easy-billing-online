/**
 * Converts numbers and valid saree formats to the canonical hang-tag ID.
 * @example normalizeSareeId("1042") returns "SR-1042".
 */
export function normalizeSareeId(input: string): string {
  const digits = input.trim().replace(/[^0-9]/g, "");
  return digits ? `SR-${digits}` : "";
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
  items: Array<{ sareeId: string; name?: string; price: number }>;
  subtotal: number;
  discount: number;
  total: number;
  paymentMethod: string;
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
  paymentMethod,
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
    `${index + 1}. ${item.sareeId}${item.name ? ` - ${item.name}` : ""}: ${formatINR(item.price)}`
  ));
  lines.push(
    "",
    `Subtotal: ${formatINR(subtotal)}`,
    `Discount: ${formatINR(discount)}`,
    `Total: ${formatINR(total)}`,
    `Payment: ${paymentMethod}`,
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
