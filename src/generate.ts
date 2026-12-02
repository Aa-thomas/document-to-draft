// Generates 30 SYNTHETIC documents (10 transactions x PO + packing slip + invoice)
// in three vendor layouts, plus ground-truth JSON. Five documents carry planted errors.
// Every company, number and tax ID here is invented.
import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import type { Extracted, FlagCode, Line, Truth } from "./types.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const DOCS = path.join(ROOT, "data/docs");
const TRUTH = path.join(ROOT, "data/truth");

const BUYER = {
  name: "Harbourline Distribution Inc.",
  addr: ["2200 Dockside Way, Unit 4", "Mississauga, ON L5T 0A1"],
};

type Template = "A" | "B" | "C";
interface Vendor {
  code: string;
  name: string;
  addr: string[];
  taxId: string;
  template: Template;
  catalog: Record<string, { desc: string; uom: string; price: number }>;
}

const VENDORS: Record<string, Vendor> = {
  NIS: {
    code: "NIS",
    name: "Northbay Industrial Supply",
    addr: ["88 Foundry Road", "Barrie, ON L4N 9Z2"],
    taxId: "784512369 RT0001",
    template: "A",
    catalog: {
      "NB-1001": { desc: "Stretch wrap 18in x 1500ft", uom: "RL", price: 24.5 },
      "NB-1007": { desc: "Thermal pallet labels 4x6 (roll of 500)", uom: "RL", price: 18.75 },
      "NB-2210": { desc: "Safety box cutter, retractable", uom: "EA", price: 6.2 },
      "NB-3302": { desc: "Nitrile gloves, size L (box of 100)", uom: "BX", price: 11.9 },
      "NB-4100": { desc: "Packing tape 2in clear (case of 36)", uom: "CS", price: 52.0 },
    },
  },
  MRP: {
    code: "MRP",
    name: "Maple Ridge Packaging Co.",
    addr: ["1450 Kiln Street", "Hamilton, ON L8E 2K7"],
    taxId: "812345674 RT0001",
    template: "B",
    catalog: {
      "MR-501": { desc: "Corrugated box 12x12x12, bundle of 25", uom: "PK", price: 21.25 },
      "MR-502": { desc: "Corrugated box 18x12x10, bundle of 25", uom: "PK", price: 26.4 },
      "MR-610": { desc: "Void-fill kraft paper roll", uom: "RL", price: 38.0 },
      "MR-720": { desc: "Poly mailer 10x13 (case of 500)", uom: "CS", price: 64.5 },
      "MR-801": { desc: "Edge protector 36in", uom: "EA", price: 0.85 },
    },
  },
  LSF: {
    code: "LSF",
    name: "Lakeshore Fasteners Ltd.",
    addr: ["9 Harbour Industrial Crescent", "Oshawa, ON L1H 7K4"],
    taxId: "736251948 RT0001",
    template: "C",
    catalog: {
      "LF-M8-30": { desc: "Hex bolt M8x30 zinc (box of 100)", uom: "BX", price: 14.6 },
      "LF-M8-N": { desc: "Hex nut M8 zinc (box of 100)", uom: "BX", price: 7.8 },
      "LF-W8": { desc: "Flat washer M8 (box of 100)", uom: "BX", price: 5.4 },
      "LF-AN-12": { desc: "Concrete wedge anchor 1/2in", uom: "EA", price: 1.95 },
      "LF-CT-8": { desc: "Cable tie 8in (pack of 100)", uom: "PK", price: 4.25 },
    },
  },
};

interface Tx {
  id: string;
  vendor: keyof typeof VENDORS;
  po: string;
  poDate: string; // ISO
  slip: string;
  invoice: string;
  lines: [string, number][];
  trap?: { doc: "invoice" | "packing_list"; kind: FlagCode; note: string };
}

