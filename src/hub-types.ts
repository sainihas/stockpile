/**
 * Types for the Google Finance "FinHubUi" endpoints (the 2025+ Google Finance UI).
 * See docs/endpoints.md for the wire formats these are parsed from.
 */
import type { QuoteOptions, TickerInput } from "./types.js";

/**
 * Anything Google Finance can chart or quote:
 * - `"AAPL"` / `"AAPL:NASDAQ"` / `{ symbol, exchange }` for listed instruments
 *   (stocks, ETFs, mutual funds as `VFIAX:MUTF`, indices as `.INX:INDEXSP`)
 * - `"USD-CAD"` / `"BTC-USD"` / `{ base, quote }` for currency and crypto pairs
 */
export type InstrumentInput = TickerInput | { base: string; quote: string };

/** Options for the FinHubUi endpoints. */
export interface HubOptions extends QuoteOptions {
  /** UI language sent as `hl` (default `"en"`). */
  hl?: string;
  /**
   * Country sent as `gl`. Google localises market movers, the earnings calendar
   * and general news by this (and by the caller's IP when it is absent).
   */
  gl?: string;
}

/** A resolved instrument reference. Exactly one of `exchange` / `quote` is set. */
export interface InstrumentRef {
  /** Ticker symbol, or the base currency of a pair. */
  symbol: string;
  /** Listing exchange (`NASDAQ`, `TSE`, `MUTF`, `INDEXSP`, ...). Null for pairs. */
  exchange: string | null;
  /** Quote currency of a pair (`CAD` in USD-CAD). Null for listed instruments. */
  quote: string | null;
}

/** Compact price snapshot used inside lists (movers, related, indices, search). */
export interface PriceSnapshot {
  symbol: string;
  exchange: string | null;
  /** For pairs: the quote currency (`USD` in BTC-USD). */
  quote: string | null;
  name: string;
  /** Google's instrument kind: 0 listed security (stock/ETF/fund), 1 index, 3 currency or crypto pair. */
  kind: number | null;
  currency: string | null;
  price: number | null;
  change: number | null;
  changePercent: number | null;
  previousClose: number | null;
  /** After-hours / pre-market price, when Google reports one. */
  extendedPrice: number | null;
  extendedChange: number | null;
  extendedChangePercent: number | null;
  /** Unix seconds of the last price update. */
  updatedAt: number | null;
  timezone: string | null;
  country: string | null;
  kgId: string | null;
}

/** Chart windows offered by the quote page, in Google's numbering (c2u4wc arg 2). */
export type ChartWindow = "1D" | "5D" | "1M" | "6M" | "YTD" | "1Y" | "5Y" | "MAX";

/** One line-chart point. */
export interface ChartPoint {
  /** ISO-8601 time with the exchange's UTC offset, e.g. `2026-11-30T09:30:00-05:00`. */
  time: string;
  /** Unix milliseconds. */
  timestamp: number;
  price: number;
  /** Change from the first point of the series. */
  change: number | null;
  /** Fractional change from the first point (0.01 = 1%). */
  changeRatio: number | null;
  volume: number | null;
}

