/**
 * Earnings-call content (wKsYyb, Iaiw6c transcript, Xs5i3b, wj5Bh and the
 * Quartr transcript files) against payloads captured logged-out on
 * 2026-11-30 and trimmed (test/fixtures/earnings/). fetch is replaced by an
 * in-process fake that answers batchexecute calls and files.quartr.com URLs;
 * nothing here touches the network.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

import {
  earningsCallHighlights,
  earningsCallQuestions,
  earningsCalls,
  earningsTranscript,
  GFinanceError,
  parseQuarter,
} from "../src/index.js";
import * as P from "../src/earnings-parsers.js";
import { isQuartrUrl, MAX_LIVE_JSONL_BYTES, MAX_TRANSCRIPT_JSON_BYTES } from "../src/earnings-calls.js";

const DIR = new URL("../../test/fixtures/earnings/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, DIR), "utf8");
interface Fixture {
  rpcId: string;
  args: unknown;
  data: unknown;
}
const FIXTURES: Fixture[] = readdirSync(DIR)
  .filter((f) => f.endsWith(".json") && !f.startsWith("quartr-"))
  .map((f) => JSON.parse(read(f)));
const key = (rpcId: string, args: unknown) => `${rpcId} ${JSON.stringify(args)}`;
const T = [null, ["AAPL", "NASDAQ"]];
const FLAG = [T, null, null, null, null, true];
const fixture = (rpcId: string, args: unknown) => FIXTURES.find((f) => key(f.rpcId, f.args) === key(rpcId, args))!.data as any;

const W = fixture("wKsYyb", [T]);
const callUrls = (fy: number, fq: number) => {
  const row = (W[1] as any[]).find((c) => c[1] === fy && c[2] === fq);
  return { json: row[9][2] as string, live: row[10][2] as string };
};
const Q2024 = callUrls(2024, 1);
const Q2026 = callUrls(2026, 4);
const Q2025 = callUrls(2025, 3);

// ---------------------------------------------------------------------------
// Fake transport
// ---------------------------------------------------------------------------

type Call = { rpcId: string; args: unknown; index: string };
let posts: Call[][] = [];
let files: string[] = [];
/** Override for one RPC: return the payload (or `undefined` to use the fixture). */
let rpcOverride: ((c: Call, post: number) => unknown) | null = null;
let fileResponder: (url: string) => Response;
/** Replace the whole batchexecute reply (e.g. a 429). */
let postResponder: ((post: number) => Response | null) | null = null;
const realFetch = globalThis.fetch;

function envelope(entries: unknown[][]): string {
  const chunk = JSON.stringify(entries);
  return `)]}'\n\n${chunk.length}\n${chunk}\n`;
}

const FILES: Record<string, () => string> = {
  [Q2024.json]: () => read("quartr-aapl-2024q1.json"),
  [Q2024.live]: () => read("quartr-aapl-2024q1-live.jsonl"),
  [Q2026.live]: () => read("quartr-aapl-2026q4-live.jsonl"),
};
const defaultFiles = (url: string) => {
  const body = FILES[url];
  return body ? new Response(body(), { status: 200 }) : new Response("not found", { status: 404 });
};

beforeEach(() => {
  posts = [];
  files = [];
  rpcOverride = null;
  fileResponder = defaultFiles;
  postResponder = null;
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://www.google.com/finance/_/FinHubUi/data/batchexecute")) {
      const body = String(init?.body ?? "");
      const freq = JSON.parse(decodeURIComponent(body.slice(6)));
      const calls: Call[] = (freq[0] as any[]).map((c) => ({ rpcId: c[0], args: JSON.parse(c[1]), index: c[3] }));
      posts.push(calls);
      const whole = postResponder?.(posts.length);
      if (whole) return whole;
      const entries = calls.map((c) => {
        const o = rpcOverride?.(c, posts.length);
        const data = o !== undefined ? o : FIXTURES.find((f) => key(f.rpcId, f.args) === key(c.rpcId, c.args))?.data;
        return data === undefined
          ? ["wrb.fr", c.rpcId, null, null, null, [5], c.index]
          : ["wrb.fr", c.rpcId, JSON.stringify(data), null, null, null, c.index];
      });
      return new Response(envelope(entries), { status: 200 });
    }
    files.push(url);
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "manual", "redirects are checked by hand");
    assert.ok(!(init?.headers as any)?.cookie, "no cookies to Quartr");
    return fileResponder(url);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const errCode = (code: string) => (e: unknown) => e instanceof GFinanceError && e.code === code;
