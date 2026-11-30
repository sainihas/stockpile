/**
 * Transport for the FinHubUi batchexecute endpoint used by the current
 * Google Finance web app. Several RPC calls can share one POST.
 *
 * Wire format (see docs/endpoints.md):
 *   POST https://www.google.com/finance/_/FinHubUi/data/batchexecute?rpcids=a,b&hl=en
 *   body: f.req=[[["<rpcid>","<json args>",null,"<call index>"], ...]]
 *   reply: )]}'  then chunks of JSON arrays holding
 *          ["wrb.fr","<rpcid>","<json payload>"|null,null,null,[<status>]|null,"<call index>"]
 */
import { GFinanceError, fetchWithTimeout } from "./client.js";
import { str } from "./parser.js";
import type { HubOptions, InstrumentInput, InstrumentRef } from "./hub-types.js";
import { resolveExchange } from "./exchanges.js";

export const HUB_RPC_ENDPOINT = "https://www.google.com/finance/_/FinHubUi/data/batchexecute";
const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DEFAULT_TIMEOUT = 10_000;

/** One RPC call inside a batch. */
export interface RpcCall {
  rpcId: string;
  args: unknown;
}

/** Result of one call: `data` is the decoded payload, or `status` is Google's error status. */
export interface RpcResult {
  rpcId: string;
  data: any;
  /** gRPC-style status code when the call failed (3 invalid argument, 5 not found, 7/16 auth required, 13 internal). */
  status: number | null;
}

/**
 * Decode a batchexecute body into results keyed by call index ("1", "2", ...).
 * Tolerates the length-prefixed chunk framing and unknown envelope entries.
 */
export function decodeBatch(raw: string): Map<string, RpcResult> {
  const out = new Map<string, RpcResult>();
  const body = raw.replace(/^\)\]\}'\s*/, "");
  for (const line of body.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("[")) continue;
    let env: unknown;
    try {
      env = JSON.parse(t);
    } catch {
      continue;
    }
    if (!Array.isArray(env)) continue;
    for (const e of env) {
      if (!Array.isArray(e) || e[0] !== "wrb.fr" || typeof e[1] !== "string") continue;
      // str() never coerces objects, so a hostile index cannot throw.
      const index = str(e[6], "generic");
      let data: any = null;
      if (typeof e[2] === "string") {
        try {
          data = JSON.parse(e[2]);
        } catch {
          data = null;
        }
      }
      const statusArr = e[5];
      const status =
        Array.isArray(statusArr) && typeof statusArr[0] === "number" && Number.isFinite(statusArr[0])
          ? statusArr[0]
          : null;
      out.set(index, { rpcId: e[1], data, status });
    }
  }
  return out;
}

/** Encode calls as the `f.req` form body. Call i gets index String(i + 1). */
export function encodeBatch(calls: RpcCall[]): string {
  const items = calls.map((c, i) => [c.rpcId, JSON.stringify(c.args), null, String(i + 1)]);
  return `f.req=${encodeURIComponent(JSON.stringify([items]))}`;
}

interface RawReply {
  status: number;
  statusText: string;
  ok: boolean;
  url: string;
  text: string;
}

function looksBlocked(r: RawReply): boolean {
  if (r.url.includes("/sorry/")) return true;
  return !r.text.startsWith(")]}'") && /unusual traffic|captcha/i.test(r.text.slice(0, 5000));
}

/**
 * Run RPC calls in one POST. Throws GFinanceError on transport failures
 * (TIMEOUT, NETWORK_ERROR, RATE_LIMITED, HTTP_ERROR) exactly like the rest of
 * the client (shared fetchWithTimeout: the body read is inside the timeout);
 * per-call failures are returned as `status` so a batch can partly succeed.
 */
