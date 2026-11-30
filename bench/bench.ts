/**
 * Reproducible benchmark. No network: requests go to the in-process fake from
 * test/helpers.ts with a fixed simulated round trip (RTT_MS, default 50 ms).
 *
 *   npm run bench            # median of 5 runs per path
 *   RTT_MS=120 npm run bench
 */
import { batchQuote, quote, parseQuotePage, parseRpcCallbacks } from "../src/index.js";
import { installFakeFinance, fixturePage, encodeBatch, priceArray, fundArray, type Listing } from "../test/helpers.js";

const RTT = Number(process.env.RTT_MS ?? 50);
const RUNS = Number(process.env.BENCH_RUNS ?? 5);

const listing = (symbol: string, exchange: string): Listing => ({
  symbol, exchange, name: `${symbol} Inc`, price: 10, change: 0.1, changePercent: 1, previousClose: 9.9, afterHours: null, fundamentals: true,
});

const KNOWN = ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA", "JPM", "V", "SPY", "QQQ", "KO", "RY", "TD", "XOM", "WMT", "PG", "HD", "BAC", "DIS"];
const unknown = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`);

async function median(fn: () => Promise<unknown> | unknown): Promise<number> {
  const xs: number[] = [];
  await fn(); // warm-up
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    await fn();
    xs.push(performance.now() - t0);
  }
  xs.sort((a, b) => a - b);
  return xs[Math.floor(xs.length / 2)];
}

async function network(label: string, listings: Listing[], run: () => Promise<unknown>) {
  let requests = 0;
  const ms = await median(async () => {
    const s = installFakeFinance(listings, { delay: () => RTT });
    try { await run(); requests = s.calls.length; } finally { s.restore(); }
  });
  console.log(`${label.padEnd(58)} ${ms.toFixed(1).padStart(9)} ms  ${String(requests).padStart(3)} requests`);
}

async function cpu(label: string, iterations: number, fn: () => unknown) {
  const ms = await median(() => { for (let i = 0; i < iterations; i++) fn(); });
  console.log(`${label.padEnd(58)} ${(ms / iterations).toFixed(3).padStart(9)} ms/op`);
}

const knownListings = KNOWN.map(s => listing(s, ["RY", "TD"].includes(s) ? "TSE" : ["JPM", "V", "KO", "XOM", "WMT", "PG", "HD", "BAC", "DIS"].includes(s) ? "NYSE" : s === "SPY" ? "NYSEARCA" : "NASDAQ"));
const otc = unknown(10, "Q").map(s => listing(s, "OTCMKTS"));
const tse = unknown(10, "Z").map(s => listing(s, "TSE"));
const many = unknown(100, "W").map(s => listing(s, "NASDAQ"));

console.log(`node ${process.version}, RTT ${RTT} ms, median of ${RUNS}`);
await network("batchQuote 20 known tickers", knownListings, () => batchQuote(KNOWN));
await network("batchQuote 100 unknown tickers, all on NASDAQ", many, () => batchQuote(many.map(l => l.symbol)));
await network("batchQuote 20 known + 10 unknown on TSE", [...knownListings, ...tse], () => batchQuote([...KNOWN, ...tse.map(l => l.symbol)]));
await network("batchQuote 10 unknown on OTCMKTS (worst case)", otc, () => batchQuote(otc.map(l => l.symbol)));
await network("quote 1 known ticker", knownListings, () => quote("AAPL"));
await network("quote 1 unknown ticker on OTCMKTS", otc, () => quote(otc[0].symbol));

const page = fixturePage("AAPL");
await cpu(`parseQuotePage, recorded AAPL page (${(page.length / 1024).toFixed(0)} KB)`, 200, () => parseQuotePage(page));
const big = encodeBatch(knownListings.concat(many.slice(0, 20)).flatMap((l, i) => [
  { rpcId: "xh8wxf", data: [[[priceArray(l)]]], index: String(2 * i + 1) },
  { rpcId: "HqGpWd", data: [[fundArray(l)]], index: String(2 * i + 2) },
]));
await cpu(`parseRpcCallbacks, 40-ticker response (${(big.length / 1024).toFixed(0)} KB)`, 200, () => parseRpcCallbacks(big));

const { spawnSync } = await import("node:child_process");
const cli = new URL("../bin/cli.js", import.meta.url).pathname;
await cpu("CLI startup (stockpile --version)", 10, () => spawnSync(process.execPath, [cli, "--version"]));
