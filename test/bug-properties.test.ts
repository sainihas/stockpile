/**
 * One property per real bug fix in the history. See docs/bug-properties.md.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import fc from "fast-check";
import { quote, batchQuote, resolveExchange, FALLBACK_EXCHANGES } from "../src/index.js";
import { RUNS, installFakeFinance, listingArb } from "./helpers.js";

const REPO = new URL("../../", import.meta.url);

// a7417c6 "Add TSE and OTCMKTS to fallback exchanges": unknown tickers that
// only list on TSE or OTCMKTS were reported NOT_FOUND / dropped.
test("a7417c6: an unknown ticker listed on any supported exchange is found by quote() and batchQuote()", async () => {
  const unknownSymbol = fc.stringMatching(/^[A-Z]{3,5}$/).filter(s => resolveExchange(s) === null);
  const home = fc.constantFrom("NASDAQ", "NYSE", "NYSEARCA", "TSE", "OTCMKTS");
  await fc.assert(
    fc.asyncProperty(listingArb(home, unknownSymbol), async (l) => {
      const server = installFakeFinance([{ ...l, fundamentals: true }]);
      try {
        const q = await quote(l.symbol);
        assert.equal(q.exchange, l.exchange);
        assert.equal(q.symbol, l.symbol);
        const b = await batchQuote([l.symbol]);
        assert.equal(b.length, 1);
        assert.equal(b[0].exchange, l.exchange);
      } finally {
        server.restore();
      }
    }),
    { numRuns: Math.min(RUNS, 100) },
  );
  // The fix itself, stated directly.
  for (const ex of ["TSE", "OTCMKTS"]) assert.ok((FALLBACK_EXCHANGES as readonly string[]).includes(ex));
});

// 09d0049 "Add bun export condition for direct TS consumption from GitHub
// installs": dist/ is gitignored, so a GitHub install (how Orbi consumes
// stockpile under Bun) had no file behind the package entry point.
test("09d0049: every export condition resolves to a file present in a GitHub checkout, or to dist/ built output", () => {
  const pkg = JSON.parse(readFileSync(new URL("package.json", REPO), "utf8"));
  const root = pkg.exports["."];
  const keys = Object.keys(root);
  // Conditions are matched in key order: bun must come before import/require.
  assert.equal(keys[0], "bun");
  const bunTarget: string = root.bun;
  assert.ok(!bunTarget.startsWith("./dist/"), "bun target must not need a build");
  assert.ok(existsSync(new URL(bunTarget, REPO)), `${bunTarget} exists`);
  // Everything else points into dist/ (built by prepublishOnly).
  const walk = (v: any): string[] => typeof v === "string" ? [v] : Object.values(v).flatMap(walk);
  for (const k of keys.slice(1)) for (const t of walk(root[k])) assert.ok(t.startsWith("./dist/"), t);
});
