/**
 * Client invariants, run against an in-process fake of the endpoints
 * (test/helpers.ts). Tests marked `todo` reproduce a COUNTEREXAMPLE from
 * docs/invariants.md.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { quote, batchQuote, financials, indices, GFinanceError, resolveExchange } from "../src/index.js";
import type { TickerInput } from "../src/index.js";
import { RUNS, installFakeFinance, listingArb, permuteArb, type Listing } from "./helpers.js";

const KNOWN = ["AAPL", "MSFT", "JPM", "SPY", "RY", "NVDA", "KO", "XLK", "TD", "QQQ"];
const round2 = (n: number) => Math.round(n * 100) / 100;

function uniqueByKey(ls: Listing[]): Listing[] {
  const seen = new Set<string>();
  return ls.filter(l => { const k = `${l.symbol}:${l.exchange}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Listings that a TickerInput resolves to without fallback: known symbols or explicit exchanges. */
const directListingArb = fc.oneof(
  fc.constantFrom(...KNOWN).chain(s => listingArb(fc.constant(resolveExchange(s)!), fc.constant(s))),
  listingArb(fc.constantFrom("NASDAQ", "NYSE", "TSE", "LON", "TYO")),
);
const asInput = (l: Listing): TickerInput =>
  resolveExchange(l.symbol) === l.exchange ? l.symbol : { symbol: l.symbol, exchange: l.exchange };

test("C1 batchQuote returns one quote per input, in input order, each built from its own callbacks (any response order / line split)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(directListingArb, { minLength: 1, maxLength: 12 }).map(uniqueByKey), permuteArb, async (ls, permute) => {
    const server = installFakeFinance(ls, { permute });
    try {
      const out = await batchQuote(ls.map(asInput));
      assert.equal(out.length, ls.length);
      out.forEach((q, i) => {
        assert.equal(q.symbol, ls[i].symbol);
        assert.equal(q.exchange, ls[i].exchange);
        assert.equal(q.price, round2(ls[i].price));
        assert.equal(q.name, ls[i].name);
        assert.equal(q.afterHoursPrice, ls[i].afterHours?.[0] ?? null);
      });
    } finally { server.restore(); }
  }), { numRuns: RUNS });
});

test("C2 batchQuote sends ceil(n/40) requests, <=40 tickers each, unique indexes, every ticker exactly once, symbols round-trip", async () => {
  const symArb = fc.string({ minLength: 1, maxLength: 8 }).filter(s => !s.includes(":"));
  await fc.assert(fc.asyncProperty(fc.array(symArb, { minLength: 1, maxLength: 130 }), async (syms) => {
    const inputs = syms.map(s => ({ symbol: s, exchange: "LON" }));
    const server = installFakeFinance([]);
    try {
      await batchQuote(inputs);
      // An explicit exchange is never re-resolved (C5), so these are all the requests.
      assert.equal(server.calls.length, Math.ceil(inputs.length / 40));
      const firstWave = server.calls;
      const seen: string[] = [];
      for (const c of firstWave) {
        const items = c.items!;
        assert.ok(items.length <= 80);
        assert.equal(new Set(items.map(i => i[3])).size, items.length, "unique indexes");
        for (const [rpcId, inner] of items) {
          if (rpcId === "xh8wxf") seen.push(JSON.parse(inner)[0][0][1].join(":"));
        }
      }
      assert.deepEqual(seen, inputs.map(t => `${t.symbol.toUpperCase()}:LON`));
    } finally { server.restore(); }
  }), { numRuns: Math.min(RUNS, 60) });
});

test("C3 batchQuote keeps at most 10 requests in flight", async () => {
  const ls: Listing[] = Array.from({ length: 900 }, (_, i) => ({
    symbol: `S${i}`, exchange: "LON", name: `n${i}`, price: 1, change: 0, changePercent: 0, previousClose: 1, afterHours: null, fundamentals: false,
  }));
  const server = installFakeFinance(ls, { delay: n => 5 + (n % 7) });
  try {
    const out = await batchQuote(ls.map(l => ({ symbol: l.symbol, exchange: l.exchange })));
    assert.equal(out.length, 900);
    assert.equal(server.calls.length, Math.ceil(900 / 40));
    assert.ok(server.maxInFlight <= 10, `maxInFlight=${server.maxInFlight}`);
    assert.ok(server.maxInFlight > 1);
  } finally { server.restore(); }
});

