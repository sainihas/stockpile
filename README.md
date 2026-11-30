# stockpile

Free real-time stock quotes, financials, and market indices via Google Finance. No API key required.

Zero dependencies. Works with Node.js, Bun, and Deno.

## Install

```bash
npm install stockpile
# or
bun add stockpile
```

## Quick Start

```typescript
import { quote, batchQuote, financials, indices } from 'stockpile';

// Single quote with real-time price + after-hours
const aapl = await quote('AAPL');
console.log(aapl.price, aapl.afterHoursPrice, aapl.sector);

// Batch quotes (up to 40 tickers per RPC call)
const quotes = await batchQuote(['AAPL', 'NVDA', 'MSFT', 'GOOGL']);

// Quarterly financials (100+ quarters of revenue, EPS, FCF, margins)
const fin = await financials('NVDA');

// Major market indices (DJI, S&P 500, NASDAQ, Russell 2000, S&P/TSX)
const idx = await indices();

// With explicit exchange
const shop = await quote({ symbol: 'SHOP', exchange: 'TSE' });
```

## CLI

```bash
npx stockpile AAPL NVDA MSFT
npx stockpile SHOP:TSE RY:TSE
npx stockpile --json AAPL
npx stockpile --financials NVDA
npx stockpile --indices

# subcommands (add --json for raw output)
npx stockpile chart AAPL 1Y --candles
npx stockpile price USD-CAD BTC-USD .INX:INDEXSP
npx stockpile statements AAPL --annual
npx stockpile news AAPL
npx stockpile movers
npx stockpile calendar ipo
npx stockpile --help        # all commands
```

Commands are lowercase; a ticker that matches one still quotes in uppercase (`stockpile NEWS`) or with `stockpile quote news`.

## API

### `quote(ticker, options?): Promise<Quote>`

Fetch a single stock quote with real-time price, after-hours data, and company fundamentals.

- **ticker** — `string` (e.g. `'AAPL'`) or `{ symbol: string, exchange: string }`
- **options.timeout** — Request timeout in ms (default: 10000)
- **options.userAgent** — Custom User-Agent string

### `batchQuote(tickers, options?): Promise<Quote[]>`

Fetch multiple quotes in a single RPC call. Auto-chunks into batches of 40.

- **tickers** — Array of `string` or `{ symbol, exchange }` objects

### `financials(ticker, options?): Promise<QuarterlyFinancial[]>`

Fetch quarterly financial statements for a ticker. Returns 100+ quarters with revenue, net income, EPS, FCF, margins, and prior-year comparisons. Which Google slot feeds each field, and how each was checked against SEC filings: [docs/financials.md](docs/financials.md).

### `indices(options?): Promise<MarketIndex[]>`

Fetch major market indices (DJI, S&P 500, NASDAQ, Russell 2000, S&P/TSX).

### `Quote`

```typescript
interface Quote {
  symbol: string;
  name: string;
  description: string;
  price: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  change: number;
  changePercent: number;
  marketCap: number;
  peRatio: number | null;
  eps: number | null;
  beta: number | null;
  dividendYield: number | null;
  volume: number;
  avgVolume: number;
  high52: number;
  low52: number;
  sharesOutstanding: number;
  currency: string;
  exchange: string;
  sector: string | null;
  ceo: string | null;
  employees: number | null;
  hq: HQLocation | null;
  founded: string | null;
  kgId: string | null;
  afterHoursPrice: number | null;
  afterHoursChange: number | null;
  afterHoursChangePercent: number | null;
}
```

### `QuarterlyFinancial`

