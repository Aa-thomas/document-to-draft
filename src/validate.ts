// Deterministic checks. Plain code, no model calls: the same input always gives the same flags.
// Anything that fails a check is routed to a person. Nothing is auto-approved with a flag on it.
import type { Extracted, Flag } from "./types.ts";

const TAX_RATE = 0.13; // Ontario HST
const CENT = 0.011;
const m = (n: number) => `$${n.toFixed(2)}`;
const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

export interface Batch {
  pos: Map<string, Extracted>; // by PO number
  slips: Map<string, Extracted>; // by PO number
  invoicesSeen: Map<string, string>; // vendor|invoice# -> file
}
export const newBatch = (): Batch => ({ pos: new Map(), slips: new Map(), invoicesSeen: new Map() });

/** Register a document so later documents can be matched against it. */
export function register(batch: Batch, d: Extracted, file: string) {
  if (d.doc_type === "invoice" && d.doc_number) {
    const key = `${norm(d.vendor_name)}|${norm(d.doc_number)}`;
    if (!batch.invoicesSeen.has(key)) batch.invoicesSeen.set(key, file);
  }
  if (!d.po_number) return;
  if (d.doc_type === "purchase_order") batch.pos.set(norm(d.po_number), d);
  if (d.doc_type === "packing_list") batch.slips.set(norm(d.po_number), d);
}

export function validate(d: Extracted, batch: Batch, file: string): Flag[] {
  const flags: Flag[] = [];
  const add = (code: Flag["code"], message: string) => flags.push({ code, message });

  // Required fields
  const required: (keyof Extracted)[] = d.doc_type === "invoice"
    ? ["vendor_name", "doc_number", "doc_date", "po_number", "subtotal", "tax_amount", "total"]
    : ["vendor_name", "doc_number", "po_number"];
  for (const f of required) if (d[f] === null || d[f] === "") add("MISSING_FIELD", `Missing ${f.replace("_", " ")}`);
  if (d.lines.length === 0) add("MISSING_FIELD", "No line items found");

  if (d.doc_type === "invoice") {
    if (!d.vendor_tax_id) add("MISSING_TAX_ID", "No GST/HST registration number on the invoice, so the tax can't be claimed as an input tax credit");

    // Arithmetic
    d.lines.forEach((l, i) => {
      if (l.qty == null || l.unit_price == null || l.line_total == null) {
        add("MISSING_FIELD", `Line ${i + 1}: missing qty, price or amount`);
        return;
      }
      const exp = l.qty * l.unit_price;
      if (Math.abs(exp - l.line_total) > CENT)
        add("LINE_MATH", `Line ${i + 1} (${l.sku}): ${l.qty} × ${m(l.unit_price)} = ${m(exp)}, but the invoice says ${m(l.line_total)}`);
    });
    const sumLines = d.lines.reduce((s, l) => s + (l.line_total ?? 0), 0);
    if (d.subtotal != null && Math.abs(sumLines - d.subtotal) > CENT)
      add("SUBTOTAL_MATH", `Lines add up to ${m(sumLines)}, but the subtotal says ${m(d.subtotal)}`);
    if (d.subtotal != null && d.tax_amount != null) {
      const expTax = d.subtotal * TAX_RATE;
      if (Math.abs(expTax - d.tax_amount) > 0.02)
        add("TAX_RATE", `Tax ${m(d.tax_amount)} isn't 13% of ${m(d.subtotal)} (expected ${m(expTax)})`);
      if (d.total != null && Math.abs(d.subtotal + d.tax_amount - d.total) > CENT)
        add("TOTAL_MATH", `${m(d.subtotal)} + ${m(d.tax_amount)} tax ≠ total ${m(d.total)}`);
    }

    // Duplicate invoice number from the same vendor
    if (d.doc_number) {
      const key = `${norm(d.vendor_name)}|${norm(d.doc_number)}`;
      const prev = batch.invoicesSeen.get(key);
      if (prev && prev !== file) add("DUPLICATE_INVOICE", `Invoice ${d.doc_number} from ${d.vendor_name} was already processed (${prev}). Possible double payment`);
    }
  }

  if (d.doc_type === "purchase_order") {
    d.lines.forEach((l, i) => {
      if (l.qty != null && l.unit_price != null && l.line_total != null && Math.abs(l.qty * l.unit_price - l.line_total) > CENT)
        add("LINE_MATH", `PO line ${i + 1} (${l.sku}): ${l.qty} × ${m(l.unit_price)} ≠ ${m(l.line_total)}`);
    });
    const sum = d.lines.reduce((s, l) => s + (l.line_total ?? 0), 0);
    if (d.subtotal != null && Math.abs(sum - d.subtotal) > CENT) add("SUBTOTAL_MATH", `PO lines add up to ${m(sum)}, PO value says ${m(d.subtotal)}`);
  }

  // Match against the PO (and the packing slip for invoices)
  if (d.doc_type !== "purchase_order" && d.po_number) {
    const po = batch.pos.get(norm(d.po_number));
    if (!po) {
      add("PO_NOT_FOUND", `No purchase order ${d.po_number} on file`);
    } else {
      const poLines = new Map(po.lines.map((l) => [norm(l.sku), l]));
      const slip = d.doc_type === "invoice" ? batch.slips.get(norm(d.po_number)) : undefined;
      const slipLines = new Map((slip?.lines ?? []).map((l) => [norm(l.sku), l]));
      for (const l of d.lines) {
        const pl = poLines.get(norm(l.sku));
        if (!pl) { add("SKU_NOT_ON_PO", `${l.sku} isn't on PO ${d.po_number}`); continue; }
        if (l.uom && pl.uom && norm(l.uom) !== norm(pl.uom))
          add("UOM_MISMATCH", `${l.sku}: ${d.doc_type === "packing_list" ? "slip" : "invoice"} says ${l.qty} ${l.uom}, PO ordered ${pl.qty} ${pl.uom}`);
        if (l.qty != null && pl.qty != null && l.qty > pl.qty)
          add("QTY_EXCEEDS_PO", `${l.sku}: ${l.qty} ${d.doc_type === "invoice" ? "billed" : "shipped"}, PO ordered ${pl.qty}`);
        if (d.doc_type === "invoice") {
          if (l.unit_price != null && pl.unit_price != null && Math.abs(l.unit_price - pl.unit_price) > CENT)
            add("PRICE_MISMATCH", `${l.sku}: billed at ${m(l.unit_price)}, PO price ${m(pl.unit_price)}`);
          const sl = slipLines.get(norm(l.sku));
          if (sl && l.qty != null && sl.qty != null && l.qty > sl.qty)
            add("QTY_EXCEEDS_SHIPPED", `${l.sku}: ${l.qty} billed, only ${sl.qty} on the packing slip`);
        }
      }
    }
  }
  return flags;
}