test("C4 after a RATE_LIMITED chunk, batchQuote starts no new requests", async () => {
    const ls: Listing[] = Array.from({ length: 40 * 30 }, (_, i) => ({
      symbol: `S${i}`, exchange: "LON", name: "n", price: 1, change: 0, changePercent: 0, previousClose: 1, afterHours: null, fundamentals: false,
    }));
    const server = installFakeFinance(ls, { status: n => (n === 0 ? 429 : 200), delay: n => (n === 0 ? 0 : 20) });
    try {
      await assert.rejects(batchQuote(ls.map(l => ({ symbol: l.symbol, exchange: l.exchange }))), (e: any) => e.code === "RATE_LIMITED");
      await new Promise(r => setTimeout(r, 300));
      assert.ok(server.calls.length <= 10, `${server.calls.length} requests made after/around the 429`);
    } finally { server.restore(); }
  });

test("C5 an explicit exchange is respected: batchQuote never answers with a listing from another exchange", async () => {
    const unknown = fc.stringMatching(/^[A-Z]{3,5}$/).filter(s => resolveExchange(s) === null);
    await fc.assert(fc.asyncProperty(listingArb(fc.constantFrom("NASDAQ", "NYSE"), unknown), async (l) => {
      const server = installFakeFinance([{ ...l, fundamentals: true }]);
      try {
        const out = await batchQuote([{ symbol: l.symbol, exchange: "LON" }]);
        // Same outcome as quote(): no quote (quote() throws NO_DATA), and no fallback requests.
        assert.deepEqual(out, []);
        assert.equal(server.calls.length, 1);
        assert.deepEqual((await batchQuote([l.symbol])).map(q => q.exchange), [l.exchange], "a guessed exchange still falls back");
      } finally { server.restore(); }
    }), { numRuns: 20 });
  });

test("C6 quote() and quote(lowercase) agree; quote({symbol, exchange}) uses that exchange", async () => {
  await fc.assert(fc.asyncProperty(directListingArb, async (l) => {
    const server = installFakeFinance([l]);
    try {
      const a = await quote(asInput(l));
      const lower = asInput(l);
      const b = await quote(typeof lower === "string" ? lower.toLowerCase() : { symbol: lower.symbol.toLowerCase(), exchange: lower.exchange.toLowerCase() });
      assert.deepEqual(a, b);
      assert.equal(a.exchange, l.exchange);
      const [c] = await batchQuote([asInput(l)]);
      assert.deepEqual(a, c);
    } finally { server.restore(); }
  }), { numRuns: Math.min(RUNS, 100) });
});

test("C7 quote() for a known ticker falls back to the quote page when the RPC has no data", async () => {
  const { fixturePage } = await import("./helpers.js");
  const server = installFakeFinance([], { page: (s, e) => (s === "AAPL" && e === "NASDAQ" ? fixturePage("AAPL") : null) });
  try {
    const q = await quote("AAPL");
    assert.equal(q.symbol, "AAPL");
    assert.equal(q.sector, "Information Technology");
    assert.equal(server.calls.length, 2);
    await assert.rejects(quote("MSFT"), (e: any) => e instanceof GFinanceError && e.code === "NO_DATA");
  } finally { server.restore(); }
});

test("C8 HTTP failures map to the documented GFinanceError codes", async () => {
  for (const [status, code] of [[429, "RATE_LIMITED"], [500, "HTTP_ERROR"], [403, "HTTP_ERROR"]] as const) {
    const server = installFakeFinance([], { status: () => status });
    try {
      for (const call of [() => quote("AAPL"), () => financials("AAPL"), () => indices()]) {
        await assert.rejects(call(), (e: any) => e instanceof GFinanceError && e.code === code);
      }
      if (status === 429) await assert.rejects(batchQuote(["AAPL"]), (e: any) => e.code === "RATE_LIMITED");
      else assert.deepEqual(await batchQuote(["AAPL"]), []);
    } finally { server.restore(); }
  }
  const original = globalThis.fetch;
  globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as any;
  try {
    await assert.rejects(financials("AAPL"), (e: any) => e instanceof GFinanceError && e.code === "NETWORK_ERROR");
  } finally { globalThis.fetch = original; }
});

