/**
 * Tests for the FinHubUi endpoints against recorded payloads
 * (test/fixtures/endpoints/*.json, captured 2026-11-30 with logged-out
 * requests and trimmed). fetch is replaced by an in-process fake; nothing
 * here touches the network.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

import * as lib from "../src/index.js";
import {
  analystRatings,
  callRpcs,
  chart,
  charts,
  decodeBatch,
  earnings,
  earningsCalendar,
  earningsDocuments,
  economicCalendar,
  GFinanceError,
  headlines,
  insiderActivity,
  ipoCalendar,
  marketMovers,
  markets,
  marketSummary,
  news,
  prices,
  profile,
  related,
  resolve,
  sectors,
  statements,
  toInstrumentRef,
} from "../src/index.js";
import { dateTime, jspb, ymd } from "../src/hub-parsers.js";

// ---------------------------------------------------------------------------
// Fixtures and fake transport
// ---------------------------------------------------------------------------

interface Fixture {
  rpcId: string;
  args: unknown;
  data: unknown;
}

const FIXTURE_DIR = new URL("../../test/fixtures/endpoints/", import.meta.url);
const FIXTURES: Fixture[] = readdirSync(FIXTURE_DIR)
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(new URL(f, FIXTURE_DIR), "utf8")));

const key = (rpcId: string, args: unknown) => `${rpcId} ${JSON.stringify(args)}`;
const BY_KEY = new Map(FIXTURES.map((f) => [key(f.rpcId, f.args), f.data]));

/** Encode envelopes like batchexecute: length-prefixed chunks + trailers. */
function envelope(entries: unknown[][]): string {
  const chunk = JSON.stringify(entries);
  const trailer = JSON.stringify([["di", 42], ["af.httprm", 41, "-1", 7]]);
  return `)]}'\n\n${chunk.length}\n${chunk}\n${trailer.length}\n${trailer}\n`;
}

interface Seen {
  url: string;
  calls: Array<{ rpcId: string; args: unknown; index: string }>;
}

let seen: Seen[] = [];
let respond: ((calls: Seen["calls"], url: string) => Response | Promise<Response>) | null = null;
const realFetch = globalThis.fetch;

/** Default responder: answer each call from the fixtures, or with NOT_FOUND status. */
function fixtureResponder(calls: Seen["calls"]): Response {
  const entries = calls.map((c) => {
    const data = BY_KEY.get(key(c.rpcId, c.args));
    return data === undefined
      ? ["wrb.fr", c.rpcId, null, null, null, [5], c.index]
      : ["wrb.fr", c.rpcId, JSON.stringify(data), null, null, null, c.index];
  });
  return new Response(envelope(entries), { status: 200 });
}