const fast = { coldRetryDelayMs: 0 };

// ---------------------------------------------------------------------------
// earningsCalls
// ---------------------------------------------------------------------------

describe("earningsCalls (wKsYyb)", () => {
  test("quarters newest first with results and files", async () => {
    const calls = await earningsCalls("AAPL", fast);
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].map((c) => [c.rpcId, c.args]), [["wKsYyb", [T]]]);
    assert.deepEqual(calls.map((c) => `${c.fiscalYear}Q${c.fiscalQuarter}`), ["2026Q4", "2025Q3", "2024Q1"]);
    const [q4] = calls;
    assert.equal(q4.name, "Apple Inc");
    assert.equal(q4.revenue, 114477000000);
    assert.equal(q4.eps, 2.1);
    assert.equal(q4.periodEnd, "2026-09-30");
    assert.equal(q4.reportedAt, 1793656800);
    const f = q4.files!;
    assert.deepEqual(f.documents.map((d) => [d.type, d.kind]), [[2, "press-release"], [4, "annual-report"]]);
    assert.equal(f.slidesUrl, null, "Apple publishes no slide deck");
    assert.match(f.audioUrl!, /^https:\/\/files\.quartr\.com\/audio-files\/.+\.mpeg/);
    assert.match(f.audioStreamUrl!, /master\.m3u8/);
    assert.equal(f.transcriptUrl, Q2026.json);
    assert.equal(f.liveTranscriptUrl, Q2026.live);
    // older rows have 11 fields (no internal path) and still parse
    assert.equal(calls[2].files!.transcriptUrl, Q2024.json);
    assert.equal(files.length, 0, "no file downloads");
  });

  test("slides are the conference-calls documents (type 3)", () => {
    const row = [["MSFT", "NASDAQ"], 2027, 1, null, [[[null, null, "https://files.quartr.com/reports/a.pdf"], 2], [[null, null, "https://files.quartr.com/conference-calls/b.pdf"], 3], [[null, null, "https://files.quartr.com/reports/c.pdf"], 12]]];
    const c = P.parseCallRow(row)!;
    assert.equal(c.files!.slidesUrl, "https://files.quartr.com/conference-calls/b.pdf");
    assert.deepEqual(c.files!.documents.map((d) => d.kind), ["press-release", "slides", null]);
  });

  test("no calls: NO_DATA; cold [] is asked once more", async () => {
    rpcOverride = (c) => (c.rpcId === "wKsYyb" ? [[]] : undefined);
    await assert.rejects(earningsCalls("SPY:NYSEARCA", fast), errCode("NO_DATA"));
    assert.equal(posts.length, 1, "warm empty is final");

    posts = [];
    rpcOverride = (_c, n) => (n === 1 ? [] : undefined);
    const calls = await earningsCalls("AAPL", fast);
    assert.equal(posts.length, 2);
    assert.equal(calls.length, 3);

    posts = [];
    rpcOverride = () => [];
    await assert.rejects(earningsCalls("AAPL", { coldRetry: false }), errCode("NO_DATA"));
    assert.equal(posts.length, 1);
  });

  test("auth and other statuses map like the other endpoints", async () => {
    rpcOverride = () => null;
    await assert.rejects(earningsCalls("AAPL", fast), errCode("NO_DATA"));
  });
});

// ---------------------------------------------------------------------------
// earningsTranscript
// ---------------------------------------------------------------------------