/** A Response whose body stalls, and errors only when the request's signal aborts (as real fetch does). */
function stallingFetch(kind: "stall" | "error") {
  return (async (_url: any, init: any = {}) => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(")]}'\n"));
        if (kind === "error") controller.error(new TypeError("terminated"));
        init.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
    });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
}

test("C9 every error thrown by the public API is a GFinanceError (body read failures included)", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = stallingFetch("error");
    try {
      for (const call of [() => quote("AAPL"), () => quote("ZZZZQ"), () => financials("AAPL"), () => indices()]) {
        await assert.rejects(call(), (e: any) => e instanceof GFinanceError && e.code === "NETWORK_ERROR");
      }
      assert.deepEqual(await batchQuote(["AAPL"]), [], "batchQuote still skips a failed chunk");
    } finally { globalThis.fetch = original; }
  });

test("C10 options.timeout bounds the whole request, body included", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = stallingFetch("stall");
    try {
      const outcome = await Promise.race([
        indices({ timeout: 50 }).then(() => "resolved", (e: any) => e.code),
        new Promise(r => setTimeout(() => r("still pending after 1 s"), 1000)),
      ]);
      assert.equal(outcome, "TIMEOUT");
    } finally { globalThis.fetch = original; }
  });

test("C11 an unknown ticker while offline reports NETWORK_ERROR, not NOT_FOUND", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as any;
    try {
      await assert.rejects(quote("ZZZZQ"), (e: any) => e instanceof GFinanceError && e.code === "NETWORK_ERROR");
    } finally { globalThis.fetch = original; }
    // Unchanged: a lookup that every exchange answers is NOT_FOUND, and a 429 is RATE_LIMITED.
    let server = installFakeFinance([]);
    try { await assert.rejects(quote("ZZZZQ"), (e: any) => e.code === "NOT_FOUND"); } finally { server.restore(); }
    server = installFakeFinance([], { status: () => 429 });
    try { await assert.rejects(quote("ZZZZQ"), (e: any) => e.code === "RATE_LIMITED"); } finally { server.restore(); }
  });

test("C12 distinct inputs never share a result slot (tickerKey is injective)", async () => {
    const l: Listing = { symbol: "A", exchange: "B:C", name: "only-this", price: 1, change: 0, changePercent: 0, previousClose: 1, afterHours: null, fundamentals: false };
    const server = installFakeFinance([l]);
    try {
      const out = await batchQuote([{ symbol: "A:B", exchange: "C" }, { symbol: "A", exchange: "B:C" }]);
      assert.equal(out.filter(q => q.name === "only-this").length, 1);
    } finally { server.restore(); }
  });

test("C13 financials() and indices() send one RPC each and parse the recorded payloads", async () => {
  const server = installFakeFinance([]);
  try {
    const fin = await financials("aapl");
    assert.ok(fin.length > 100);
    assert.equal(fin[0].year, 2026);
    const idx = await indices();
    assert.equal(idx.length, 5);
    assert.deepEqual(server.calls.map(c => c.items!.map(i => i[0])), [["Pr8h2e"], ["Xhdx2e"]]);
    assert.deepEqual(JSON.parse(server.calls[0].items![0][1]), [[[null, ["AAPL", "NASDAQ"]]]]);
  } finally { server.restore(); }
});