beforeEach(() => {
  seen = [];
  respond = fixtureResponder;
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = String(input);
    const body = String(init?.body ?? "");
    assert.ok(body.startsWith("f.req="), "batchexecute body");
    const freq = JSON.parse(decodeURIComponent(body.slice(6)));
    const calls = (freq[0] as any[]).map((c) => ({ rpcId: c[0], args: JSON.parse(c[1]), index: c[3] }));
    seen.push({ url, calls });
    return respond!(calls, url);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const errCode = (code: string) => (e: unknown) => e instanceof GFinanceError && e.code === code;

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

describe("transport", () => {
  test("posts to FinHubUi with rpcids, hl and gl, one POST for several calls", async () => {
    const res = await callRpcs(
      [
        { rpcId: "RmdyKd", args: [1, 0] },
        { rpcId: "hgueg", args: [1] },
      ],
      { gl: "US" },
    );
    assert.equal(seen.length, 1);
    const u = new URL(seen[0].url);
    assert.equal(u.pathname, "/finance/_/FinHubUi/data/batchexecute");
    assert.equal(u.searchParams.get("rpcids"), "RmdyKd,hgueg");
    assert.equal(u.searchParams.get("hl"), "en");
    assert.equal(u.searchParams.get("gl"), "US");
    assert.deepEqual(seen[0].calls.map((c) => c.index), ["1", "2"]);
    assert.equal(res.length, 2);
    assert.ok(res.every((r) => r.status === null && r.data));
  });

  test("decodeBatch reads statuses, nulls and chunk framing", () => {
    const raw = envelope([
      ["wrb.fr", "a", "[1]", null, null, null, "1"],
      ["wrb.fr", "b", null, null, null, [7], "2"],
      ["wrb.fr", "c", "not json", null, null, null, "3"],
    ]);
    const m = decodeBatch(raw);
    assert.deepEqual(m.get("1"), { rpcId: "a", data: [1], status: null });
    assert.deepEqual(m.get("2"), { rpcId: "b", data: null, status: 7 });
    assert.deepEqual(m.get("3"), { rpcId: "c", data: null, status: null });
  });

  test("HTTP 429 -> RATE_LIMITED", async () => {
    respond = () => new Response("slow down", { status: 429 });
    await assert.rejects(markets(), errCode("RATE_LIMITED"));
  });

  test("captcha / unusual-traffic page -> RATE_LIMITED", async () => {
    respond = () =>
      new Response("<html>Our systems have detected unusual traffic from your computer network</html>", {
        status: 200,
      });
    await assert.rejects(markets(), errCode("RATE_LIMITED"));
  });

  test("other HTTP failures -> HTTP_ERROR", async () => {
    respond = () => new Response("bad", { status: 500, statusText: "Server Error" });
    await assert.rejects(markets(), errCode("HTTP_ERROR"));
  });

  test("network failure -> NETWORK_ERROR", async () => {
    respond = () => {
      throw new TypeError("fetch failed");
    };
    await assert.rejects(markets(), errCode("NETWORK_ERROR"));
  });

  test("timeout -> TIMEOUT", async () => {
    globalThis.fetch = ((_: any, init?: RequestInit) =>
      new Promise((_r, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const e = new Error("aborted");
          e.name = "AbortError";
          reject(e);
        });
      })) as typeof fetch;
    await assert.rejects(markets({ timeout: 20 }), errCode("TIMEOUT"));
  });

  test("signed-in-only RPC status -> AUTH_REQUIRED, other status -> RPC_ERROR, empty -> NO_DATA", async () => {
    respond = (calls) =>
      new Response(envelope([["wrb.fr", calls[0].rpcId, null, null, null, [16], "1"]]), { status: 200 });
    await assert.rejects(markets(), errCode("AUTH_REQUIRED"));
    respond = (calls) =>
      new Response(envelope([["wrb.fr", calls[0].rpcId, null, null, null, [3], "1"]]), { status: 200 });
    await assert.rejects(markets(), errCode("RPC_ERROR"));
    respond = () => new Response(")]}'\n\n", { status: 200 });
    await assert.rejects(markets(), errCode("NO_DATA"));
  });
});

// ---------------------------------------------------------------------------
// Instrument references and helpers
// ---------------------------------------------------------------------------

describe("instrument refs", () => {
  test("parses listings, pairs and objects", () => {
    assert.deepEqual(toInstrumentRef("SHOP:TSE"), { symbol: "SHOP", exchange: "TSE", quote: null });
    assert.deepEqual(toInstrumentRef("usd-cad"), { symbol: "USD", exchange: null, quote: "CAD" });
    assert.deepEqual(toInstrumentRef("BTC-USD"), { symbol: "BTC", exchange: null, quote: "USD" });
    assert.deepEqual(toInstrumentRef({ base: "eur", quote: "usd" }), { symbol: "EUR", exchange: null, quote: "USD" });
    assert.deepEqual(toInstrumentRef({ symbol: "vfiax", exchange: "mutf" }), {
      symbol: "VFIAX",
      exchange: "MUTF",
      quote: null,
    });
    assert.deepEqual(toInstrumentRef(".INX:INDEXSP"), { symbol: ".INX", exchange: "INDEXSP", quote: null });
    assert.equal(toInstrumentRef("AAPL").exchange, "NASDAQ");
  });

  test("date helpers", () => {
    assert.equal(ymd([2026, 9, 26]), "2026-09-26");
    assert.equal(ymd(null), null);
    assert.deepEqual(dateTime([2026, 11, 30, 9, 30, null, null, [-18000]]), {
      time: "2026-11-30T09:30:00-05:00",
      timestamp: Date.parse("2026-11-30T09:30:00-05:00"),
    });
    assert.deepEqual(jspb({ 9: 5, 17: "USD" })[8], 5);
    const merged = jspb([1, 2, { 4: 9 }]);
    assert.equal(merged.length, 4);
    assert.equal(merged[3], 9);
  });
});

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

