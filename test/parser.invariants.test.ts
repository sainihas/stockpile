/**
 * Parser invariants. Each test names its entry in docs/invariants.md.
 * Tests marked `todo` reproduce a COUNTEREXAMPLE: they assert the invariant,
 * fail today, and are reported instead of failing the suite.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  parseRpcCallbacks,
  parseRpcResponse,
  parseQuotePage,
  buildQuote,
  buildQuoteFromRpc,
  extractXh8wxfPrice,
  extractFinancials,
  extractIndices,
} from "../src/index.js";
import type { PriceData, Quote } from "../src/index.js";
import {
  RUNS, REAL, clone, encodeBatch, fixturePage, dsBlocks, priceArray, fundArray,
  listingArb, symbolArb, permuteArb, type Entry,
} from "./helpers.js";

const anyExchange = fc.constantFrom("NASDAQ", "NYSE", "NYSEARCA", "TSE", "OTCMKTS", "LON");
const isFiniteNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);

const NUMBER_FIELDS: Array<keyof Quote> = [
  "price", "open", "high", "low", "previousClose", "change", "changePercent", "marketCap",
  "volume", "avgVolume", "high52", "low52", "sharesOutstanding",
];
const NULLABLE_NUMBER_FIELDS: Array<keyof Quote> = [
  "peRatio", "eps", "beta", "dividendYield", "employees",
  "afterHoursPrice", "afterHoursChange", "afterHoursChangePercent",
];
const STRING_FIELDS: Array<keyof Quote> = ["symbol", "name", "description", "currency", "exchange"];

function assertWellTypedQuote(q: Quote) {
  for (const k of NUMBER_FIELDS) assert.ok(isFiniteNum(q[k]), `${k}=${String(q[k])}`);
  for (const k of NULLABLE_NUMBER_FIELDS) assert.ok(q[k] === null || isFiniteNum(q[k]), `${k}=${String(q[k])}`);
  for (const k of STRING_FIELDS) assert.equal(typeof q[k], "string", k);
  for (const k of ["ceo", "founded", "sector", "kgId"] as const) assert.ok(q[k] === null || typeof q[k] === "string", k);
  if (q.hq) for (const v of Object.values(q.hq)) assert.equal(typeof v, "string");
}

function assertWellTypedPrice(p: PriceData) {
  for (const k of ["price", "change", "changePercent", "previousClose"] as const) assert.ok(isFiniteNum(p[k]), `${k}=${String(p[k])}`);
  for (const k of ["symbol", "exchange", "name", "currency", "kgId"] as const) assert.equal(typeof p[k], "string", k);
  for (const k of ["afterHoursPrice", "afterHoursChange", "afterHoursChangePercent"] as const) assert.ok(p[k] === null || isFiniteNum(p[k]), k);
}

/** Valid PriceData as the extractor produces it from well-formed data. */
const priceDataArb: fc.Arbitrary<PriceData> = listingArb(anyExchange).map(l => extractXh8wxfPrice([[[priceArray(l)]]])!);

// A JSON value that is sometimes shaped like the real payloads, so mutations
// reach deep code paths and not just the first type guard.
const mutatedArb = (base: any, junkArb: fc.Arbitrary<unknown> = fc.jsonValue()) => fc.tuple(junkArb, fc.array(fc.nat(), { maxLength: 6 }), fc.integer({ min: 0, max: 3 }))
  .map(([junk, path, mode]) => {
    if (mode === 0) return junk;
    const v = clone(base);
    let cur: any = v;
    for (const p of path) {
      if (!Array.isArray(cur) || cur.length === 0) break;
      const i = p % cur.length;
      if (mode === 1 || !Array.isArray(cur[i])) { cur[i] = junk; return v; }
      cur = cur[i];
    }
    if (Array.isArray(cur) && cur.length) cur[0] = junk;
    return v;
  });

/** Largest magnitude a generated number may have where finiteness or rounding is asserted (see I6, I8). */
const MAX_MAGNITUDE = 1e15;

