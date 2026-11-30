/**
 * Test helpers: recorded fixtures, a batchexecute encoder and an in-process
 * fake of the Google Finance endpoints. Nothing here touches the network.
 *
 * Fixtures: test/fixtures/page-{AAPL,SPY}.html are two quote pages recorded
 * once with plain GETs (2026-11-30), trimmed to their AF_initDataCallback
 * blocks (news and analyst blocks removed). Their ds:* blocks carry the same payloads the RPCs return:
 *   ds:2  -> xh8wxf (price)        ds:4  -> HqGpWd (fundamentals)
 *   ds:16 -> Pr8h2e (financials)   ds:0  -> Xhdx2e (indices)
 * The batchexecute envelope around them is synthesised by encodeBatch().
 */
import { readFileSync } from "node:fs";
import fc from "fast-check";

export const RUNS = Number(process.env.FC_RUNS ?? 200);

const FIXTURE_DIR = new URL("../../test/fixtures/", import.meta.url);

export function fixturePage(name: string): string {
  return readFileSync(new URL(`page-${name}.html`, FIXTURE_DIR), "utf8");
}

export function dsBlocks(html: string): Record<string, any> {
  const out: Record<string, any> = {};
  for (const m of html.matchAll(/AF_initDataCallback\(\{key: '(ds:\d+)'[\s\S]*?data:([\s\S]*?), sideChannel/g)) {
    out[m[1]] = JSON.parse(m[2]);
  }
  return out;
}

const AAPL = dsBlocks(fixturePage("AAPL"));
export const REAL = {
  xh8wxf: AAPL["ds:2"],
  hqgpwd: AAPL["ds:4"],
  pr8h2e: AAPL["ds:16"],
  xhdx2e: AAPL["ds:0"],
};

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------------------
// batchexecute envelope
// ---------------------------------------------------------------------------

export type Entry = { rpcId: string; data: any; index: string };

/**
 * Encode entries the way batchexecute does: ")]}'" prefix, then chunks of
 * "<length>\n<json array of envelopes>\n". `groups` splits entries across
 * chunks (each chunk is one line); trailer entries ("di", "af.httprm") are
 * appended like the real endpoint does.
 */
export function encodeBatch(entries: Entry[], groups: number[] = [entries.length]): string {
  let out = ")]}'\n\n";
  let i = 0;
  const chunks: any[][] = [];
  for (const g of groups) {
    chunks.push(entries.slice(i, i + g).map(e =>
      ["wrb.fr", e.rpcId, e.data === null ? null : JSON.stringify(e.data), null, null, null, e.index]));
    i += g;
  }
  if (i < entries.length) chunks.push(entries.slice(i).map(e =>
    ["wrb.fr", e.rpcId, e.data === null ? null : JSON.stringify(e.data), null, null, null, e.index]));
  chunks.push([["di", 42], ["af.httprm", 41, "-123456789", 11]]);
  for (const c of chunks) {
    const json = JSON.stringify(c);
    out += `${json.length}\n${json}\n`;
  }
  return out;
}

export function decodeRequest(body: string): Array<[string, string, null, string]> {
  if (!body.startsWith("f.req=")) throw new Error("bad body");
  return JSON.parse(decodeURIComponent(body.slice("f.req=".length)))[0];
}

// ---------------------------------------------------------------------------
// Fake market
// ---------------------------------------------------------------------------

export interface Listing {
  symbol: string;
  exchange: string;
  name: string;
  price: number;
  change: number;
  changePercent: number;
  previousClose: number;
  afterHours: [number, number, number] | null;
  fundamentals: boolean;
}

export function priceArray(l: Listing): any[] {
  const t = clone(REAL.xh8wxf[0][0][0]);
  t[0] = `/m/${l.symbol.toLowerCase()}`;
  t[1] = [l.symbol, l.exchange];
  t[2] = l.name;
  t[5] = [l.price, l.change, l.changePercent, 2, 2, 2];
  t[7] = l.previousClose;
  t[16] = l.afterHours ? [...l.afterHours, 2, 2, 2] : null;
  t[21] = `${l.symbol}:${l.exchange}`;
  return t;
}

export function fundArray(l: Listing): any[] {
  const f = clone(REAL.hqgpwd[0][0]);
  f[0] = `/m/${l.symbol.toLowerCase()}`;
  f[1] = l.name;
  f[8] = l.previousClose;
  f[24] = l.exchange;
  return f;
}

export interface FakeServer {
  calls: Array<{ url: string; items: Array<[string, string, null, string]> | null }>;
  maxInFlight: number;
  restore(): void;
}

export interface FakeOptions {
  /** Shuffle callbacks / split lines with this seed-free permutation. */
  permute?: (entries: Entry[]) => { entries: Entry[]; groups: number[] };
  /** Per-request delay in ms (for concurrency checks). */
  delay?: (callNo: number) => number;
  /** Return an HTTP status instead of a body for a given call. */
  status?: (callNo: number) => number;
  /** Page HTML for GET /finance/quote/SYM:EXCH, or null for 404. */
  page?: (symbol: string, exchange: string) => string | null;
  /** Pr8h2e payload to answer with instead of the recorded AAPL one. */
  pr8h2e?: unknown;
}

export function installFakeFinance(listings: Listing[], opts: FakeOptions = {}): FakeServer {
  const byKey = new Map(listings.map(l => [JSON.stringify([l.symbol, l.exchange]), l]));
  const original = globalThis.fetch;
  let inFlight = 0;
  let started = 0;
  const server: FakeServer = {
    calls: [],
    maxInFlight: 0,
    restore: () => { globalThis.fetch = original; },
  };

  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    const callNo = started++;
    inFlight++;
    server.maxInFlight = Math.max(server.maxInFlight, inFlight);
    try {
      const d = opts.delay?.(callNo) ?? 0;
      if (d > 0) await new Promise(r => setTimeout(r, d));
      else await Promise.resolve();

      if (url.includes("/finance/quote/")) {
        server.calls.push({ url, items: null });
        const [sym, ex] = decodeURIComponent(url.split("/finance/quote/")[1]).split(":");
        const html = opts.page?.(sym, ex) ?? null;
        return html === null ? new Response("not found", { status: 404 }) : new Response(html, { status: 200 });
      }

      const items = decodeRequest(String(init.body));
      server.calls.push({ url, items });
      const status = opts.status?.(callNo) ?? 200;
      if (status !== 200) return new Response("", { status, statusText: "fake" });

      const entries: Entry[] = items.map(([rpcId, inner, , index]) => {
        const req = JSON.parse(inner);
        if (rpcId === "xh8wxf" || rpcId === "HqGpWd") {
          const [sym, ex] = req[0][0][1];
          const l = byKey.get(JSON.stringify([sym, ex]));
          if (!l) return { rpcId, data: null, index };
          if (rpcId === "xh8wxf") return { rpcId, data: [[[priceArray(l)]]], index };
          return { rpcId, data: l.fundamentals ? [[fundArray(l)]] : [[]], index };
        }
        if (rpcId === "Pr8h2e") return { rpcId, data: opts.pr8h2e ?? REAL.pr8h2e, index };
        if (rpcId === "Xhdx2e") return { rpcId, data: REAL.xhdx2e, index };
        return { rpcId, data: null, index };
      });
      const { entries: e2, groups } = opts.permute ? opts.permute(entries) : { entries, groups: [entries.length] };
      return new Response(encodeBatch(e2, groups), { status: 200 });
    } finally {
      inFlight--;
    }
  }) as typeof fetch;

  return server;
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

export const symbolArb = fc.stringMatching(/^[A-Z]{1,5}(\.[A-Z])?$/);
export const priceArb = fc.double({ min: 0.01, max: 1e6, noNaN: true, noDefaultInfinity: true });
export const smallDouble = fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true });

export function listingArb(exchangeArb: fc.Arbitrary<string>, symbol = symbolArb): fc.Arbitrary<Listing> {
  return fc.record({
    symbol,
    exchange: exchangeArb,
    name: fc.string({ minLength: 1, maxLength: 20 }),
    price: priceArb,
    change: smallDouble,
    changePercent: smallDouble,
    previousClose: priceArb,
    afterHours: fc.option(fc.tuple(priceArb, smallDouble, smallDouble), { nil: null }),
    fundamentals: fc.boolean(),
  });
}

/** A random permutation of entries split into random line groups. */
export const permuteArb = fc.tuple(fc.integer(), fc.integer({ min: 1, max: 5 })).map(([seed, parts]) =>
  (entries: Entry[]) => {
    const e = [...entries];
    let s = seed >>> 0;
    for (let i = e.length - 1; i > 0; i--) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const j = s % (i + 1);
      [e[i], e[j]] = [e[j], e[i]];
    }
    const size = Math.max(1, Math.ceil(e.length / parts));
    const groups: number[] = [];
    for (let i = 0; i < e.length; i += size) groups.push(Math.min(size, e.length - i));
    return { entries: e, groups };
  });
