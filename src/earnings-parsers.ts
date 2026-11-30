/**
 * Pure parsers for earnings-call content: wKsYyb (call history + files),
 * Iaiw6c with the transcript flag (Google's speaker-attributed transcript),
 * the two Quartr transcript files, Xs5i3b (generated highlights) and wj5Bh
 * (generated insights and questions). Like hub-parsers.ts, none of them
 * throw on odd shapes: unknown rows are skipped and missing fields are null.
 * Field maps: docs/endpoints.md §3.12-3.13.
 */
import { jspb, parseEarnings } from "./hub-parsers.js";
import type {
  CallDocument,
  CallDocumentKind,
  EarningsCall,
  EarningsCallFiles,
  EarningsCallHighlights,
  EarningsCallQuestions,
  EarningsTranscript,
  GeneratedInsight,
  GeneratedSource,
  TranscriptParagraph,
  TranscriptSource,
  TranscriptSpeaker,
  TranscriptTurn,
} from "./earnings-types.js";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => {
  const s = str(v)?.trim();
  return s ? s : null;
};
const httpUrl = (v: unknown): string | null => {
  const s = str(v);
  return s && /^https?:\/\//i.test(s) ? s : null;
};
/** `[null, null, url]` link wrapper. */
const link = (v: unknown): string | null => httpUrl(jspb(v)[2]);

/** Upper bounds that keep a hostile file from costing unbounded work. */
export const MAX_PARAGRAPHS = 20_000;
export const MAX_LIVE_LINES = 2_000_000;

// ---------------------------------------------------------------------------
// Call files (Iaiw6c / wKsYyb rows)
// ---------------------------------------------------------------------------

const KINDS: Record<number, CallDocumentKind> = { 1: "interim-report", 2: "press-release", 3: "slides", 4: "annual-report" };

/**
 * Call row `[[sym,exch], fy, fq, transcript, [[[null,null,url], type]...],
 *  audioHls, audioHls, audioFile, streamPlaylist, transcriptJson, liveTranscriptJsonl, internalPath]`.
 */
export interface CallRow {
  symbol: string;
  exchange: string | null;
  fiscalYear: number;
  fiscalQuarter: number;
  files: EarningsCallFiles | null;
  /** Index 3: Google's transcript paragraphs (only with the Iaiw6c transcript flag). */
  transcript: unknown;
}

export function parseCallRow(row: unknown): CallRow | null {
  const r = jspb(row);
  const id = arr(r[0]);
  const fy = num(r[1]);
  const fq = num(r[2]);
  if (typeof id[0] !== "string" || fy === null || fq === null) return null;
  const documents: CallDocument[] = [];
  for (const d of arr(r[4])) {
    const x = jspb(d);
    const url = link(x[0]);
    if (!url) continue;
    const type = num(x[1]);
    documents.push({ url, type, kind: type !== null ? (KINDS[type] ?? null) : null });
  }
  const files: EarningsCallFiles = {
    documents,
    slidesUrl: documents.find((d) => d.kind === "slides")?.url ?? null,
    audioUrl: link(r[7]),
    audioStreamUrl: link(r[5]) ?? link(r[6]),
    transcriptUrl: link(r[9]),
    liveTranscriptUrl: link(r[10]),
  };
  const empty = documents.length === 0 && !files.audioUrl && !files.audioStreamUrl && !files.transcriptUrl && !files.liveTranscriptUrl;
  return { symbol: id[0], exchange: str(id[1]), fiscalYear: fy, fiscalQuarter: fq, files: empty ? null : files, transcript: r[3] };
}

/** Iaiw6c payload `[[callRow]]` -> the latest call. */
export function parseLatestCall(data: unknown): CallRow | null {
  return parseCallRow(arr(arr(data)[0])[0]);
}

/**
 * wKsYyb payload `[earningsRows, [callRow...]]`: `earningsRows` is the XxQsbd
 * layout (`[[row...]]`). Rows and files are matched by fiscal year/quarter;
 * newest first.
 */
export function parseEarningsCalls(data: unknown): EarningsCall[] {
  const d = arr(data);
  const files = new Map<string, EarningsCallFiles | null>();
  for (const row of arr(d[1])) {
    const c = parseCallRow(row);
    if (c && !files.has(`${c.fiscalYear}Q${c.fiscalQuarter}`)) files.set(`${c.fiscalYear}Q${c.fiscalQuarter}`, c.files);
  }
  return parseEarnings(d[0]).map((e) => ({ ...e, files: files.get(`${e.fiscalYear}Q${e.fiscalQuarter}`) ?? null }));
}

