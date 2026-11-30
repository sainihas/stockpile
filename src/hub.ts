/**
 * Public API for the FinHubUi endpoints (charts, profile, news, analyst
 * ratings, earnings, calendars, movers, regional markets, sectors, related
 * instruments, full financial statements, insider/congress trading).
 *
 * All functions are read-only logged-out calls to the same batchexecute
 * endpoint the Google Finance web page uses, one POST per call, and share the
 * GFinanceError codes of the rest of the library.
 */
import { GFinanceError } from "./client.js";
import { FALLBACK_EXCHANGES } from "./exchanges.js";
import { callRpc, callRpcs, instrumentArg, toInstrumentRef, unwrap } from "./rpc.js";
import {
  CHART_WINDOWS,
  parseAnalystRatings,
  parseChart,
  parseEarnings,
  parseEarningsCalendar,
  parseEarningsDocuments,
  parseEconomicCalendar,
  parseHeadlines,
  parseInsiderActivity,
  parseIpos,
  parseMarketOverview,
  parseMarketSummary,
  parseMovers,
  parseNews,
  parseProfile,
  parseRelated,
  parseSectors,
  parseSnapshot,
  parseStatements,
} from "./hub-parsers.js";
import type {
  AnalystRatings,
  ChartSeries,
  ChartWindow,
  EarningsCalendarEntry,
  EarningsDocuments,
  EarningsEvent,
  EconomicEvent,
  HubOptions,
  InsiderActivity,
  InstrumentInput,
  InstrumentRef,
  IpoEntry,
  MarketMovers,
  MarketOverview,
  MarketSummaryItem,
  NewsArticle,
  PriceSnapshot,
  Profile,
  SectorPerformance,
  Statements,
} from "./hub-types.js";

function label(ref: { symbol: string; exchange: string | null; quote: string | null }): string {
  return ref.exchange !== null ? `${ref.symbol}:${ref.exchange}` : `${ref.symbol}-${ref.quote}`;
}

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

/**
 * Price snapshots for any mix of stocks, ETFs, funds, indices, currency pairs
 * and crypto (gCvqoe). One request; instruments Google does not know are
 * left out of the result.
 *
 * @example
 * ```ts
 * const snaps = await prices(['USD-CAD', 'BTC-USD', '.INX:INDEXSP']);
 * const btc = snaps.find((s) => s.symbol === 'BTC' && s.quote === 'USD');
 * ```
 */
export async function prices(inputs: InstrumentInput[], options?: HubOptions): Promise<PriceSnapshot[]> {
  if (inputs.length === 0) return [];
  const refs = inputs.map(toInstrumentRef);
  const data = await callRpc("gCvqoe", [refs.map(instrumentArg), 1], options);
  const out: PriceSnapshot[] = [];
  for (const wrap of Array.isArray(data?.[0]) ? data[0] : []) {
    const s = parseSnapshot(Array.isArray(wrap) ? wrap[0] : null);
    if (s) out.push(s);
  }
  return out;
}

/**
 * Find every listing of a symbol: asks Google for the symbol on each exchange
 * in `exchanges` (default FALLBACK_EXCHANGES) in a single request and returns
 * the ones that exist. This is the logged-out substitute for search, which
 * Google only serves to the web app's own lazily loaded search module.
 *
 * @example
 * ```ts
 * const listings = await resolve('SHOP'); // SHOP:NASDAQ, SHOP:TSE
 * ```
 */
export async function resolve(
  symbol: string,
  options?: HubOptions & { exchanges?: readonly string[] },
): Promise<PriceSnapshot[]> {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return [];
  const exchanges = options?.exchanges ?? FALLBACK_EXCHANGES;
  return prices(
    exchanges.map((exchange) => ({ symbol: sym, exchange })),
    options,
  );
}

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------

export interface ChartOptions extends HubOptions {
  /**
   * Also return OHLC candles (5-minute for 1D, daily or weekly otherwise).
   * Instruments without intraday OHLC (mutual funds report NAV only) get [].
   */
  candles?: boolean;
}

function chartArgs(refs: InstrumentRef[], window: ChartWindow, candles: boolean): unknown[] {
  const code = CHART_WINDOWS[window];
  if (code === undefined) {
    throw new GFinanceError(`Unknown chart window ${window}`, "INVALID_ARGUMENT");
  }
  const args: unknown[] = [refs.map(instrumentArg), code];
  if (candles) args.push(null, null, null, null, null, 1);
  return args;
}

/**
 * Historical / intraday price series (c2u4wc) for one or more instruments in
 * one request. Windows: 1D (1-minute points), 5D (30-minute), 1M/6M/YTD/1Y
 * (daily), 5Y/MAX (weekly).
 *
 * @example
 * ```ts
 * const series = await charts(['AAPL', 'MSFT'], '1Y'); // unknown instruments are left out
 * const msft = series.find((s) => s.symbol === 'MSFT');
 * ```
 */