describe("prices / resolve", () => {
  test("resolve finds every listing in one request and drops unknown ones", async () => {
    const r = await resolve("shop", { exchanges: ["NASDAQ", "TSE", "NYSE", "LON"] });
    assert.equal(seen.length, 1);
    assert.deepEqual(
      r.map((s) => `${s.symbol}:${s.exchange}`),
      ["SHOP:NASDAQ", "SHOP:TSE"],
    );
    assert.equal(r[1].currency, "CAD");
    assert.ok(r[0].price! > 0 && r[0].previousClose! > 0);
    assert.equal(typeof r[0].extendedPrice, "number");
  });

  test("resolve asks every fallback exchange by default, BATS included (Cboe ETFs such as ARKK)", async () => {
    // Answer only the BATS ref, with the recorded NVDA snapshot relabelled as ARKK:BATS.
    const nv = FIXTURES.find((f) => f.rpcId === "gCvqoe" && JSON.stringify(f.args).includes("NVDA"))!;
    respond = (calls) => {
      const refs = (calls[0].args as any)[0] as any[];
      const rows = refs.map((t) => {
        if (t[1][1] !== "BATS") return [null, [5]];
        const row = JSON.parse(JSON.stringify((nv.data as any)[0][0][0]));
        row[1] = ["ARKK", "BATS"];
        row[2] = "ARK Innovation ETF";
        return [row];
      });
      return new Response(envelope([["wrb.fr", "gCvqoe", JSON.stringify([rows]), null, null, null, calls[0].index]]), { status: 200 });
    };
    const r = await resolve("arkk");
    assert.equal(seen.length, 1);
    assert.deepEqual((seen[0].calls[0].args as any)[0].map((t: any) => t[1][1]), ["NASDAQ", "NYSE", "NYSEARCA", "TSE", "OTCMKTS", "BATS"]);
    assert.deepEqual(r.map((x) => `${x.symbol}:${x.exchange}`), ["ARKK:BATS"]);
  });

  test("crypto pair snapshot", async () => {
    const [btc] = await prices(["BTC-USD"]);
    assert.equal(btc.symbol, "BTC");
    assert.equal(btc.quote, "USD");
    assert.equal(btc.exchange, null);
    assert.equal(btc.kind, 3);
    assert.ok(btc.price! > 1000);
  });
});

describe("charts", () => {
  test("1D line series", async () => {
    const s = await chart("AAPL", "1D");
    assert.deepEqual(seen[0].calls[0].args, [[[null, ["AAPL", "NASDAQ"]]], 1]);
    assert.equal(s.symbol, "AAPL");
    assert.equal(s.exchange, "NASDAQ");
    assert.equal(s.intervalSeconds, 60);
    assert.equal(s.previousClose, 358.54);
    assert.equal(s.points[0].time, "2026-11-30T09:30:00-05:00");
    for (let i = 1; i < s.points.length; i++) assert.ok(s.points[i].timestamp > s.points[i - 1].timestamp);
    assert.equal(s.candles, null);
  });

  test("5Y weekly series uses window code 7", async () => {
    const s = await chart("AAPL", "5Y");
    assert.equal((seen[0].calls[0].args as unknown[])[1], 7);
    assert.equal(s.intervalSeconds, 604800);
    assert.equal(s.points.length, 5);
  });

  test("candles ride in the same POST as the line series", async () => {
    const [s] = await charts(["AAPL"], "1M", { candles: true });
    assert.equal(seen.length, 1);
    assert.deepEqual(
      seen[0].calls.map((c) => c.args),
      [
        [[[null, ["AAPL", "NASDAQ"]]], 3],
        [[[null, ["AAPL", "NASDAQ"]]], 3, null, null, null, null, null, 1],
      ],
    );
    assert.equal(s.intervalSeconds, 86400);
    assert.equal(s.points.length, 4);
    assert.equal(s.candles!.length, 4);
    for (const c of s.candles!) {
      assert.ok(c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close));
    }
  });

  test("pair chart takes its identity from the request (series[0] is null)", async () => {
    const btc = FIXTURES.find((f) => f.rpcId === "c2u4wc" && JSON.stringify(f.args).includes("BTC"))!;
    respond = (calls) =>
      new Response(envelope([["wrb.fr", "c2u4wc", JSON.stringify(btc.data), null, null, null, calls[0].index]]));
    const s = await chart("BTC-USD", "1M");
    assert.deepEqual(seen[0].calls[0].args, [[[null, null, ["BTC", "USD"]]], 3]);
    assert.equal(s.symbol, "BTC");
    assert.equal(s.quote, "USD");
    assert.equal(s.exchange, null);
    assert.equal(s.points.length, 3);
  });

  test("unknown window -> INVALID_ARGUMENT, no request", async () => {
    await assert.rejects(chart("AAPL", "2W" as any), errCode("INVALID_ARGUMENT"));
    assert.equal(seen.length, 0);
  });
});

