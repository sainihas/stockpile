/**
 * Earnings-call content: call history with files (wKsYyb), transcripts
 * (Google's own via Iaiw6c, else the Quartr files Google links to) and
 * Google's generated highlights, insights and suggested questions
 * (Xs5i3b, wj5Bh). Read-only, logged-out; see docs/endpoints.md §3.12-3.13.
 */
import { GFinanceError, fetchWithTimeout } from "./client.js";
import { callRpcs, instrumentArg, toInstrumentRef, unwrap } from "./rpc.js";
import type { RpcCall, RpcResult } from "./rpc.js";
import {
  buildTranscript,
  parseCallHighlights,
  parseCallQuestions,
  parseEarningsCalls,
  parseGoogleTranscript,
  parseLatestCall,
  parseQuartrLive,
  parseQuartrTranscript,
} from "./earnings-parsers.js";
import type { CallRow, RawParagraph } from "./earnings-parsers.js";
import type { InstrumentInput, InstrumentRef } from "./hub-types.js";
import type {
  EarningsCall,
  EarningsCallHighlights,
  EarningsCallOptions,
  EarningsCallQuestions,
  EarningsTranscript,
  QuarterInput,
  TranscriptOptions,
  TranscriptSource,
} from "./earnings-types.js";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/** Largest Quartr file accepted (real ones are about 1.2 MB). */
const MAX_FILE_BYTES = 64 * 1024 * 1024;

function label(ref: InstrumentRef): string {
  return ref.exchange !== null ? `${ref.symbol}:${ref.exchange}` : `${ref.symbol}-${ref.quote}`;
}

const isEmptyArray = (v: unknown) => Array.isArray(v) && v.length === 0;

/**
 * Run `calls` in one POST; when `cold(results)` says Google answered with its
 * not-ready-yet `[]`, wait and ask once more (see EarningsCallOptions.coldRetry).
 */
async function callWithColdRetry(
  calls: RpcCall[],
  options: EarningsCallOptions,
  cold: (r: RpcResult[]) => boolean,
): Promise<RpcResult[]> {
  const first = await callRpcs(calls, options);
  if (options.coldRetry === false || !cold(first)) return first;
  await new Promise((r) => setTimeout(r, Math.max(0, options.coldRetryDelayMs ?? 1500)));
  return callRpcs(calls, options);
}

/** Accept `{fiscalYear, fiscalQuarter}`, "2025Q3", "2025-Q3", "Q3 2025", "Q3 FY2025", "FY2025 Q3". */
export function parseQuarter(q: QuarterInput): { fiscalYear: number; fiscalQuarter: number } {
  if (typeof q === "object" && q !== null) {
    const { fiscalYear, fiscalQuarter } = q;
    if (Number.isInteger(fiscalYear) && Number.isInteger(fiscalQuarter) && fiscalQuarter >= 1 && fiscalQuarter <= 4) {
      return { fiscalYear, fiscalQuarter };
    }
  } else if (typeof q === "string") {
    const s = q.trim().toUpperCase();
    let m = /^(?:FY\s*)?(\d{4})\s*[-\s]?\s*Q([1-4])$/.exec(s);
    if (m) return { fiscalYear: Number(m[1]), fiscalQuarter: Number(m[2]) };
    m = /^Q([1-4])\s*[-\s]?\s*(?:FY\s*)?(\d{4})$/.exec(s);
    if (m) return { fiscalYear: Number(m[2]), fiscalQuarter: Number(m[1]) };
  }
  throw new GFinanceError(`Invalid quarter ${JSON.stringify(q)} (use "2025Q3" or { fiscalYear, fiscalQuarter })`, "INVALID_ARGUMENT");
}

/** Quartr files only: https on quartr.com. Anything else in a payload is ignored. */
export function isQuartrUrl(u: string | null | undefined): u is string {
  if (!u) return false;
  try {
    const x = new URL(u);
    return x.protocol === "https:" && (x.hostname === "quartr.com" || x.hostname.endsWith(".quartr.com"));
  } catch {
    return false;
  }
}