/** JSON with realistic numbers (|x| < MAX_MAGNITUDE; larger ones are folded in). */
const realisticJsonArb = fc.jsonValue().map(function fold(v: any): any {
  if (typeof v === "number") return v % MAX_MAGNITUDE;
  if (Array.isArray(v)) return v.map(fold);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fold(x)]));
  return v;
});

/** JSON objects whose own toString/valueOf make String()/Number() throw (see I6b). */
const HOSTILE: any[] = JSON.parse('[{"toString":0},{"valueOf":[]},{"toString":{},"valueOf":false}]');
const hostileJsonArb = fc.oneof(realisticJsonArb, fc.constantFrom(...HOSTILE),
  fc.array(fc.oneof(fc.constantFrom(...HOSTILE), fc.integer()), { maxLength: 6 }));

// ---------------------------------------------------------------------------
// I1-I3 parseRpcCallbacks
// ---------------------------------------------------------------------------

test("I1 parseRpcCallbacks never throws and always returns well-typed callbacks", () => {
  const realEnvelope = encodeBatch([{ rpcId: "xh8wxf", data: REAL.xh8wxf, index: "1" }, { rpcId: "HqGpWd", data: REAL.hqgpwd, index: "2" }]);
  const inputs = fc.oneof(
    fc.string({ unit: "binary" }),
    fc.jsonValue().map(v => `)]}'\n\n${JSON.stringify(v)}`),
    fc.tuple(fc.nat(realEnvelope.length), fc.nat(realEnvelope.length), fc.string()).map(([a, b, s]) =>
      realEnvelope.slice(0, Math.min(a, b)) + s + realEnvelope.slice(Math.max(a, b))),
  );
  fc.assert(fc.property(inputs, raw => {
    const out = parseRpcCallbacks(raw);
    assert.ok(Array.isArray(out));
    for (const cb of out) {
      assert.equal(typeof cb.rpcId, "string");
      assert.equal(typeof cb.index, "string");
    }
  }), { numRuns: RUNS * 5 });
});

test("I2 parseRpcCallbacks inverts the batchexecute encoding (any payloads, ids, order, line split)", () => {
  const entryArb = fc.record({
    rpcId: fc.string(),
    data: fc.jsonValue().filter(v => v !== null),
    index: fc.string(),
  });
  fc.assert(fc.property(fc.array(entryArb, { maxLength: 12 }), permuteArb, (entries: Entry[], permute) => {
    const { entries: e, groups } = permute(entries);
    const out = parseRpcCallbacks(encodeBatch(e, groups));
    assert.equal(JSON.stringify(out), JSON.stringify(e.map(x => ({ rpcId: x.rpcId, data: x.data, index: x.index }))));
  }), { numRuns: RUNS * 2 });
});

test("I3 parseRpcResponse is exactly the HqGpWd array payloads of parseRpcCallbacks", () => {
  const entryArb = fc.record({ rpcId: fc.constantFrom("HqGpWd", "xh8wxf", "other"), data: fc.jsonValue().filter(v => v !== null), index: fc.string() });
  fc.assert(fc.property(fc.array(entryArb, { maxLength: 8 }), entries => {
    const raw = encodeBatch(entries);
    const expected = parseRpcCallbacks(raw).filter(c => c.rpcId === "HqGpWd" && Array.isArray(c.data)).map(c => c.data);
    assert.deepEqual(parseRpcResponse(raw), expected);
  }), { numRuns: RUNS });
});

// ---------------------------------------------------------------------------
// I4-I5 extractXh8wxfPrice
// ---------------------------------------------------------------------------