export async function charts(
  inputs: InstrumentInput[],
  window: ChartWindow = "1D",
  options: ChartOptions = {},
): Promise<ChartSeries[]> {
  if (inputs.length === 0) return [];
  const refs = inputs.map(toInstrumentRef);
  // Google drops unknown instruments from the reply and sends pairs without an
  // id, so a pair can only be named by the call it came back from. Listings go
  // in one call (their series carry [sym, exch]); each pair gets its own call.
  // All calls share one POST.
  const listings = refs.filter((r) => r.exchange !== null);
  const pairs = refs.filter((r) => r.exchange === null);
  const groups: InstrumentRef[][] = [...(listings.length ? [listings] : []), ...pairs.map((p) => [p])];
  const variants = options.candles ? [false, true] : [false];
  const calls = groups.flatMap((g) =>
    variants.map((candles) => ({ rpcId: "c2u4wc", args: chartArgs(g, window, candles) })),
  );
  const results = await callRpcs(calls, options);

  const found = new Map<string, ChartSeries>();
  let failed: (typeof results)[number] | null = null;
  groups.forEach((g, gi) => {
    const line = results[gi * variants.length];
    if (line.status !== null) {
      failed ??= line;
      return;
    }
    const series = line.data ? parseChart(line.data, window, g) : [];
    if (options.candles) {
      const ohlc = results[gi * variants.length + 1];
      const candleSeries = ohlc.status === null && ohlc.data ? parseChart(ohlc.data, window, g) : [];
      for (const s of series) {
        const c = candleSeries.find((x) => x.symbol === s.symbol && x.exchange === s.exchange && x.quote === s.quote);
        s.candles = c?.candles ?? [];
      }
    }
    for (const s of series) found.set(label(s), s);
  });
  // One rejected instrument should not hide the others; only report Google's
  // error (AUTH_REQUIRED / RPC_ERROR) when nothing came back at all.
  if (found.size === 0 && failed) unwrap(failed, "c2u4wc");
  return refs.map((r) => found.get(label(r))).filter((s): s is ChartSeries => s !== undefined);
}

/**
 * Price series for one instrument. See `charts()`.
 *
 * @example
 * ```ts
 * const s = await chart('BTC-USD', '5Y');
 * console.log(s.points.at(-1)?.price);
 * ```
 */
export async function chart(
  input: InstrumentInput,
  window: ChartWindow = "1D",
  options?: ChartOptions,
): Promise<ChartSeries> {
  const [s] = await charts([input], window, options);
  if (!s) throw new GFinanceError(`No chart data for ${label(toInstrumentRef(input))}`, "NO_DATA");
  return s;
}

// ---------------------------------------------------------------------------
// Instrument details
// ---------------------------------------------------------------------------

/** Company / fund / index / pair profile with key stats (JL8oKc). */
export async function profile(input: InstrumentInput, options?: HubOptions): Promise<Profile> {
  const ref = toInstrumentRef(input);
  const data = await callRpc("JL8oKc", [[instrumentArg(ref)]], options);
  const p = parseProfile(data, ref);
  if (!p) throw new GFinanceError(`No profile for ${label(ref)}`, "NO_DATA");
  if (!p.name && ref.quote) p.name = `${ref.symbol} / ${ref.quote}`;
  return p;
}

/**
 * Quarterly and annual income statement, balance sheet and cash flow
 * (Pr8h2e), with typed line items and the raw 106-field vectors.
 */
export async function statements(input: InstrumentInput, options?: HubOptions): Promise<Statements> {
  const ref = toInstrumentRef(input);
  const data = await callRpc("Pr8h2e", [[instrumentArg(ref)], null, 1], options);
  const s = parseStatements(data);
  if (!s) throw new GFinanceError(`No financial statements for ${label(ref)}`, "NO_DATA");
  return s;
}

/** Analyst consensus, price targets and recent ratings (YTM9q). */
export async function analystRatings(input: InstrumentInput, options?: HubOptions): Promise<AnalystRatings> {
  const ref = toInstrumentRef(input);
  const data = await callRpc("YTM9q", [instrumentArg(ref)], options);
  const r = parseAnalystRatings(data);
  if (!r || (!r.name && r.ratings.length === 0)) {
    throw new GFinanceError(`No analyst ratings for ${label(ref)}`, "NO_DATA");
  }
  return r;
}

/** Reported and upcoming earnings with estimates and surprises (XxQsbd). */
export async function earnings(input: InstrumentInput, options?: HubOptions): Promise<EarningsEvent[]> {
  const ref = toInstrumentRef(input);
  return parseEarnings(await callRpc("XxQsbd", [[instrumentArg(ref)], 1], options));
}

/** Slides, audio and transcript links for the latest earnings call (Iaiw6c). */
export async function earningsDocuments(input: InstrumentInput, options?: HubOptions): Promise<EarningsDocuments> {
  const ref = toInstrumentRef(input);
  const d = parseEarningsDocuments(await callRpc("Iaiw6c", [instrumentArg(ref)], options));
  if (!d) throw new GFinanceError(`No earnings documents for ${label(ref)}`, "NO_DATA");
  return d;
}