describe("instrument details", () => {
  test("profile (company)", async () => {
    const p = await profile("AAPL");
    assert.equal(p.name, "Apple");
    assert.equal(p.ceo, "John Ternus");
    assert.equal(p.sector, "Information Technology");
    assert.equal(p.industry, "Computers, Peripherals, and Software");
    assert.equal(p.exDividendDate, "2026-11-12");
    assert.match(p.wikipediaUrl!, /wikipedia\.org/);
    assert.ok(p.marketCap! > 1e12);
    assert.equal(p.headquarters?.city, "Cupertino");
  });

  test("profile (crypto pair) carries both sides", async () => {
    const p = await profile("BTC-USD");
    assert.equal(p.baseCurrency?.code, "BTC");
    assert.equal(p.quoteCurrency?.code, "USD");
  });

  test("statements map income, balance sheet and cash flow", async () => {
    const s = await statements("AAPL");
    assert.equal(s.symbol, "AAPL");
    assert.equal(s.quarterly.length, 2);
    assert.equal(s.annual.length, 2);
    const q = s.quarterly[0];
    assert.equal(q.fiscalYear, 2026);
    assert.equal(q.fiscalQuarter, 4);
    assert.equal(q.periodEnd, "2026-09-26");
    assert.equal(q.income.revenue, 114477000000);
    // accounting identities hold on the mapped fields
    assert.equal(q.income.revenue! - q.income.costOfRevenue!, q.income.grossProfit);
    assert.equal(q.income.costOfRevenue! + q.income.operatingExpense!, q.income.totalCostsAndExpenses);
    assert.equal(q.income.grossProfit! - q.income.operatingExpense!, q.income.operatingIncome);
    assert.equal(q.balance.totalLiabilities! + q.balance.totalEquity!, q.balance.totalAssets);
    assert.equal(
      q.balance.cashAndEquivalents! + q.balance.shortTermInvestments!,
      q.balance.cashAndShortTermInvestments,
    );
    assert.ok(Math.abs(q.income.netIncome! / q.income.revenue! * 100 - q.income.netProfitMarginPercent!) < 0.01);
    assert.equal(q.raw.length, 106);
    assert.equal(s.annual[0].fiscalQuarter, null);
  });

  test("statements report no gross profit for a bank, as financials() does (JPM)", async () => {
    const s = await statements("JPM");
    const q = s.quarterly[0];
    assert.equal(q.fiscalYear, 2026);
    assert.equal(q.fiscalQuarter, 3);
    assert.equal(q.income.revenue, 47_429_000_000);
    // Google has no cost of revenue for banks; its gross-profit slot (104) just repeats revenue.
    assert.equal(q.income.costOfRevenue, null);
    assert.equal(q.raw[104], q.income.revenue);
    assert.equal(q.income.grossProfit, null);
    assert.equal(s.annual[0].income.grossProfit, null);
    assert.ok(q.income.netIncome! > 0);
  });

  test("analyst ratings", async () => {
    const r = await analystRatings("AAPL");
    assert.equal(r.consensus, "Buy");
    assert.equal(r.buy! + r.hold! + r.sell!, r.analystCount);
    assert.ok(r.priceTargetLow! <= r.priceTargetAverage! && r.priceTargetAverage! <= r.priceTargetHigh!);
    assert.equal(r.ratings[0].firm, "J.P. Morgan");
    assert.equal(r.ratings[0].priceTarget, 355);
    assert.equal(r.ratings[0].action, "Maintained");
  });

  test("earnings handles array and sparse-object rows", async () => {
    const e = await earnings("AAPL");
    assert.equal(e.length, 4);
    const latest = e[0];
    assert.equal(latest.reported, true);
    assert.equal(latest.revenue, 114477000000);
    assert.equal(latest.periodEnd, "2026-09-30");
    const future = e.find((x) => !x.reported)!;
    assert.equal(future.revenue, null);
    assert.ok(future.revenueEstimate! > 0 && future.epsEstimate! > 0);
    assert.equal(future.currency, "USD");
  });

  test("earnings documents", async () => {
    const d = await earningsDocuments("AAPL");
    assert.equal(d.fiscalYear, 2026);
    assert.ok(d.reports.length > 0 && d.reports.every((r) => r.url.startsWith("https://")));
    assert.match(d.transcriptUrl!, /transcript/);
  });

  test("related instruments", async () => {
    const r = await related("AAPL");
    assert.equal(r.length, 4);
    assert.equal(r[0].symbol, "NVDA");
  });

  test("insider and congress activity", async () => {
    const a = await insiderActivity("AAPL");
    assert.equal(a.insiderTrades.length, 2);
    assert.match(a.insiderTrades[0].filingUrl!, /sec\.gov/);
    assert.match(a.insiderTrades[0].date!, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(a.congressTrades.length, 2);
    assert.match(a.congressTrades[0].amountRange!, /\$/);
    assert.equal(a.congressHolders.length, 2);
  });
});

describe("news", () => {
  test("instrument news", async () => {
    const n = await news("AAPL");
    assert.equal(seen.length, 1, "one POST");
    assert.deepEqual(seen[0].calls.map((c) => c.rpcId), ["gCvqoe", "kA4MVd"]);
    assert.deepEqual(seen[0].calls[1].args, [5, 12, [[null, ["AAPL", "NASDAQ"]]]]);
    // No AAPL snapshot fixture (gCvqoe answers status 5): the tagged article is kept, the
    // untagged market story ("Why TSMC Stock Is Climbing Today…") is dropped.
    assert.equal(n.length, 1);
    assert.ok(n[0].url.startsWith("https://") && n[0].title && n[0].publishedAt! > 1.7e9);
    assert.deepEqual(n[0].kgIds, ["/m/07zmbvf"]);
  });

  test("instrument news keeps only the instrument's own articles (NVDA, Orbi's report)", async () => {
    const feed = FIXTURES.find((f) => f.rpcId === "kA4MVd" && JSON.stringify(f.args).includes("NVDA"))!;
    const raw = (feed.data as any)[0] as any[];
    // The recorded feed is what news() returned before: 19 articles, 7 of them untagged
    // general market stories (Amazon, Broadcom, Western Digital…), 12 tagged NVIDIA.
    assert.equal(raw.length, 19);
    assert.equal(raw.filter((a) => !a[9]).length, 7);
    const n = await news("NVDA");
    assert.deepEqual(seen[0].calls.map((c) => [c.rpcId, c.args]), [
      ["gCvqoe", [[[null, ["NVDA", "NASDAQ"]]], 1]],
      ["kA4MVd", [5, 12, [[null, ["NVDA", "NASDAQ"]]]]],
    ]);
    assert.equal(n.length, 12);
    assert.ok(n.every((a) => a.kgIds.includes("/m/07zllzd")));
    // Google's order is kept.
    const tagged = raw.filter((a) => a[9]?.includes("/m/07zllzd")).map((a) => a[1]);
    assert.deepEqual(n.map((a) => a.title), tagged);
    // limit still applies to the filtered list
    respond = (calls) => fixtureResponder(calls.map((c) => (c.rpcId === "kA4MVd" ? { ...c, args: feed.args } : c)));
    assert.equal((await news("NVDA", { limit: 3 })).length, 3);
  });

  test("instrument news falls back to the whole feed when nothing is tagged for the instrument", async () => {
    // BTC-USD articles carry an empty kgId tag; the snapshot's kgId matches none of them.
    const n = await news("BTC-USD");
    assert.equal(n.length, 2);
    assert.deepEqual(n.map((a) => a.kgIds), [[""], [""]]);
    // A failed feed is still an error; a failed snapshot is not.
    respond = (calls) => fixtureResponder(calls.map((c) => (c.rpcId === "kA4MVd" ? { ...c, args: ["missing"] } : c)));
    await assert.rejects(news("NVDA"), errCode("RPC_ERROR"));
  });

  test("market news is one kA4MVd call", async () => {
    respond = (calls) => {
      assert.deepEqual(calls.map((c) => [c.rpcId, c.args]), [["kA4MVd", [2, 12]]]);
      return fixtureResponder(calls);
    };
    await news().catch(() => undefined);
    assert.equal(seen.length, 1);
  });

  test("headlines and AI market summary", async () => {
    const h = await headlines();
    assert.equal(h.length, 2);
    assert.equal(h[0].snippet, h[0].snippet?.trim());
    const s = await marketSummary();
    assert.equal(s.length, 2);
    assert.ok(s[0].sources.length > 0);
  });
});

describe("markets and calendars", () => {
  test("movers", async () => {
    const m = await marketMovers({ limit: 4 });
    assert.deepEqual(seen[0].calls[0].args, [[2, 3, 1], 4, 0]);
    assert.ok(m.gainers.every((g) => g.changePercent! > 0));
    assert.ok(m.losers.every((g) => g.changePercent! < 0));
    assert.equal(m.mostActive.length, 2);
  });

  test("markets by region include currencies, crypto and futures", async () => {
    const m = await markets();
    assert.deepEqual(Object.keys(m).sort(), ["americas", "asia", "crypto", "currencies", "europe", "futures", "latam"]);
    assert.equal(m.americas![0].symbol, ".DJI");
    assert.ok(m.currencies![0].quote && m.currencies![0].exchange === null);
  });

  test("sectors", async () => {
    const s = await sectors();
    assert.equal(s[0].name, "Industrials");
    assert.equal(s[0].exchange, "INDEXCBOE");
  });

  test("earnings, IPO and economic calendars", async () => {
    const e = await earningsCalendar();
    assert.equal(e[0].date, "2026-12-04");
    assert.equal(e[0].symbol, "NA");
    const ipo = await ipoCalendar();
    assert.equal(ipo[0].symbol, "TLAC");
    assert.equal(ipo[0].dealSize, ipo[0].ipoPrice! * ipo[0].sharesOffered!);
    assert.match(ipo[0].secFilingUrl!, /sec\.gov/);
    const econ = await economicCalendar();
    assert.ok(econ[0].name && econ[0].countries.length > 0);
    assert.equal(econ[0].history.at(-1)!.actual, econ[0].actual);
  });
});

describe("backward compatibility", () => {
  test("pre-existing exports are unchanged", () => {
    for (const name of [
      "quote",
      "batchQuote",
      "financials",
      "indices",
      "GFinanceError",
      "resolveExchange",
      "FALLBACK_EXCHANGES",
      "parseRpcCallbacks",
      "parseRpcResponse",
      "parseQuotePage",
      "buildQuote",
      "buildQuoteFromRpc",
      "extractXh8wxfPrice",
      "extractFinancials",
      "extractIndices",
    ]) {
      assert.ok(name in lib, name);
    }
  });
});

describe("cli subcommands", () => {
  const capture = async (fn: () => Promise<number>) => {
    const lines: string[] = [];
    const log = console.log;
    const err = console.error;
    console.log = (...a: unknown[]) => void lines.push(a.join(" "));
    console.error = (...a: unknown[]) => void lines.push(a.join(" "));
    try {
      return { code: await fn(), out: lines.join("\n") };
    } finally {
      console.log = log;
      console.error = err;
    }
  };

  test("markets --json prints parsed data", async () => {
    const { runCommand } = await import("../bin/commands.js");
    const r = await capture(() => runCommand(["markets", "--json"]));
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.out).americas[0].symbol, ".DJI");
  });

  test("table output and argument errors", async () => {
    const { runCommand } = await import("../bin/commands.js");
    const ok = await capture(() => runCommand(["statements", "AAPL"]));
    assert.equal(ok.code, 0);
    assert.match(ok.out, /Q4 2026\s+114\.48B/);
    const bad = await capture(() => runCommand(["chart", "AAPL", "2W"]));
    assert.equal(bad.code, 1);
    assert.match(bad.out, /INVALID_ARGUMENT/);
    const missing = await capture(() => runCommand(["profile"]));
    assert.equal(missing.code, 1);
    assert.equal(seen.length, 1);
  });
});

