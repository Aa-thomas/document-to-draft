// Shared types. Kept erasable (no enums) so Node runs these .ts files directly.

export type DocType = "invoice" | "purchase_order" | "packing_list";

export interface Line {
  sku: string | null;
  description: string | null;
  qty: number | null;
  uom: string | null;
  unit_price: number | null; // null on packing lists
  line_total: number | null; // null on packing lists and POs without extended amounts
}

/** One schema for every document type. Fields that don't apply are null. */
export interface Extracted {
  doc_type: DocType;
  vendor_name: string | null;
  vendor_tax_id: string | null;
  doc_number: string | null; // invoice #, PO #, or packing slip #
  doc_date: string | null; // ISO yyyy-mm-dd
  po_number: string | null; // the PO this doc references (equals doc_number on a PO)
  currency: string | null;
  lines: Line[];
  subtotal: number | null;
  tax_amount: number | null;
  total: number | null;
}

export type FlagCode =
  | "LINE_MATH"
  | "SUBTOTAL_MATH"
  | "TOTAL_MATH"
  | "TAX_RATE"
  | "MISSING_TAX_ID"
  | "MISSING_FIELD"
  | "DUPLICATE_INVOICE"
  | "PO_NOT_FOUND"
  | "SKU_NOT_ON_PO"
  | "QTY_EXCEEDS_PO"
  | "QTY_EXCEEDS_SHIPPED"
  | "PRICE_MISMATCH"
  | "UOM_MISMATCH"
  | "EXTRACTION_ERROR";

export interface Flag {
  code: FlagCode;
  message: string;
}

export interface Truth {
  file: string;
  transaction: string;
  expected_flags: FlagCode[]; // the planted trap(s); empty = clean document
  trap_note: string | null;
  data: Extracted;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  model: string;
}

export interface DocResult {
  file: string;
  source: "extracted" | "erp"; // erp = PO taken from the system of record, not read from paper
  escalated: boolean; // re-read by the stronger model after the first read failed a check
  extracted: Extracted | null;
  error: string | null;
  usage: Usage | null;
  flags: Flag[];
  route: "ready_for_approval" | "needs_review";
}