```typescript
interface QuarterlyFinancial {
  /** Fiscal year and quarter (Apple's quarter ending 2025-03-29 is 2025 Q2). */
  year: number;
  quarter: number;
  /** Total revenue (Google's figure; banks: net revenue less credit provisions). */
  revenue: number | null;
  netIncome: number | null;
  /** Diluted EPS. */
  eps: number | null;
  /** Always null: P/E needs a share price, which statements do not carry. Use quote().peRatio. Kept for compatibility. */
  peRatio: number | null;
  operatingIncome: number | null;
  /** revenue - cost of revenue; null when Google has no cost of revenue (banks). */
  grossProfit: number | null;
  totalAssets: number | null;
  /** Total equity, including noncontrolling interests. */
  totalEquity: number | null;
  sharesOutstanding: number | null;
  /** Google's (levered) free cash flow; not operating cash flow minus capex. Null for banks. */
  fcf: number | null;
  /** Net profit margin, percent (25.99 = 25.99%). */
  profitMargin: number | null;
  /** operatingIncome / revenue, percent. */
  operatingMargin: number | null;
  priorYear: {
    revenue: number | null;
    netIncome: number | null;
    eps: number | null;
  } | null;
}
```

### `MarketIndex`

```typescript
interface MarketIndex {
  symbol: string;
  exchange: string;
  name: string;
  price: number;
  change: number;
  changePercent: number;
  previousClose: number;
}
```

### `GFinanceError`

All errors thrown are instances of `GFinanceError` with a `.code` property:

| Code | Description |
|------|-------------|
| `TIMEOUT` | Request timed out |
| `NETWORK_ERROR` | Network/fetch failure |
| `RATE_LIMITED` | HTTP 429 from Google |
| `HTTP_ERROR` | Non-200 HTTP response |
| `NO_DATA` | No data returned for ticker |
| `NOT_FOUND` | Ticker not found on any exchange |

## Exchange Auto-Detection

Built-in mappings for about 170 NASDAQ, 170 NYSE, 100 NYSEARCA, 15 BATS (Cboe) and 65 TSE tickers, checked against Google's listings on 2026-11-30. Unknown tickers try NASDAQ, NYSE, NYSEARCA, TSE, OTCMKTS and then BATS. The map is a first guess: `quote()` and `batchQuote()` try a mapped ticker's exchange first and, when Google answers with no data there, try the other exchanges like an unknown ticker. A failed request (HTTP 5xx, network error, timeout) is not "no data": a mapped ticker then gets no quote, as before, rather than another exchange's listing. The other endpoints (`profile()`, `news()`, …) use the mapped exchange, or NASDAQ, as given.

Override with an explicit exchange. An explicit exchange is used as given: a symbol with no data there is not looked up on other exchanges.

```typescript
await quote({ symbol: 'SAP', exchange: 'ETR' });  // Frankfurt
await quote({ symbol: '7203', exchange: 'TYO' });  // Toyota on Tokyo
```

## More endpoints

Read-only calls to the endpoint the current Google Finance web app uses
(`FinHubUi` batchexecute). The full map of what Google exposes, with request
and response layouts, is in [docs/endpoints.md](docs/endpoints.md).

Instruments can be stocks (`'AAPL'`, `'SHOP:TSE'`), ETFs and funds
(`'SPY:NYSEARCA'`, `'VFIAX:MUTF'`), indices (`'.INX:INDEXSP'`), currencies
(`'USD-CAD'`) and crypto (`'BTC-USD'`), or `{ symbol, exchange }` /
`{ base, quote }`.

| Function | Returns |
|---|---|
| `prices(instruments)` | Price snapshots for any mix of instruments, one request |
| `resolve(symbol)` | Every exchange listing of a symbol, one request |
| `chart(instrument, window?, { candles? })` / `charts([...])` | Price series for `1D 5D 1M 6M YTD 1Y 5Y MAX`, optional OHLC |
| `profile(instrument)` | Description, CEO, HQ, sector/industry, key stats, ex-dividend date |
| `statements(instrument)` | Quarterly and annual income statement, balance sheet, cash flow |
| `analystRatings(instrument)` | Consensus, price targets, recent ratings |
| `earnings(instrument)` | Reported and upcoming quarters with estimates and surprises |
| `earningsDocuments(instrument)` | Latest earnings call slides, audio and transcript links |
| `related(instrument)` | "People also search for" |
| `insiderActivity(instrument)` | Insider (Form 4) and US Congress trades |
| `news(instrument?)` / `headlines()` / `marketSummary()` | Instrument news (only the articles Google tags with the instrument; the whole feed when it tags none) or market news, headline strip, AI summary. Google tags at most about 20–23 articles per instrument, so a `limit` above that returns fewer. |
| `marketMovers()` | Gainers, losers, most active |
| `markets()` | Indices by region, currencies, crypto, futures |
| `sectors()` | Sector indices |
| `earningsCalendar()` / `ipoCalendar()` / `economicCalendar()` | Calendars |