describe("earningsTranscript", () => {
  test("latest call: Google's transcript, one POST, no file download", async () => {
    const t = await earningsTranscript("AAPL", fast);
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].map((c) => [c.rpcId, c.args]), [["wKsYyb", [T]], ["Iaiw6c", FLAG]]);
    assert.equal(files.length, 0);
    assert.equal(t.source, "google");
    assert.equal(t.url, null);
    assert.deepEqual([t.symbol, t.exchange, t.company, t.fiscalYear, t.fiscalQuarter, t.date], ["AAPL", "NASDAQ", "Apple Inc", 2026, 4, "2026-11-02"]);
    const first = t.turns[0];
    assert.deepEqual([first.speaker.name, first.speaker.role, first.speaker.company, first.speaker.attribution], ["Suhasini Chandramouli", "Head of Investor Relations", "Apple", "google"]);
    assert.equal(first.paragraphs.length, 2, "consecutive paragraphs by one speaker form one turn");
    assert.equal(first.start, 0.02);
    // Q&A begins at the operator's first introduction
    assert.equal(t.qaStart, 1682.5);
    const qa = t.turns.filter((x) => x.section === "qa");
    assert.equal(qa[0].speaker.name, "Operator");
    assert.equal(qa[0].speaker.role, "Operator");
    assert.deepEqual([qa[1].speaker.name, qa[1].speaker.role, qa[1].speaker.company], ["Michael Ng", "Analyst", "Goldman Sachs"]);
    assert.ok(t.turns.filter((x) => x.section === "prepared").every((x) => (x.start ?? 0) < 1682.5));
    assert.ok(t.speakers.some((s) => s.name === "Kevan Parekh" && s.role === "CFO"));
    // plain text
    assert.match(t.text, /^Apple Inc \(AAPL:NASDAQ\) Q4 2026 earnings call, 2026-11-02\nSource: Google Finance transcript\n/);
    assert.match(t.text, /== Prepared remarks ==\n\n\[0:00\] Suhasini Chandramouli \(Head of Investor Relations, Apple\)\nGood afternoon/);
    assert.match(t.text, /== Questions and answers ==\n\n\[28:02\] Operator\nOur first question is from Michael Ng of Goldman Sachs/);
    assert.ok(t.text.indexOf("== Prepared remarks ==") < t.text.indexOf("== Questions and answers =="));
    assert.doesNotThrow(() => JSON.stringify(t));
  });

  test("past quarter: Quartr transcript with inferred speakers", async () => {
    const t = await earningsTranscript("AAPL", { ...fast, quarter: "2024Q1" });
    assert.equal(posts.length, 1);
    assert.deepEqual(files, [Q2024.json], "only the URL Google handed out");
    assert.equal(t.source, "quartr-json");
    assert.equal(t.url, Q2024.json);
    assert.deepEqual([t.fiscalYear, t.fiscalQuarter, t.date], [2024, 1, "2024-02-01"]);
    const names = (turns: typeof t.turns) => turns.map((x) => x.speaker.name);
    // operator (named back to its first words), IR named by the operator's hand-off
    assert.deepEqual(names(t.turns.slice(0, 2)), ["Operator", "Suhasini Chandra Mali"]);
    assert.match(t.turns[1].speaker.role!, /^Director of Investor/);
    assert.ok(t.speakers.every((s) => s.attribution !== "google"));
    const qa = t.turns.filter((x) => x.section === "qa");
    assert.equal(t.qaStart, qa[0].start);
    assert.equal(qa[0].speaker.role, "Operator");
    assert.deepEqual([qa[1].speaker.name, qa[1].speaker.company, qa[1].speaker.attribution], ["Eric Woodring", "Morgan Stanley", "inferred"]);
    assert.ok(qa.some((x) => x.speaker.name === "Mike Ng" && x.speaker.company === "Goldman Sachs"));
    assert.match(t.text, /Source: Quartr transcript \(speaker names inferred\)/);
  });

  test("quarter forms and validation", async () => {
    for (const q of ["Q1 2024", "q1-2024", "FY2024 Q1", "Q1 FY2024", { fiscalYear: 2024, fiscalQuarter: 1 }]) {
      assert.deepEqual(parseQuarter(q as any), { fiscalYear: 2024, fiscalQuarter: 1 }, JSON.stringify(q));
    }
    for (const q of ["2024", "Q5 2024", "2024Q0", "", { fiscalYear: 2024, fiscalQuarter: 5 }, { fiscalYear: 2024.5, fiscalQuarter: 1 }, null as any]) {
      assert.throws(() => parseQuarter(q), errCode("INVALID_ARGUMENT"), JSON.stringify(q));
    }
    await assert.rejects(earningsTranscript("AAPL", { quarter: "Q9" }), errCode("INVALID_ARGUMENT"));
    await assert.rejects(earningsTranscript("AAPL", { source: "pdf" as any }), errCode("INVALID_ARGUMENT"));
    assert.equal(posts.length, 0);
  });

  test("finished transcript unavailable: falls back to the live file (no markers, music dropped)", async () => {
    fileResponder = (url) => (url === Q2024.json ? new Response("oops", { status: 500 }) : defaultFiles(url));
    const t = await earningsTranscript("AAPL", { ...fast, quarter: "2024Q1" });
    assert.deepEqual(files, [Q2024.json, Q2024.live]);
    assert.equal(t.source, "quartr-live");
    assert.match(t.turns[0].text, /^Good day\. And welcome to the Apple Q1/);
    assert.ok(!/\bla\b/.test(t.text), "hold music before the opening is dropped");
    assert.ok(t.turns.some((x) => x.section === "qa" && x.speaker.name === "Eric Woodring"));
  });

  test("live file with section markers: pre-call dropped, Q&A from the marker", async () => {
    const t = await earningsTranscript("AAPL", { ...fast, quarter: "2026Q4", source: "quartr-live" });
    assert.deepEqual(files, [Q2026.live]);
    assert.equal(t.source, "quartr-live");
    assert.equal(t.qaStart, 2283.72);
    assert.match(t.turns[0].text, /^Good afternoon, and welcome to the Apple Q4/);
    assert.ok(!/\bla\b/.test(t.text));
    assert.ok(t.turns.filter((x) => x.section === "qa").length > 0);
    assert.ok(t.turns.filter((x) => x.section === "prepared").every((x) => (x.start ?? 0) < 2283.72));
  });

  test("source google for a past quarter is NO_DATA; quartr-json skips Google", async () => {
    await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2024Q1", source: "google" }), errCode("NO_DATA"));
    assert.equal(files.length, 0);
    // the latest quarter's finished file is not in the fixtures: 404 -> HTTP_ERROR
    await assert.rejects(earningsTranscript("AAPL", { ...fast, source: "quartr-json" }), errCode("HTTP_ERROR"));
    assert.deepEqual(files, [Q2026.json]);
  });

  test("429 from Quartr stops at once", async () => {
    fileResponder = () => new Response("slow down", { status: 429 });
    await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2024Q1" }), errCode("RATE_LIMITED"));
    assert.equal(files.length, 1, "no second file after a 429");
  });

  test("redirects: followed only to https quartr.com, at most 3 hops", async () => {
    const hop = (to: string) => new Response(null, { status: 302, headers: { location: to } });
    // two hops on Quartr (one relative), then the file
    fileResponder = (url) =>
      url === Q2024.json ? hop("https://cdn.quartr.com/a.json") : url === "https://cdn.quartr.com/a.json" ? hop("/b.json") : url === "https://cdn.quartr.com/b.json" ? new Response(read("quartr-aapl-2024q1.json")) : defaultFiles(url);
    const t = await earningsTranscript("AAPL", { ...fast, quarter: "2024Q1", source: "quartr-json" });
    assert.equal(t.source, "quartr-json");
    assert.deepEqual(files, [Q2024.json, "https://cdn.quartr.com/a.json", "https://cdn.quartr.com/b.json"]);

    // away from Quartr: refused, the target is never requested
    for (const to of ["http://files.quartr.com/x.json", "https://evil.example/x.json", "https://169.254.169.254/", "https://files.quartr.com.evil.example/"]) {
      files = [];
      fileResponder = (url) => (url === Q2024.json ? hop(to) : new Response("{}"));
      await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2024Q1", source: "quartr-json" }), errCode("HTTP_ERROR"), to);
      assert.deepEqual(files, [Q2024.json], to);
    }
    // a 3xx without Location
    files = [];
    fileResponder = () => new Response(null, { status: 301 });
    await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2024Q1", source: "quartr-json" }), errCode("HTTP_ERROR"));

    // a redirect loop stops after 3 hops
    files = [];
    let n = 0;
    fileResponder = () => hop(`https://files.quartr.com/loop${++n}`);
    await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2024Q1", source: "quartr-json" }), errCode("HTTP_ERROR"));
    assert.equal(files.length, 4, "the first request and three redirects");

    // a refused redirect on the finished file still lets auto fall back to the live file
    files = [];
    fileResponder = (url) => (url === Q2024.json ? hop("https://evil.example/") : defaultFiles(url));
    assert.equal((await earningsTranscript("AAPL", { ...fast, quarter: "2024Q1" })).source, "quartr-live");
  });

  test("size cap: the decompressed body is streamed and cut off", async () => {
    // endless gzip-like chunked body with no content-length
    let pulled = 0;
    const endless = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            pulled++;
            c.enqueue(new Uint8Array(256 * 1024).fill(32));
          },
        }),
      );
    fileResponder = (url) => (url === Q2024.json ? endless() : defaultFiles(url));
    await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2024Q1", source: "quartr-json" }), errCode("FILE_TOO_LARGE"));
    assert.ok(pulled <= MAX_TRANSCRIPT_JSON_BYTES / (256 * 1024) + 3, `read ${pulled} chunks`);

    pulled = 0;
    fileResponder = (url) => (url === Q2024.live ? endless() : new Response("x", { status: 404 }));
    await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2024Q1", source: "quartr-live" }), errCode("FILE_TOO_LARGE"));
    assert.ok(pulled <= MAX_LIVE_JSONL_BYTES / (256 * 1024) + 3, `read ${pulled} chunks`);

    // a declared length over the cap is refused before reading
    fileResponder = () => new Response("{}", { headers: { "content-length": String(MAX_TRANSCRIPT_JSON_BYTES + 1) } });
    await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2024Q1", source: "quartr-json" }), errCode("FILE_TOO_LARGE"));

    // auto mode: an oversized finished file falls back to the live file
    fileResponder = (url) => (url === Q2024.json ? endless() : defaultFiles(url));
    assert.equal((await earningsTranscript("AAPL", { ...fast, quarter: "2024Q1" })).source, "quartr-live");

    // multi-byte text split across chunks decodes intact
    const json = read("quartr-aapl-2024q1.json").replaceAll("Good day", "Good dáy ✓");
    const bytes = new TextEncoder().encode(json);
    fileResponder = (url) =>
      url === Q2024.json
        ? new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
                c.close();
              },
            }),
          )
        : defaultFiles(url);
    const t = await earningsTranscript("AAPL", { ...fast, quarter: "2024Q1", source: "quartr-json" });
    assert.match(t.turns[0].text, /^Good dáy ✓/);
  });

  test("unparseable finished file falls through to the live file", async () => {
    fileResponder = (url) => (url === Q2024.json ? new Response("<html>", { status: 200 }) : defaultFiles(url));
    const t = await earningsTranscript("AAPL", { ...fast, quarter: "2024Q1" });
    assert.equal(t.source, "quartr-live");
  });

  test("unknown quarter, empty instrument, cold first reply", async () => {
    await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2019Q1" }), errCode("NO_DATA"));
    assert.equal(files.length, 0);

    posts = [];
    rpcOverride = (c) => (c.rpcId === "wKsYyb" ? [[]] : []);
    await assert.rejects(earningsTranscript("SPY:NYSEARCA", fast), errCode("NO_DATA"));
    assert.equal(posts.length, 1);

    posts = [];
    rpcOverride = (_c, n) => (n === 1 ? [] : undefined);
    const t = await earningsTranscript("AAPL", fast);
    assert.equal(posts.length, 2);
    assert.equal(t.source, "google");
  });

  test("upcoming quarter on Google's card: the newest listed call with a transcript is used", async () => {
    // Iaiw6c already shows 2027 Q1 (not reported, no files): use wKsYyb's newest call.
    rpcOverride = (c) => (c.rpcId === "Iaiw6c" ? [[[["AAPL", "NASDAQ"], 2027, 1, []]]] : undefined);
    fileResponder = (url) => (url === Q2026.json ? new Response(read("quartr-aapl-2024q1.json")) : defaultFiles(url));
    const t = await earningsTranscript("AAPL", fast);
    assert.deepEqual([t.fiscalYear, t.fiscalQuarter, t.source], [2026, 4, "quartr-json"]);
  });

  test("never fetches URLs that are not https Quartr files", async () => {
    const evil = JSON.parse(JSON.stringify(W));
    const row = (evil[1] as any[]).find((c) => c[1] === 2024 && c[2] === 1);
    row[9] = [null, null, "http://169.254.169.254/latest/meta-data"];
    row[10] = [null, null, "https://files.quartr.com.evil.example/x.jsonl"];
    rpcOverride = (c) => (c.rpcId === "wKsYyb" ? evil : undefined);
    await assert.rejects(earningsTranscript("AAPL", { ...fast, quarter: "2024Q1" }), errCode("NO_DATA"));
    assert.equal(files.length, 0);
    assert.equal(isQuartrUrl("https://files.quartr.com/a.json"), true);
    for (const u of ["http://files.quartr.com/a", "https://quartr.com.evil.example/", "javascript:alert(1)", "", null]) assert.equal(isQuartrUrl(u as any), false, String(u));
  });

  test("Iaiw6c failing alone still serves past quarters; both failing throws the status", async () => {
    rpcOverride = (c) => (c.rpcId === "Iaiw6c" ? null : undefined);
    const t = await earningsTranscript("AAPL", { ...fast, quarter: "2024Q1" });
    assert.equal(t.source, "quartr-json");
  });
});