test("I4 extractXh8wxfPrice reads every field of a well-formed ticker array", () => {
  fc.assert(fc.property(listingArb(anyExchange), l => {
    const p = extractXh8wxfPrice([[[priceArray(l)]]]);
    assert.ok(p);
    assert.equal(p.price, l.price);
    assert.equal(p.change, l.change);
    assert.equal(p.changePercent, l.changePercent);
    assert.equal(p.previousClose, l.previousClose);
    assert.equal(p.symbol, l.symbol);
    assert.equal(p.exchange, l.exchange);
    assert.equal(p.name, l.name);
    assert.equal(p.afterHoursPrice, l.afterHours?.[0] ?? null);
    assert.equal(p.afterHoursChange, l.afterHours?.[1] ?? null);
    assert.equal(p.afterHoursChangePercent, l.afterHours?.[2] ?? null);
    assertWellTypedPrice(p);
  }), { numRuns: RUNS });
});

test("I5a extractXh8wxfPrice never throws on any JSON", () => {
  fc.assert(fc.property(mutatedArb(REAL.xh8wxf), v => { extractXh8wxfPrice(v); }), { numRuns: RUNS * 5 });
});

test("I5b extractXh8wxfPrice returns null or well-typed PriceData for any JSON", () => {
    fc.assert(fc.property(mutatedArb(REAL.xh8wxf), v => {
      const p = extractXh8wxfPrice(v);
      if (p) assertWellTypedPrice(p);
    }), { numRuns: RUNS * 5 });
  });

// ---------------------------------------------------------------------------
// I6-I8 buildQuote
// ---------------------------------------------------------------------------

test("I6 buildQuote never throws and returns a well-typed Quote for any fundamentals JSON and valid PriceData", () => {
  fc.assert(fc.property(
    fc.oneof(fc.constant(null), mutatedArb(REAL.hqgpwd[0][0], realisticJsonArb).map(v => Array.isArray(v) ? v : null)),
    fc.option(priceDataArb, { nil: null }),
    symbolArb, fc.string(),
    (f, p, sym, ex) => {
      const q = buildQuote(f, p, sym, ex);
      assertWellTypedQuote(q);
      assert.equal(q.symbol, q.symbol.toUpperCase());
    }), { numRuns: RUNS * 3 });
});

test("I6b buildQuote never throws on fundamentals holding objects with their own toString/valueOf keys", () => {
  const base = REAL.hqgpwd[0][0];
  for (const bad of HOSTILE) {
    for (let i = 0; i < base.length; i++) {
      const f = clone(base);
      f[i] = bad;
      assertWellTypedQuote(buildQuote(f, null, "X", "NASDAQ"));
      if (Array.isArray(f[3]) || i === 3 || i === 4) {
        f[3] = [bad, bad, bad, bad, bad];
        f[4] = [bad, bad, bad];
        assertWellTypedQuote(buildQuote(f, null, "X", "NASDAQ"));
      }
    }
  }
  fc.assert(fc.property(mutatedArb(base, hostileJsonArb), fc.option(priceDataArb, { nil: null }), (f, p) => {
    if (Array.isArray(f)) assertWellTypedQuote(buildQuote(f, p, "X", "NASDAQ"));
  }), { numRuns: RUNS * 3 });
  // The same objects in the other parsers' input.
  fc.assert(fc.property(mutatedArb(REAL.xhdx2e, hostileJsonArb), v => { extractIndices(v); }), { numRuns: RUNS * 3 });
  fc.assert(fc.property(mutatedArb(REAL.pr8h2e, hostileJsonArb), v => { extractFinancials(v); }), { numRuns: RUNS * 3 });
  const env = `)]}'\n\n${JSON.stringify([["wrb.fr", "x", "[]", null, null, null, HOSTILE[0]]])}\n`;
  assert.deepEqual(parseRpcCallbacks(env).map(c => c.index), [""]);
});

test("I7 buildQuote(price from any xh8wxf JSON) never throws", () => {
    fc.assert(fc.property(mutatedArb(REAL.xh8wxf), v => {
      const p = extractXh8wxfPrice(v);
      buildQuote(null, p, "X", "NASDAQ");
    }), { numRuns: RUNS * 5 });
  });