const TXS: Tx[] = [
  { id: "T01", vendor: "NIS", po: "4500-1101", poDate: "2026-11-02", slip: "PS-30411", invoice: "NIS-24817", lines: [["NB-1001", 40], ["NB-1007", 12], ["NB-3302", 30]] },
  { id: "T02", vendor: "MRP", po: "4500-1102", poDate: "2026-11-02", slip: "MR-SLP-2207", invoice: "MRP-0093", lines: [["MR-501", 60], ["MR-610", 10], ["MR-801", 400]] },
  { id: "T03", vendor: "LSF", po: "4500-1103", poDate: "2026-11-03", slip: "LS-55102", invoice: "LF-77120", lines: [["LF-M8-30", 25], ["LF-M8-N", 25], ["LF-W8", 25], ["LF-AN-12", 200]],
    trap: { doc: "invoice", kind: "LINE_MATH", note: "Line 4 billed $309.00; 200 x $1.95 = $390.00 (transposed digits)" } },
  { id: "T04", vendor: "NIS", po: "4500-1104", poDate: "2026-11-04", slip: "PS-30458", invoice: "NIS-24852", lines: [["NB-2210", 50], ["NB-4100", 8]] },
  { id: "T05", vendor: "MRP", po: "4500-1105", poDate: "2026-11-05", slip: "MR-SLP-2231", invoice: "MRP-0093", lines: [["MR-502", 40], ["MR-720", 6]],
    trap: { doc: "invoice", kind: "DUPLICATE_INVOICE", note: "Invoice number MRP-0093 was already used on T02" } },
  { id: "T06", vendor: "LSF", po: "4500-1106", poDate: "2026-11-06", slip: "LS-55139", invoice: "LF-77164", lines: [["LF-CT-8", 120], ["LF-AN-12", 150], ["LF-W8", 10]] },
  { id: "T07", vendor: "NIS", po: "4500-1107", poDate: "2026-11-09", slip: "PS-30502", invoice: "NIS-24901", lines: [["NB-1001", 100], ["NB-1007", 20]],
    trap: { doc: "invoice", kind: "QTY_EXCEEDS_PO", note: "Invoice bills 120 rolls of NB-1001; PO ordered and slip shipped 100" } },
  { id: "T08", vendor: "MRP", po: "4500-1108", poDate: "2026-11-10", slip: "MR-SLP-2260", invoice: "MRP-0104", lines: [["MR-501", 30], ["MR-502", 30], ["MR-610", 6], ["MR-801", 250]],
    trap: { doc: "invoice", kind: "MISSING_TAX_ID", note: "Vendor GST/HST number missing from invoice" } },
  { id: "T09", vendor: "LSF", po: "4500-1109", poDate: "2026-11-11", slip: "LS-55188", invoice: "LF-77203", lines: [["LF-M8-30", 40], ["LF-AN-12", 300]],
    trap: { doc: "packing_list", kind: "UOM_MISMATCH", note: "Slip lists LF-AN-12 as 300 BX; PO ordered 300 EA" } },
  { id: "T10", vendor: "NIS", po: "4500-1110", poDate: "2026-11-12", slip: "PS-30547", invoice: "NIS-24958", lines: [["NB-3302", 60], ["NB-4100", 12], ["NB-2210", 24], ["NB-1007", 6]] },
];