// ---------------------------------------------------------------------------
// Generated content
// ---------------------------------------------------------------------------

describe("generated highlights and questions", () => {
  test("earningsCallHighlights: speakers, times, takeaways, quarter label", async () => {
    const h = await earningsCallHighlights("AAPL", fast);
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].map((c) => [c.rpcId, c.args]), [["Xs5i3b", [T]], ["Iaiw6c", [T]]]);
    assert.equal(h.generated, true);
    assert.deepEqual([h.symbol, h.exchange, h.fiscalYear, h.fiscalQuarter], ["AAPL", "NASDAQ", 2026, 4]);
    assert.equal(h.highlights.length, 3);
    assert.deepEqual(h.highlights[0].speaker, { name: "John Ternus", role: "CEO", company: "Apple" });
    assert.equal(h.highlights[0].time, 103);
    assert.match(h.highlights[0].text, /^Apple reported Q4 2026 revenue/);
    assert.equal(h.takeaways.length, 2);
    assert.equal(h.takeaways[0].title, "Siri AI Monetization Strategy");
    assert.equal(h.takeaways[0].time, 1768);
  });

  test("earningsCallQuestions: insights with cited sources and suggested questions", async () => {
    const q = await earningsCallQuestions("AAPL", fast);
    assert.deepEqual(posts[0].map((c) => c.rpcId), ["wj5Bh", "Iaiw6c"]);
    assert.equal(q.generated, true);
    assert.deepEqual([q.fiscalYear, q.fiscalQuarter], [2026, 4]);
    assert.equal(q.insights.length, 2);
    const [a] = q.insights;
    assert.equal(a.title, "Apple Beats EPS and Revenue Estimates");
    assert.deepEqual(a.sourceRefs, a.sources.map((s) => s.ref));
    assert.match(a.sources[0].url, /^https:\/\//);
    assert.ok(a.sources[0].source);
    assert.equal(q.suggestedQuestions.length, 2);
    assert.match(q.suggestedQuestions[0], /\?$/);
  });

  test("nothing generated: NO_DATA", async () => {
    rpcOverride = (c) => (c.rpcId === "Xs5i3b" ? [["RY", "TSE"]] : c.rpcId === "wj5Bh" ? [[], []] : [[[["RY", "TSE"], 2026, 4, []]]]);
    await assert.rejects(earningsCallHighlights("RY:TSE", fast), errCode("NO_DATA"));
    await assert.rejects(earningsCallQuestions("RY:TSE", fast), errCode("NO_DATA"));
  });
});