/** One OHLC candle. */
export interface Candle {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

export interface ChartSeries {
  symbol: string;
  exchange: string | null;
  quote: string | null;
  name: string;
  currency: string | null;
  window: ChartWindow;
  /** Seconds between points (60 for 1D, 1800 for 5D, 86400 daily, 604800 weekly). */
  intervalSeconds: number | null;
  /** Previous close (the 1D baseline). */
  previousClose: number | null;
  /** Exchange UTC offset in seconds (e.g. -18000 for New York in winter). */
  utcOffsetSeconds: number | null;
  points: ChartPoint[];
  /** Present when requested with `{ candles: true }`. */
  candles: Candle[] | null;
}

/** Full company / instrument profile (JL8oKc, formerly HqGpWd). */
export interface Profile {
  symbol: string;
  exchange: string | null;
  quote: string | null;
  name: string;
  description: string;
  kgId: string | null;
  ceo: string | null;
  employees: number | null;
  founded: string | null;
  headquarters: { city: string; state: string; country: string; countryCode: string; address: string } | null;
  website: string | null;
  wikipediaUrl: string | null;
  sector: string | null;
  industry: string | null;
  marketCap: number | null;
  previousClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  high52: number | null;
  low52: number | null;
  volume: number | null;
  avgVolume: number | null;
  peRatio: number | null;
  dividendYield: number | null;
  eps: number | null;
  beta: number | null;
  sharesOutstanding: number | null;
  currency: string | null;
  /** Most recent ex-dividend date (YYYY-MM-DD), when Google lists one. */
  exDividendDate: string | null;
  /** For pairs: names/descriptions of both sides. */
  baseCurrency: { code: string; name: string; description: string } | null;
  quoteCurrency: { code: string; name: string; description: string } | null;
}

/** A news article. */
export interface NewsArticle {
  title: string;
  url: string;
  source: string;
  /** Unix seconds. */
  publishedAt: number | null;
  snippet: string | null;
  thumbnail: string | null;
  favicon: string | null;
  /** Knowledge-graph ids of the instruments the article is tagged with. */
  kgIds: string[];
}

/** Which news list kA4MVd returns. */
export type NewsKind = "instrument" | "market";

/** AI-written market summary block (HacE5d). */
export interface MarketSummaryItem {
  headline: string;
  summary: string;
  sources: Array<{ title: string; url: string; source: string }>;
}

/** Analyst consensus + individual ratings (YTM9q, TipRanks data). */
export interface AnalystRatings {
  name: string;
  currency: string | null;
  consensus: string | null;
  priceTargetLow: number | null;
  priceTargetHigh: number | null;
  priceTargetAverage: number | null;
  /** Implied move from the current price to the average target, in percent. */
  upsidePercent: number | null;
  analystCount: number | null;
  buy: number | null;
  hold: number | null;
  sell: number | null;
  ratings: AnalystRating[];
}

export interface AnalystRating {
  analyst: string;
  firm: string;
  rating: string;
  /** As published, MM/DD/YYYY. */
  date: string;
  priceTarget: number | null;
  currency: string | null;
  /** "Maintained" / "Upgraded" / "Downgraded" / "Initiated" ... */
  action: string | null;
  title: string | null;
  url: string | null;
  /** Analyst's TipRanks rank and success rate (0..1). */
  rank: number | null;
  successRate: number | null;
  averageReturnPercent: number | null;
}

/** A reported or upcoming earnings event (XxQsbd / RmdyKd). */
export interface EarningsEvent {
  symbol: string;
  exchange: string | null;
  name: string;
  fiscalYear: number;
  fiscalQuarter: number;
  /** Fiscal period end date, YYYY-MM-DD. */
  periodEnd: string | null;
  /** Report time, Unix seconds (null when not scheduled yet). */
  reportedAt: number | null;
  currency: string | null;
  revenue: number | null;
  revenueEstimate: number | null;
  /** Fractional surprise (0.01 = beat by 1%). */
  revenueSurprise: number | null;
  eps: number | null;
  epsEstimate: number | null;
  epsSurprise: number | null;
  /** True for events in the past (reported). */
  reported: boolean;
}

/** Earnings calendar row (RmdyKd). */
export interface EarningsCalendarEntry extends EarningsEvent {
  /** Announcement date, YYYY-MM-DD. */
  date: string;
  title: string;
}

/** IPO calendar row (JaAyed). */
export interface IpoEntry {
  symbol: string;
  exchange: string | null;
  name: string;
  description: string | null;
  industry: string | null;
  state: string | null;
  ipoDate: string | null;
  filedDate: string | null;
  secFilingUrl: string | null;
  currency: string | null;
  ipoPrice: number | null;
  currentPrice: number | null;
  returnPercent: number | null;
  priceRangeLow: number | null;
  priceRangeHigh: number | null;
  sharesOffered: number | null;
  dealSize: number | null;
  marketCap: number | null;
  sharesOutstanding: number | null;
  underwriters: string[];
  coManagers: string[];
  lockupExpiration: string | null;
}

/** Economic calendar event (DZemZd, LSEG data). */
export interface EconomicEvent {
  id: string;
  name: string;
  /** ISO country codes. */
  countries: string[];
  /** Event time, Unix seconds. */
  scheduledAt: number | null;
  /** Reference period end, Unix seconds. */
  periodEnd: number | null;
  actual: number | null;
  forecast: number | null;
  previous: number | null;
  /** Earlier releases, oldest first. */
  history: Array<{ scheduledAt: number | null; periodEnd: number | null; actual: number | null }>;
}

/** Market movers (YtbmEe). */
export interface MarketMovers {
  gainers: PriceSnapshot[];
  losers: PriceSnapshot[];
  mostActive: PriceSnapshot[];
}

/** Region groups returned by hgueg. */
export type MarketRegion =
  | "americas"
  | "europe"
  | "asia"
  | "latam"
  | "currencies"
  | "crypto"
  | "futures";

export type MarketOverview = Partial<Record<MarketRegion, PriceSnapshot[]>>;

/** Sector index row (vNewwe). */
export interface SectorPerformance {
  symbol: string;
  exchange: string | null;
  name: string;
  price: number | null;
  change: number | null;
  changePercent: number | null;
  previousClose: number | null;
}

/** Insider (Form 4) and US Congress trading for one instrument (K5Y6Xb). */
export interface InsiderActivity {
  insiderTrades: Array<{
    name: string;
    title: string | null;
    /** YYYY-MM-DD */
    date: string | null;
    /** SEC transaction code as Google shows it ("AS" automatic sale, ...). */
    transactionCode: string | null;
    /** Google/TipRanks classification, e.g. "Uninformative sell". */
    signal: string | null;
    shares: number | null;
    value: number | null;
    currency: string | null;
    filingUrl: string | null;
  }>;
  congressTrades: Array<{
    member: string;
    chamber: string | null;
    party: string | null;
    district: string | null;
    /** "self" / "spouse" / "joint" ... */
    owner: string | null;
    /** "Buy" / "Sell" ... */
    type: string;
    /** Disclosure band, e.g. "$1,001 - $15,000". */
    amountRange: string | null;
    tradedOn: string;
    disclosedOn: string | null;
  }>;
  congressHolders: Array<{
    member: string;
    chamber: string | null;
    party: string | null;
    district: string | null;
    owner: string | null;
    assetType: string | null;
    year: number | null;
  }>;
}

/** Latest earnings-call material (Iaiw6c; files hosted by Quartr). */
export interface EarningsDocuments {
  symbol: string;
  exchange: string | null;
  fiscalYear: number;
  fiscalQuarter: number | null;
  /** Report/slide PDFs with Google's document type number. */
  reports: Array<{ url: string; type: number | null }>;
  audioUrl: string | null;
  /** JSON transcript of the call. */
  transcriptUrl: string | null;
}

/** Financial statement line items for one period (Pr8h2e). Values in `currency`. */
export interface StatementPeriod {
  fiscalYear: number;
  /** 1-4 for quarterly rows, null for annual rows. */
  fiscalQuarter: number | null;
  periodEnd: string | null;
  currency: string | null;
  income: {
    revenue: number | null;
    costOfRevenue: number | null;
    grossProfit: number | null;
    researchAndDevelopment: number | null;
    sellingGeneralAdministrative: number | null;
    operatingExpense: number | null;
    totalCostsAndExpenses: number | null;
    operatingIncome: number | null;
    otherIncome: number | null;
    pretaxIncome: number | null;
    incomeTax: number | null;
    effectiveTaxRatePercent: number | null;
    netIncome: number | null;
    netProfitMarginPercent: number | null;
    ebitda: number | null;
    eps: number | null;
    epsEstimate: number | null;
    epsSurprise: number | null;
    revenueEstimate: number | null;
    revenueSurprise: number | null;
  };
  balance: {
    cashAndEquivalents: number | null;
    shortTermInvestments: number | null;
    cashAndShortTermInvestments: number | null;
    totalCurrentAssets: number | null;
    totalAssets: number | null;
    totalCurrentLiabilities: number | null;
    totalLiabilities: number | null;
    longTermDebt: number | null;
    retainedEarnings: number | null;
    totalEquity: number | null;
    sharesOutstanding: number | null;
  };
  cashFlow: {
    operating: number | null;
    investing: number | null;
    financing: number | null;
    netChangeInCash: number | null;
    capitalExpenditure: number | null;
    dividendsPaid: number | null;
    freeCashFlow: number | null;
  };
  /** The untouched value vector, for fields not mapped above. */
  raw: unknown[];
}

export interface Statements {
  symbol: string;
  exchange: string | null;
  name: string;
  quarterly: StatementPeriod[];
  annual: StatementPeriod[];
}
