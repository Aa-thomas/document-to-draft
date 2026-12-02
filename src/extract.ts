// Extraction: PDF -> JSON matching one strict schema. The model only reads and transcribes.
// It never decides whether a document is OK; that is the validators' job (src/validate.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import OpenAI from "openai";
import type { Extracted, Usage } from "./types.ts";

export const MODEL = process.env.EXTRACT_MODEL ?? "gpt-4.1-mini";
// USD per 1M tokens (list prices at time of writing). Update if prices change.
const PRICES: Record<string, { input: number; output: number }> = {
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  "gpt-4.1": { input: 2.0, output: 8.0 },
};
export const priceFor = (model: string) => PRICES[model] ?? PRICES["gpt-4.1-mini"];

const nullable = (t: string) => ({ type: [t, "null"] });
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["doc_type", "vendor_name", "vendor_tax_id", "doc_number", "doc_date", "po_number", "currency", "lines", "subtotal", "tax_amount", "total"],
  properties: {
    doc_type: { type: "string", enum: ["invoice", "purchase_order", "packing_list"] },
    vendor_name: nullable("string"),
    vendor_tax_id: { ...nullable("string"), description: "Vendor GST/HST/BN registration number exactly as printed. null if not printed." },
    doc_number: { ...nullable("string"), description: "This document's own number: invoice/bill number, PO number, or packing slip/delivery note number." },
    doc_date: { ...nullable("string"), description: "Document date as ISO yyyy-mm-dd." },
    po_number: { ...nullable("string"), description: "The purchase order number this document refers to (on a PO, its own number)." },
    currency: nullable("string"),
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["sku", "description", "qty", "uom", "unit_price", "line_total"],
        properties: {
          sku: { ...nullable("string"), description: "Item / part / product code." },
          description: nullable("string"),
          qty: nullable("number"),
          uom: { ...nullable("string"), description: "Unit of measure exactly as printed, e.g. EA, CS, BX, RL, PK." },
          unit_price: nullable("number"),
          line_total: { ...nullable("number"), description: "Line amount exactly as printed. Do not recalculate." },
        },
      },
    },
    subtotal: { ...nullable("number"), description: "Pre-tax amount as printed." },
    tax_amount: nullable("number"),
    total: nullable("number"),
  },
} as const;

const PROMPT = `You transcribe business documents into JSON.
Rules:
- Copy values exactly as printed. Never correct arithmetic, never infer a missing value.
- If a field is not printed on the document, return null.
- Numbers: plain numbers without currency symbols or thousands separators.
- Dates: convert to yyyy-mm-dd.
- Ignore watermarks and footer disclaimers.`;

const client = new OpenAI();

export async function extract(pdfPath: string, model = MODEL): Promise<{ data: Extracted; usage: Usage }> {
  // Image-only PDFs (scans, faxes) have no text layer. Sent as a PDF, the model sees a
  // low-resolution page image. Rendering at 200 dpi and sending a high-detail image reads far better.
  const text = execFileSync("pdftotext", [pdfPath, "-"]).toString().trim();
  const isScan = text.length < 20;
  let fileContent: any;
  if (isScan && process.env.SCAN_MODE !== "pdf") {
    const base = path.join(os.tmpdir(), `d2d-${process.pid}-${Math.random().toString(36).slice(2)}`);
    execFileSync("pdftoppm", ["-r", "200", "-png", "-singlefile", pdfPath, base]);
    const png = fs.readFileSync(base + ".png");
    fs.rmSync(base + ".png");
    fileContent = { type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}`, detail: "high" };
  } else {
    const b64 = fs.readFileSync(pdfPath).toString("base64");
    // Generic filename on purpose: a descriptive name leaks into the answer (we saw "T07" read as a PO number).
    fileContent = { type: "input_file", filename: "document.pdf", file_data: `data:application/pdf;base64,${b64}` };
  }
  const t0 = Date.now();
  const resp = await client.responses.create({
    model,
    temperature: 0,
    input: [
      { role: "system", content: PROMPT },
      {
        role: "user",
        content: [
          fileContent,
          { type: "input_text", text: "Extract this document." },
        ],
      },
    ],
    text: { format: { type: "json_schema", name: "document", strict: true, schema: SCHEMA as any } },
  });
  const data = JSON.parse(resp.output_text) as Extracted;
  return {
    data,
    usage: {
      input_tokens: resp.usage?.input_tokens ?? 0,
      output_tokens: resp.usage?.output_tokens ?? 0,
      latency_ms: Date.now() - t0,
      model,
    },
  };
}