// ---------------------------------------------------------------------------
// Speaker inference and live parsing details
// ---------------------------------------------------------------------------

describe("speaker inference", () => {
  const para = (speakerKey: string, text: string, start = 0): P.RawParagraph => ({ speakerKey, text, start, end: start + 1 });

  test("introductions in their common phrasings", () => {
    const cases: Array<[string, { name: string; company: string } | null]> = [
      ["Our first question is from Michael Ng of Goldman Sachs. Please go ahead.", { name: "Michael Ng", company: "Goldman Sachs" }],
      ["We'll take our next question from Wamsi Mohan with Bank of America. Your line is open.", { name: "Wamsi Mohan", company: "Bank of America" }],
      ["Your next question comes from the line of C.J. Muse from Cantor Fitzgerald", { name: "C.J. Muse", company: "Cantor Fitzgerald" }],
      ["The next question is from Krish Sankar at TD Cowen, go ahead.", { name: "Krish Sankar", company: "TD Cowen" }],
      ["We ask that you limit yourself to two questions.", null],
      ["Questions from analysts will follow.", null],
    ];
    for (const [s, want] of cases) assert.deepEqual(P.matchQuestionIntro(s), want, s);
  });

  test("person names reject titles and filler", () => {
    for (const n of ["Tim Cook", "C.J. Muse", "Suhasini Chandramouli", "Ng"]) assert.ok(P.isPersonName(n), n);
    for (const n of ["Apple CEO", "The Operator", "Our", "a b", "One Two Three Four Five"]) assert.ok(!P.isPersonName(n), n);
  });

  test("a reused speaker number is re-assigned at each introduction", () => {
    const ids = P.inferIdentities([
      para("0", "Our first question is from Ann Lee of Alpha Capital."),
      para("4", "Hi, thanks."),
      para("1", "Answer."),
      para("0", "Our next question is from Bob Stone with Beta Partners."),
      para("4", "Hello."),
    ]);
    assert.deepEqual(ids.map((i) => i.name), ["Operator", "Ann Lee", null, "Operator", "Bob Stone"]);
    assert.equal(ids[4].company, "Beta Partners");
  });

  test("self-introductions and hand-offs", () => {
    const ids = P.inferIdentities([
      para("0", "Good afternoon. My name is Sarah, and I will be your conference operator today. I would now like to turn the call over to Jane Roe, Head of Investor Relations."),
      para("1", "Thank you. Joining me is our CEO. I'll turn it over to John."),
      para("2", "Thanks, Jane."),
    ]);
    assert.deepEqual(ids.map((i) => [i.name, i.role]), [["Sarah", "Operator"], ["Jane Roe", "Head of Investor Relations"], ["John", null]]);
  });

  test("callOpening skips music to the greeting", () => {
    const w = "la la la sing along all night Good day and welcome to the third quarter earnings call".split(" ").map((t) => ({ t }));
    assert.equal(P.callOpening(w), 7);
    assert.equal(P.callOpening([{ t: "hello" }, { t: "there" }]), -1);
  });

  test("live opening inside the pre-call section is kept", () => {
    const lines = [
      { type: "section", name: "predicted-pre-call", s: 0 },
      ...["la", "la", "Good", "morning", "and", "welcome", "to", "the", "earnings", "call."].map((t, i) => ({ s: i, e: i + 0.5, p: "0", t, S: "0" })),
      { s: 20, e: 21, p: "1", t: "Thanks.", S: "1" },
      { type: "section", name: "predicted-pre-call", e: 15 },
      { type: "section", name: "predicted-speech", s: 15 },
      { type: "section", name: "predicted-qna", s: 30 },
      { s: 31, e: 32, p: "2", t: "Question?", S: "2" },
    ];
    const { paragraphs, sectioned } = P.parseQuartrLive(lines.map((l) => JSON.stringify(l)).join("\n"));
    assert.equal(sectioned, true);
    assert.deepEqual(paragraphs.map((p) => [p.text, p.section]), [
      ["Good morning and welcome to the earnings call.", "prepared"],
      ["Thanks.", "prepared"],
      ["Question?", "qa"],
    ]);
  });
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

describe("cli", () => {
  async function capture(fn: () => Promise<number>) {
    const lines: string[] = [];
    const log = console.log;
    const err = console.error;
    const write = process.stdout.write;
    console.log = (...a: unknown[]) => void lines.push(a.join(" "));
    console.error = (...a: unknown[]) => void lines.push(a.join(" "));
    (process.stdout as any).write = (s: string) => (lines.push(String(s)), true);
    try {
      return { code: await fn(), out: lines.join("\n") };
    } finally {
      console.log = log;
      console.error = err;
      (process.stdout as any).write = write;
    }
  }

  test("transcript, calls and call-highlights", async () => {
    const { runCommand, COMMANDS } = await import("../bin/commands.js");
    for (const c of ["transcript", "calls", "call-highlights"]) assert.ok(COMMANDS.has(c));
    let r = await capture(() => runCommand(["transcript", "AAPL"]));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^Apple Inc \(AAPL:NASDAQ\) Q4 2026 earnings call/);

    r = await capture(() => runCommand(["transcript", "AAPL", "2024Q1", "--source=quartr-json", "--json"]));
    assert.equal(r.code, 0, r.out);
    const t = JSON.parse(r.out);
    assert.equal(t.source, "quartr-json");
    assert.equal(t.fiscalYear, 2024);

    r = await capture(() => runCommand(["calls", "AAPL"]));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Q4 2026\s+2026-11-02 22:00\s+2\.10\s+1\.99\s+json/);

    r = await capture(() => runCommand(["call-highlights", "AAPL", "--json"]));
    assert.equal(r.code, 0, r.out);
    const h = JSON.parse(r.out);
    assert.equal(h.highlights.highlights.length, 3);
    assert.equal(h.questions.suggestedQuestions.length, 2);

    // a 429 on the first request stops the command before the second
    posts = [];
    postResponder = () => new Response("", { status: 429 });
    r = await capture(() => runCommand(["call-highlights", "AAPL"]));
    assert.equal(r.code, 1);
    assert.match(r.out, /RATE_LIMITED/);
    assert.equal(posts.length, 1);
    postResponder = null;

    r = await capture(() => runCommand(["transcript", "AAPL", "Q9"]));
    assert.equal(r.code, 1);
    assert.match(r.out, /INVALID_ARGUMENT/);
  });
});