test("C14 batched fallbacks: each unknown ticker resolves to its first listing in FALLBACK_EXCHANGES order, in one round per exchange", async () => {
  const unknownSym = fc.stringMatching(/^[A-Z]{3,4}$/).filter(s => resolveExchange(s) === null);
  const homes = fc.uniqueArray(fc.constantFrom("NASDAQ", "NYSE", "NYSEARCA", "TSE", "OTCMKTS", "BATS"), { maxLength: 3 });
  const tickerArb = fc.tuple(unknownSym, homes);
  await fc.assert(fc.asyncProperty(fc.uniqueArray(tickerArb, { minLength: 1, maxLength: 50, selector: t => t[0] }), fc.boolean(), async (ts, known) => {
    const listings: Listing[] = ts.flatMap(([s, hs]) => hs.map(h => ({
      symbol: s, exchange: h, name: `${s}@${h}`, price: 1, change: 0, changePercent: 0, previousClose: 1, afterHours: null, fundamentals: true,
    })));
    if (known) listings.push({ symbol: "AAPL", exchange: "NASDAQ", name: "Apple", price: 1, change: 0, changePercent: 0, previousClose: 1, afterHours: null, fundamentals: true });
    const server = installFakeFinance(listings);
    try {
      const inputs = [...(known ? ["AAPL"] : []), ...ts.map(t => t[0])];
      const out = await batchQuote(inputs);
      const order: string[] = ["NASDAQ", "NYSE", "NYSEARCA", "TSE", "OTCMKTS", "BATS"];
      const expected = [...(known ? ["Apple"] : []), ...ts.filter(t => t[1].length).map(([s, hs]) => `${s}@${order.find(o => (hs as string[]).includes(o))}`)];
      assert.deepEqual(out.map(q => q.name), expected);
      assert.ok(server.calls.length <= 1 + Math.ceil(inputs.length / 40) * 5 + 1, `${server.calls.length} requests`);
    } finally { server.restore(); }
  }), { numRuns: Math.min(RUNS, 100) });
});

/** Wrap the installed fake so a request fails with `status` when `fail(body)` says so. */
function failWhen(fail: (body: string) => boolean, status: number): () => void {
  const inner = globalThis.fetch;
  globalThis.fetch = (async (u: any, init: any) =>
    fail(decodeURIComponent(String(init?.body ?? ""))) ? new Response("", { status }) : inner(u, init)) as typeof fetch;
  return () => { globalThis.fetch = inner; };
}

const zq = (symbol: string, exchange: string, name: string): Listing =>
  ({ symbol, exchange, name, price: 1, change: 0, changePercent: 0, previousClose: 1, afterHours: null, fundamentals: true });

test("C15 a failed fallback chunk is retried per ticker: one bad ticker or one transient error costs only its own lookups", async () => {
  // A: any request holding BAD fails with HTTP 500. Before batching: ["Zqa Corp"].
  let server = installFakeFinance([zq("ZQA", "NYSE", "Zqa Corp")]);
  let unwrap = failWhen(b => b.includes("BAD"), 500);
  try {
    assert.deepEqual((await batchQuote(["ZQA", "BAD"])).map(q => q.name), ["Zqa Corp"]);
  } finally { unwrap(); server.restore(); }

  // B: one 503 on the first NYSE request holding ZQB. ZQA must stay on its NYSE listing, not move on to TSE.
  server = installFakeFinance([zq("ZQA", "NYSE", "Zqa NYSE"), zq("ZQA", "TSE", "Zqa TSE"), zq("ZQB", "NYSE", "Zqb NYSE")]);
  let failed = false;
  unwrap = failWhen(b => !failed && b.includes('"NYSE\\"') && b.includes("ZQB") && (failed = true), 503);
  try {
    const names = (await batchQuote(["ZQA", "ZQB"])).map(q => q.name);
    assert.equal(failed, true);
    assert.equal(names[0], "Zqa NYSE");
  } finally { unwrap(); server.restore(); }

  // A 429 during the per-ticker retry still stops the lookup with RATE_LIMITED.
  server = installFakeFinance([zq("ZQA", "NYSE", "Zqa Corp")]);
  const unwrap429 = failWhen(b => b.includes('"NYSE\\"'), 429);
  unwrap = failWhen(b => b.includes("BAD"), 500);
  try {
    await assert.rejects(batchQuote(["ZQA", "BAD"]), (e: any) => e.code === "RATE_LIMITED");
  } finally { unwrap(); unwrap429(); server.restore(); }
});

