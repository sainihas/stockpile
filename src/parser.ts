import type { Quote, HQLocation, QuarterlyFinancial, MarketIndex } from "./types.js";

// ---------------------------------------------------------------------------
// Batchexecute response parsing
// ---------------------------------------------------------------------------

/**
 * Parse raw batchexecute response into per-callback results.
 */
export function parseRpcCallbacks(raw: string): Array<{ rpcId: string; data: any; index: string }> {
  const stripped = raw.replace(/^\)\]\}'\s*\n?/, "");
  const results: Array<{ rpcId: string; data: any; index: string }> = [];
  const lines = stripped.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^\d+$/.test(trimmed)) continue;

    let envelope: any;
    try {
      envelope = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (!Array.isArray(envelope)) continue;

    for (const entry of envelope) {
      if (!Array.isArray(entry)) continue;
      if (entry[0] === "wrb.fr" && typeof entry[1] === "string" && typeof entry[2] === "string") {
        try {
          const payload = JSON.parse(entry[2]);
          results.push({
            rpcId: entry[1],
            data: payload,
            index: str(entry[6]),
          });
        } catch {}
      }
    }
  }

  return results;
}

/**
 * Legacy: parse only HqGpWd payloads (backward compat).
 */
export function parseRpcResponse(raw: string): any[][] {
  return parseRpcCallbacks(raw)
    .filter(cb => cb.rpcId === "HqGpWd")
    .map(cb => cb.data)
    .filter(d => Array.isArray(d));
}

// ---------------------------------------------------------------------------
// Price data extraction (xh8wxf)
// ---------------------------------------------------------------------------

export interface PriceData {
  price: number;
  change: number;
  changePercent: number;
  previousClose: number;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  kgId: string;
  afterHoursPrice: number | null;
  afterHoursChange: number | null;
  afterHoursChangePercent: number | null;
}

/**
 * Extract real-time price data from xh8wxf RPC response.
 *
 * xh8wxf response layout (per ticker): data[0][0][0] =
 *   [0] KG ID          "/m/07zmbvf"
 *   [1] [symbol, exchange]  ["AAPL","NASDAQ"]
 *   [2] Company name   "Apple Inc"
 *   [3] Entity type    0=stock, 5=ETF
 *   [4] Currency       "USD"
 *   [5] [price, change, change_pct, ...]
 *   [7] prev_close
 *  [16] [after_hours_price, ah_change, ah_change_pct, ...] (null if market open)
 *  [17] [market_close_timestamp]
 *  [18] [after_hours_timestamp]
 */
export function extractXh8wxfPrice(data: any): PriceData | null {
  return priceFromTicker(data?.[0]?.[0]?.[0]);
}

/** Read PriceData from one ticker array (the layout documented above). */
function priceFromTicker(d: any): PriceData | null {
  if (!Array.isArray(d)) return null;
  const priceArr = d[5];  // [price, change, change_pct, ...]
  if (!Array.isArray(priceArr) || typeof priceArr[0] !== "number") return null;

  const ahArr = d[16];    // [ah_price, ah_change, ah_change_pct, ...] or null
  const change = num(priceArr[1], 0);

  return {
    price: priceArr[0],
    change,
    changePercent: num(priceArr[2], 0),
    previousClose: typeof d[7] === "number" ? d[7] : priceArr[0] - change,
    symbol: strOr(d[1]?.[0], ""),
    exchange: strOr(d[1]?.[1], ""),
    name: strOr(d[2], ""),
    currency: strOr(d[4], "USD"),
    kgId: strOr(d[0], ""),
    afterHoursPrice: numOrNull(ahArr?.[0]),
    afterHoursChange: numOrNull(ahArr?.[1]),
    afterHoursChangePercent: numOrNull(ahArr?.[2]),
  };
}

// ---------------------------------------------------------------------------
// Page scraping (legacy, for single-ticker fallback)
// ---------------------------------------------------------------------------

/**
 * Parse the Google Finance quote page HTML to extract price data and fundamentals.
 */