test("I8 buildQuote rounds prices to 2 dp and rounding is idempotent", () => {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  fc.assert(fc.property(priceDataArb, fc.boolean(), (p, withFund) => {
    const f = withFund ? REAL.hqgpwd[0][0] : null;
    const q = buildQuote(f, p, "X", "NASDAQ");
    for (const k of ["price", "change", "changePercent", "previousClose"] as const) {
      const src = k === "price" || k === "previousClose" ? p[k] || (f ? f[8] : 0) : p[k];
      assert.equal(q[k], round2(src), k);
      assert.equal(round2(q[k]), q[k], `${k} idempotent`);
    }
  }), { numRuns: RUNS });
  // |x| < 1e12: beyond that x * 100 nears 2^53 and round2 stops being exact (out of scope, see I8).
  fc.assert(fc.property(fc.double({ min: -1e12, max: 1e12, noNaN: true }), x => {
    const once = round2(x);
    assert.ok(Object.is(round2(once), once) || (once === 0 && round2(once) === 0));
  }), { numRuns: RUNS * 5 });
});

test("I9 buildQuote prefers live price data over fundamentals for symbol, name, exchange and kgId", () => {
  fc.assert(fc.property(priceDataArb, listingArb(anyExchange), (p, other) => {
    const q = buildQuote(fundArray(other), p, "fallback", "FALLBACK");
    assert.equal(q.symbol, p.symbol.toUpperCase() || "FALLBACK");
    assert.equal(q.name, p.name || other.name);
    assert.equal(q.exchange, p.exchange || other.exchange);
    assert.equal(q.kgId, p.kgId || `/m/${other.symbol.toLowerCase()}`);
  }), { numRuns: RUNS });
});

test("I16 regressions from the batching/parser PR: numeric strings convert, non-array fundamentals, key order", () => {
  // Finite numeric strings convert as before; only non-numeric values default to 0.
  const t = clone(REAL.xh8wxf[0][0][0]);
  t[5] = [10, "1.5", "-2.25"];
  const p = extractXh8wxfPrice([[[t]]])!;
  assert.equal(p.change, 1.5);
  assert.equal(p.changePercent, -2.25);
  t[5] = [10, "x", true];
  const p2 = extractXh8wxfPrice([[[t]]])!;
  assert.equal(p2.change, 0);
  assert.equal(p2.changePercent, 1, "true converts like Number(true), as num() always did");
  // Fundamentals that are not an array are ignored, not dereferenced.
  for (const f of [undefined, 5, "x", {}]) assert.doesNotThrow(() => buildQuote(f as any, p, "X", "NASDAQ"));
  // Key order of the pre-PR code: hq, sector, founded with fundamentals; hq, founded, sector without.
  const head = ["symbol", "name", "description", "price", "open", "high", "low", "previousClose", "change", "changePercent",
    "marketCap", "peRatio", "eps", "beta", "dividendYield", "volume", "avgVolume", "high52", "low52", "sharesOutstanding",
    "currency", "exchange", "ceo", "employees", "hq"];
  const tail = ["kgId", "afterHoursPrice", "afterHoursChange", "afterHoursChangePercent"];
  assert.deepEqual(Object.keys(buildQuote(REAL.hqgpwd[0][0], p, "X", "NASDAQ")), [...head, "sector", "founded", ...tail]);
  assert.deepEqual(Object.keys(buildQuote(null, p, "X", "NASDAQ")), [...head, "founded", "sector", ...tail]);
});

test("I10 buildQuoteFromRpc accepts all three nestings of the fundamentals array", () => {
  const f = REAL.hqgpwd[0][0];
  const a = buildQuoteFromRpc([[f]], "AAPL", "NASDAQ");
  assert.deepEqual(buildQuoteFromRpc([f], "AAPL", "NASDAQ"), a);
  assert.deepEqual(buildQuoteFromRpc(f, "AAPL", "NASDAQ"), a);
  assert.equal(a.sector, "Information Technology");
});

// ---------------------------------------------------------------------------
// I11-I12 extractFinancials / extractIndices
// ---------------------------------------------------------------------------