// ---------------------------------------------------------------------------
// Review fixes: dropped instruments, hostile payloads, piped CLI output
// ---------------------------------------------------------------------------

describe("multi-instrument identity", () => {
  const btcChart = () => FIXTURES.find((f) => f.rpcId === "c2u4wc" && JSON.stringify(f.args).includes("BTC"))!.data;

  test("charts never labels a series with a dropped instrument's name", async () => {
    // Google omits ZZQXV from the listings call; BTC-USD comes back from its own call.
    respond = (calls) =>
      new Response(
        envelope(
          calls.map((c) => {
            const isPair = JSON.stringify(c.args).includes('"BTC","USD"');
            return ["wrb.fr", "c2u4wc", JSON.stringify(isPair ? btcChart() : [[]]), null, null, null, c.index];
          }),
        ),
      );
    const s = await charts(["ZZQXV", "BTC-USD"], "1M");
    assert.equal(seen.length, 1, "one POST");
    assert.deepEqual(
      seen[0].calls.map((c) => c.args),
      [
        [[[null, ["ZZQXV", "NASDAQ"]]], 3],
        [[[null, null, ["BTC", "USD"]]], 3],
      ],
    );
    assert.equal(s.length, 1);
    assert.equal(s[0].symbol, "BTC");
    assert.equal(s[0].quote, "USD");
  });

  test("a positional fallback is only used when every instrument came back", async () => {
    const { parseChart } = await import("../src/hub-parsers.js");
    const one = btcChart();
    const refs = [
      { symbol: "ZZQXV", exchange: null, quote: "USD" },
      { symbol: "BTC", exchange: null, quote: "USD" },
    ];
    // one series for two pair refs: not positional; matched by name "(BTC / USD)"
    const r = parseChart(one, "1M", refs);
    assert.equal(r.length, 1);
    assert.equal(r[0].symbol, "BTC");
    // nothing to match by -> left out rather than mislabelled
    const anon = JSON.parse(JSON.stringify(one));
    anon[0][0][7] = "Mystery";
    assert.equal(parseChart(anon, "1M", refs).length, 0);
  });

  test("prices identifies rows from their own data when some are unknown", async () => {
    // the recorded reply has two not-found rows ([null,[5]]) next to real ones
    respond = (calls) => {
      const f = FIXTURES.find((x) => x.rpcId === "gCvqoe" && JSON.stringify(x.args).includes("SHOP"))!;
      return new Response(envelope([["wrb.fr", "gCvqoe", JSON.stringify(f.data), null, null, null, calls[0].index]]));
    };
    const p = await prices(["ZZZ:LON", "SHOP:NASDAQ", "SHOP:TSE"]);
    assert.deepEqual(p.map((s) => `${s.symbol}:${s.exchange}`), ["SHOP:NASDAQ", "SHOP:TSE"]);
  });
});