// ---------------------------------------------------------------------------
// Transcript paragraphs from the three sources
// ---------------------------------------------------------------------------

/** A paragraph before speaker attribution and turn grouping. */
export interface RawParagraph extends TranscriptParagraph {
  /** Source-specific speaker key: Quartr's speaker number, or Google's name|role|company. */
  speakerKey: string;
  /** Set only by Google. */
  speaker?: { name: string | null; role: string | null; company: string | null };
  /** Set only by the live stream's section markers. */
  section?: "prepared" | "qa";
}

const byStart = (a: RawParagraph, b: RawParagraph) => (a.start ?? 0) - (b.start ?? 0);

/**
 * Google's transcript (Iaiw6c row index 3): `[[ [start, end, text,
 * paragraphId, speakerName, speakerRole, speakerCompany], ... ]]`. Entries
 * that share a paragraph id (word-level streaming) are joined.
 */
export function parseGoogleTranscript(transcript: unknown): RawParagraph[] {
  const groups = new Map<string, RawParagraph>();
  for (const e of arr(arr(transcript)[0]).slice(0, MAX_PARAGRAPHS * 50)) {
    const t = jspb(e);
    const body = str(t[2]);
    if (body === null) continue;
    const pid = num(t[3]) ?? (typeof t[3] === "string" && /^\d{1,9}$/.test(t[3]) ? Number(t[3]) : null);
    const name = text(t[4]);
    const role = text(t[5]);
    const company = text(t[6]);
    const key = pid !== null ? `p${pid}` : `i${groups.size}`;
    const g = groups.get(key);
    if (g) {
      g.text = `${g.text} ${body.trim()}`.trim();
      g.end = num(t[1]) ?? g.end;
      continue;
    }
    if (groups.size >= MAX_PARAGRAPHS) break;
    groups.set(key, {
      start: num(t[0]),
      end: num(t[1]),
      text: body.trim(),
      speakerKey: `${name ?? ""}|${role ?? ""}|${company ?? ""}`,
      speaker: { name, role, company },
    });
  }
  return [...groups.values()].filter((p) => p.text).sort(byStart);
}

/** Quartr finished transcript: `{transcript: {paragraphs: [{text, start, end, speaker}]}}`. */
export function parseQuartrTranscript(json: unknown): RawParagraph[] {
  const t = json && typeof json === "object" ? (json as any).transcript : null;
  const paras = t && typeof t === "object" ? arr(t.paragraphs) : [];
  const out: RawParagraph[] = [];
  for (const p of paras.slice(0, MAX_PARAGRAPHS)) {
    if (!p || typeof p !== "object") continue;
    const body = text(p.text);
    if (!body) continue;
    const sp = num(p.speaker) ?? (typeof p.speaker === "string" && p.speaker.length < 20 ? p.speaker : null);
    out.push({ start: num(p.start), end: num(p.end), text: body, speakerKey: sp === null ? "?" : String(sp) });
  }
  return out.sort(byStart);
}

const SECTION: Record<string, "prepared" | "qa" | "pre"> = {
  "predicted-pre-call": "pre",
  "predicted-speech": "prepared",
  "predicted-qna": "qa",
};

interface LiveWord {
  s: number | null;
  e: number | null;
  p: string;
  t: string;
  S: string;
  sec: "prepared" | "qa" | "pre";
}

const GREETING = /^(?:good|welcome|greetings|hello|ladies)\b/i;
const CALL_WORD = /^(?:conference|earnings|call|quarter|quarterly|results)\b/i;

/**
 * Index of the operator's opening ("Good afternoon, and welcome to the …
 * earnings conference call"): the first greeting followed within 40 words by
 * a call word. Hold music before it is not part of the call. -1 if none.
 */
export function callOpening(words: Array<{ t: string }>, from = 0, to = words.length): number {
  for (let i = from; i < to; i++) {
    if (!GREETING.test(words[i].t)) continue;
    for (let j = i + 1; j < Math.min(to, i + 40); j++) if (CALL_WORD.test(words[j].t)) return i;
  }
  return -1;
}