test("C16 with persistently failing tickers, batchQuote gives exactly the pre-batching per-ticker answer", async () => {
  const order = ["NASDAQ", "NYSE", "NYSEARCA", "TSE", "OTCMKTS", "BATS"];
  const unknownSym = fc.stringMatching(/^[A-Z]{3,4}$/).filter(s => resolveExchange(s) === null);
  const tickerArb = fc.tuple(unknownSym, fc.uniqueArray(fc.constantFrom(...order), { maxLength: 3 }), fc.boolean());
  await fc.assert(fc.asyncProperty(fc.uniqueArray(tickerArb, { minLength: 1, maxLength: 90, selector: t => t[0] }), async (ts) => {
    const server = installFakeFinance(ts.flatMap(([s, hs]) => hs.map(h => zq(s, h, `${s}@${h}`))));
    const bad = new Set(ts.filter(t => t[2]).map(t => t[0]));
    const unwrap = failWhen(b => [...bad].some(s => b.includes(`"${s}\\"`)), 500);
    try {
      const out = (await batchQuote(ts.map(t => t[0]))).map(q => q.name);
      // Pre-batching model: first wave in chunks of 40 (a chunk with a bad ticker fails whole); then each
      // missing ticker alone on every fallback exchange but its guessed NASDAQ, a bad ticker's requests failing.
      const expected: string[] = [];
      ts.forEach(([s, hs, isBad], i) => {
        const chunkBad = ts.slice(i - (i % 40), i - (i % 40) + 40).some(t => t[2]);
        if (!chunkBad && hs.includes("NASDAQ")) { expected.push(`${s}@NASDAQ`); return; }
        if (isBad) return;
        const home = order.slice(1).find(o => hs.includes(o));
        if (home) expected.push(`${s}@${home}`);
      });
      assert.deepEqual(out, expected);
    } finally { unwrap(); server.restore(); }
  }), { numRuns: Math.min(RUNS, 100) });
});

test("C17 the built-in map is a guess: a mapped ticker with no data on its mapped exchange falls back; an explicit exchange never does", async () => {
  const order = ["NASDAQ", "NYSE", "NYSEARCA", "TSE", "OTCMKTS", "BATS"];
  const mappedSym = fc.constantFrom("AAPL", "WMT", "UAL", "NET", "SNOW", "UBER", "JPM", "SPY", "RY", "ARKK");
  await fc.assert(fc.asyncProperty(mappedSym, fc.uniqueArray(fc.constantFrom(...order), { maxLength: 3 }), async (sym, homes) => {
    const mapped = resolveExchange(sym)!;
    const elsewhere = homes.filter(h => h !== mapped);
    const server = installFakeFinance(elsewhere.map(h => zq(sym, h, `${sym}@${h}`)));
    try {
      const want = order.find(o => elsewhere.includes(o));
      const xh = () => server.calls.flatMap(c => (c.items ?? []).filter(i => i[0] === "xh8wxf").map(i => JSON.parse(i[1])[0][0][1].join(":")));

      // batchQuote: one first-wave request, then fallback rounds that never retry the mapped exchange.
      const b = await batchQuote([sym]);
      assert.deepEqual(b.map(q => q.name), want ? [`${sym}@${want}`] : []);
      assert.equal(xh().filter(k => k === `${sym}:${mapped}`).length, 1);

      // quote(): mapped RPC, mapped page, then the same fallback; NO_DATA only when no exchange has it.
      if (want) assert.equal((await quote(sym)).name, `${sym}@${want}`);
      else await assert.rejects(quote(sym), (e: any) => e instanceof GFinanceError && e.code === "NO_DATA");

      // An explicit exchange: one request, no fallback.
      const before = server.calls.length;
      assert.deepEqual(await batchQuote([{ symbol: sym, exchange: mapped }]), []);
      await assert.rejects(quote({ symbol: sym, exchange: mapped }), (e: any) => e.code === "NO_DATA");
      assert.equal(server.calls.length - before, 3, "batch RPC, quote RPC, quote page");
    } finally { server.restore(); }
  }), { numRuns: Math.min(RUNS, 100) });

  // Orbi's report, before this fix: a stale entry (WMT was mapped to NYSE while Google lists it
  // on NASDAQ) got no quote at all. Same shape with a listing that moves after the table was written:
  const server = installFakeFinance([zq("WMT", "NYSE", "Walmart moved"), zq("JPM", "NYSE", "JPMorgan")]);
  try {
    assert.deepEqual((await batchQuote(["WMT", "JPM"])).map(q => q.name), ["Walmart moved", "JPMorgan"]);
    assert.equal((await quote("wmt")).name, "Walmart moved");
  } finally { server.restore(); }
});

