/**
 * Exchange-map invariants. The four ticker sets are finite literals, so these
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
const ORDER = ["NASDAQ", "NYSE", "NYSEARCA", "TSE"];

test("E1 the four exchange sets are exactly the ones resolveExchange checks, and are pairwise disjoint (exhaustive)", () => {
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

test("E6 FALLBACK_EXCHANGES has no duplicates and starts with the default guess, NASDAQ", () => {
  assert.equal(new Set(FALLBACK_EXCHANGES).size, FALLBACK_EXCHANGES.length);
  assert.equal(FALLBACK_EXCHANGES[0], "NASDAQ");
  for (const ex of ORDER) assert.ok((FALLBACK_EXCHANGES as readonly string[]).includes(ex));
});

test("E7 no symbol is listed twice within one set (exhaustive)", () => {
  for (const ex of ORDER) {
    const dupes = SETS[ex].filter((s, i, a) => a.indexOf(s) !== i);
    assert.deepEqual(dupes, [], ex);
  }
});