describe("hostile payloads", () => {
  test("parsers and decodeBatch never throw on arbitrary JSON or object-like values", async () => {
    const fc = (await import("fast-check")).default;
    const P = await import("../src/hub-parsers.js");
    const ref = { symbol: "AAPL", exchange: "NASDAQ", quote: null };
    const pairRef = { symbol: "BTC", exchange: null, quote: "USD" };
    const hostileLeaf = fc.oneof(
      fc.constant({ toString: 1, valueOf: 2 }),
      fc.constant(Object.create(null)),
      fc.constant({ 999999999: 1, 5: "x" }),
      fc.constant([Infinity, NaN, -0]),
      fc.constant("x".repeat(50)),
    );
    const tree = fc.letrec((tie) => ({
      node: fc.oneof(
        { depthSize: "small" },
        fc.jsonValue(),
        hostileLeaf,
        fc.array(tie("node"), { maxLength: 12 }),
        fc.dictionary(fc.string({ maxLength: 4 }), tie("node"), { maxKeys: 4 }),
      ),
    })).node;
    const parsers: Array<(d: unknown) => unknown> = [
      (d) => P.parseSnapshot(d),
      (d) => P.parseSnapshots(d),
      (d) => P.parseChart(d, "1D", [ref, pairRef]),
      (d) => P.parseChart(d, "1M"),
      (d) => P.parseProfile(d, ref),
      (d) => P.parseNews(d),
      (d) => P.parseHeadlines(d),
      (d) => P.parseMarketSummary(d),
      (d) => P.parseAnalystRatings(d),
      (d) => P.parseEarnings(d),
      (d) => P.parseEarningsCalendar(d),
      (d) => P.parseIpos(d),
      (d) => P.parseEconomicCalendar(d),
      (d) => P.parseMovers(d),
      (d) => P.parseMarketOverview(d),
      (d) => P.parseSectors(d),
      (d) => P.parseRelated(d),
      (d) => P.parseStatements(d),
      (d) => P.parseStatementPeriod(2026, 1, d),
      (d) => P.parseInsiderActivity(d),
      (d) => P.parseEarningsDocuments(d),
      (d) => P.jspb(d),
      (d) => P.ymd(d),
      (d) => P.dateTime(d),
    ];
    fc.assert(
      fc.property(tree, (d) => {
        for (const p of parsers) JSON.stringify(p(d)); // results must also serialise
        // also wrapped at the depths the parsers index into
        for (const p of parsers) JSON.stringify(p([[d]]));
        for (const p of parsers) JSON.stringify(p([[[d]]]));
      }),
      { numRuns: Number(process.env.FC_RUNS ?? 300), seed: 20261130 },
    );
    fc.assert(
      fc.property(tree, fc.string(), (d, idx) => {
        const env = [["wrb.fr", "x", JSON.stringify(d), null, null, d, d], ["wrb.fr", "y", "{", null, null, [d], idx]];
        decodeBatch(`)]}'\n\n${JSON.stringify(env)}\n`);
        decodeBatch(JSON.stringify(d));
      }),
      { numRuns: Number(process.env.FC_RUNS ?? 300), seed: 20261130 },
    );
  });

  test("specific hostile shapes from review", async () => {
    const P = await import("../src/hub-parsers.js");
    // object call index
    const m = decodeBatch(envelope([["wrb.fr", "a", "[1]", null, null, null, { toString: 1 } as any]]));
    assert.deepEqual(m.get("generic"), { rpcId: "a", data: [1], status: null });
    // object group id
    assert.deepEqual(P.parseMarketOverview([[[{ toString: 1 }, []]]]), {});
    // null series with refs
    assert.deepEqual(P.parseChart([[null]], "1D", [{ symbol: "BTC", exchange: null, quote: "USD" }]), []);
    // huge sparse key is ignored instead of allocating ~1e9 holes
    const v = P.jspb({ 999999999: 1, 3: "x" });
    assert.ok(v.length <= P.MAX_JSPB_FIELD);
    assert.ok(JSON.stringify(P.parseStatementPeriod(2026, 1, { 999999999: 1 }).raw).length < 20_000);
  });
});