async function fetchFile(url: string, options: TranscriptOptions): Promise<string> {
  return fetchWithTimeout(
    url,
    { method: "GET", headers: { "user-agent": options.userAgent ?? UA, accept: "application/json, text/plain, */*" } },
    options.fileTimeout ?? 30_000,
    async (res) => {
      if (res.status === 429) throw new GFinanceError("Rate limited by files.quartr.com (HTTP 429)", "RATE_LIMITED");
      if (!res.ok) throw new GFinanceError(`HTTP ${res.status} for ${new URL(url).pathname}`, "HTTP_ERROR");
      const len = Number(res.headers.get("content-length"));
      if (Number.isFinite(len) && len > MAX_FILE_BYTES) throw new GFinanceError(`Transcript file too large (${len} bytes)`, "HTTP_ERROR");
      const body = await res.text();
      if (body.length > MAX_FILE_BYTES) throw new GFinanceError("Transcript file too large", "HTTP_ERROR");
      return body;
    },
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Past earnings calls, newest first (wKsYyb): each quarter's results
 * (as `earnings()`) with its files: slides and other PDFs, audio, transcript
 * JSON and live transcript. Google lists about the last 12 quarters.
 *
 * @example
 * ```ts
 * const calls = await earningsCalls('AAPL');
 * const q = calls.find((c) => c.fiscalYear === 2025 && c.fiscalQuarter === 3);
 * console.log(q?.files?.slidesUrl, q?.files?.transcriptUrl);
 * ```
 */
export async function earningsCalls(input: InstrumentInput, options: EarningsCallOptions = {}): Promise<EarningsCall[]> {
  const ref = toInstrumentRef(input);
  const [r] = await callWithColdRetry([{ rpcId: "wKsYyb", args: [instrumentArg(ref)] }], options, (rs) => isEmptyArray(rs[0].data));
  const calls = parseEarningsCalls(unwrap(r, "wKsYyb"));
  if (calls.length === 0) throw new GFinanceError(`No earnings calls for ${label(ref)}`, "NO_DATA");
  return calls;
}

/**
 * Transcript of an earnings call as structured text: call metadata, speaker
 * turns (name, role, company, timestamps) split into prepared remarks and
 * Q&A, and a plain-text rendering.
 *
 * One POST asks Google for the call list (wKsYyb) and the latest call with
 * its transcript (Iaiw6c). The latest call uses Google's transcript, which
 * names every speaker. Older quarters (`quarter`) download the Quartr
 * transcript Google links to (about 1 MB), whose speakers are numbers; names
 * are then inferred from the call itself and marked `attribution: "inferred"`.
 * When there is no finished transcript the raw live-stream file is used.
 *
 * Throws NO_DATA when the quarter is unknown or has no transcript,
 * INVALID_ARGUMENT for a malformed quarter, and the usual transport codes.
 *
 * @example
 * ```ts
 * const t = await earningsTranscript('AAPL');                        // latest call
 * const old = await earningsTranscript('AAPL', { quarter: '2025Q3' });
 * for (const turn of old.turns.filter((t) => t.section === 'qa')) console.log(turn.speaker.name, turn.text);
 * ```
 */
export async function earningsTranscript(input: InstrumentInput, options: TranscriptOptions = {}): Promise<EarningsTranscript> {
  const ref = toInstrumentRef(input);
  const wanted = options.quarter !== undefined ? parseQuarter(options.quarter) : null;
  const pref = options.source ?? "auto";
  if (!["auto", "google", "quartr-json", "quartr-live"].includes(pref)) {
    throw new GFinanceError(`Unknown transcript source ${String(pref)}`, "INVALID_ARGUMENT");
  }
  const T = instrumentArg(ref);
  const [hist, latestRes] = await callWithColdRetry(
    [
      { rpcId: "wKsYyb", args: [T] },
      // Index 5 (field 6) asks Iaiw6c to include Google's transcript.
      { rpcId: "Iaiw6c", args: [T, null, null, null, null, true] },
    ],
    options,
    (rs) => isEmptyArray(rs[0].data) && isEmptyArray(rs[1].data),
  );
  if (hist.status !== null && latestRes.status !== null) unwrap(hist, "wKsYyb");

  const calls = hist.status === null ? parseEarningsCalls(hist.data) : [];
  const latest: CallRow | null = latestRes.status === null ? parseLatestCall(latestRes.data) : null;
  const googleParas = latest ? parseGoogleTranscript(latest.transcript) : [];

  const same = (a: { fiscalYear: number; fiscalQuarter: number } | null, b: { fiscalYear: number; fiscalQuarter: number } | null) =>
    !!a && !!b && a.fiscalYear === b.fiscalYear && a.fiscalQuarter === b.fiscalQuarter;
  const hasTranscript = (q: { fiscalYear: number; fiscalQuarter: number }) =>
    (same(q, latest) && (googleParas.length > 0 || isQuartrUrl(latest?.files?.transcriptUrl) || isQuartrUrl(latest?.files?.liveTranscriptUrl))) ||
    calls.some((c) => same(c, q) && (isQuartrUrl(c.files?.transcriptUrl) || isQuartrUrl(c.files?.liveTranscriptUrl)));

  // The latest call with a transcript: Google's card (Iaiw6c) can already
  // point at an upcoming quarter, so fall back to the newest listed call.
  const target =
    wanted ??
    (latest && hasTranscript(latest) ? latest : null) ??
    calls.find((c) => hasTranscript(c)) ??
    null;
  if (!target) throw new GFinanceError(`No earnings call transcript for ${label(ref)}`, "NO_DATA");

  const row = calls.find((c) => same(c, target)) ?? null;
  const files = row?.files ?? (same(latest, target) ? latest!.files : null);
  const meta = {
    symbol: row?.symbol ?? latest?.symbol ?? ref.symbol,
    exchange: row?.exchange ?? latest?.exchange ?? ref.exchange,
    company: row?.name || null,
    fiscalYear: target.fiscalYear,
    fiscalQuarter: target.fiscalQuarter,
    reportedAt: row?.reportedAt ?? null,
  };

  const attempts: Array<{ source: TranscriptSource; url: string | null }> = [];
  if ((pref === "auto" || pref === "google") && same(latest, target) && googleParas.length > 0) attempts.push({ source: "google", url: null });
  if ((pref === "auto" || pref === "quartr-json") && isQuartrUrl(files?.transcriptUrl)) attempts.push({ source: "quartr-json", url: files!.transcriptUrl });
  if ((pref === "auto" || pref === "quartr-live") && isQuartrUrl(files?.liveTranscriptUrl)) attempts.push({ source: "quartr-live", url: files!.liveTranscriptUrl });

  let lastError: unknown = null;
  for (const a of attempts) {
    let paras: RawParagraph[];
    if (a.source === "google") {
      paras = googleParas;
    } else {
      let body: string;
      try {
        body = await fetchFile(a.url!, options);
      } catch (err) {
        if (err instanceof GFinanceError && err.code === "RATE_LIMITED") throw err;
        lastError = err;
        continue;
      }
      if (a.source === "quartr-json") {
        let json: unknown = null;
        try {
          json = JSON.parse(body);
        } catch {
          json = null;
        }
        paras = parseQuartrTranscript(json);
      } else {
        paras = parseQuartrLive(body).paragraphs;
      }
    }
    const t = buildTranscript(paras, { ...meta, source: a.source, url: a.url });
    if (t) return t;
  }
  if (lastError) throw lastError;
  const q = `Q${target.fiscalQuarter} ${target.fiscalYear}`;
  throw new GFinanceError(
    `No ${pref === "auto" ? "" : `${pref} `}transcript for ${label(ref)} ${q}`,
    "NO_DATA",
  );
}

/**
 * Google's generated highlights of the latest earnings call (Xs5i3b):
 * summaries of what named speakers said, with the second in the call they
 * refer to, plus titled investor takeaways. Generated text, not quotes.
 * Throws NO_DATA when Google has none (ETFs, funds, quarters not yet reported).
 */
export async function earningsCallHighlights(input: InstrumentInput, options: EarningsCallOptions = {}): Promise<EarningsCallHighlights> {
  const ref = toInstrumentRef(input);
  const T = instrumentArg(ref);
  const [h, card] = await callWithColdRetry(
    [
      { rpcId: "Xs5i3b", args: [T] },
      { rpcId: "Iaiw6c", args: [T] },
    ],
    options,
    (rs) => isEmptyArray(rs[0].data),
  );
  const parsed = parseCallHighlights(unwrap(h, "Xs5i3b"));
  if (!parsed || (parsed.highlights.length === 0 && parsed.takeaways.length === 0)) {
    throw new GFinanceError(`No earnings call highlights for ${label(ref)}`, "NO_DATA");
  }
  const latest = card.status === null ? parseLatestCall(card.data) : null;
  return { ...parsed, fiscalYear: latest?.fiscalYear ?? null, fiscalQuarter: latest?.fiscalQuarter ?? null };
}

/**
 * Google's generated earnings insights with the web sources they cite, and
 * its suggested analyst questions (wj5Bh). Before a report the insights
 * preview the quarter; after it they summarise the results. Generated text.
 * Throws NO_DATA when Google has neither.
 */
export async function earningsCallQuestions(input: InstrumentInput, options: EarningsCallOptions = {}): Promise<EarningsCallQuestions> {
  const ref = toInstrumentRef(input);
  const T = instrumentArg(ref);
  const [q, card] = await callWithColdRetry(
    [
      { rpcId: "wj5Bh", args: [T] },
      { rpcId: "Iaiw6c", args: [T] },
    ],
    options,
    (rs) => isEmptyArray(rs[0].data),
  );
  const parsed = parseCallQuestions(unwrap(q, "wj5Bh"));
  if (parsed.insights.length === 0 && parsed.suggestedQuestions.length === 0) {
    throw new GFinanceError(`No earnings insights or questions for ${label(ref)}`, "NO_DATA");
  }
  const latest = card.status === null ? parseLatestCall(card.data) : null;
  return {
    symbol: latest?.symbol ?? ref.symbol,
    exchange: latest?.exchange ?? ref.exchange,
    fiscalYear: latest?.fiscalYear ?? null,
    fiscalQuarter: latest?.fiscalQuarter ?? null,
    ...parsed,
  };
}