export function parseQuotePage(html: string): { price: PriceData | null; fundamentals: any[] | null } {
  const blocks = [...html.matchAll(AF_CALLBACK)].map(cb => cb[2].trim());
  return { price: extractPriceDataFromPage(html, blocks), fundamentals: extractFundamentalsFromPage(blocks) };
}

const AF_CALLBACK = /AF_initDataCallback\(\{[^}]*key:\s*'(ds:\d+)'[^}]*data:([\s\S]*?),\s*sideChannel:\s*\{\}\s*\}\);/g;

function findTickerArray(data: any, depth: number = 0): any[] | null {
  if (depth > 5 || !Array.isArray(data)) return null;

  if (data.length >= 8 &&
      Array.isArray(data[1]) && data[1].length === 2 &&
      typeof data[1][0] === "string" && typeof data[1][1] === "string" &&
      Array.isArray(data[5]) && data[5].length >= 3 &&
      typeof data[5][0] === "number") {
    return data;
  }

  for (const child of data) {
    const result = findTickerArray(child, depth + 1);
    if (result) return result;
  }

  return null;
}

function extractPriceDataFromPage(html: string, blocks: string[]): PriceData | null {
  for (const dataStr of blocks) {
    if (dataStr.length > 2000) continue;
    try {
      const parsed = JSON.parse(dataStr);
      if (!Array.isArray(parsed)) continue;
      const ticker = findTickerArray(parsed);
      if (ticker) return priceFromTicker(ticker);
    } catch {
      continue;
    }
  }

  const attrBlock = html.match(
    /data-entity-type="\d+"\s+data-exchange="([^"]+)"\s+data-currency-code="([^"]+)"\s+data-last-price="([^"]+)"/
  );
  if (attrBlock) {
    return {
      price: parseFloat(attrBlock[3]),
      change: 0,
      changePercent: 0,
      previousClose: parseFloat(attrBlock[3]),
      symbol: "",
      exchange: attrBlock[1],
      name: "",
      currency: attrBlock[2],
      kgId: "",
      afterHoursPrice: null,
      afterHoursChange: null,
      afterHoursChangePercent: null,
    };
  }

  return null;
}