/** "People also search for" instruments (SICF5d). */
export async function related(input: InstrumentInput, options?: HubOptions & { limit?: number }): Promise<PriceSnapshot[]> {
  const ref = toInstrumentRef(input);
  return parseRelated(await callRpc("SICF5d", [instrumentArg(ref), options?.limit ?? 4], options));
}

/** Insider (SEC Form 4) and US Congress trades and holdings (K5Y6Xb). */
export async function insiderActivity(input: InstrumentInput, options?: HubOptions): Promise<InsiderActivity> {
  const ref = toInstrumentRef(input);
  return parseInsiderActivity(await callRpc("K5Y6Xb", [instrumentArg(ref)], options));
}

// ---------------------------------------------------------------------------
// News
// ---------------------------------------------------------------------------

/**
 * News (kA4MVd). With an instrument: articles about it. Without: general
 * market news (localised by Google to the caller's country).
 *
 * Google's instrument feed (`[5,n,[T]]`) returns n articles tagged with the
 * instrument's knowledge-graph id, interleaved with untagged general market
 * stories. The same POST asks gCvqoe for the instrument's kgId, and only the
 * articles tagged with it are returned; when none are (no kgId, or an
 * instrument Google tags nothing for), the whole feed is returned as before.
 */
export async function news(
  input?: InstrumentInput | null,
  options?: HubOptions & { limit?: number },
): Promise<NewsArticle[]> {
  const limit = options?.limit ?? 12;
  // Google treats the count as a hint for the market list; enforce it here.
  if (!input) return parseNews(await callRpc("kA4MVd", [2, limit], options)).slice(0, limit);

  const arg = instrumentArg(toInstrumentRef(input));
  const [snap, feed] = await callRpcs(
    [
      { rpcId: "gCvqoe", args: [[arg], 1] },
      { rpcId: "kA4MVd", args: [5, limit, [arg]] },
    ],
    options,
  );
  const articles = parseNews(unwrap(feed, "kA4MVd"));
  const kgId = snap.status === null ? parseSnapshot(arr0(arr0(arr0(snap.data)[0])[0])[0])?.kgId : null;
  const own = kgId
    ? articles.filter((a) => a.kgIds.includes(kgId))
    : articles.filter((a) => a.kgIds.some((k) => k !== ""));
  return (own.length > 0 ? own : articles).slice(0, limit);
}

function arr0(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** Top market headlines strip (MlXU3e). */
export async function headlines(options?: HubOptions & { limit?: number }): Promise<NewsArticle[]> {
  return parseHeadlines(await callRpc("MlXU3e", [options?.limit ?? 8], options));
}

/** Google's AI-written market summary with cited sources (HacE5d). */
export async function marketSummary(options?: HubOptions): Promise<MarketSummaryItem[]> {
  return parseMarketSummary(await callRpc("HacE5d", ["market_summary", 1], options));
}

// ---------------------------------------------------------------------------
// Markets
// ---------------------------------------------------------------------------

/**
 * Top gainers, losers and most active (YtbmEe). Google picks the market from
 * the caller's IP country; `gl` does not change it.
 */
export async function marketMovers(options?: HubOptions & { limit?: number }): Promise<MarketMovers> {
  return parseMovers(await callRpc("YtbmEe", [[2, 3, 1], options?.limit ?? 10, 0], options));
}

/**
 * Indices by region plus currencies, crypto and futures (hgueg): americas,
 * europe, asia, latam, currencies, crypto, futures.
 */
export async function markets(options?: HubOptions): Promise<MarketOverview> {
  return parseMarketOverview(await callRpc("hgueg", [1], options));
}

/** US equity sector indices (vNewwe). */
export async function sectors(options?: HubOptions): Promise<SectorPerformance[]> {
  return parseSectors(await callRpc("vNewwe", [null, [null, 1]], options));
}

// ---------------------------------------------------------------------------
// Calendars
// ---------------------------------------------------------------------------

/** Upcoming earnings announcements (RmdyKd), localised by caller country. */
export async function earningsCalendar(options?: HubOptions): Promise<EarningsCalendarEntry[]> {
  return parseEarningsCalendar(await callRpc("RmdyKd", [1, 0], options));
}

/** Recent and upcoming IPOs (JaAyed). */
export async function ipoCalendar(options?: HubOptions & { limit?: number }): Promise<IpoEntry[]> {
  return parseIpos(await callRpc("JaAyed", [null, null, null, null, options?.limit ?? 250], options));
}

/** Economic calendar: releases, forecasts and history (DZemZd, LSEG data). */
export async function economicCalendar(options?: HubOptions): Promise<EconomicEvent[]> {
  return parseEconomicCalendar(await callRpc("DZemZd", [], options));
}
