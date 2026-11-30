/**
 * Pure parsers for FinHubUi RPC payloads. Each takes the decoded JSON payload
 * of one call and returns typed data; none of them throw on odd shapes (they
 * skip rows they cannot read). Index paths are documented in docs/endpoints.md.
 */
import type {
  AnalystRating,
  AnalystRatings,
  Candle,
  ChartPoint,
  ChartSeries,
  ChartWindow,
  EarningsCalendarEntry,
  EarningsEvent,
  EconomicEvent,
  IpoEntry,
  MarketMovers,
  MarketOverview,
  MarketRegion,
  MarketSummaryItem,
  NewsArticle,
  PriceSnapshot,
  Profile,
  SectorPerformance,
  StatementPeriod,
  Statements,
  InsiderActivity,
  EarningsDocuments,
} from "./hub-types.js";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/**
 * Highest field number accepted from a sparse JSPB object. Real messages here
 * stay below ~110; the bound keeps a hostile `{"999999999":1}` from producing
 * an array of a billion holes that would then be serialised as nulls.
 */
export const MAX_JSPB_FIELD = 1_000;

/**
 * Normalise a JSPB message that may arrive as an array or as a sparse object
 * (`{"9":123,"17":"USD"}`, keys are 1-based field numbers). A trailing
 * extension object on an array is merged in the same way.
 */
export function jspb(v: unknown): any[] {
  if (Array.isArray(v)) {
    const last = v[v.length - 1];
    if (last && typeof last === "object" && !Array.isArray(last)) {
      const out = v.slice(0, -1);
      for (const [k, val] of Object.entries(last)) {
        const i = Number(k) - 1;
        if (Number.isInteger(i) && i >= 0 && i < MAX_JSPB_FIELD && out[i] == null) out[i] = val;
      }
      return out;
    }
    return v;
  }
  if (v && typeof v === "object") {
    const out: any[] = [];
    for (const [k, val] of Object.entries(v)) {
      const i = Number(k) - 1;
      if (Number.isInteger(i) && i >= 0 && i < MAX_JSPB_FIELD) out[i] = val;
    }
    return out;
  }
  return [];
}

