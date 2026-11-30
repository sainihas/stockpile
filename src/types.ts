/**
 * A stock quote returned by the Google Finance RPC.
 */
export interface Quote {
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
  ceo: string | null;
  employees: number | null;
  hq: HQLocation | null;
  founded: string | null;
  sector: string | null;
  kgId: string | null;
  afterHoursPrice: number | null;
  afterHoursChange: number | null;
  afterHoursChangePercent: number | null;
}

export interface HQLocation {
  city: string;
  state: string;
  country: string;
  countryCode: string;
  address: string;
}

/**
 * Quarterly financial data from Google Finance.
 */
export interface QuarterlyFinancial {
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

/**
 * Market index data.
 */
export interface MarketIndex {
  symbol: string;
  exchange: string;
  name: string;
  price: number;
  change: number;
  changePercent: number;
  previousClose: number;
}

/**
 * Ticker input — either a plain string like "AAPL" or an object with explicit exchange.
 */
export type TickerInput = string | { symbol: string; exchange: string };

/**
 * Options for quote and batchQuote calls.
 */
export interface QuoteOptions {
  /** Request timeout in milliseconds. Default: 10000 */
  timeout?: number;
  /** Custom User-Agent header. */
  userAgent?: string;
}

/**
 * Internal resolved ticker with symbol and exchange.
 */
export interface ResolvedTicker {
  symbol: string;
  exchange: string;
}
