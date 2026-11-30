/**
 * Exchange-map invariants. The five ticker sets are finite literals, so these
 * are exhaustive checks (proofs over the whole domain), read from the source.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { resolveExchange, FALLBACK_EXCHANGES } from "../src/index.js";
import { RUNS } from "./helpers.js";

const SRC = readFileSync(new URL("../../src/exchanges.ts", import.meta.url), "utf8");

function literalSets(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const m of SRC.matchAll(/const (\w+)_TICKERS = new Set\(\[([\s\S]*?)\]\);/g)) {
    const body = m[2].replace(/\/\/.*$/gm, "");
    out[m[1]] = [...body.matchAll(/"([^"]*)"/g)].map(x => x[1]);
  }
  return out;
}

const SETS = literalSets();
const ORDER = ["NASDAQ", "NYSE", "NYSEARCA", "BATS", "TSE"];

test("E1 the five exchange sets are exactly the ones resolveExchange checks, and are pairwise disjoint (exhaustive)", () => {
  assert.deepEqual(Object.keys(SETS), ORDER);
  const owner = new Map<string, string>();
  const clashes: string[] = [];
  for (const ex of ORDER) for (const s of SETS[ex]) {
    const prev = owner.get(s);
    if (prev && prev !== ex) clashes.push(`${s}: ${prev} & ${ex}`);
    owner.set(s, prev ?? ex);
  }
  assert.deepEqual(clashes, []);
});

test("E2 every literal symbol is upper-case and trimmed, so it is reachable (exhaustive)", () => {
  for (const ex of ORDER) for (const s of SETS[ex]) {
    assert.equal(s, s.toUpperCase().trim(), `${ex}:${JSON.stringify(s)}`);
    assert.ok(s.length > 0);
  }
});

test("E3 resolveExchange maps every listed symbol, in any case, to its set (exhaustive)", () => {
  for (const ex of ORDER) for (const s of SETS[ex]) {
    assert.equal(resolveExchange(s), ex);
    assert.equal(resolveExchange(s.toLowerCase()), ex);
  }
});

test("E4 resolveExchange is total, case-insensitive, and returns a known exchange or null", () => {
  fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 12 }), s => {
    const r = resolveExchange(s);
    assert.ok(r === null || ORDER.includes(r));
    assert.equal(resolveExchange(s.toLowerCase()), resolveExchange(s.toUpperCase()));
  }), { numRuns: RUNS * 10 });
});

test("E5 symbols the source says collide with US listings are not mapped to TSE", () => {
  for (const s of ["K", "T", "SHOP"]) assert.notEqual(resolveExchange(s), "TSE");
});

test("E6 FALLBACK_EXCHANGES has no duplicates, starts with the default guess NASDAQ, covers every mapped exchange and ends with BATS", () => {
  assert.equal(new Set(FALLBACK_EXCHANGES).size, FALLBACK_EXCHANGES.length);
  assert.equal(FALLBACK_EXCHANGES[0], "NASDAQ");
  for (const ex of ORDER) assert.ok((FALLBACK_EXCHANGES as readonly string[]).includes(ex));
  // BATS is tried last: it adds a round only for tickers found nowhere else.
  assert.equal(FALLBACK_EXCHANGES[FALLBACK_EXCHANGES.length - 1], "BATS");
});

test("E7 no symbol is listed twice within one set (exhaustive)", () => {
  for (const ex of ORDER) {
    const dupes = SETS[ex].filter((s, i, a) => a.indexOf(s) !== i);
    assert.deepEqual(dupes, [], ex);
  }
});

// Every entry was checked live on 2026-11-30 with one gCvqoe request per 40
// symbols (see the comment in src/exchanges.ts). These pin the corrections.
test("E8 entries Google lists elsewhere are mapped to Google's listing; dropped listings are unmapped", () => {
  const expect: Record<string, string | null> = {
    NET: "NYSE", SNOW: "NYSE", UBER: "NYSE", KHC: "NYSE", AZN: "NYSE", FITB: "NYSE",
    WMT: "NASDAQ", UAL: "NASDAQ", HON: "NASDAQ", GM: "NASDAQ", CSX: "NASDAQ", CEG: "NASDAQ",
    IEF: "NASDAQ", SHY: "NASDAQ", EMB: "NASDAQ",
    ARKK: "BATS", IEFA: "BATS", INDA: "BATS", FBTC: "BATS",
    // gone from Google under these symbols (acquired, delisted or renamed)
    SQ: null, BK: null, ANSS: null, SPLK: null, WBA: null, DFS: null, HES: null, K: null,
    GPS: null, ABC: null, SPLG: null, HSE: null, TFI: null,
  };
  for (const [sym, ex] of Object.entries(expect)) assert.equal(resolveExchange(sym), ex, sym);
});
