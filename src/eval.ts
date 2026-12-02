// Scores a run against ground truth. Usage: SET=clean node src/eval.ts
// Metrics: field-level accuracy, planted-error catch rate, false flags on clean docs, cost, latency.
import fs from "node:fs";
import path from "node:path";
import { priceFor } from "./extract.ts";
import type { DocResult, Extracted, Truth } from "./types.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const SET = process.env.LABEL ?? process.env.SET ?? "clean";
const results: DocResult[] = JSON.parse(fs.readFileSync(path.join(ROOT, `out/results-${SET}.json`), "utf8"));
const truthOf = (file: string): Truth =>
  JSON.parse(fs.readFileSync(path.join(ROOT, "data/truth", file.replace(".pdf", ".json")), "utf8"));

const norm = (v: unknown) => (v == null ? null : String(v).toLowerCase().replace(/[^a-z0-9.]/g, ""));
const same = (a: unknown, b: unknown) =>
  typeof b === "number" && typeof a === "number" ? Math.abs(a - b) < 0.005 : norm(a) === norm(b);

const HEADER: (keyof Extracted)[] = ["doc_type", "vendor_name", "vendor_tax_id", "doc_number", "doc_date", "po_number", "subtotal", "tax_amount", "total"];
const LINE = ["sku", "qty", "uom", "unit_price", "line_total"] as const;

interface FieldMiss { file: string; field: string; expected: unknown; got: unknown }
const perField = new Map<string, { ok: number; n: number }>();
const misses: FieldMiss[] = [];
let ok = 0, n = 0;
const score = (file: string, field: string, exp: unknown, got: unknown) => {
  const s = perField.get(field) ?? { ok: 0, n: 0 };
  s.n++; n++;
  if (same(got, exp)) { s.ok++; ok++; } else misses.push({ file, field, expected: exp, got });
  perField.set(field, s);
};

const MONEY = new Set(["subtotal", "tax_amount", "total", "line.qty", "line.unit_price", "line.line_total", "line_count"]);
const silent: { file: string; misses: number; money_or_qty: number }[] = [];
let trapsCaught = 0, traps = 0, cleanDocs = 0, falseFlagged = 0;
const falseFlags: { file: string; codes: string[] }[] = [];
const trapRows: { file: string; note: string; caught: boolean; flags: string[] }[] = [];

for (const r of results) {
  const t = truthOf(r.file);
  if (r.source === "erp") continue; // not read from paper, nothing to score
  const exp = t.data, got = r.extracted;
  for (const f of HEADER) {
    if (exp[f] === null) {
      // A missing tax ID on an invoice is a real field to get right (it's a trap).
      if (exp.doc_type === "invoice" && f === "vendor_tax_id") score(r.file, f, null, got?.[f] ?? null);
      // Otherwise the field isn't printed: only penalise an invented value.
      // (A PO's "value before tax" read as its total is a fair reading, so it isn't penalised.)
      else if (got && got[f] != null && !(exp.doc_type === "purchase_order" && f === "total")) score(r.file, f, null, got[f]);
      continue;
    }
    score(r.file, f, exp[f], got?.[f] ?? null);
  }
  exp.lines.forEach((el, i) => {
    const gl = got?.lines.find((l) => norm(l.sku) === norm(el.sku)) ?? got?.lines[i];
    for (const f of LINE) {
      if (el[f] === null) continue;
      score(r.file, `line.${f}`, el[f], gl?.[f] ?? null);
    }
  });
  if (got && got.lines.length !== exp.lines.length) score(r.file, "line_count", exp.lines.length, got.lines.length);

  const docMisses = misses.filter((m) => m.file === r.file).length;
  // Silent error: wrong data that sailed through to "ready for approval" with no flag.
  if (r.route === "ready_for_approval" && docMisses > 0) {
    const money = misses.filter((m) => m.file === r.file && MONEY.has(m.field)).length;
    silent.push({ file: r.file, misses: docMisses, money_or_qty: money });
  }
  const codes = r.flags.map((f) => f.code);
  if (t.expected_flags.length) {
    traps++;
    const caught = t.expected_flags.every((c) => codes.includes(c));
    if (caught) trapsCaught++;
    trapRows.push({ file: r.file, note: t.trap_note!, caught, flags: codes });
  } else {
    cleanDocs++;
    if (codes.length) { falseFlagged++; falseFlags.push({ file: r.file, codes }); }
  }
}

const used = results.filter((r) => r.usage);
const tokIn = used.reduce((s, r) => s + r.usage!.input_tokens, 0);
const tokOut = used.reduce((s, r) => s + r.usage!.output_tokens, 0);
// Escalated docs used two models; their usage is summed, so price the escalated share separately.
const results2 = used;
let cost = 0;
for (const r of results2) {
  const u = r.usage!;
  if (r.escalated) {
    // Approximation: split tokens evenly between the two reads.
    const [m1, m2] = u.model.split("+");
    const p1 = priceFor(m1), p2 = priceFor(m2);
    cost += (u.input_tokens / 2) * (p1.input + p2.input) / 1e6 + (u.output_tokens / 2) * (p1.output + p2.output) / 1e6;
  } else {
    const p = priceFor(u.model);
    cost += (u.input_tokens * p.input + u.output_tokens * p.output) / 1e6;
  }
}
const lat = used.map((r) => r.usage!.latency_ms).sort((a, b) => a - b);
const pct = (p: number) => lat[Math.min(lat.length - 1, Math.floor(p * lat.length))];

const summary = {
  set: SET,
  model: [...new Set(used.map((r) => r.usage!.model))].join(", "),
  escalated: results.filter((r) => r.escalated).length,
  po_source: results.some((r) => r.source === "erp") ? "erp" : "document",
  run_at: new Date().toISOString(),
  documents: results.length,
  field_accuracy: ok / n,
  fields_scored: n,
  fields_correct: ok,
  silent_errors: silent.length,
  silent_money_errors: silent.filter((x) => x.money_or_qty > 0).length,
  trap_docs_auto_approved: trapRows.filter((t) => t.flags.length === 0).length,
  silent_error_docs: silent,
  trap_docs_routed_to_review: trapRows.filter((t) => t.flags.length > 0).length,
  traps_caught: trapsCaught,
  traps,
  clean_docs: cleanDocs,
  clean_docs_false_flagged: falseFlagged,
  routed_to_review: results.filter((r) => r.route === "needs_review").length,
  extraction_errors: results.filter((r) => r.error).length,
  cost_usd_total: cost,
  cost_usd_per_doc: cost / Math.max(1, used.length),
  tokens_in: tokIn,
  tokens_out: tokOut,
  latency_ms_p50: pct(0.5),
  latency_ms_p95: pct(0.95),
  per_field: Object.fromEntries([...perField].map(([k, v]) => [k, { accuracy: v.ok / v.n, n: v.n }])),
  traps_detail: trapRows,
  false_flags: falseFlags,
  field_misses: misses,
};
fs.writeFileSync(path.join(ROOT, `out/eval-${SET}.json`), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, per_field: undefined, field_misses: misses.length, traps_detail: undefined }, null, 2));