test("I11a extractFinancials keeps every quarter that has a current period, in input order", () => {
  const periodArb = fc.array(fc.option(fc.double({ noNaN: true, noDefaultInfinity: true }), { nil: null }), { minLength: 37, maxLength: 40 });
  const quarterArb = fc.tuple(fc.integer({ min: 1990, max: 2030 }), fc.integer({ min: 1, max: 4 }), fc.option(periodArb, { nil: null }), fc.option(periodArb, { nil: null }));
  fc.assert(fc.property(fc.array(quarterArb, { maxLength: 30 }), qs => {
    const out = extractFinancials([[[qs]]]);
    const kept = qs.filter(q => q[2]);
    assert.equal(out.length, kept.length);
    out.forEach((r, i) => {
      assert.equal(r.year, kept[i][0]);
      assert.equal(r.quarter, kept[i][1]);
      const v = kept[i][2]!;
      assert.equal(r.revenue, v[0]);
      assert.equal(r.netIncome, v[1]);
      assert.equal(r.eps, v[2]);
      assert.equal(r.profitMargin, v[3]);
      assert.equal(r.operatingIncome, v[4]);
      assert.equal(r.grossProfit, v[0] !== null && v[7] !== null ? v[0] - v[7] : null);
      assert.equal(r.totalAssets, v[23]);
      assert.equal(r.totalEquity, v[25]);
      assert.equal(r.sharesOutstanding, v[27]);
      assert.equal(r.fcf, v[31] ?? null);
      assert.equal(r.peRatio, null);
      assert.equal(r.priorYear === null, kept[i][3] === null);
    });
  }), { numRuns: RUNS });
});

test("I11b extractFinancials never throws on any JSON", () => {
    fc.assert(fc.property(mutatedArb(REAL.pr8h2e), v => { extractFinancials(v); }), { numRuns: RUNS * 5 });
  });

test("I11c recorded financials are unique and most-recent first (what the CLI's slice(0, 8) relies on)", () => {
  const fin = extractFinancials(REAL.pr8h2e);
  assert.ok(fin.length > 100);
  for (let i = 1; i < fin.length; i++) {
    const a = fin[i - 1].year * 10 + fin[i - 1].quarter;
    const b = fin[i].year * 10 + fin[i].quarter;
    assert.ok(a > b, `${a} > ${b}`);
  }
  for (const q of fin) assert.ok(q.quarter >= 1 && q.quarter <= 4);
});

test("I12a extractIndices never throws and returns well-typed indices for any JSON", () => {
  fc.assert(fc.property(mutatedArb(REAL.xhdx2e), v => {
    for (const i of extractIndices(v)) {
      for (const k of ["price", "change", "changePercent", "previousClose"] as const) assert.ok(isFiniteNum(i[k]), k);
    }
  }), { numRuns: RUNS * 5 });
});

test("I12b extractIndices string fields are strings for any mutation of the real payload", () => {
    const v = clone(REAL.xhdx2e);
    v[0][0][1][0][1][0] = ["", [true, 1], 5];
    for (const i of extractIndices(v)) for (const k of ["symbol", "exchange", "name"] as const) assert.equal(typeof i[k], "string", k);
    fc.assert(fc.property(mutatedArb(REAL.xhdx2e), v => {
      for (const i of extractIndices(v)) for (const k of ["symbol", "exchange", "name"] as const) assert.equal(typeof i[k], "string", k);
    }), { numRuns: RUNS * 5 });
  });

test("I12c recorded indices parse to the five documented indices", () => {
  const idx = extractIndices(REAL.xhdx2e);
  assert.deepEqual(idx.map(i => i.symbol), [".DJI", ".INX", ".IXIC", "RUT", "OSPTX"]);
  for (const i of idx) assert.ok(i.price > 0 && i.name.length > 0);
});

// ---------------------------------------------------------------------------
// I13-I15 parseQuotePage
// ---------------------------------------------------------------------------

