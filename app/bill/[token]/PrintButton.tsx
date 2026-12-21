"use client";

/** Opens the browser print dialog so the customer can save or print a PDF. */
export default function PrintButton() {
  return (
    <button
      onClick={() => window.print()}
      className="no-print mt-8 w-full rounded-lg bg-emerald-900 py-3 font-bold text-white"
    >
      Download / Print PDF
    </button>
  );
}
