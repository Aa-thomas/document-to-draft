// Takes the portfolio screenshots with the locally installed Chrome.
import path from "node:path";
import { chromium } from "playwright-core";
const ROOT = path.resolve(import.meta.dirname, "..");
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome-stable", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const shot = async (url: string, out: string, full = false) => {
  await page.goto("file://" + path.join(ROOT, url));
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(ROOT, "docs/screenshots", out), fullPage: full });
};
await shot("review/index.html?doc=T07-inv.pdf", "review-queue-qty-over-po.png");
await shot("review/index.html?doc=T03-inv.pdf", "review-queue-line-math.png");
await shot("review/index.html?doc=T05-inv.pdf", "review-queue-duplicate.png");
await page.setViewportSize({ width: 1200, height: 900 });
await shot("report/index.html", "eval-report.png", true);
await browser.close();
console.log("screenshots done");