function pageFor(ticker: any[], fund: any[] | null): string {
  const cb = (k: string, d: any) => `<script>AF_initDataCallback({key: '${k}', hash: '1', data:${JSON.stringify(d)}, sideChannel: {}});</script>`;
  return `<html>${cb("ds:2", [[[ticker]]])}${fund ? cb("ds:4", [[fund]]) : ""}</html>`;
}

test("I13 recorded quote pages parse to the requested ticker with fundamentals", () => {
  for (const [name, exch] of [["AAPL", "NASDAQ"], ["SPY", "NYSEARCA"]]) {
    const { price, fundamentals } = parseQuotePage(fixturePage(name));
    assert.ok(price && fundamentals);
    assert.equal(price.symbol, name);
    assert.equal(price.exchange, exch);
    const q = buildQuote(fundamentals, price, name, exch);
    assertWellTypedQuote(q);
    assert.ok(q.marketCap > 0 && q.description.length > 50);
  }
  const aapl = buildQuote(parseQuotePage(fixturePage("AAPL")).fundamentals, null, "AAPL", "NASDAQ");
  assert.equal(aapl.founded, "1976-04-01");
  assert.equal(aapl.hq?.city, "Cupertino");
  assert.equal(aapl.sector, "Information Technology");
  // The page's ds:2 is the same payload the xh8wxf RPC returns.
  assert.deepEqual(parseQuotePage(fixturePage("AAPL")).price, extractXh8wxfPrice(dsBlocks(fixturePage("AAPL"))["ds:2"]));
});

test("I14 page scrape and xh8wxf RPC give the same Quote for the same ticker data", () => {
  fc.assert(fc.property(listingArb(anyExchange), fc.boolean(), (l, withFund) => {
    const t = priceArray(l);
    const f = withFund ? fundArray(l) : null;
    const page = parseQuotePage(pageFor(t, f));
    const rpc = extractXh8wxfPrice(JSON.parse(JSON.stringify([[[t]]]))); // same JSON hop the page takes
    assert.deepEqual(buildQuote(page.fundamentals, page.price, "x", "y"), buildQuote(f, rpc, "x", "y"));
  }), { numRuns: RUNS });
});

test("I15a parseQuotePage never throws on any string or mutated page", () => {
  const base = pageFor(REAL.xh8wxf[0][0][0], REAL.hqgpwd[0][0]);
  const inputs = fc.oneof(
    fc.string({ maxLength: 400 }),
    fc.tuple(fc.nat(base.length), fc.nat(base.length), fc.string({ maxLength: 40 })).map(([a, b, s]) =>
      base.slice(0, Math.min(a, b)) + s + base.slice(Math.max(a, b))),
    mutatedArb(REAL.xh8wxf[0][0][0]).map(t => pageFor(Array.isArray(t) ? t : [t], null)),
  );
  fc.assert(fc.property(inputs, html => {
    const r = parseQuotePage(html);
    assert.ok(r.price === null || typeof r.price === "object");
  }), { numRuns: RUNS * 3 });
});

test("I15b parseQuotePage returns well-typed PriceData for any page it accepts", () => {
    fc.assert(fc.property(listingArb(anyExchange), fc.constantFrom(null, "1.5", true), (l, bad) => {
      const t = priceArray(l);
      t[5][1] = bad;
      const p = parseQuotePage(pageFor(t, null)).price;
      if (p) assertWellTypedPrice(p);
    }), { numRuns: 20 });
  });

test("I15c parseQuotePage runs in near-linear time on adversarial input",
  { todo: "COUNTEREXAMPLE docs/invariants.md#i15c" }, () => {
    const unit = "AF_initDataCallback({key: 'ds:1', data:[1]";
    const time = (n: number) => { const s = performance.now(); parseQuotePage(unit.repeat(n)); return performance.now() - s; };
    time(20);
    const small = Math.max(time(40), 0.5);
    const large = time(160);
    // 4x the input may cost at most ~4x (allow 16x for noise); it costs ~60x+.
    assert.ok(large < small * 16, `40 units ${small.toFixed(1)} ms, 160 units ${large.toFixed(1)} ms`);
  });