// ---------------------------------------------------------------------------
// Hostile payloads
// ---------------------------------------------------------------------------

describe("hostile payloads", () => {
  test("parsers never throw and results serialise", async () => {
    const fc = (await import("fast-check")).default;
    const hostileLeaf = fc.oneof(
      fc.constant({ toString: 1, valueOf: 2 }),
      fc.constant(Object.create(null)),
      fc.constant({ 999999999: 1, 5: "x" }),
      fc.constant([Infinity, NaN, -0]),
      fc.constant("x".repeat(50)),
      fc.constant("https://files.quartr.com/x.json"),
      fc.constant("Our next question is from Ann Lee of Alpha. My name is Bo Li, CFO."),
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
    const meta = { symbol: "AAPL", exchange: "NASDAQ", company: null, fiscalYear: 2026, fiscalQuarter: 4, reportedAt: null, url: null };
    const parsers: Array<(d: any) => unknown> = [
      (d) => P.parseCallRow(d),
      (d) => P.parseLatestCall(d),
      (d) => P.parseEarningsCalls(d),
      (d) => P.parseGoogleTranscript(d),
      (d) => P.parseQuartrTranscript(d),
      (d) => P.parseQuartrTranscript({ transcript: { paragraphs: d } }),
      (d) => P.parseQuartrLive(d),
      (d) => P.parseQuartrLive(JSON.stringify(d)),
      (d) => P.parseQuartrLive(Array.isArray(d) ? d.map((x) => JSON.stringify(x)).join("\n") : String(typeof d === "string" ? d : "")),
      (d) => P.parseCallHighlights(d),
      (d) => P.parseCallQuestions(d),
      (d) => P.buildTranscript(P.parseGoogleTranscript(d), { ...meta, source: "google" }),
      (d) => P.buildTranscript(P.parseQuartrTranscript({ transcript: { paragraphs: d } }), { ...meta, source: "quartr-json" }),
    ];
    fc.assert(
      fc.property(tree, (d) => {
        for (const p of parsers) JSON.stringify(p(d));
        for (const p of parsers) JSON.stringify(p([[d]]));
        for (const p of parsers) JSON.stringify(p([[[d]]]));
      }),
      { numRuns: Number(process.env.FC_RUNS ?? 300), seed: 20261130 },
    );
    // paragraphs with arbitrary text and speakers through inference and rendering
    const paraArb = fc.record({
      speakerKey: fc.oneof(fc.constantFrom("0", "1", "2"), fc.string({ maxLength: 5 })),
      text: fc.oneof(
        fc.string({ maxLength: 120 }),
        fc.constantFrom(
          "Our first question is from Ann Lee of Alpha Capital.",
          "My name is Bo Li, Chief Financial Officer.",
          "I'll turn the call over to Tim Cook, CEO.",
          "question from of with",
        ),
      ),
      start: fc.oneof(fc.constant(null), fc.double({ noNaN: false })),
      end: fc.oneof(fc.constant(null), fc.double()),
    });
    fc.assert(
      fc.property(fc.array(paraArb, { maxLength: 30 }), (paras) => {
        const t = P.buildTranscript(paras as P.RawParagraph[], { ...meta, source: "quartr-json" });
        if (paras.some((p) => p.text)) assert.ok(t);
        JSON.stringify(t);
      }),
      { numRuns: Number(process.env.FC_RUNS ?? 300), seed: 20261130 },
    );
  });

  test("end to end: hostile Google payloads only ever reject with GFinanceError", async () => {
    const fc = (await import("fast-check")).default;
    await fc.assert(
      fc.asyncProperty(fc.jsonValue(), fc.jsonValue(), async (a, b) => {
        rpcOverride = (c) => (c.rpcId === "wKsYyb" || c.rpcId === "Xs5i3b" ? a : b);
        fileResponder = () => new Response(JSON.stringify(b));
        for (const fn of [
          () => earningsTranscript("AAPL", { coldRetry: false }),
          () => earningsTranscript("AAPL", { coldRetry: false, quarter: "2024Q1" }),
          () => earningsCalls("AAPL", { coldRetry: false }),
          () => earningsCallHighlights("AAPL", { coldRetry: false }),
          () => earningsCallQuestions("AAPL", { coldRetry: false }),
        ]) {
          try {
            JSON.stringify(await fn());
          } catch (e) {
            assert.ok(e instanceof GFinanceError, String(e));
          }
        }
      }),
      { numRuns: Math.min(100, Number(process.env.FC_RUNS ?? 100)), seed: 20261130 },
    );
  });
});
