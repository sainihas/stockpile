# `financials()` field map

`financials()` sends `Pr8h2e [[T]]` to the GoogleFinanceUi endpoint. The reply
is `data[0][0] = [quarterly, annual, null, null, null, kgId, name, [sym,exch]]`;
each quarterly row is `[year, quarter, values, priorYearValues]` and `values`
has 39 slots. `financials()` returns the quarterly rows only.

Checked on 2026-11-30 against SEC EDGAR XBRL facts (10-Q/10-K) for Apple
(fiscal Q2 2025, quarter ending 2025-03-29, and FY2024), JPMorgan (Q3 2025,
FY2024), Chevron (Q3 2025, FY2024) and Johnson & Johnson (Q3 2025, FY2024).
ExxonMobil returns no statements on this endpoint (`financials('XOM')` is `[]`).
Fixtures: `test/fixtures/financials/`; tests: `test/financials.fields.test.ts`.

| Field | Slot | Before (wrong slot) | Apple Q2 FY25 | Filed |
|---|---|---|---|---|
| `revenue` | 0 | same | 95,359M | 95,359M |
| `netIncome` | 1 | same | 24,780M | 24,780M |
| `eps` | 2 (diluted) | same | 1.65 | 1.65 |
| `peRatio` | none: always `null` | 3 (net margin %: 25.99) | `null` | n/a |
| `operatingIncome` | 4 | same | 29,589M | 29,589M |
| `grossProfit` | 0 − 7 | 7 (cost of revenue: 50,492M) | 44,867M | 44,867M |
| `totalAssets` | 23 | same | 331,233M | 331,233M |
| `totalEquity` | 25 | 24 (current assets: 118,674M) | 66,796M | 66,796M |
| `sharesOutstanding` | 27 | same | 14,935.8M | 14,935.8M |
| `fcf` | 31 | 28 (operating cash flow: 23,952M) | 24,027M | none (see below) |
| `profitMargin` | 3 (percent) | 35 (unlabelled ratio: 80.21) | 25.99 | 24,780 / 95,359 = 25.99% |
| `operatingMargin` | 4 / 0 × 100 | 36 (current liabilities: 144,571M) | 31.03 | 29,589 / 95,359 = 31.03% |
| `priorYear.*` | prior vector 0, 1, 2 | same | 90,753M, null, null | |

Notes:

- **P/E** is price over trailing EPS. A statement row has no price, so
  `peRatio` is always `null`; `quote()` has the live P/E.
- **Gross profit** equals Google's own gross-profit slot (104 in the full
  106-slot vector `statements()` reads) for Apple, Chevron and J&J. For banks
  Google has no cost of revenue (slot 7 is null) and its slot 104 just repeats
  revenue; `grossProfit` is `null` there, in `financials()` and in
  `statements()` (which reported revenue as gross profit for banks before
  `claude/followups`).
- **Free cash flow** is Google's figure (S&P Capital IQ levered FCF), the
  number Google Finance shows. It is not operating cash flow minus capex:
  Apple FY2024 110,846M against 118,254M − 9,447M = 108,807M; J&J FY2024
  16,666M against 24,266M − 4,424M = 19,842M. Banks have none (`null`).
- **Normalised lines.** Revenue, cost of revenue and operating income are
  S&P-normalised. They match the filing exactly for Apple and J&J revenue;
  otherwise they differ: JPMorgan Q3 2025 revenue 43,024M is net revenue
  46,427M less the credit provision 3,403M, and operating income 18,805M
  against pretax income 18,743M; Chevron revenue 48,686M against sales
  48,169M and total revenues 49,726M; J&J cost of revenue 7,291M against
  7,303M filed. Net income, diluted EPS, total assets and total equity match
  the filings exactly for all four.
- **Total equity** includes noncontrolling interests (Chevron 195,600M =
  189,843M stockholders' equity plus NCI).
- Slots 33–35 are unlabelled ratios and are not used. The full 106-slot map
  (cash flows, balance sheet, estimates) is in `docs/endpoints.md` with
  `statements()` (PR #5).
