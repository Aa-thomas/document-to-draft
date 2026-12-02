// Runs the pipeline over data/docs: extract -> validate -> route. Writes out/results.json.
// Order matters: POs first, then packing slips, then invoices (in arrival order), like a real AP inbox.
import fs from "node:fs";
import path from "node:path";
import { extract } from "./extract.ts";
import { newBatch, register, validate } from "./validate.ts";
import type { DocResult, Extracted, Usage } from "./types.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const manifest: string[] = JSON.parse(fs.readFileSync(path.join(ROOT, "data/manifest.json"), "utf8"));
const order = (f: string) => (f.includes("-po") ? 0 : f.includes("-slip") ? 1 : 2);
const SET = process.env.SET ?? "clean";
const LABEL = process.env.LABEL ?? SET;
const DOCS = path.join(ROOT, SET === "clean" ? "data/docs" : `data/docs-${SET}`);
const files = [...manifest].sort((a, b) => order(a) - order(b) || a.localeCompare(b));

const PO_SOURCE = process.env.PO_SOURCE ?? "document"; // "erp": POs come from the ERP export
const ESCALATE = process.env.ESCALATE_MODEL; // e.g. gpt-4.1: re-read flagged docs with a stronger model
const truthPO = (f: string): Extracted =>
  JSON.parse(fs.readFileSync(path.join(ROOT, "data/truth", f.replace(".pdf", ".json")), "utf8")).data;
const fromErp = (f: string) => PO_SOURCE === "erp" && f.includes("-po");

// Extract in parallel (small pool), validate sequentially in order.
const extracted = new Map<string, Awaited<ReturnType<typeof extract>> | Error>();
const queue = files.filter((f) => !fromErp(f));
await Promise.all(Array.from({ length: 6 }, async () => {
  while (queue.length) {
    const f = queue.shift()!;
    try { extracted.set(f, await extract(path.join(DOCS, f))); }
    catch (e) { extracted.set(f, e as Error); }
    process.stdout.write(".");
  }
}));
console.log();

const addUsage = (a: Usage, b: Usage): Usage => ({
  input_tokens: a.input_tokens + b.input_tokens, output_tokens: a.output_tokens + b.output_tokens,
  latency_ms: a.latency_ms + b.latency_ms, model: `${a.model}+${b.model}`,
});

const batch = newBatch();
const results: DocResult[] = [];
for (const f of files) {
  if (fromErp(f)) {
    const po = truthPO(f);
    register(batch, po, f);
    results.push({ file: f, source: "erp", escalated: false, extracted: po, error: null, usage: null, flags: [], route: "ready_for_approval" });
    continue;
  }
  const r = extracted.get(f)!;
  if (r instanceof Error) {
    results.push({ file: f, source: "extracted", escalated: false, extracted: null, error: r.message, usage: null,
      flags: [{ code: "EXTRACTION_ERROR", message: `Couldn't read document: ${r.message}` }], route: "needs_review" });
    continue;
  }
  let data = r.data, usage = r.usage, escalated = false;
  let flags = validate(data, batch, f);
  if (flags.length && ESCALATE) {
    // Second opinion from a stronger model, only for documents that failed a check.
    // A real problem in the document fails again; a misread usually clears.
    try {
      const r2 = await extract(path.join(DOCS, f), ESCALATE);
      data = r2.data; usage = addUsage(usage, r2.usage); escalated = true;
      flags = validate(data, batch, f);
      process.stdout.write("^");
    } catch { /* keep first read and its flags */ }
  }
  register(batch, data, f);
  results.push({ file: f, source: "extracted", escalated, extracted: data, error: null, usage, flags,
    route: flags.length ? "needs_review" : "ready_for_approval" });
}
console.log();

fs.mkdirSync(path.join(ROOT, "out"), { recursive: true });
fs.writeFileSync(path.join(ROOT, `out/results-${LABEL}.json`), JSON.stringify(results, null, 2));
const flagged = results.filter((r) => r.route === "needs_review");
console.log(`[${LABEL}] ${results.length} documents, ${flagged.length} routed to review, ${results.filter((r) => r.escalated).length} escalated:`);
for (const r of flagged) console.log(`  ${r.file}: ${r.flags.map((f) => f.code).join(", ")}`);