export async function callRpcs(calls: RpcCall[], options: HubOptions = {}): Promise<RpcResult[]> {
  if (calls.length === 0) return [];
  const ua = options.userAgent ?? DEFAULT_UA;
  const timeout = options.timeout ?? DEFAULT_TIMEOUT;
  const params = new URLSearchParams();
  params.set("rpcids", [...new Set(calls.map((c) => c.rpcId))].join(","));
  params.set("hl", options.hl ?? "en");
  if (options.gl) params.set("gl", options.gl);

  const reply = await fetchWithTimeout<RawReply>(
    `${HUB_RPC_ENDPOINT}?${params.toString()}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        "user-agent": ua,
        origin: "https://www.google.com",
        referer: "https://www.google.com/finance/",
      },
      body: encodeBatch(calls),
    },
    timeout,
    async (res) => ({
      status: res.status,
      statusText: res.statusText,
      ok: res.ok,
      url: res.url ?? "",
      text: await res.text(),
    }),
  );

  if (reply.status === 429 || looksBlocked(reply)) {
    throw new GFinanceError("Rate limited by Google Finance (HTTP 429)", "RATE_LIMITED");
  }
  if (!reply.ok) {
    throw new GFinanceError(`HTTP ${reply.status}: ${reply.statusText}`, "HTTP_ERROR");
  }

  const decoded = decodeBatch(reply.text);
  return calls.map((c, i) => decoded.get(String(i + 1)) ?? { rpcId: c.rpcId, data: null, status: null });
}

/**
 * Run a single call and return its payload. Throws NO_DATA when Google returns
 * nothing, AUTH_REQUIRED for signed-in-only RPCs, RPC_ERROR for other statuses.
 */
export async function callRpc(rpcId: string, args: unknown, options?: HubOptions): Promise<any> {
  const [r] = await callRpcs([{ rpcId, args }], options);
  return unwrap(r, rpcId);
}

export function unwrap(r: RpcResult, rpcId: string): any {
  if (r.status !== null) {
    if (r.status === 7 || r.status === 16) {
      throw new GFinanceError(`${rpcId} requires a signed-in Google account`, "AUTH_REQUIRED");
    }
    throw new GFinanceError(`${rpcId} failed with status ${r.status}`, "RPC_ERROR");
  }
  if (r.data === null || r.data === undefined) {
    throw new GFinanceError(`No data returned by ${rpcId}`, "NO_DATA");
  }
  return r.data;
}

// ---------------------------------------------------------------------------
// Instrument references
// ---------------------------------------------------------------------------

const PAIR_RE = /^([A-Z0-9]{2,10})-([A-Z]{3,5})$/;

/**
 * Resolve user input into an instrument reference.
 * `"BTC-USD"` / `"USD-CAD"` and `{ base, quote }` are pairs; `"SHOP:TSE"` and
 * `{ symbol, exchange }` are explicit listings; a bare symbol uses the known
 * exchange table and otherwise defaults to NASDAQ (like `quote()`).
 */
export function toInstrumentRef(input: InstrumentInput): InstrumentRef {
  if (typeof input === "object" && input !== null) {
    if ("base" in input) {
      return { symbol: input.base.toUpperCase(), exchange: null, quote: input.quote.toUpperCase() };
    }
    return { symbol: input.symbol.toUpperCase(), exchange: input.exchange.toUpperCase(), quote: null };
  }
  const s = String(input).trim().toUpperCase();
  const colon = s.lastIndexOf(":");
  if (colon > 0) return { symbol: s.slice(0, colon), exchange: s.slice(colon + 1), quote: null };
  const pair = PAIR_RE.exec(s);
  if (pair && resolveExchange(s) === null) return { symbol: pair[1], exchange: null, quote: pair[2] };
  return { symbol: s, exchange: resolveExchange(s) ?? "NASDAQ", quote: null };
}

/** The wire form of an instrument: `[null,[sym,exch]]` or `[null,null,[base,quote]]`. */
export function instrumentArg(ref: InstrumentRef): unknown[] {
  return ref.exchange !== null ? [null, [ref.symbol, ref.exchange]] : [null, null, [ref.symbol, ref.quote]];
}
