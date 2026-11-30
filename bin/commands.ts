/**
 * CLI subcommands for the FinHubUi endpoints. `bin/cli.ts` hands over to
 * `runCommand` when the first argument is one of COMMANDS; the original
 * flag-style usage (`stockpile AAPL`, `--financials`, `--indices`) is unchanged.
 */
import {
  analystRatings,
  chart,
  earnings,
  earningsCalendar,
  earningsCallHighlights,
  earningsCallQuestions,
  earningsCalls,
  earningsDocuments,
  earningsTranscript,
  economicCalendar,
  GFinanceError,
  headlines,
  insiderActivity,
  ipoCalendar,
  marketMovers,
  markets,
  marketSummary,
  news,
  prices,
  profile,
  related,
  resolve,
  sectors,
  statements,
} from "../src/index.js";
import type {
  ChartWindow,
  EarningsCallHighlights,
  EarningsCallQuestions,
  PriceSnapshot,
  StatementPeriod,
  TranscriptOptions,
} from "../src/index.js";

export const COMMANDS_HELP = `
Commands (add --json to any for raw JSON):
  stockpile price USD-CAD BTC-USD .INX:INDEXSP   Snapshots for any instrument
  stockpile resolve SHOP                         Every exchange listing of a symbol
  stockpile chart AAPL [1D|5D|1M|6M|YTD|1Y|5Y|MAX] [--candles]
  stockpile profile AAPL                         Company / fund / pair profile
  stockpile statements AAPL [--annual]           Income, balance sheet, cash flow
  stockpile ratings AAPL                         Analyst consensus and targets
  stockpile earnings AAPL                        Reported and upcoming earnings
  stockpile transcripts AAPL                     Latest earnings call files
  stockpile calls AAPL                           Past earnings calls with slides, audio, transcript links
  stockpile transcript AAPL [2025Q3] [--source=google|quartr-json|quartr-live]
                                                 Earnings call transcript (latest by default)
  stockpile call-highlights AAPL                 Generated call highlights, insights and analyst questions
  stockpile related AAPL                         People also search for
  stockpile insiders AAPL                        Insider and Congress trades
  stockpile news [AAPL]                          Instrument or market news
  stockpile headlines | summary                  Top headlines / AI market summary
  stockpile movers                               Gainers, losers, most active
  stockpile markets                              Indices by region, FX, crypto, futures
  stockpile sectors                              Sector indices
  stockpile calendar [earnings|ipo|economic]     Calendars
`;

export const COMMANDS = new Set([
  "price",
  "resolve",
  "chart",
  "profile",
  "statements",
  "ratings",
  "earnings",
  "transcripts",
  "calls",
  "transcript",
  "call-highlights",
  "related",
  "insiders",
  "news",
  "headlines",
  "summary",
  "movers",
  "markets",
  "sectors",
  "calendar",
]);

const WINDOWS = new Set(["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX"]);

