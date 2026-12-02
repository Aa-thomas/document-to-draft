# Document-to-Draft

**Invoices, POs and packing slips → checked drafts → a human review queue.**
The AI drafts. The rules check. You approve.

![Review queue: an invoice billing 120 rolls against a PO for 100 is flagged, not posted](docs/screenshots/review-queue-qty-over-po.png)

## Why this exists
Reading a document is the easy part now. The hard part is knowing which few lines the AI got wrong before they reach your books. So this pipeline splits the job:

| Step | Who does it | Can it change your books? |
|---|---|---|
| Read the PDF or scan into a strict JSON schema | AI model | No. It only transcribes |
| Check line math, subtotal, 13% HST, total, tax ID, duplicate invoice #, PO match (SKU, qty, price, unit of measure), invoice vs. packing slip | Plain TypeScript (`src/validate.ts`) | No. It only flags |
| Approve, correct or reject; export approved invoices to CSV | A person (`review/`) | **Yes. Only this step** |

Nothing with a flag is auto-approved. The model never decides whether a document is OK.

## Results (measured, not estimated)
30 synthetic documents (10 POs, 10 packing slips, 10 invoices) from three invented vendors with three different layouts. Five carry a planted error: a line-math error, a duplicate invoice number, quantity billed over the PO, a missing GST/HST number, and a wrong unit of measure on a packing slip.

| | Digital PDFs |
|---|---|
| Fields read correctly | **100% (577/577)** |
| Planted errors caught | **5/5** |
| Clean documents falsely flagged | **0/25** |
| API cost per document | **0.06¢** (gpt-4.1-mini) |

The stress test on scan and fax quality is harder. Every bad document still reached a person, but about half the clean ones did too. Full numbers, and what broke first: **[EVAL_REPORT.md](EVAL_REPORT.md)** · [report page](report/index.html)

![Eval report](docs/screenshots/eval-report.png)

## What broke first
1. **The file name leaked into the answer.** The model returned "T07" as a PO number because it had read the file name. Files are now sent as `document.pdf`.
2. **Scans sent as PDFs were read at low resolution** (53% field accuracy). Image-only pages are now rendered at 200 dpi and sent as high-detail images (86%).
3. **Misread POs passed silently.** POs now come from the ERP (the system of record), and get their own math check when they are read from paper.
4. **Too many false alarms on scans.** Only flagged documents get a second read from a stronger model, so the average cost stays under half a cent.

## Run it
Requires Node 23.6+ (runs TypeScript directly), `poppler` (pdftotext/pdftoppm), ImageMagick for the scan sets, and `OPENAI_API_KEY`.

```bash
npm install
npm run generate          # 30 synthetic PDFs + ground truth in data/
npm run run               # extract + validate -> out/results-clean.json
npm run eval              # score against ground truth -> out/eval-clean.json
npm run report            # EVAL_REPORT.md, report/, review/
open review/index.html    # the review queue
```

Stress sets:
```bash
npm run scans
LABEL=scan-full SET=scan PO_SOURCE=erp ESCALATE_MODEL=gpt-4.1 npm run run
LABEL=scan-full npm run eval
```

## Layout
```
src/generate.ts   synthetic documents + ground truth (3 vendor layouts, 5 planted errors)
src/extract.ts    PDF/scan -> strict JSON schema (model call; swap providers here)
src/validate.ts   deterministic checks; no model calls
src/run.ts        pipeline: extract -> validate -> (optional second read) -> route
src/eval.ts       field accuracy, errors caught, false alarms, silent errors, cost, latency
src/report.ts     EVAL_REPORT.md, report page, review queue data
review/           the review queue (static page, decisions kept in the browser)
```

## Limits
- **Synthetic documents.** Real vendor paperwork has handwriting, stamps, multi-page invoices and credit notes. A real pilot starts with the client's own documents and a held-out test set.
- **30 documents is a small test set.** The numbers are directional, not production guarantees.
- **No direct accounting integration.** It exports CSV. Posting into QuickBooks, Xero or NetSuite would be a separate, tested step.
- Costs are at OpenAI list prices at time of writing. The extraction step is provider-agnostic.

All company names, tax numbers and transactions in `data/` are invented.

---
Built by Aaron Thomas: TypeScript, document AI and evals, after a year as WMS dispatch lead in a 15,000-SKU warehouse.