// ---------- helpers ----------
const r2 = (n: number) => Math.round(n * 100) / 100;
const addDays = (iso: string, d: number) => {
  const t = new Date(iso + "T12:00:00Z");
  t.setUTCDate(t.getUTCDate() + d);
  return t.toISOString().slice(0, 10);
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtDate = (iso: string, style: Template | "PO") => {
  const [y, m, d] = iso.split("-").map(Number);
  if (style === "A" || style === "PO") return iso;
  if (style === "B") return `${["January","February","March","April","May","June","July","August","September","October","November","December"][m - 1]} ${d}, ${y}`;
  return `${String(d).padStart(2, "0")}-${MONTHS[m - 1]}-${y}`;
};
const money = (n: number, sign = true) =>
  (sign ? "$" : "") + n.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function newDoc(file: string) {
  const doc = new PDFDocument({ size: "LETTER", margin: 50 });
  doc.pipe(fs.createWriteStream(path.join(DOCS, file)));
  // Watermark: these are not real documents.
  doc.save().rotate(-30, { origin: [306, 396] }).fontSize(42).fillColor("#e6e6e6")
    .text("SYNTHETIC SAMPLE", 60, 360, { width: 500, align: "center" }).restore();
  doc.fillColor("#000");
  return doc;
}
function footer(doc: PDFKit.PDFDocument) {
  doc.fontSize(7).fillColor("#888")
    .text("Synthetic sample for a Document-to-Draft demo. Not a real company or transaction.", 50, 735, { width: 512, align: "center" })
    .fillColor("#000");
}

interface Col { title: string; x: number; w: number; align?: "left" | "right" }
function table(doc: PDFKit.PDFDocument, y: number, cols: Col[], rows: string[][], opts: { header?: string; zebra?: boolean } = {}) {
  doc.fontSize(9).font("Helvetica-Bold");
  if (opts.header) doc.rect(50, y - 3, 512, 16).fill(opts.header).fillColor("#000");
  cols.forEach((c) => doc.text(c.title, c.x, y, { width: c.w, align: c.align ?? "left" }));
  y += 18;
  doc.font("Helvetica");
  rows.forEach((row, i) => {
    const h = Math.max(...row.map((cell, j) => doc.heightOfString(cell, { width: cols[j].w }))) + 6;
    if (opts.zebra && i % 2 === 0) doc.rect(50, y - 3, 512, h).fill("#f3f3f3").fillColor("#000");
    row.forEach((cell, j) => doc.text(cell, cols[j].x, y, { width: cols[j].w, align: cols[j].align ?? "left" }));
    y += h;
  });
  doc.moveTo(50, y).lineTo(562, y).strokeColor("#999").stroke();
  return y + 8;
}

// ---------- document builders ----------
function buildPO(tx: Tx, file: string): Extracted {
  const v = VENDORS[tx.vendor];
  const lines: Line[] = tx.lines.map(([sku, qty]) => {
    const c = v.catalog[sku];
    return { sku, description: c.desc, qty, uom: c.uom, unit_price: c.price, line_total: r2(qty * c.price) };
  });
  const subtotal = r2(lines.reduce((s, l) => s + (l.line_total ?? 0), 0));
  const doc = newDoc(file);
  doc.font("Helvetica-Bold").fontSize(18).text("PURCHASE ORDER", 50, 50);
  doc.fontSize(10).font("Helvetica").text(BUYER.name, 50, 76).text(BUYER.addr.join("\n"));
  doc.font("Helvetica-Bold").text(`PO #: ${tx.po}`, 380, 56).font("Helvetica")
    .text(`Order date: ${fmtDate(tx.poDate, "PO")}`, 380).text("Terms: Net 30").text("Ship to: Receiving Dock 2");
  doc.font("Helvetica-Bold").text("Supplier", 50, 140).font("Helvetica").text(v.name).text(v.addr.join("\n"));
  const y = table(doc, 210, [
    { title: "Line", x: 50, w: 30 }, { title: "Item", x: 82, w: 70 }, { title: "Description", x: 155, w: 200 },
    { title: "Qty", x: 358, w: 40, align: "right" }, { title: "UoM", x: 404, w: 34 },
    { title: "Unit cost", x: 440, w: 56, align: "right" }, { title: "Ext.", x: 498, w: 64, align: "right" },
  ], lines.map((l, i) => [String(i + 1), l.sku!, l.description!, String(l.qty), l.uom!, money(l.unit_price!), money(l.line_total!)]), { header: "#dde7f0" });
  doc.font("Helvetica-Bold").text(`PO value (before tax): ${money(subtotal)}`, 330, y + 4, { width: 232, align: "right" });
  doc.font("Helvetica").fontSize(8).text("Please quote our PO number on all packing slips and invoices. Partial shipments require approval.", 50, y + 40, { width: 400 });
  footer(doc); doc.end();
  return { doc_type: "purchase_order", vendor_name: v.name, vendor_tax_id: null, doc_number: tx.po, doc_date: tx.poDate,
    po_number: tx.po, currency: "CAD", lines, subtotal, tax_amount: null, total: null };
}

function buildSlip(tx: Tx, file: string): Extracted {
  const v = VENDORS[tx.vendor];
  const shipDate = addDays(tx.poDate, 3);
  const lines: Line[] = tx.lines.map(([sku, qty]) => {
    const c = v.catalog[sku];
    let uom = c.uom;
    if (tx.trap?.doc === "packing_list" && tx.trap.kind === "UOM_MISMATCH" && sku === "LF-AN-12") uom = "BX";
    return { sku, description: c.desc, qty, uom, unit_price: null, line_total: null };
  });
  const doc = newDoc(file);
  const t = v.template;
  if (t === "A") {
    doc.font("Helvetica-Bold").fontSize(16).text(v.name, 50, 50);
    doc.font("Helvetica").fontSize(9).text(v.addr.join("  |  "));
    doc.font("Helvetica-Bold").fontSize(14).text("PACKING SLIP", 400, 50);
    doc.fontSize(9).font("Helvetica").text(`Slip No.: ${tx.slip}`, 400, 72).text(`Ship date: ${fmtDate(shipDate, t)}`).text(`PO Number: ${tx.po}`);
  } else if (t === "B") {
    doc.font("Helvetica-Bold").fontSize(20).fillColor("#7a4b1e").text("Maple Ridge", 50, 48).fillColor("#000");
    doc.fontSize(9).font("Helvetica").text("Packaging Co.  ·  " + v.addr.join(", "));
    doc.font("Helvetica-Bold").fontSize(12).text("Delivery Note / Packing List", 50, 92);
    doc.font("Helvetica").fontSize(9).text(`Delivery note ${tx.slip}   ·   Dispatched ${fmtDate(shipDate, t)}   ·   Your order ref: ${tx.po}`, 50, 110);
  } else {
    doc.font("Courier-Bold").fontSize(13).text("LAKESHORE FASTENERS LTD.", 50, 50);
    doc.font("Courier").fontSize(9).text(v.addr.join(" / "));
    doc.font("Courier-Bold").text(`PACKING LIST  ${tx.slip}`, 50, 84).font("Courier")
      .text(`DATE SHIPPED: ${fmtDate(shipDate, t)}    CUST PO: ${tx.po}`);
  }
  doc.font("Helvetica").fontSize(9).text(`Ship to: ${BUYER.name}, ${BUYER.addr.join(", ")}`, 50, 140);
  table(doc, 175, [
    { title: "Item", x: 50, w: 80 }, { title: "Description", x: 135, w: 260 },
    { title: "Qty shipped", x: 400, w: 70, align: "right" }, { title: "Unit", x: 480, w: 60 },
  ], lines.map((l) => [l.sku!, l.description!, String(l.qty), l.uom!]), { zebra: t !== "C" });
  doc.fontSize(8).text("Received by: ____________________   Pallets: 1   Cartons: see above", 50, 600);
  footer(doc); doc.end();
  return { doc_type: "packing_list", vendor_name: v.name, vendor_tax_id: null, doc_number: tx.slip, doc_date: shipDate,
    po_number: tx.po, currency: null, lines, subtotal: null, tax_amount: null, total: null };
}

function buildInvoice(tx: Tx, file: string): Extracted {
  const v = VENDORS[tx.vendor];
  const invDate = addDays(tx.poDate, 4);
  const lines: Line[] = tx.lines.map(([sku, qty], i) => {
    const c = v.catalog[sku];
    let q = qty;
    if (tx.trap?.kind === "QTY_EXCEEDS_PO" && sku === "NB-1001") q = 120;
    let total = r2(q * c.price);
    if (tx.trap?.kind === "LINE_MATH" && i === 3) total = 309.0; // should be 390.00
    return { sku, description: c.desc, qty: q, uom: c.uom, unit_price: c.price, line_total: total };
  });
  const subtotal = r2(lines.reduce((s, l) => s + (l.line_total ?? 0), 0));
  const tax = r2(subtotal * 0.13);
  const total = r2(subtotal + tax);
  const showTaxId = tx.trap?.kind !== "MISSING_TAX_ID";
  const doc = newDoc(file);
  const t = v.template;
  let y: number;
  if (t === "A") {
    doc.font("Helvetica-Bold").fontSize(16).text(v.name, 50, 50);
    doc.font("Helvetica").fontSize(9).text(v.addr.join("  |  "));
    if (showTaxId) doc.text(`HST Reg. No. ${v.taxId}`);
    doc.font("Helvetica-Bold").fontSize(20).text("INVOICE", 420, 48);
    doc.fontSize(9).font("Helvetica").text(`Invoice No.: ${tx.invoice}`, 420, 76).text(`Date: ${fmtDate(invDate, t)}`).text(`PO Number: ${tx.po}`).text("Terms: Net 30");
    doc.font("Helvetica-Bold").text("Bill to", 50, 130).font("Helvetica").text(BUYER.name).text(BUYER.addr.join("\n"));
    y = table(doc, 205, [
      { title: "Item", x: 50, w: 70 }, { title: "Description", x: 122, w: 210 }, { title: "Qty", x: 335, w: 40, align: "right" },
      { title: "UoM", x: 380, w: 34 }, { title: "Price", x: 416, w: 66, align: "right" }, { title: "Amount", x: 484, w: 78, align: "right" },
    ], lines.map((l) => [l.sku!, l.description!, String(l.qty), l.uom!, money(l.unit_price!), money(l.line_total!)]), { header: "#e8e8e8" });
    doc.fontSize(10).text(`Subtotal: ${money(subtotal)}`, 360, y + 4, { width: 202, align: "right" })
      .text(`HST 13%: ${money(tax)}`, 360, undefined, { width: 202, align: "right" })
      .font("Helvetica-Bold").text(`Total due (CAD): ${money(total)}`, 360, undefined, { width: 202, align: "right" });
  } else if (t === "B") {
    doc.font("Helvetica-Bold").fontSize(20).fillColor("#7a4b1e").text("Maple Ridge", 50, 48).fillColor("#000");
    doc.fontSize(9).font("Helvetica").text("Packaging Co.  ·  " + v.addr.join(", "));
    doc.font("Helvetica").fontSize(9).text(`Bill #  ${tx.invoice}`, 400, 52).text(`Issued  ${fmtDate(invDate, t)}`).text(`Your order ref  ${tx.po}`);
    if (showTaxId) doc.text(`GST/HST #  ${v.taxId}`);
    doc.font("Helvetica-Bold").fontSize(11).text(`Invoice to ${BUYER.name}`, 50, 120).font("Helvetica").fontSize(9).text(BUYER.addr.join(", "));
    y = table(doc, 170, [
      { title: "Description", x: 50, w: 230 }, { title: "Code", x: 282, w: 60 }, { title: "Qty", x: 344, w: 36, align: "right" },
      { title: "Per", x: 386, w: 30 }, { title: "Rate", x: 418, w: 64, align: "right" }, { title: "Amount", x: 484, w: 78, align: "right" },
    ], lines.map((l) => [l.description!, l.sku!, String(l.qty), l.uom!, money(l.unit_price!), money(l.line_total!)]), { zebra: true });
    doc.fontSize(9).text(`Net amount ${money(subtotal)}`, 330, y + 4, { width: 232, align: "right" })
      .text(`GST/HST @ 13% ${money(tax)}`, 330, undefined, { width: 232, align: "right" })
      .font("Helvetica-Bold").fontSize(12).text(`Please pay ${money(total)} CAD`, 330, undefined, { width: 232, align: "right" });
    doc.font("Helvetica").fontSize(8).text("Thank you for your business. E-transfer to ar@mapleridge.example", 50, y + 70);
  } else {
    doc.font("Courier-Bold").fontSize(13).text("LAKESHORE FASTENERS LTD.", 50, 50);
    doc.font("Courier").fontSize(9).text(v.addr.join(" / "));
    if (showTaxId) doc.text(`BN: ${v.taxId}`);
    doc.font("Courier-Bold").fontSize(12).text("TAX INVOICE", 420, 50);
    doc.font("Courier").fontSize(9).text(`Inv: ${tx.invoice}`, 420, 68).text(`Date: ${fmtDate(invDate, t)}`).text(`Customer PO: ${tx.po}`);
    doc.text(`SOLD TO: ${BUYER.name.toUpperCase()}`, 50, 120).text(BUYER.addr.join(" ").toUpperCase());
    y = table(doc, 165, [
      { title: "DESCRIPTION", x: 50, w: 220 }, { title: "QTY", x: 272, w: 36, align: "right" }, { title: "U/M", x: 312, w: 30 },
      { title: "PART NO", x: 346, w: 70 }, { title: "UNIT", x: 418, w: 64, align: "right" }, { title: "EXTENDED", x: 484, w: 78, align: "right" },
    ], lines.map((l) => [l.description!.toUpperCase(), String(l.qty), l.uom!, l.sku!, money(l.unit_price!, false), money(l.line_total!, false)]));
    doc.font("Courier").fontSize(9).text(`SUBTOTAL ${money(subtotal, false)}`, 330, y + 4, { width: 232, align: "right" })
      .text(`HST ${money(tax, false)}`, 330, undefined, { width: 232, align: "right" })
      .font("Courier-Bold").text(`TOTAL CAD ${money(total, false)}`, 330, undefined, { width: 232, align: "right" });
  }
  footer(doc); doc.end();
  return { doc_type: "invoice", vendor_name: v.name, vendor_tax_id: showTaxId ? v.taxId : null, doc_number: tx.invoice,
    doc_date: invDate, po_number: tx.po, currency: "CAD", lines, subtotal, tax_amount: tax, total };
}

// ---------- main ----------
fs.rmSync(DOCS, { recursive: true, force: true });
fs.rmSync(TRUTH, { recursive: true, force: true });
fs.mkdirSync(DOCS, { recursive: true });
fs.mkdirSync(TRUTH, { recursive: true });

const manifest: string[] = [];
for (const tx of TXS) {
  const kinds = [
    ["po", buildPO, "purchase_order"],
    ["slip", buildSlip, "packing_list"],
    ["inv", buildInvoice, "invoice"],
  ] as const;
  for (const [suffix, build, type] of kinds) {
    const file = `${tx.id}-${suffix}.pdf`;
    const data = build(tx, file);
    const trapHere = tx.trap && tx.trap.doc === type;
    const truth: Truth = {
      file, transaction: tx.id,
      expected_flags: trapHere ? [tx.trap!.kind] : [],
      trap_note: trapHere ? tx.trap!.note : null,
      data,
    };
    fs.writeFileSync(path.join(TRUTH, file.replace(".pdf", ".json")), JSON.stringify(truth, null, 2));
    manifest.push(file);
  }
}
fs.writeFileSync(path.join(ROOT, "data/manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`Generated ${manifest.length} synthetic documents in data/docs`);