const fmt = (n: number | null | undefined, d = 2) => (n === null || n === undefined ? "—" : n.toFixed(d));
const big = (n: number | null | undefined) => {
  if (n === null || n === undefined) return "—";
  const a = Math.abs(n);
  const s = n < 0 ? "-" : "";
  if (a >= 1e12) return `${s}${(a / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${s}${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${s}${(a / 1e3).toFixed(1)}K`;
  return `${s}${a}`;
};
const pct = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`);
const date = (sec: number | null | undefined) => (sec ? new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ") : "—");
const row = (cols: string[], widths: number[]) => cols.map((c, i) => c.padEnd(widths[i] ?? 12)).join("  ");
const id = (s: PriceSnapshot) => (s.exchange ? `${s.symbol}:${s.exchange}` : `${s.symbol}-${s.quote}`);

function snapshots(list: PriceSnapshot[]) {
  const w = [22, 12, 10, 10, 32];
  console.log(row(["Instrument", "Price", "Change", "Change%", "Name"], w));
  for (const s of list) {
    console.log(row([id(s), fmt(s.price, 4).replace(/\.?0+$/, ""), fmt(s.change), pct(s.changePercent), s.name], w));
  }
}

function statementTable(periods: StatementPeriod[]) {
  const w = [10, 12, 12, 12, 12, 12, 12];
  console.log(row(["Period", "Revenue", "Net income", "Op income", "Assets", "Equity", "Free CF"], w));
  for (const p of periods.slice(0, 8)) {
    console.log(
      row(
        [
          p.fiscalQuarter ? `Q${p.fiscalQuarter} ${p.fiscalYear}` : `FY ${p.fiscalYear}`,
          big(p.income.revenue),
          big(p.income.netIncome),
          big(p.income.operatingIncome),
          big(p.balance.totalAssets),
          big(p.balance.totalEquity),
          big(p.cashFlow.freeCashFlow),
        ],
        w,
      ),
    );
  }
}

/** Run a subcommand. Returns the process exit code. */
export async function runCommand(argv: string[]): Promise<number> {
  const json = argv.includes("--json") || argv.includes("-j");
  const flags = new Set(argv.filter((a) => a.startsWith("-")));
  const [cmd, ...rest] = argv.filter((a) => !a.startsWith("-"));
  const out = (data: unknown, pretty: () => void) => (json ? console.log(JSON.stringify(data, null, 2)) : pretty());
  const need = (what: string) => {
    if (!rest[0]) throw new GFinanceError(`Usage: stockpile ${cmd} ${what}`, "INVALID_ARGUMENT");
    return rest[0];
  };

  try {
    switch (cmd) {
      case "price": {
        need("<instrument...>");
        const r = await prices(rest);
        out(r, () => snapshots(r));
        break;
      }
      case "resolve": {
        const r = await resolve(need("<symbol>"));
        out(r, () => snapshots(r));
        break;
      }
      case "chart": {
        const sym = need("<instrument> [window]");
        const window = (rest[1]?.toUpperCase() ?? "1D") as ChartWindow;
        if (!WINDOWS.has(window)) throw new GFinanceError(`Unknown window ${rest[1]}`, "INVALID_ARGUMENT");
        const c = await chart(sym, window, { candles: flags.has("--candles") });
        out(c, () => {
          const first = c.points[0];
          const last = c.points.at(-1);
          console.log(`${c.name} (${c.exchange ? `${c.symbol}:${c.exchange}` : `${c.symbol}-${c.quote}`}) ${window}, ${c.points.length} points every ${c.intervalSeconds}s`);
          if (first && last) {
            console.log(`${first.time}  ${fmt(first.price)}  ->  ${last.time}  ${fmt(last.price)}  (${pct(((last.price - first.price) / first.price) * 100)})`);
          }
          if (c.candles?.length) console.log(`${c.candles.length} candles; last: ${JSON.stringify(c.candles.at(-1))}`);
        });
        break;
      }
      case "profile": {
        const p = await profile(need("<instrument>"));
        out(p, () => {
          console.log(`${p.name} — ${p.sector ?? ""}${p.industry ? ` / ${p.industry}` : ""}`);
          if (p.ceo) console.log(`CEO ${p.ceo}; employees ${p.employees ?? "—"}; founded ${p.founded ?? "—"}`);
          if (p.headquarters) console.log(`HQ ${p.headquarters.city}, ${p.headquarters.state}, ${p.headquarters.country}`);
          console.log(`Market cap ${big(p.marketCap)}  P/E ${fmt(p.peRatio)}  Yield ${fmt(p.dividendYield)}  Beta ${fmt(p.beta)}  52w ${fmt(p.low52)}–${fmt(p.high52)}`);
          if (p.exDividendDate) console.log(`Ex-dividend ${p.exDividendDate}`);
          if (p.description) console.log(`\n${p.description}`);
        });
        break;
      }
      case "statements": {
        const s = await statements(need("<instrument>"));
        out(s, () => {
          console.log(`${s.name} (${s.symbol}:${s.exchange})`);
          statementTable(flags.has("--annual") ? s.annual : s.quarterly);
        });
        break;
      }
      case "ratings": {
        const r = await analystRatings(need("<instrument>"));
        out(r, () => {
          console.log(`${r.name}: ${r.consensus ?? "—"} (${r.buy} buy / ${r.hold} hold / ${r.sell} sell)`);
          console.log(`Targets ${fmt(r.priceTargetLow)} / ${fmt(r.priceTargetAverage)} / ${fmt(r.priceTargetHigh)} ${r.currency ?? ""} (${pct(r.upsidePercent)})`);
          for (const x of r.ratings.slice(0, 10)) {
            console.log(`  ${x.date}  ${x.firm.padEnd(28)} ${x.rating.padEnd(5)} ${fmt(x.priceTarget)}  ${x.action ?? ""}`);
          }
        });
        break;
      }
      case "earnings": {
        const e = await earnings(need("<instrument>"));
        out(e, () => {
          const w = [10, 12, 12, 9, 9, 10];
          console.log(row(["Quarter", "Revenue", "Estimate", "EPS", "Est.", "Surprise"], w));
          for (const x of e) {
            console.log(row([`Q${x.fiscalQuarter} ${x.fiscalYear}`, big(x.revenue), big(x.revenueEstimate), fmt(x.eps), fmt(x.epsEstimate), x.epsSurprise === null ? "—" : pct(x.epsSurprise * 100)], w));
          }
        });
        break;
      }
      case "transcripts": {
        const d = await earningsDocuments(need("<instrument>"));
        out(d, () => {
          console.log(`${d.symbol} Q${d.fiscalQuarter} ${d.fiscalYear}`);
          for (const r of d.reports) console.log(`  report  ${r.url}`);
          if (d.audioUrl) console.log(`  audio   ${d.audioUrl}`);
          if (d.transcriptUrl) console.log(`  transcript ${d.transcriptUrl}`);
        });
        break;
      }
      case "calls": {
        const calls = await earningsCalls(need("<instrument>"));
        out(calls, () => {
          const w = [10, 17, 8, 8, 11, 7, 6];
          console.log(row(["Quarter", "Reported (UTC)", "EPS", "Est.", "Transcript", "Slides", "Docs"], w));
          for (const c of calls) {
            const f = c.files;
            const t = f?.transcriptUrl ? "json" : f?.liveTranscriptUrl ? "live" : "—";
            console.log(row([`Q${c.fiscalQuarter} ${c.fiscalYear}`, date(c.reportedAt), fmt(c.eps), fmt(c.epsEstimate), t, f?.slidesUrl ? "yes" : "—", String(f?.documents.length ?? 0)], w));
          }
        });
        break;
      }
      case "transcript": {
        const sym = need("<instrument> [quarter]");
        const source = argv.find((a) => a.startsWith("--source="))?.slice(9) as TranscriptOptions["source"] | undefined;
        const t = await earningsTranscript(sym, { quarter: rest[1], source });
        out(t, () => process.stdout.write(t.text));
        break;
      }
      case "call-highlights": {
        const sym = need("<instrument>");
        // Two POSTs, one after the other; either part may be missing.
        const settle = async <T,>(p: () => Promise<T>) => p().then((v) => ({ v, e: null }), (e: unknown) => ({ v: null, e }));
        const h = await settle<EarningsCallHighlights>(() => earningsCallHighlights(sym));
        // Stop after a 429: a second request would only add to it.
        if (h.e instanceof GFinanceError && h.e.code === "RATE_LIMITED") throw h.e;
        const q = await settle<EarningsCallQuestions>(() => earningsCallQuestions(sym));
        if (!h.v && !q.v) throw h.e;
        out({ highlights: h.v, questions: q.v }, () => {
          const first = h.v ?? q.v!;
          console.log(`${first.symbol}${first.exchange ? `:${first.exchange}` : ""} Q${first.fiscalQuarter ?? "?"} ${first.fiscalYear ?? ""} (generated by Google)`);
          if (h.v) {
            console.log("\nHighlights");
            for (const x of h.v.highlights) console.log(`  ${x.speaker ? `${x.speaker.name}${x.speaker.role ? `, ${x.speaker.role}` : ""}: ` : ""}${x.text}`);
            console.log("\nTakeaways");
            for (const x of h.v.takeaways) console.log(`  ${x.title ? `${x.title}: ` : ""}${x.text}`);
          }
          if (q.v) {
            console.log("\nInsights");
            for (const x of q.v.insights) console.log(`  ${x.title ? `${x.title}: ` : ""}${x.text}${x.sources.length ? `\n    sources: ${x.sources.map((s) => s.source ?? s.url).join(", ")}` : ""}`);
            if (q.v.suggestedQuestions.length) console.log("\nSuggested questions");
            for (const x of q.v.suggestedQuestions) console.log(`  - ${x}`);
          }
        });
        break;
      }
      case "related": {
        const r = await related(need("<instrument>"));
        out(r, () => snapshots(r));
        break;
      }
      case "insiders": {
        const a = await insiderActivity(need("<instrument>"));
        out(a, () => {
          console.log("Insider trades");
          for (const t of a.insiderTrades.slice(0, 10)) console.log(`  ${t.date}  ${t.name.padEnd(24)} ${(t.transactionCode ?? "").padEnd(3)} ${big(t.shares).padStart(8)} sh  ${big(t.value)}`);
          console.log("Congress trades");
          for (const t of a.congressTrades.slice(0, 10)) console.log(`  ${t.tradedOn}  ${t.member.padEnd(24)} ${t.type.padEnd(5)} ${t.amountRange ?? ""}`);
        });
        break;
      }
      case "news": {
        const n = await news(rest[0] ?? null, { limit: 10 });
        out(n, () => n.forEach((a) => console.log(`${date(a.publishedAt)}  ${a.source}: ${a.title}\n    ${a.url}`)));
        break;
      }
      case "headlines": {
        const n = await headlines();
        out(n, () => n.forEach((a) => console.log(`${date(a.publishedAt)}  ${a.source}: ${a.title}`)));
        break;
      }
      case "summary": {
        const s = await marketSummary();
        out(s, () => s.forEach((x) => console.log(`${x.headline}\n  ${x.summary}\n`)));
        break;
      }
      case "movers": {
        const m = await marketMovers();
        out(m, () => {
          for (const [k, v] of [["Gainers", m.gainers], ["Losers", m.losers], ["Most active", m.mostActive]] as const) {
            console.log(`\n${k}`);
            snapshots(v);
          }
        });
        break;
      }
      case "markets": {
        const m = await markets();
        out(m, () => {
          for (const [k, v] of Object.entries(m)) {
            console.log(`\n${k}`);
            snapshots(v ?? []);
          }
        });
        break;
      }
      case "sectors": {
        const s = await sectors();
        out(s, () => s.forEach((x) => console.log(`${x.name.padEnd(26)} ${fmt(x.price).padStart(10)}  ${pct(x.changePercent)}`)));
        break;
      }
      case "calendar": {
        const which = rest[0] ?? "earnings";
        if (which === "earnings") {
          const e = await earningsCalendar();
          out(e, () => e.forEach((x) => console.log(`${x.date}  ${`${x.symbol}:${x.exchange}`.padEnd(14)} ${x.title}  EPS est ${fmt(x.epsEstimate)}`)));
        } else if (which === "ipo") {
          const e = await ipoCalendar({ limit: 50 });
          out(e, () => e.forEach((x) => console.log(`${x.ipoDate ?? "—"}  ${`${x.symbol}:${x.exchange ?? ""}`.padEnd(14)} ${x.name}  ${fmt(x.ipoPrice)} ${x.currency ?? ""}`)));
        } else if (which === "economic") {
          const e = await economicCalendar();
          out(e, () => e.slice(0, 40).forEach((x) => console.log(`${date(x.scheduledAt)}  ${x.countries.join(",").padEnd(4)} ${x.name}  actual ${fmt(x.actual)} prev ${fmt(x.previous)}`)));
        } else {
          throw new GFinanceError(`Unknown calendar ${which} (earnings|ipo|economic)`, "INVALID_ARGUMENT");
        }
        break;
      }
      default:
        throw new GFinanceError(`Unknown command ${cmd}`, "INVALID_ARGUMENT");
    }
    return 0;
  } catch (err) {
    if (err instanceof GFinanceError) console.error(`Error [${err.code}]: ${err.message}`);
    else console.error("Error:", (err as Error).message);
    return 1;
  }
}