```typescript
import { chart, statements, prices } from 'stockpile';

const s = await chart('AAPL', '1Y', { candles: true });
const fin = await statements('NVDA');
console.log(fin.annual[0].cashFlow.freeCashFlow);
const snaps = await prices(['USD-CAD', 'BTC-USD']); // unknown instruments are left out
const btc = snaps.find((q) => q.symbol === 'BTC' && q.quote === 'USD');
```

Google picks the market for movers, the earnings calendar and general news from
the caller's IP country. Besides the codes above these functions can throw
`AUTH_REQUIRED` (signed-in-only RPC), `RPC_ERROR` (Google rejected the call)
and `INVALID_ARGUMENT` (e.g. an unknown chart window).

## Earnings calls

Transcripts, call files and Google's generated call summaries. Nothing here
needs a login; the files are on `files.quartr.com`, linked by Google.

| Function | Returns |
|---|---|
| `earningsCalls(instrument)` | About 12 past quarters, newest first: results (as `earnings()`) plus slides and other PDFs, audio, transcript JSON and live-transcript links |
| `earningsTranscript(instrument, { quarter?, source? })` | One call as structured text: metadata, speaker turns (name, role, company, timestamps) split into prepared remarks and Q&A, and a plain-text rendering |
| `earningsCallHighlights(instrument)` | Google's generated highlights of the latest call, attributed to speakers, with the second they refer to; investor takeaways |
| `earningsCallQuestions(instrument)` | Google's generated earnings insights with their web sources, and suggested analyst questions |

```typescript
import { earningsTranscript, earningsCalls } from 'stockpile';

const latest = await earningsTranscript('AAPL');            // Google's transcript, every speaker named
console.log(latest.text);                                   // plain text with sections and timestamps
const qa = latest.turns.filter((t) => t.section === 'qa');

const old = await earningsTranscript('AAPL', { quarter: '2025Q3' }); // or { fiscalYear: 2025, fiscalQuarter: 3 }
const calls = await earningsCalls('MSFT');
console.log(calls[0].files?.slidesUrl);
```

- The latest call comes from Google's own transcript in the same request as
  the call list (about 60 KB). Earlier quarters download the finished Quartr
  transcript (about 1 MB, one more request); its speakers are numbered, so
  names, roles and analysts' firms are inferred from the call itself
  ("our next question is from … of …", "my name is …", hand-offs) and marked
  `attribution: "inferred"`. When there is no finished file the raw live
  transcript is used (`source: "quartr-live"`).
- `source` forces one of `google`, `quartr-json`, `quartr-live`.
- Highlights, insights and questions are machine-generated text and typed as
  such (`generated: true`); insights carry the sources they cite.
- Google answers `[]` to the first request for an instrument it has not
  served recently. These functions then ask once more after 1.5 s
  (`coldRetry: false` turns that off).
- Throws `NO_DATA` when there is no transcript (ETFs, funds, an unknown
  quarter) and `INVALID_ARGUMENT` for a malformed quarter.
- Quartr files are fetched only from https `*.quartr.com`, redirects
  included (at most 3), and read under a cap of 8 MB (transcript JSON) or
  4 MB (live file) after decompression; a larger file is `FILE_TOO_LARGE`.

CLI: `stockpile calls AAPL`, `stockpile transcript AAPL [2025Q3] [--source=quartr-json]`,
`stockpile call-highlights AAPL`; add `--json` for the structured result.

## Disclaimer

This package uses Google Finance's internal RPC endpoint. It is **not** an official Google API. Use at your own risk. Google may change or restrict this endpoint at any time.

## License

MIT
