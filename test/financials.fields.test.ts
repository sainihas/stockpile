/**
 * financials() field mapping, checked against published filings.
 *
 * Fixtures: test/fixtures/financials/pr8h2e-*.json are Pr8h2e payloads recorded
 * 2026-11-30 from the GoogleFinanceUi endpoint with financials()'s own args
 * ([[T]], 39 values per period), trimmed to one quarter and one annual row each.
 * Published values come from SEC EDGAR company facts (10-Q/10-K XBRL).
 *
 * Google's revenue, cost of revenue and operating income are S&P Capital IQ
 * normalised figures. They equal the filed lines for Apple; for the others the
 * test pins Google's value and the comment gives the filed line it differs from.
 * Free cash flow is Google's (levered) figure, not operating cash flow minus capex.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractFinancials, financials } from "../src/index.js";
import type { QuarterlyFinancial } from "../src/index.js";
import { installFakeFinance } from "./helpers.js";

const DIR = new URL("../../test/fixtures/financials/", import.meta.url);
const load = (name: string) => JSON.parse(readFileSync(new URL(`pr8h2e-${name}.json`, DIR), "utf8"));

function only(name: string): QuarterlyFinancial {
  const rows = extractFinancials(load(name));
  assert.equal(rows.length, 1, "annual rows are not returned as quarters");
  return rows[0];
}

const M = 1_000_000;
const close = (a: number | null, b: number, eps = 0.005) =>
  assert.ok(a !== null && Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test("F1 Apple fiscal Q2 2025 (quarter ending 2025-03-29) equals the 10-Q on every statement field", () => {
  const q = only("AAPL");
  assert.equal(q.year, 2025);
  assert.equal(q.quarter, 2);
  assert.equal(q.revenue, 95_359 * M);            // 10-Q net sales
  assert.equal(q.netIncome, 24_780 * M);          // 10-Q net income
  assert.equal(q.eps, 1.65);                      // 10-Q diluted EPS
  assert.equal(q.operatingIncome, 29_589 * M);    // 10-Q operating income
  assert.equal(q.grossProfit, 44_867 * M);        // 10-Q gross margin (was cost of sales 50,492M)
  assert.equal(q.totalAssets, 331_233 * M);       // 10-Q total assets
  assert.equal(q.totalEquity, 66_796 * M);        // 10-Q shareholders' equity (was current assets 118,674M)
  assert.equal(q.sharesOutstanding, 14_935_826_000);
  assert.equal(q.fcf, 24_027_125_000);            // Google FCF (was operating cash flow 23,952M)
  assert.equal(q.profitMargin, 25.99);            // 24,780 / 95,359 (was an unrelated ratio 80.21)
  close(q.operatingMargin, 31.03);                // 29,589 / 95,359 (was current liabilities 144,571M)
  assert.equal(q.peRatio, null);                  // was net margin 25.99
  assert.deepEqual(q.priorYear, { revenue: 90_753 * M, netIncome: null, eps: null });
});

test("F2 JPMorgan Q3 2025 (bank layout): no cost of revenue, so no gross profit; balance sheet equals the 10-Q", () => {
  const q = only("JPM");
  assert.equal(q.year, 2025);
  assert.equal(q.quarter, 3);
  assert.equal(q.revenue, 43_024 * M);            // Google: net revenue 46,427M less credit provision 3,403M
  assert.equal(q.netIncome, 14_393 * M);          // 10-Q
  assert.equal(q.eps, 5.07);                      // 10-Q
  assert.equal(q.operatingIncome, 18_805 * M);    // Google; 10-Q pretax income 18,743M
  assert.equal(q.grossProfit, null);
  assert.equal(q.totalAssets, 4_560_205 * M);     // 10-Q
  assert.equal(q.totalEquity, 360_212 * M);       // 10-Q (was a synthetic "current assets" 2,014,667M)
  assert.equal(q.sharesOutstanding, 2_722_262_295); // 10-Q cover
  assert.equal(q.fcf, null);                      // Google has none for banks (was operating cash flow -45,214M)
  assert.equal(q.profitMargin, 33.45);
  close(q.operatingMargin, 43.71);
  assert.equal(q.peRatio, null);
  assert.deepEqual(q.priorYear, { revenue: 39_543 * M, netIncome: 12_898 * M, eps: 4.37 });
});

test("F3 Chevron Q3 2025: total equity includes noncontrolling interests, as filed", () => {
  const q = only("CVX");
  assert.equal(q.revenue, 48_686 * M);            // Google; 10-Q sales and other operating revenues 48,169M, total revenues and other income 49,726M
  assert.equal(q.netIncome, 3_539 * M);           // 10-Q
  assert.equal(q.eps, 1.82);                      // 10-Q
  assert.equal(q.grossProfit, (48_686 - 27_398) * M); // cost of revenue = 10-Q purchased crude oil and products 27,398M
  assert.equal(q.totalAssets, 326_501 * M);       // 10-Q
  assert.equal(q.totalEquity, 195_600 * M);       // 10-Q total equity (Chevron stockholders 189,843M + NCI)
  assert.equal(q.fcf, 4_800_500_000);
  assert.equal(q.profitMargin, 7.27);
  close(q.operatingMargin, 4_742 / 48_686 * 100);
  assert.equal(q.peRatio, null);
});

test("F4 Johnson & Johnson Q3 2025 (quarter ending 2025-09-28)", () => {
  const q = only("JNJ");
  assert.equal(q.revenue, 23_993 * M);            // 10-Q sales
  assert.equal(q.netIncome, 5_152 * M);           // 10-Q
  assert.equal(q.eps, 2.12);                      // 10-Q
  assert.equal(q.grossProfit, 16_702 * M);        // Google's gross profit; 10-Q 16,690M (cost of products sold 7,303M vs Google 7,291M)
  assert.equal(q.totalAssets, 192_816 * M);       // 10-Q
  assert.equal(q.totalEquity, 79_277 * M);        // 10-Q
  assert.equal(q.sharesOutstanding, 2_409_295_102);
  assert.equal(q.fcf, 6_392_625_000);
  assert.equal(q.profitMargin, 21.47);
  close(q.operatingMargin, 7_246 / 23_993 * 100);
  assert.equal(q.peRatio, null);
});

test("F5 a listing without statements (XOM on the old endpoint) yields no rows", () => {
  assert.deepEqual(extractFinancials(load("XOM-empty")), []);
});

test("F6 financials() returns the corrected fields end to end", async () => {
  const server = installFakeFinance([], { pr8h2e: load("JPM") });
  try {
    const [q] = await financials("JPM");
    assert.equal(q.totalEquity, 360_212 * M);
    assert.equal(q.grossProfit, null);
    assert.equal(q.peRatio, null);
  } finally { server.restore(); }
});