/**
 * Quartr live stream: JSON lines `{"s":start,"e":end,"p":"paragraph","t":"word","S":"speaker"}`
 * between `{"type":"start"}` and `{"type":"end"}`. Newer files (format 1.6)
 * carry `{"type":"section","name":"predicted-pre-call|predicted-speech|predicted-qna","s":…}`
 * markers, which mark the Q&A. Pre-call audio is hold music followed by the
 * operator's opening; words before the opening (`callOpening`) are dropped,
 * in pre-call sections and in files without markers. Words without a
 * speaker (`[indiscernible]` music) are dropped; `ot` (original text) is ignored.
 */
export function parseQuartrLive(raw: string): { paragraphs: RawParagraph[]; sectioned: boolean } {
  // Section markers arrive after the words they cover, so sections are
  // assigned by time: each word belongs to the last section that started
  // at or before it.
  const starts: Array<{ at: number; sec: LiveWord["sec"] }> = [];
  const words: LiveWord[] = [];
  const lines = typeof raw === "string" ? raw.split("\n", MAX_LIVE_LINES) : [];
  for (const line of lines) {
    const l = line.trim();
    if (!l.startsWith("{")) continue;
    let o: any;
    try {
      o = JSON.parse(l);
    } catch {
      continue;
    }
    if (!o || typeof o !== "object" || Array.isArray(o)) continue;
    if (o.type === "section") {
      const at = num(o.s);
      if (at !== null && starts.length < 1_000) {
        const sec = typeof o.name === "string" && Object.prototype.hasOwnProperty.call(SECTION, o.name) ? SECTION[o.name] : "prepared";
        starts.push({ at, sec });
      }
      continue;
    }
    if (o.type !== undefined) continue;
    const t = text(o.t);
    const S = typeof o.S === "string" || typeof o.S === "number" ? String(o.S).slice(0, 20) : null;
    if (!t || S === null) continue;
    const p = typeof o.p === "string" || typeof o.p === "number" ? String(o.p).slice(0, 20) : "";
    words.push({ s: num(o.s), e: num(o.e), p, t, S, sec: "prepared" });
  }
  const sectioned = starts.length > 0;
  if (sectioned) {
    starts.sort((a, b) => a.at - b.at);
    let last: number | null = null;
    for (const w of words) {
      const at: number | null = w.s ?? last;
      if (at === null) continue;
      last = at;
      // Binary search: last start <= at.
      let lo = 0;
      let hi = starts.length - 1;
      let found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (starts[mid].at <= at) {
          found = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      w.sec = found >= 0 ? starts[found].sec : "prepared";
    }
  }

  // Keep pre-call words only from the opening on; without markers, drop what precedes the opening.
  let keepFrom = 0;
  if (sectioned) {
    let preEnd = 0;
    while (preEnd < words.length && words[preEnd].sec === "pre") preEnd++;
    const open = callOpening(words, 0, preEnd);
    keepFrom = open >= 0 ? open : preEnd;
  } else {
    keepFrom = Math.max(0, callOpening(words, 0, Math.min(words.length, 5_000)));
  }

  const out: RawParagraph[] = [];
  let cur: RawParagraph | null = null;
  let curP: string | null = null;
  for (let i = keepFrom; i < words.length; i++) {
    const w = words[i];
    const sec = w.sec === "qa" ? "qa" : "prepared";
    if (!cur || w.p !== curP || w.S !== cur.speakerKey || (sectioned && cur.section !== sec)) {
      if (out.length >= MAX_PARAGRAPHS) break;
      cur = { start: w.s, end: w.e, text: w.t, speakerKey: w.S };
      if (sectioned) cur.section = sec;
      curP = w.p;
      out.push(cur);
    } else {
      cur.text += ` ${w.t}`;
      cur.end = w.e ?? cur.end;
    }
  }
  return { paragraphs: out, sectioned };
}

// ---------------------------------------------------------------------------
// Speaker inference for Quartr transcripts (numbered speakers)
// ---------------------------------------------------------------------------

const NAME = String.raw`\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*){0,3}?`;
/** "Our next question is from Michael Ng of Goldman Sachs." / "take our first question from Eric Woodring with Morgan Stanley." */
const INTRO_RE = new RegExp(
  String.raw`\b[Qq]uestions?\s+(?:is\s+|comes\s+|will\s+come\s+|today\s+)?(?:from|from\s+the\s+line\s+of)\s+(${NAME})\s+(?:of|from|with|at)\s+(\p{Lu}[^.,;!?]{0,60}?)(?=[.,;!?]|\s+(?:Please|Your|You|Go|Sir|Ma'am)\b|$)`,
  "u",
);
/** "My name is Suhasini Chandramouli, Head of Investor Relations." */
const SELF_RE = new RegExp(String.raw`\b(?:[Mm]y name is|I am|I'm)\s+(${NAME})(?:,\s+(?!and\b|I\b|the\b)(\p{Lu}[^.,;!?]{2,60}?))?(?=[.,;!?]|\s+and\b|$)`, "u");
/** "I would like to turn the call over to Suhasini Chandramouli, Director of Investor Relations." */
const HANDOFF_RE = new RegExp(
  String.raw`\b(?:turn|hand|pass)(?:ing)?\s+(?:the\s+|this\s+)?(?:call|conference|meeting|floor|it)?\s*(?:back\s+)?over\s+to\s+(${NAME})(?:,\s+(?!and\b|who\b|I\b)(\p{Lu}[^.,;!?]{2,60}?))?(?=[.,;!?]|\s+(?:and|who|for)\b|$)`,
  "u",
);
const STOP = new Set(["The", "Our", "We", "You", "Your", "Ladies", "Today", "Operator", "Management", "Everyone", "Thank", "Thanks"]);

/** Plausible person name: 1-4 capitalised words, no all-caps titles (CEO), no filler. */
export function isPersonName(name: string): boolean {
  const words = name.trim().split(/\s+/);
  if (words.length === 0 || words.length > 4) return false;
  return words.every((w) => /^\p{Lu}[\p{L}'’.-]*$/u.test(w) && !/^\p{Lu}{2,}$/u.test(w) && !STOP.has(w));
}

const clean = (s: string | undefined) => (s ?? "").replace(/[\s.,;:]+$/u, "").trim() || null;

interface Identity {
  name: string | null;
  role: string | null;
  company: string | null;
  attribution: "google" | "inferred" | null;
}

/** Operator introduction of an analyst, if the paragraph has one. */
export function matchQuestionIntro(s: string): { name: string; company: string } | null {
  const m = INTRO_RE.exec(s);
  const name = clean(m?.[1]);
  const company = clean(m?.[2]);
  return name && company && isPersonName(name) ? { name, company } : null;
}

/**
 * Attribute numbered speakers from the call's own words. An operator's
 * "question is from NAME of FIRM" names the next other speaker (an analyst,
 * re-assigned at every introduction because Quartr may reuse numbers) and
 * marks the introducer as the operator; "my name is NAME, ROLE" names the
 * speaker; "turn the call over to NAME" names the next other speaker. First
 * naming wins for everything but analysts.
 */
export function inferIdentities(paras: RawParagraph[]): Identity[] {
  const ids = new Map<string, Identity>();
  const out: Identity[] = [];
  let pending: (Identity & { from: string }) | null = null;
  const unknown = (): Identity => ({ name: null, role: null, company: null, attribution: null });
  for (const p of paras) {
    const key = p.speakerKey;
    let id = ids.get(key) ?? unknown();
    if (pending && key !== pending.from && id.role !== "Operator") {
      if (!id.name || id.role === "Analyst" || pending.role === "Analyst") {
        id = { name: pending.name, role: pending.role, company: pending.company, attribution: "inferred" };
      }
      pending = null;
    }
    const self = SELF_RE.exec(p.text);
    const selfName = clean(self?.[1]);
    if (self && selfName && isPersonName(selfName) && !id.name) {
      const role = clean(self[2]);
      id = { name: selfName, role: role ?? id.role, company: id.company, attribution: "inferred" };
      if (/\boperator\b/i.test(p.text.slice(self.index, self.index + 120))) id.role = "Operator";
    }
    const intro = matchQuestionIntro(p.text);
    if (intro) {
      if (id.role !== "Operator") {
        const keep = id.name !== null && id.role !== "Analyst";
        id = { name: keep ? id.name : "Operator", role: "Operator", company: null, attribution: "inferred" };
      }
      pending = { name: intro.name, role: "Analyst", company: intro.company, attribution: "inferred", from: key };
    } else {
      const h = HANDOFF_RE.exec(p.text);
      const hn = clean(h?.[1]);
      if (h && hn && isPersonName(hn)) pending = { name: hn, role: clean(h[2]), company: null, attribution: "inferred", from: key };
    }
    ids.set(key, id);
    out.push(id);
  }
  // A speaker named later (the operator at the first introduction, an
  // executive at a hand-off) was the same person earlier; analysts are not
  // back-filled because Quartr may reuse their numbers.
  const later = new Map<string, Identity>();
  for (let i = paras.length - 1; i >= 0; i--) {
    const id = out[i];
    if (id.name && id.role !== "Analyst") later.set(paras[i].speakerKey, id);
    else if (!id.name && later.has(paras[i].speakerKey)) out[i] = later.get(paras[i].speakerKey)!;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

export interface TranscriptMeta {
  symbol: string;
  exchange: string | null;
  company: string | null;
  fiscalYear: number;
  fiscalQuarter: number;
  reportedAt: number | null;
  source: TranscriptSource;
  url: string | null;
}

/** 1h 2m 3s -> "1:02:03", 104 -> "1:44". */
export function clock(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return "--:--";
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

function speakerLabel(s: TranscriptSpeaker): string {
  const name = s.name ?? `Speaker ${s.id}`;
  const extra = [s.role, s.company].filter((x) => x && x !== name).join(", ");
  return extra ? `${name} (${extra})` : name;
}

/** Render a transcript as plain text. */
export function renderTranscript(t: Omit<EarningsTranscript, "text">): string {
  const head = [
    `${t.company ?? t.symbol} (${t.exchange ? `${t.symbol}:${t.exchange}` : t.symbol}) Q${t.fiscalQuarter} ${t.fiscalYear} earnings call${t.date ? `, ${t.date}` : ""}`,
    `Source: ${t.source === "google" ? "Google Finance transcript" : t.source === "quartr-json" ? "Quartr transcript" : "Quartr live transcript"}${t.speakers.some((s) => s.attribution === "inferred") ? " (speaker names inferred)" : ""}`,
  ];
  const lines: string[] = [head.join("\n")];
  let section: string | null = null;
  for (const turn of t.turns) {
    if (turn.section !== section) {
      section = turn.section;
      lines.push(section === "qa" ? "== Questions and answers ==" : "== Prepared remarks ==");
    }
    lines.push(`[${clock(turn.start)}] ${speakerLabel(turn.speaker)}\n${turn.paragraphs.map((p) => p.text).join("\n\n")}`);
  }
  return `${lines.join("\n\n")}\n`;
}

/**
 * Attribute speakers, find the Q&A, group paragraphs into turns and render.
 * Returns null when there is no text.
 */
export function buildTranscript(paras: RawParagraph[], meta: TranscriptMeta): EarningsTranscript | null {
  if (paras.length === 0) return null;
  const identities: Identity[] =
    meta.source === "google"
      ? paras.map((p) => ({
          name: p.speaker?.name ?? null,
          role: p.speaker?.role ?? (p.speaker?.name === "Operator" ? "Operator" : null),
          company: p.speaker?.company ?? null,
          attribution: p.speaker?.name ? "google" : null,
        }))
      : inferIdentities(paras);

  // Q&A start: live section markers, else the first analyst introduction or analyst turn.
  let qaIndex = -1;
  if (paras.some((p) => p.section !== undefined)) {
    qaIndex = paras.findIndex((p) => p.section === "qa");
  } else {
    const intro = paras.findIndex((p) => matchQuestionIntro(p.text) !== null);
    const analyst = identities.findIndex((i) => i.role === "Analyst");
    const c = [intro, analyst].filter((i) => i >= 0);
    qaIndex = c.length ? Math.min(...c) : -1;
  }

  // Speakers: one per key and identity.
  const speakers = new Map<string, TranscriptSpeaker>();
  const keyIds = new Map<string, number>();
  const speakerFor = (key: string, id: Identity): TranscriptSpeaker => {
    const sig = `${key}\u0000${id.name ?? ""}\u0000${id.role ?? ""}\u0000${id.company ?? ""}`;
    let s = speakers.get(sig);
    if (!s) {
      const n = keyIds.get(key) ?? 0;
      keyIds.set(key, n + 1);
      const base = meta.source === "google" ? String(speakers.size) : key;
      s = { id: n === 0 ? base : `${base}.${n}`, name: id.name, role: id.role, company: id.company, attribution: id.attribution };
      speakers.set(sig, s);
    }
    return s;
  };

  const turns: TranscriptTurn[] = [];
  paras.forEach((p, i) => {
    const speaker = speakerFor(p.speakerKey, identities[i]);
    const section: "prepared" | "qa" = p.section ?? (qaIndex >= 0 && i >= qaIndex ? "qa" : "prepared");
    const para: TranscriptParagraph = { start: p.start, end: p.end, text: p.text };
    const last = turns[turns.length - 1];
    if (last && last.speaker === speaker && last.section === section) {
      last.paragraphs.push(para);
      last.end = p.end ?? last.end;
    } else {
      turns.push({ speaker, section, start: p.start, end: p.end, text: "", paragraphs: [para] });
    }
  });
  for (const t of turns) t.text = t.paragraphs.map((p) => p.text).join("\n\n");

  const qaStart = qaIndex >= 0 ? paras[qaIndex].start : null;
  const date = meta.reportedAt !== null ? new Date(meta.reportedAt * 1000).toISOString().slice(0, 10) : null;
  const base = {
    symbol: meta.symbol,
    exchange: meta.exchange,
    company: meta.company,
    fiscalYear: meta.fiscalYear,
    fiscalQuarter: meta.fiscalQuarter,
    reportedAt: meta.reportedAt,
    date: date && /^\d{4}-\d\d-\d\d$/.test(date) ? date : null,
    source: meta.source,
    url: meta.url,
    speakers: [...speakers.values()],
    turns,
    qaStart,
  };
  return { ...base, text: renderTranscript(base) };
}

// ---------------------------------------------------------------------------
// Generated content (Xs5i3b, wj5Bh)
// ---------------------------------------------------------------------------

/**
 * Xs5i3b payload `[[sym,exch], [highlight...], [takeaway...]]`; highlight
 * `[null, "", text, null, null, speakerName, role, company, timeSec]`,
 * takeaway `[null, title, text, …, timeSec]`. Returns null without a listing.
 */
export function parseCallHighlights(data: unknown): Omit<EarningsCallHighlights, "fiscalYear" | "fiscalQuarter"> | null {
  const d = arr(data);
  const id = arr(d[0]);
  if (typeof id[0] !== "string") return null;
  const highlights: EarningsCallHighlights["highlights"] = [];
  for (const h of arr(d[1])) {
    const x = jspb(h);
    const body = text(x[2]);
    if (!body) continue;
    const name = text(x[5]);
    highlights.push({ text: body, speaker: name ? { name, role: text(x[6]), company: text(x[7]) } : null, time: num(x[8]) });
  }
  const takeaways: EarningsCallHighlights["takeaways"] = [];
  for (const t of arr(d[2])) {
    const x = jspb(t);
    const body = text(x[2]);
    if (body) takeaways.push({ title: text(x[1]), text: body, time: num(x[8]) });
  }
  return { symbol: id[0], exchange: str(id[1]), generated: true, highlights, takeaways };
}

/**
 * wj5Bh payload `[[insight...], [question...]]`; insight
 * `[null, title, text, [ref...], [[title, snippet, url, favicon, null, source, ref]...]]`.
 */
export function parseCallQuestions(data: unknown): Pick<EarningsCallQuestions, "generated" | "insights" | "suggestedQuestions"> {
  const d = arr(data);
  const insights: GeneratedInsight[] = [];
  for (const it of arr(d[0])) {
    const x = jspb(it);
    const body = text(x[2]);
    if (!body) continue;
    const sources: GeneratedSource[] = [];
    for (const s of arr(x[4])) {
      const y = jspb(s);
      const url = httpUrl(y[2]);
      if (!url) continue;
      sources.push({ ref: text(y[6]), title: text(y[0]), snippet: text(y[1]), url, source: text(y[5]), faviconUrl: httpUrl(y[3]) });
    }
    insights.push({
      title: text(x[1]),
      text: body,
      sourceRefs: arr(x[3]).filter((r): r is string => typeof r === "string"),
      sources,
    });
  }
  const suggestedQuestions = arr(d[1])
    .map((q) => text(q))
    .filter((q): q is string => q !== null);
  return { generated: true, insights, suggestedQuestions };
}