/** `[2026,9,26]` -> "2026-09-26". */
export function ymd(v: unknown): string | null {
  const a = arr(v);
  const y = num(a[0]);
  if (y === null) return null;
  const m = num(a[1]) ?? 1;
  const d = num(a[2]) ?? 1;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Google's date-time tuple `[y,m,d,h,min,s,nanos?,[utcOffsetSeconds]]` ->
 * ISO string with offset and Unix milliseconds.
 */
export function dateTime(v: unknown): { time: string; timestamp: number } | null {
  const a = arr(v);
  const y = num(a[0]), mo = num(a[1]), d = num(a[2]);
  if (y === null || mo === null || d === null) return null;
  const h = num(a[3]) ?? 0;
  const mi = num(a[4]) ?? 0;
  const s = num(a[5]) ?? 0;
  const off = num(arr(a[7])[0]) ?? 0;
  const p = (n: number, w = 2) => String(Math.trunc(n)).padStart(w, "0");
  const sign = off < 0 ? "-" : "+";
  const ao = Math.abs(off);
  const time = `${p(y, 4)}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:${p(s)}${sign}${p(ao / 3600)}:${p((ao % 3600) / 60)}`;
  const timestamp = Date.UTC(y, mo - 1, d, h, mi, s) - off * 1000;
  if (!Number.isFinite(timestamp)) return null;
  return { time, timestamp };
}

/** First element of a `[seconds]` timestamp wrapper. */
const ts = (v: unknown): number | null => num(arr(v)[0]);

// ---------------------------------------------------------------------------
// Price snapshot (gCvqoe row; also embedded in movers, related, indices)
// ---------------------------------------------------------------------------

/**
 * Parse the 27-field quote row used across FinHubUi:
 *  [0] kgId [1] [sym,exch] [2] name [3] kind [4] currency
 *  [5] [price,change,pct,...] [7] previousClose [9] country
 *  [11] [updatedAt] [12] timezone [16] [extPrice,extChange,extPct] [21] "SYM:EXCH"
 *  Pairs: [1] null, [15] [base, quote, baseName, quoteName, kg, kg, 1 fx|2 crypto],
 *  [21] "BASE-QUOTE".
 */
export function parseSnapshot(row: unknown): PriceSnapshot | null {
  const r = arr(row);
  if (r.length < 8) return null;
  const id = arr(r[1]);
  const p = arr(r[5]);
  const ext = arr(r[16]);
  const pairTicker = typeof r[21] === "string" && r[21].includes("-") && !r[21].includes(":") ? r[21] : null;
  let symbol = str(id[0]);
  let exchange = str(id[1]);
  let quote: string | null = null;
  const pairInfo = arr(r[15]);
  if (!symbol && typeof pairInfo[0] === "string" && typeof pairInfo[1] === "string") {
    symbol = pairInfo[0];
    quote = pairInfo[1];
    exchange = null;
  } else if (!symbol && pairTicker) {
    const [b, q] = pairTicker.split("-");
    symbol = b;
    quote = q ?? null;
    exchange = null;
  }
  if (!symbol) return null;
  return {
    symbol,
    exchange,
    quote,
    name: str(r[2]) ?? "",
    kind: num(r[3]),
    currency: str(r[4]),
    price: num(p[0]),
    change: num(p[1]),
    changePercent: num(p[2]),
    previousClose: num(r[7]),
    extendedPrice: num(ext[0]),
    extendedChange: num(ext[1]),
    extendedChangePercent: num(ext[2]),
    updatedAt: ts(r[11]),
    timezone: str(r[12]),
    country: str(r[9]),
    kgId: str(r[0]),
  };
}

/** gCvqoe: `[[[[row]],...]]` -> one snapshot per requested instrument. */
export function parseSnapshots(data: unknown): PriceSnapshot[] {
  const out: PriceSnapshot[] = [];
  for (const wrap of arr(arr(data)[0])) {
    const s = parseSnapshot(arr(wrap)[0]);
    if (s) out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Charts (c2u4wc)
// ---------------------------------------------------------------------------

export const CHART_WINDOWS: Record<ChartWindow, number> = {
  "1D": 1,
  "5D": 2,
  "1M": 3,
  "6M": 4,
  YTD: 5,
  "1Y": 6,
  "5Y": 7,
  MAX: 8,
};

/**
 * c2u4wc payload: `[[series, ...]]`, one series per requested instrument:
 *  [0] [sym,exch] (null for currency/crypto pairs) [1] kgId [2] currency
 *  [3] [[sessionMeta, candles|null, points|candles]]
 *  [5] utcOffsetSeconds [6] previousClose [7] name [8] intervalSeconds
 * Line points: [dateTime, [price, change, changeRatio, ...], volume?]
 * Candles (request flag at arg index 7): [open, close, high, low, isoTime, volume]
 */
export function parseChart(
  data: unknown,
  window: ChartWindow,
  refs: Array<{ symbol: string; exchange: string | null; quote: string | null }> = [],
): ChartSeries[] {
  const out: ChartSeries[] = [];
  // Google drops instruments it does not know, so a series' position only
  // identifies it when every requested instrument came back.
  const series = arr(arr(data)[0]);
  const positional = series.length === refs.length;
  series.forEach((raw: unknown, i: number) => {
    if (!Array.isArray(raw)) return;
    const s = raw;
    const name = str(s[7]) ?? "";
    // Listed instruments echo [sym, exch] at [0]; pairs send null there.
    const id = arr(s[0]);
    let symbol = str(id[0]);
    let exchange = str(id[1]);
    let quote: string | null = null;
    if (!symbol) {
      const ref =
        (positional ? refs[i] : undefined) ??
        refs.find((r) => r.quote !== null && name.includes(`${r.symbol} / ${r.quote}`));
      if (!ref || ref.quote === null) return;
      symbol = ref.symbol;
      exchange = null;
      quote = ref.quote;
    }
    const body = arr(arr(s[3])[0]);
    const rows = arr(body[2] ?? body[1]);
    const points: ChartPoint[] = [];
    let candles: Candle[] | null = null;
    for (const row of rows) {
      const r: any[] = arr(row);
      if (typeof r[4] === "string") {
        // candle
        const t = Date.parse(r[4]);
        const o = num(r[0]), c = num(r[1]), h = num(r[2]), l = num(r[3]);
        if (o === null || c === null || h === null || l === null || Number.isNaN(t)) continue;
        (candles ??= []).push({ time: r[4], timestamp: t, open: o, close: c, high: h, low: l, volume: num(r[5]) });
        continue;
      }
      const dt = dateTime(r[0]);
      const v = arr(r[1]);
      const price = num(v[0]);
      if (!dt || price === null) continue;
      points.push({ ...dt, price, change: num(v[1]), changeRatio: num(v[2]), volume: num(r[2]) });
    }
    out.push({
      symbol,
      exchange,
      quote,
      name,
      currency: str(s[2]),
      window,
      intervalSeconds: num(s[8]),
      previousClose: num(s[6]),
      utcOffsetSeconds: num(s[5]),
      points,
      candles,
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Profile (JL8oKc)
// ---------------------------------------------------------------------------

function currencyInfo(v: unknown): { code: string; name: string; description: string } | null {
  const a = arr(v);
  if (typeof a[0] !== "string") return null;
  return { code: a[0], name: str(a[1]) ?? "", description: str(a[2]) ?? "" };
}

/**
 * JL8oKc payload `[[row]]`. Fields 0-24 are the long-known HqGpWd layout
 * (see parser.ts buildQuote); newer ones: [29] website? [30] wikipedia URL,
 * [44]/[45] base/quote currency info for pairs, [70] ex-dividend date,
 * [71] sector, [78] industry.
 */
export function parseProfile(data: unknown, ref: { symbol: string; exchange: string | null; quote: string | null }): Profile | null {
  const f = arr(arr(arr(data)[0])[0]);
  if (f.length < 10) return null;
  const hq = arr(f[3]);
  const founded = arr(f[4]);
  let foundedStr: string | null = null;
  if (typeof founded[0] === "number") {
    foundedStr = String(founded[0]);
    if (typeof founded[1] === "number") foundedStr += `-${String(founded[1]).padStart(2, "0")}`;
    if (typeof founded[2] === "number") foundedStr += `-${String(founded[2]).padStart(2, "0")}`;
  }
  const site = str(f[29]);
  return {
    symbol: ref.symbol,
    exchange: ref.exchange ?? str(f[24]),
    quote: ref.quote,
    name: str(f[1]) ?? "",
    description: str(f[2]) ?? "",
    kgId: str(f[0]),
    ceo: str(f[5]),
    employees: num(f[6]),
    founded: foundedStr,
    headquarters:
      hq.length >= 4
        ? {
            city: str(hq[0]) ?? "",
            state: str(hq[1]) ?? "",
            country: str(hq[2]) ?? "",
            countryCode: str(hq[3]) ?? "",
            address: str(hq[4]) ?? "",
          }
        : null,
    website: site && /^https?:/.test(site) ? site : null,
    wikipediaUrl: str(f[30]),
    sector: str(f[71]),
    industry: str(f[78]),
    marketCap: num(f[7]),
    previousClose: num(f[8]),
    open: num(f[9]),
    high: num(f[10]),
    low: num(f[11]),
    high52: num(f[12]),
    low52: num(f[13]),
    volume: num(f[14]),
    avgVolume: num(f[18]),
    peRatio: num(f[16]),
    dividendYield: num(f[17]),
    eps: num(f[19]),
    beta: num(f[20]),
    sharesOutstanding: num(f[21]),
    currency: str(f[15]) ?? str(f[23]),
    exDividendDate: ymd(f[70]),
    baseCurrency: currencyInfo(f[44]),
    quoteCurrency: currencyInfo(f[45]),
  };
}

// ---------------------------------------------------------------------------
// News (kA4MVd, MlXU3e)
// ---------------------------------------------------------------------------

/**
 * kA4MVd payload `[[article...], kind]`; article:
 *  [0] url [1] title [2] source [3] thumbnail [4] publishedAt (s)
 *  [7] favicon [9] [kgId...] [16] snippet
 */
export function parseNews(data: unknown): NewsArticle[] {
  const out: NewsArticle[] = [];
  for (const a of arr(arr(data)[0])) {
    const r = arr(a);
    const url = str(r[0]);
    const title = str(r[1]);
    if (!url || !title) continue;
    out.push({
      title,
      url,
      source: str(r[2]) ?? "",
      publishedAt: num(r[4]),
      snippet: str(r[16]),
      thumbnail: str(r[3]) || null,
      favicon: str(r[7]),
      kgIds: arr(r[9]).filter((x): x is string => typeof x === "string"),
    });
  }
  return out;
}

/**
 * MlXU3e payload `[[headline...]]`; headline:
 *  [0] title [1] snippet [2] [publishedAt] [4] url [5] source [6] favicon
 */
export function parseHeadlines(data: unknown): NewsArticle[] {
  const out: NewsArticle[] = [];
  for (const a of arr(arr(data)[0])) {
    const r = arr(a);
    const title = str(r[0]);
    const url = str(r[4]);
    if (!title || !url) continue;
    out.push({
      title: title.trim(),
      url,
      source: str(r[5]) ?? "",
      publishedAt: ts(r[2]),
      snippet: str(r[1])?.trim() || null,
      thumbnail: null,
      favicon: str(r[6]),
      kgIds: [],
    });
  }
  return out;
}

/**
 * HacE5d payload `[[item...]]`; item: [0] headline [1] summary
 * [2] [[url, title, source, ...], ...] sources.
 */
export function parseMarketSummary(data: unknown): MarketSummaryItem[] {
  const out: MarketSummaryItem[] = [];
  for (const it of arr(arr(data)[0])) {
    const r = arr(it);
    const headline = str(r[0]);
    if (!headline) continue;
    out.push({
      headline,
      summary: str(r[1]) ?? "",
      sources: arr(r[2])
        .map((s) => arr(s))
        .filter((s) => typeof s[0] === "string")
        .map((s) => ({ url: s[0] as string, title: str(s[1]) ?? "", source: str(s[2]) ?? "" })),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Analyst ratings (YTM9q)
// ---------------------------------------------------------------------------

/**
 * YTM9q payload `[summary, [rating...]]`.
 * summary: [0] name [1] currency [2] low [3] high [4] average [5] upside%
 *          [6] analysts [7] consensus [8] buy [9] hold [10] sell
 * rating:  [1] analyst [2] firm [3] rating [4] date [5] url [7] rank
 *          [9] successRate [10] avgReturn% [16] title [19] priceTarget
 *          [21] currency [27] action
 */
export function parseAnalystRatings(data: unknown): AnalystRatings | null {
  const d = arr(data);
  const s = arr(d[0]);
  if (s.length === 0) return null;
  const ratings: AnalystRating[] = [];
  for (const x of arr(d[1])) {
    const r = arr(x);
    if (typeof r[1] !== "string") continue;
    const target = num(r[19]);
    ratings.push({
      analyst: r[1],
      firm: str(r[2]) ?? "",
      rating: str(r[3]) ?? "",
      date: str(r[4]) ?? "",
      priceTarget: target && target > 0 ? target : null,
      currency: str(r[21]) || null,
      action: str(r[27]),
      title: str(r[16]),
      url: str(r[5]),
      rank: num(r[7]),
      successRate: num(r[9]),
      averageReturnPercent: num(r[10]),
    });
  }
  return {
    name: str(s[0]) ?? "",
    currency: str(s[1]) || null,
    consensus: str(s[7]) || null,
    priceTargetLow: num(s[2]),
    priceTargetHigh: num(s[3]),
    priceTargetAverage: num(s[4]),
    upsidePercent: num(s[5]),
    analystCount: num(s[6]),
    buy: num(s[8]),
    hold: num(s[9]),
    sell: num(s[10]),
    ratings,
  };
}

// ---------------------------------------------------------------------------
// Earnings (XxQsbd, RmdyKd)
// ---------------------------------------------------------------------------

/**
 * Earnings row: [0] kgId [1] [sym,exch] [2] name [3] fiscalYear [4] fiscalQuarter
 *  [9] values (array or sparse object): [0] revenue [2] eps [8] revenueEstimate
 *      [10] epsEstimate [11] revenueSurprise [12] epsSurprise [16] currency [17] periodEnd
 *  [10] state (5 past, 2 latest, 4 scheduled, 0 unscheduled) [11] [reportedAt]
 */
export function parseEarningsRow(row: unknown): EarningsEvent | null {
  const r = arr(row);
  const id = arr(r[1]);
  if (typeof id[0] !== "string" || typeof r[3] !== "number") return null;
  const v = jspb(r[9]);
  const state = num(r[10]);
  const reportedAt = ts(r[11]);
  const revenue = num(v[0]);
  const eps = num(v[2]);
  return {
    symbol: id[0],
    exchange: str(id[1]),
    name: str(r[2]) ?? "",
    fiscalYear: r[3],
    fiscalQuarter: num(r[4]) ?? 0,
    periodEnd: ymd(v[17]),
    reportedAt,
    currency: str(v[16]),
    revenue,
    revenueEstimate: num(v[8]),
    revenueSurprise: num(v[11]),
    eps,
    epsEstimate: num(v[10]),
    epsSurprise: num(v[12]),
    reported: state === 5 || state === 2 || revenue !== null || eps !== null,
  };
}

/** XxQsbd payload `[[row...]]`, newest first as Google sends it. */
export function parseEarnings(data: unknown): EarningsEvent[] {
  return arr(arr(data)[0]).map(parseEarningsRow).filter((e): e is EarningsEvent => e !== null);
}

/** RmdyKd payload `[[[ [sym,exch], [y,m,d], title, earningsRow, seq ]...]]`. */
export function parseEarningsCalendar(data: unknown): EarningsCalendarEntry[] {
  const out: EarningsCalendarEntry[] = [];
  for (const x of arr(arr(data)[0])) {
    const r = arr(x);
    const e = parseEarningsRow(r[3]);
    const date = ymd(r[1]);
    if (!e || !date) continue;
    out.push({ ...e, date, title: str(r[2]) ?? "" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// IPO calendar (JaAyed)
// ---------------------------------------------------------------------------

/**
 * JaAyed payload `[[ipo...], ...]`; ipo:
 *  [1] [sym,exch] [2] name [3] description [4] industry [6] state
 *  [10] ipoDate [15] filedDate [16] secUrl [17] currency [18] ipoPrice
 *  [19] currentPrice [20] return% [21]/[22] price range [23] sharesOffered
 *  [24] dealSize [25] marketCap [26] sharesOutstanding [33] underwriters
 *  [34] coManagers [37] lockupExpiration
 */
export function parseIpos(data: unknown): IpoEntry[] {
  const out: IpoEntry[] = [];
  for (const x of arr(arr(data)[0])) {
    const r = arr(x);
    const id = arr(r[1]);
    if (typeof r[2] !== "string") continue;
    const strs = (v: unknown) => arr(v).filter((s): s is string => typeof s === "string");
    out.push({
      symbol: str(id[0]) ?? "",
      exchange: str(id[1]),
      name: r[2],
      description: str(r[3]),
      industry: str(r[4]),
      state: str(r[6]),
      ipoDate: ymd(r[10]) ?? ymd(r[14]),
      filedDate: ymd(r[15]),
      secFilingUrl: str(r[16]),
      currency: str(r[17]),
      ipoPrice: num(r[18]),
      currentPrice: num(r[19]),
      returnPercent: num(r[20]),
      priceRangeLow: num(r[21]),
      priceRangeHigh: num(r[22]),
      sharesOffered: num(r[23]),
      dealSize: num(r[24]),
      marketCap: num(r[25]),
      sharesOutstanding: num(r[26]),
      underwriters: strs(r[33]),
      coManagers: strs(r[34]),
      lockupExpiration: ymd(r[37]),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Economic calendar (DZemZd)
// ---------------------------------------------------------------------------

/**
 * DZemZd payload `[[event...], ...]`; event:
 *  [0] id [1] [scheduledAt] [2] [countries] [3] name [5] [periodEnd]
 *  [7] actual [9] previous [8] forecast? [21] [[ [at], [period], null, actual ] ...] history
 */
export function parseEconomicCalendar(data: unknown): EconomicEvent[] {
  const out: EconomicEvent[] = [];
  for (const x of arr(arr(data)[0])) {
    const r = arr(x);
    if (typeof r[0] !== "string" || typeof r[3] !== "string") continue;
    out.push({
      id: r[0],
      name: r[3],
      countries: arr(r[2]).filter((c): c is string => typeof c === "string"),
      scheduledAt: ts(r[1]),
      periodEnd: ts(r[5]),
      actual: num(r[7]),
      forecast: num(r[8]),
      previous: num(r[9]),
      history: arr(r[21]).map((h) => {
        const a = arr(h);
        return { scheduledAt: ts(a[0]), periodEnd: ts(a[1]), actual: num(a[3]) };
      }),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Markets: movers (YtbmEe), regional indices (hgueg), sectors (vNewwe), related (SICF5d)
// ---------------------------------------------------------------------------

/** YtbmEe payload `[gainers, losers, mostActive]`, each `[[[row]]...]`. */
export function parseMovers(data: unknown): MarketMovers {
  const group = (g: unknown) =>
    arr(g)
      .map((w) => parseSnapshot(arr(arr(w)[0])[0]))
      .filter((s): s is PriceSnapshot => s !== null);
  const d = arr(data);
  return { gainers: group(d[0]), losers: group(d[1]), mostActive: group(d[2]) };
}

/** hgueg group ids -> region names. */
export const MARKET_GROUPS: Record<number, MarketRegion> = {
  6: "americas",
  2: "europe",
  3: "asia",
  9: "latam",
  4: "currencies",
  5: "crypto",
  7: "futures",
};

/**
 * hgueg payload `[[[groupId, [[null, [row], label, sparkline?]...]]...]]`.
 * Currency and crypto groups carry the quote row at entry[1][0] too.
 */
export function parseMarketOverview(data: unknown): MarketOverview {
  const out: MarketOverview = {};
  for (const g of arr(arr(data)[0])) {
    const groupId = num(arr(g)[0]);
    const region = groupId === null ? undefined : MARKET_GROUPS[groupId];
    if (!region) continue;
    const rows: PriceSnapshot[] = [];
    for (const e of arr(arr(g)[1])) {
      const s = parseSnapshot(arr(arr(e)[1])[0]);
      if (s) rows.push(s);
    }
    out[region] = rows;
  }
  return out;
}

/**
 * Watchlist-style row (dlNq8b, vNewwe):
 *  [0] [null,[sym,exch]] [2] open [3] kgId [4] low [5] high [6] price [8] change
 *  [10] change% [12] currency [13] "SYM:EXCH" [14] name [15] previousClose
 *  [16] marketCap [17] volume [18] sector [19] snapshot row
 */
export function parseSectors(data: unknown): SectorPerformance[] {
  const out: SectorPerformance[] = [];
  for (const g of arr(arr(data)[0])) {
    for (const x of arr(arr(g)[3])) {
      const r = arr(x);
      const id = arr(arr(r[0])[1]);
      if (typeof id[0] !== "string") continue;
      out.push({
        symbol: id[0],
        exchange: str(id[1]),
        name: str(r[14]) ?? "",
        price: num(r[6]),
        change: num(r[8]),
        changePercent: num(r[10]),
        previousClose: num(r[15]),
      });
    }
  }
  return out;
}

/** SICF5d payload `[wrapped, [row...]]` ("people also search for"). */
export function parseRelated(data: unknown): PriceSnapshot[] {
  const d = arr(data);
  const flat = arr(d[1]).map(parseSnapshot).filter((s): s is PriceSnapshot => s !== null);
  if (flat.length) return flat;
  return arr(d[0])
    .map((w) => parseSnapshot(arr(w)[0]))
    .filter((s): s is PriceSnapshot => s !== null);
}

// ---------------------------------------------------------------------------
// Financial statements (Pr8h2e)
// ---------------------------------------------------------------------------

/**
 * Map one Pr8h2e value vector (106 fields) to statement line items.
 * Index map (verified against Apple's 10-Q for the quarter ending 2025-03-29):
 *  0 revenue, 1 netIncome, 2 eps, 3 netProfitMargin%, 4 operatingIncome,
 *  5 netChangeInCash, 7 costOfRevenue, 8 revenueEstimate, 10 epsEstimate,
 *  11 revenueSurprise, 12 epsSurprise, 16 currency, 17 periodEnd,
 *  19 totalCostsAndExpenses, 20 ebitda, 21 effectiveTaxRate%,
 *  22 cash+short-term investments, 23 totalAssets, 24 totalCurrentAssets,
 *  25 totalEquity, 26 totalLiabilities, 27 sharesOutstanding, 28 cfo,
 *  29 cfi, 30 cff, 31 freeCashFlow, 36 totalCurrentLiabilities,
 *  37 cashAndEquivalents, 38 operatingExpense, 39 R&D, 40 SG&A,
 *  43 otherIncome, 48 pretaxIncome, 50 incomeTax, 56 shortTermInvestments,
 *  74 longTermDebt, 81 retainedEarnings, 100 dividendsPaid,
 *  103 capitalExpenditure, 104 grossProfit, 105 costOfRevenue
 */
export function parseStatementPeriod(
  fiscalYear: number,
  fiscalQuarter: number | null,
  values: unknown,
): StatementPeriod {
  const v = jspb(values);
  const n = (i: number) => num(v[i]);
  const costOfRevenue = n(7) ?? n(105);
  return {
    fiscalYear,
    fiscalQuarter,
    periodEnd: ymd(v[17]),
    currency: str(v[16]),
    income: {
      revenue: n(0),
      costOfRevenue,
      // Without a cost of revenue (banks) Google's slot 104 just repeats
      // revenue; report no gross profit, as financials() does.
      grossProfit: costOfRevenue === null ? null : n(104),
      researchAndDevelopment: n(39),
      sellingGeneralAdministrative: n(40),
      operatingExpense: n(38),
      totalCostsAndExpenses: n(19),
      operatingIncome: n(4),
      otherIncome: n(43),
      pretaxIncome: n(48),
      incomeTax: n(50),
      effectiveTaxRatePercent: n(21),
      netIncome: n(1),
      netProfitMarginPercent: n(3),
      ebitda: n(20),
      eps: n(2),
      epsEstimate: n(10),
      epsSurprise: n(12),
      revenueEstimate: n(8),
      revenueSurprise: n(11),
    },
    balance: {
      cashAndEquivalents: n(37),
      shortTermInvestments: n(56),
      cashAndShortTermInvestments: n(22),
      totalCurrentAssets: n(24),
      totalAssets: n(23),
      totalCurrentLiabilities: n(36),
      totalLiabilities: n(26),
      longTermDebt: n(74),
      retainedEarnings: n(81),
      totalEquity: n(25),
      sharesOutstanding: n(27),
    },
    cashFlow: {
      operating: n(28),
      investing: n(29),
      financing: n(30),
      netChangeInCash: n(5),
      capitalExpenditure: n(103),
      dividendsPaid: n(100),
      freeCashFlow: n(31),
    },
    raw: v,
  };
}

/**
 * Pr8h2e payload `[[[quarterly, annual, null, null, null, kgId, name, [sym,exch]]]]`.
 * quarterly rows: [year, quarter, values, priorYearValues]; annual rows: [year, values, prior].
 */
export function parseStatements(data: unknown): Statements | null {
  const d = arr(arr(arr(data)[0])[0]);
  if (d.length === 0) return null;
  const id = arr(d[7]);
  const quarterly: StatementPeriod[] = [];
  for (const q of arr(d[0])) {
    const r = arr(q);
    if (typeof r[0] !== "number" || r[2] == null) continue;
    quarterly.push(parseStatementPeriod(r[0], num(r[1]), r[2]));
  }
  const annual: StatementPeriod[] = [];
  for (const a of arr(d[1])) {
    const r = arr(a);
    if (typeof r[0] !== "number" || r[1] == null) continue;
    annual.push(parseStatementPeriod(r[0], null, r[1]));
  }
  return {
    symbol: str(id[0]) ?? "",
    exchange: str(id[1]),
    name: str(d[6]) ?? "",
    quarterly,
    annual,
  };
}

// ---------------------------------------------------------------------------
// Insider and congressional trading (K5Y6Xb)
// ---------------------------------------------------------------------------

/**
 * K5Y6Xb payload:
 *  [0] congress holders: [id, owner, ticker, assetType, ticker, year, ..., name(9), ..., chamber(14), party(15), district(16)]
 *  [1] congress trades:  [id, date, ticker, type, amountRange, disclosedDate, fullName, name, chamber, party, district, owner]
 *  [4] insider trades:   [[sym,exch], null, name, null, title, "", rank, signal, code, [y,m,d], value, shares, currency, form4Url]
 *  [6]-[8] opaque page tokens for the three lists.
 */
export function parseInsiderActivity(data: unknown): InsiderActivity {
  const d = arr(data);
  const s = (v: unknown) => str(v) ?? "";
  return {
    insiderTrades: arr(d[4])
      .map((x) => arr(x))
      .filter((r) => typeof r[2] === "string")
      .map((r) => ({
        name: r[2] as string,
        title: str(r[4]) || null,
        date: ymd(r[9]),
        transactionCode: str(r[8]) || null,
        signal: str(r[7]) || null,
        shares: num(r[11]),
        value: num(r[10]),
        currency: str(r[12]) || null,
        filingUrl: str(r[13]) || null,
      })),
    congressTrades: arr(d[1])
      .map((x) => arr(x))
      .filter((r) => typeof r[1] === "string")
      .map((r) => ({
        member: s(r[7]) || s(r[6]),
        chamber: str(r[8]),
        party: str(r[9]),
        district: str(r[10]),
        owner: str(r[11]),
        type: s(r[3]),
        amountRange: str(r[4]),
        tradedOn: r[1] as string,
        disclosedOn: str(r[5]),
      })),
    congressHolders: arr(d[0])
      .map((x) => arr(x))
      .filter((r) => typeof r[9] === "string")
      .map((r) => ({
        member: r[9] as string,
        chamber: str(r[14]),
        party: str(r[15]),
        district: str(r[16]),
        owner: str(r[1]),
        assetType: str(r[3]),
        year: num(r[5]),
      })),
  };
}

// ---------------------------------------------------------------------------
// Earnings call documents (Iaiw6c, Quartr links)
// ---------------------------------------------------------------------------

const urlAt = (v: unknown): string | null => str(arr(v)[2]);

/**
 * Iaiw6c payload `[[[ [sym,exch], fy, fq, null, [[[null,null,url], type]...],
 *   audioHls, audioHls2, audioFile, stream, transcriptJson, liveTranscript, internal ]]]`.
 */
export function parseEarningsDocuments(data: unknown): EarningsDocuments | null {
  const r = arr(arr(arr(data)[0])[0]);
  const id = arr(r[0]);
  if (typeof id[0] !== "string" || typeof r[1] !== "number") return null;
  const abs = (u: string | null) => (u && /^https?:/.test(u) ? u : null);
  return {
    symbol: id[0],
    exchange: str(id[1]),
    fiscalYear: r[1],
    fiscalQuarter: num(r[2]),
    reports: arr(r[4])
      .map((x) => arr(x))
      .map((x) => ({ url: abs(urlAt(x[0])), type: num(x[1]) }))
      .filter((x): x is { url: string; type: number | null } => x.url !== null),
    audioUrl: abs(urlAt(r[7])) ?? abs(urlAt(r[5])),
    transcriptUrl: abs(urlAt(r[9])),
  };
}