function extractFundamentalsFromPage(blocks: string[]): any[] | null {
  for (const dataStr of blocks) {
    if (dataStr.length < 500 || dataStr.length > 10000) continue;

    try {
      const parsed = JSON.parse(dataStr);
      if (!Array.isArray(parsed)) continue;

      let innerArray: any[] | null = null;
      if (Array.isArray(parsed[0]) && Array.isArray(parsed[0][0])) {
        innerArray = parsed[0][0];
      } else if (Array.isArray(parsed[0])) {
        innerArray = parsed[0];
      }

      if (!innerArray || innerArray.length < 25) continue;

      if (typeof innerArray[0] === "string" &&
          (innerArray[0].startsWith("/m/") || innerArray[0].startsWith("/g/")) &&
          typeof innerArray[1] === "string" &&
          typeof innerArray[2] === "string" && innerArray[2].length > 50 &&
          typeof innerArray[7] === "number" && innerArray[7] > 1e6) {
        return innerArray;
      }
    } catch {
      continue;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Quote building
// ---------------------------------------------------------------------------

/**
 * A number from a primitive (number, numeric string, boolean), as Number() reads it.
 * Objects and arrays are never converted: Number() would call their own
 * toString/valueOf, which a hostile payload can make throw.
 */
function toNumber(val: unknown): number {
  const t = typeof val;
  return t === "number" || t === "string" || t === "boolean" ? Number(val) : NaN;
}

function num(val: any, fallback: number = 0): number {
  const n = toNumber(val);
  return Number.isFinite(n) ? n : fallback;
}

function numOrNull(val: any): number | null {
  const n = toNumber(val);
  return Number.isFinite(n) ? n : null;
}

function strOr(val: any, fallback: string): string {
  return typeof val === "string" ? val : fallback;
}

/** A string as is, a finite number as its decimal string, anything else `fallback` (never String() on an object). */
export function str(val: any, fallback: string = ""): string {
  if (typeof val === "string") return val;
  if (typeof val === "number" && Number.isFinite(val)) return String(val);
  return fallback;
}

function round(n: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

/**
 * Build a Quote from fundamentals array + price data.
 *
 * HqGpWd fundamentals array layout (72 elements):
 *   [0] KG ID            [1] name             [2] description (long)
 *   [3] [city,state,country,cc,address]        [4] [year,month,day] founded
 *   [5] CEO              [6] employees         [7] market_cap
 *   [8] prev_close       [9] open             [10] high
 *  [11] low             [12] 52w_high         [13] 52w_low
 *  [14] volume          [15] currency         [16] pe_ratio
 *  [17] dividend_yield  [18] avg_volume       [19] eps
 *  [20] beta            [21] shares_outstanding
 *  [23] currency2       [24] exchange         [71] sector
 */
export function buildQuote(
  fundamentals: any[] | null,
  priceInfo: PriceData | null,
  symbolFallback: string,
  exchangeFallback: string,
): Quote {
  const price = priceInfo?.price ?? 0;
  const change = priceInfo?.change ?? 0;
  const changePercent = priceInfo?.changePercent ?? 0;
  const previousClose = priceInfo?.previousClose ?? (fundamentals ? num(fundamentals[8]) : 0);

  // Fundamentals shorter than 25 slots are ignored; every slot then reads as missing.
  const full = Array.isArray(fundamentals) && fundamentals.length >= 25;
  const f: any[] = full ? fundamentals! : [];

  let hq: HQLocation | null = null;
  if (Array.isArray(f[3]) && f[3].length >= 4) {
    hq = {
      city: str(f[3][0]),
      state: str(f[3][1]),
      country: str(f[3][2]),
      countryCode: str(f[3][3]),
      address: str(f[3][4]),
    };
  }

  let founded: string | null = null;
  const y = Array.isArray(f[4]) && f[4][0] ? str(f[4][0]) : "";
  if (y) {
    const part = (v: any) => (v && str(v) ? str(v).padStart(2, "0") : "01");
    founded = `${y}-${part(f[4][1])}-${part(f[4][2])}`;
  }

  const peRatio = numOrNull(f[16]);
  const eps = numOrNull(f[19]);
  const beta = numOrNull(f[20]);

  return {
    symbol: (priceInfo?.symbol || symbolFallback).toUpperCase(),
    name: priceInfo?.name || str(f[1]),
    description: str(f[2]),
    price: round(full ? price || num(f[8]) : price, 2),
    open: round(num(f[9]), 2),
    high: round(num(f[10]), 2),
    low: round(num(f[11]), 2),
    previousClose: round(full ? previousClose || num(f[8]) : previousClose, 2),
    change: round(change, 2),
    changePercent: round(changePercent, 2),
    marketCap: num(f[7]),
    peRatio: peRatio !== null ? round(peRatio, 2) : null,
    eps: eps !== null ? round(eps, 2) : null,
    beta: beta !== null ? round(beta, 2) : null,
    dividendYield: numOrNull(f[17]),
    volume: num(f[14]),
    avgVolume: num(f[18]),
    high52: round(num(f[12]), 2),
    low52: round(num(f[13]), 2),
    sharesOutstanding: num(f[21]),
    currency: str(f[15]) || str(f[23]) || priceInfo?.currency || "USD",
    exchange: priceInfo?.exchange || str(f[24]) || exchangeFallback,
    ceo: str(f[5]) || null,
    employees: numOrNull(f[6]),
    hq,
    // Key order as before: sector then founded with fundamentals, founded then sector without.
    ...(full
      ? { sector: f.length > 71 && typeof f[71] === "string" ? f[71] : null, founded }
      : { founded, sector: null }),
    kgId: priceInfo?.kgId || str(f[0]) || null,
    afterHoursPrice: priceInfo?.afterHoursPrice ?? null,
    afterHoursChange: priceInfo?.afterHoursChange ?? null,
    afterHoursChangePercent: priceInfo?.afterHoursChangePercent ?? null,
  };
}

/**
 * Build a Quote from RPC fundamentals data alone (legacy, for HqGpWd-only mode).
 */
export function buildQuoteFromRpc(data: any[], symbol: string, exchange: string): Quote {
  let q: any[];
  if (Array.isArray(data) && Array.isArray(data[0]) && Array.isArray(data[0][0])) {
    q = data[0][0];
  } else if (Array.isArray(data) && Array.isArray(data[0])) {
    q = data[0];
  } else {
    q = data;
  }

  return buildQuote(q, null, symbol, exchange);
}

// ---------------------------------------------------------------------------
// Financials extraction (Pr8h2e)
// ---------------------------------------------------------------------------

/**
 * Extract quarterly financials from Pr8h2e RPC response.
 *
 * Each quarter: [year, quarter_num, [current_period], [prior_year_period]].
 * Per-period slots read here (full map: docs/financials.md):
 *   [0] revenue   [1] net income   [2] diluted EPS   [3] net profit margin %
 *   [4] operating income   [7] cost of revenue   [23] total assets
 *  [25] total equity   [27] shares outstanding   [31] free cash flow
 * grossProfit and operatingMargin are derived from these slots; peRatio is
 * always null (P/E needs a share price, which statements do not carry).
 */
export function extractFinancials(data: any): QuarterlyFinancial[] {
  const results: QuarterlyFinancial[] = [];
  const quarters = data?.[0]?.[0]?.[0];
  if (!Array.isArray(quarters)) return results;

  for (const q of quarters) {
    if (!Array.isArray(q)) continue;
    const cur = q[2];
    const prior = q[3];
    if (!cur) continue;

    const revenue = numOrNull(cur[0]);
    const operatingIncome = numOrNull(cur[4]);
    const costOfRevenue = numOrNull(cur[7]);
    results.push({
      year: q[0],
      quarter: q[1],
      revenue,
      netIncome: numOrNull(cur[1]),
      eps: numOrNull(cur[2]),
      peRatio: null,
      operatingIncome,
      grossProfit: revenue !== null && costOfRevenue !== null ? revenue - costOfRevenue : null,
      totalAssets: numOrNull(cur[23]),
      totalEquity: numOrNull(cur[25]),
      sharesOutstanding: numOrNull(cur[27]),
      fcf: numOrNull(cur[31]),
      profitMargin: numOrNull(cur[3]),
      operatingMargin: revenue !== null && revenue !== 0 && operatingIncome !== null ? (operatingIncome / revenue) * 100 : null,
      priorYear: prior
        ? {
            revenue: numOrNull(prior[0]),
            netIncome: numOrNull(prior[1]),
            eps: numOrNull(prior[2]),
          }
        : null,
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// Indices extraction (Xhdx2e)
// ---------------------------------------------------------------------------

/**
 * Extract market indices from Xhdx2e RPC response.
 */
export function extractIndices(data: any): MarketIndex[] {
  const results: MarketIndex[] = [];
  const indices = data?.[0]?.[0]?.[1];
  if (!Array.isArray(indices)) return results;

  for (const idx of indices) {
    const d = idx?.[1]?.[0];
    if (!Array.isArray(d)) continue;

    const priceArr = d[5];
    results.push({
      // Only strings are accepted; anything else reads as missing, as in priceFromTicker.
      symbol: strOr(d[1]?.[0], ""),
      exchange: strOr(d[1]?.[1], ""),
      name: strOr(d[2], ""),
      price: numOrNull(priceArr?.[0]) ?? 0,
      change: numOrNull(priceArr?.[1]) ?? 0,
      changePercent: numOrNull(priceArr?.[2]) ?? 0,
      previousClose: numOrNull(d[7]) ?? 0,
    });
  }

  return results;
}