describe("cli process", () => {
  test("large --json output survives a pipe (exitCode, not process.exit)", async () => {
    const { spawn } = await import("node:child_process");
    const cli = new URL("../bin/cli.js", import.meta.url);
    const preload = new URL("./support/big-fetch.js", import.meta.url);
    const child = spawn(process.execPath, ["--import", preload.href, cli.pathname, "markets", "--json"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    let err = "";
    child.stderr.on("data", (c: Buffer) => (err += c));
    const code: number = await new Promise((r) => child.on("close", r));
    const out = Buffer.concat(chunks).toString("utf8");
    assert.equal(code, 0, err);
    assert.ok(out.length > 256 * 1024, `expected >256 KiB, got ${out.length}`);
    const parsed = JSON.parse(out);
    assert.equal(parsed.americas.length, 400);
  });

  test("`quote` passthrough and uppercase tickers take the quote path", async () => {
    const { spawn } = await import("node:child_process");
    const cli = new URL("../bin/cli.js", import.meta.url);
    const run = (argv: string[]) =>
      new Promise<string>((resolve) => {
        // no network: a fetch stub that fails at once
        const c = spawn(process.execPath, ["--import", "data:text/javascript,globalThis.fetch=async()=>{throw new TypeError('offline')}", cli.pathname, ...argv], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let all = "";
        c.stdout.on("data", (d: Buffer) => (all += d));
        c.stderr.on("data", (d: Buffer) => (all += d));
        c.on("close", () => resolve(all));
      });
    // the quote table header proves the legacy quote path ran (offline, so no rows)
    for (const argv of [["quote", "news"], ["NEWS"]]) {
      const out = await run(argv);
      assert.match(out, /^Symbol\s+Price/, argv.join(" "));
    }
    // lowercase still reaches the news command
    assert.match(await run(["news"]), /NETWORK_ERROR/);
  });
});