/** 90 mapped tickers (the first wave is 3 requests), listed on their mapped exchange and on TSE. */
const MAPPED90 = ["AAPL", "MSFT", "AMZN", "GOOGL", "GOOG", "META", "NVDA", "TSLA", "AVGO", "COST",
  "NFLX", "AMD", "ADBE", "QCOM", "INTC", "CSCO", "TXN", "INTU", "AMAT", "ISRG",
  "JPM", "V", "MA", "UNH", "JNJ", "PG", "HD", "XOM", "CVX", "BAC",
  "ABBV", "LLY", "MRK", "PFE", "TMO", "ABT", "DHR", "DIS", "VZ", "T",
  "CRM", "ACN", "IBM", "GE", "RTX", "UNP", "CAT", "DE", "BA", "LMT",
  "SPY", "IVV", "VOO", "VTI", "DIA", "IWM", "XLK", "XLF", "XLV", "XLE",
  "RY", "TD", "BNS", "BMO", "CM", "ENB", "TRP", "CNQ", "SU", "CP",
  "QQQ", "TQQQ", "BND", "TLT", "SMH", "WMT", "UAL", "NET", "SNOW", "UBER",
  "ARKK", "IEFA", "INDA", "GOVT", "KO", "PEP", "SHOP", "MCD", "SBUX", "NKE", "PYPL", "ABNB", "COIN"].filter(s => resolveExchange(s) !== null).slice(0, 90);

test("C18 a failed first-wave request is an outage, not a moved listing: no fallback, no extra requests, no listing swap", async () => {
  assert.equal(MAPPED90.length, 90);
  const listings = MAPPED90.flatMap(s => [zq(s, resolveExchange(s)!, `${s} home`), zq(s, resolveExchange(s) === "TSE" ? "NYSE" : "TSE", `${s} elsewhere`)]);

  // Outage: every request fails with HTTP 500. main sent 3 requests; so must this.
  let server = installFakeFinance(listings, { status: () => 500 });
  try {
    assert.deepEqual(await batchQuote(MAPPED90), []);
    assert.equal(server.calls.length, 3);
  } finally { server.restore(); }

  // Hang: every request stalls until its timeout. Still 3 requests (in parallel), not one
  // serial timeout per ticker and exchange.
  const original = globalThis.fetch;
  let hung = 0;
  globalThis.fetch = (async (_u: any, init: any = {}) => {
    hung++;
    return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  }) as typeof fetch;
  try {
    const t0 = Date.now();
    assert.deepEqual(await batchQuote(MAPPED90, { timeout: 50 }), []);
    assert.equal(hung, 3);
    assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  } finally { globalThis.fetch = original; }

  // One transient 500 on the first request: bare SHOP (mapped NASDAQ) and RY (mapped TSE) must not
  // come back as SHOP:TSE (CAD) or RY:NYSE. main returned nothing for them; so does this.
  server = installFakeFinance([zq("SHOP", "NASDAQ", "Shopify US"), zq("SHOP", "TSE", "Shopify CA"), zq("RY", "TSE", "RBC CA"), zq("RY", "NYSE", "RBC US"), zq("ZQX", "NYSE", "Zqx")]);
  let first = true;
  const unwrap = failWhen(() => { const f = first; first = false; return f; }, 500);
  try {
    // ZQX is unmapped: it keeps today's behaviour and is still found through the fallback.
    assert.deepEqual((await batchQuote(["SHOP", "RY", "ZQX"])).map(q => q.name), ["Zqx"]);
  } finally { unwrap(); server.restore(); }

  // quote(): a failing page on the mapped exchange is NO_DATA without fallback requests,
  // while a 404 page (Google answered: no such listing) does fall back.
  server = installFakeFinance([zq("SHOP", "TSE", "Shopify CA")]);
  const inner = globalThis.fetch;
  globalThis.fetch = (async (u: any, init: any) => String(u).includes("/finance/quote/") ? new Response("", { status: 503 }) : inner(u, init)) as typeof fetch;
  try {
    await assert.rejects(quote("SHOP"), (e: any) => e.code === "NO_DATA");
    assert.equal(server.calls.length, 1, "RPC only; the 503 page bypasses the fake");
  } finally { globalThis.fetch = inner; server.restore(); }
  server = installFakeFinance([zq("SHOP", "TSE", "Shopify CA")]);
  try {
    assert.equal((await quote("SHOP")).name, "Shopify CA");
  } finally { server.restore(); }
});
