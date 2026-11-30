/**
 * Types for earnings-call content: call history with document links
 * (wKsYyb), transcripts (Iaiw6c with its transcript flag, or the Quartr
 * files Google links to) and Google's generated call highlights and
 * insights (Xs5i3b, wj5Bh). Wire formats: docs/endpoints.md §2.2, §3.12-3.13.
 */
import type { EarningsEvent, HubOptions } from "./hub-types.js";

/**
 * What a call document is. Google sends a number; `kind` names the ones whose
 * meaning was checked: 3 is filed under Quartr's `conference-calls/` (slide
 * decks), 2 is the earnings release (PDF title `EX-99.1`). 1 and 4 follow the
 * interim (10-Q) and annual (10-K, fourth quarters only) filings; other
 * numbers (0, 6, 8, 10, 11, 12, seen for Canadian banks) are left unnamed.
 */
export type CallDocumentKind = "slides" | "press-release" | "interim-report" | "annual-report";

export interface CallDocument {
  url: string;
  /** Google's document type number. */
  type: number | null;
  kind: CallDocumentKind | null;
}

/** Files Google links for one earnings call. All URLs are on files.quartr.com. */
export interface EarningsCallFiles {
  /** Slides, press release, filings (PDF). */
  documents: CallDocument[];
  /** First slide deck in `documents`, for convenience. */
  slidesUrl: string | null;
  /** Call recording as one audio file. */
  audioUrl: string | null;
  /** Call recording as an HLS playlist. */
  audioStreamUrl: string | null;
  /** Finished transcript as JSON (paragraphs, numbered speakers, word timings). */
  transcriptUrl: string | null;
  /** Raw live-stream transcript as JSON lines (one word per line). */
  liveTranscriptUrl: string | null;
}

/** One quarter's results and its call files (wKsYyb). */
export interface EarningsCall extends EarningsEvent {
  /** Null when Google lists no files for the quarter. */
  files: EarningsCallFiles | null;
}

/** A fiscal quarter: `{ fiscalYear: 2025, fiscalQuarter: 3 }`, `"2025Q3"`, `"Q3 2025"` or `"Q3 FY2025"`. */
export type QuarterInput = { fiscalYear: number; fiscalQuarter: number } | string;

/** Options shared by the earnings-call functions. */
export interface EarningsCallOptions extends HubOptions {
  /**
   * Google answers `[]` to the first earnings-call request for an instrument
   * it has not served recently and the real payload a moment later. When a
   * reply looks like that, ask once more after `coldRetryDelayMs`
   * (default true, 1500 ms).
   */
  coldRetry?: boolean;
  coldRetryDelayMs?: number;
}

/**
 * Where a transcript came from:
 * - `google`: Google's own transcript (Iaiw6c), with speaker names, roles and
 *   companies. Only for the latest call.
 * - `quartr-json`: the finished Quartr transcript. Speakers are numbers;
 *   names are inferred from the call's own words (see `TranscriptSpeaker`).
 * - `quartr-live`: the raw live-stream transcript, used when there is no
 *   finished one. Same speaker handling; may hold hold-music noise before the
 *   call when the file has no section markers.
 */
export type TranscriptSource = "google" | "quartr-json" | "quartr-live";

export interface TranscriptOptions extends EarningsCallOptions {
  /** Which call. Default: the latest call that has a transcript. */
  quarter?: QuarterInput;
  /** `auto` (default) tries google, then quartr-json, then quartr-live. */
  source?: "auto" | TranscriptSource;
  /** Timeout for each Quartr file download in ms (default 30000). The files run to about 1.2 MB. */
  fileTimeout?: number;
}

export interface TranscriptSpeaker {
  /** Stable within one transcript. */
  id: string;
  name: string | null;
  /** "CEO", "Analyst", "Operator", ... */
  role: string | null;
  company: string | null;
  /**
   * `google`: named by Google. `inferred`: taken from the call itself (an
   * operator's "next question is from NAME of FIRM", "my name is …", "turn
   * the call over to …"); usually right, not guaranteed. `null`: unknown.
   */
  attribution: "google" | "inferred" | null;
}

export interface TranscriptParagraph {
  /** Seconds from the start of the recording. */
  start: number | null;
  end: number | null;
  text: string;
}

/** Consecutive paragraphs by one speaker. */
export interface TranscriptTurn {
  speaker: TranscriptSpeaker;
  section: "prepared" | "qa";
  start: number | null;
  end: number | null;
  text: string;
  paragraphs: TranscriptParagraph[];
}

export interface EarningsTranscript {
  symbol: string;
  exchange: string | null;
  company: string | null;
  fiscalYear: number;
  fiscalQuarter: number;
  /** Results release time (Unix seconds) from the earnings row; the call is usually the same day. */
  reportedAt: number | null;
  /** `reportedAt` as a UTC date, YYYY-MM-DD. */
  date: string | null;
  source: TranscriptSource;
  /** The Quartr file the text came from (null for `google`). */
  url: string | null;
  speakers: TranscriptSpeaker[];
  turns: TranscriptTurn[];
  /**
   * Seconds where questions and answers begin, or null when no Q&A was found.
   * `quartr-live` uses the stream's own section markers; the others use the
   * first "question from …" introduction or the first analyst turn.
   */
  qaStart: number | null;
  /** Plain-text rendering with section headings, speakers and timestamps. */
  text: string;
}

/** A web source cited by generated text. */
export interface GeneratedSource {
  /** Reference id used by `GeneratedInsight.sourceRefs` ("1.2.4"). */
  ref: string | null;
  title: string | null;
  snippet: string | null;
  url: string;
  source: string | null;
  faviconUrl: string | null;
}

/**
 * Google's generated highlights of the latest call (Xs5i3b). This is
 * machine-written summary text, not a quote; `time` points into the Google
 * transcript (seconds) so it can be checked against `earningsTranscript()`.
 */
export interface EarningsCallHighlights {
  symbol: string;
  exchange: string | null;
  /** Quarter of the call Google's earnings card shows (Iaiw6c). */
  fiscalYear: number | null;
  fiscalQuarter: number | null;
  generated: true;
  /** Summaries of what named speakers said. */
  highlights: Array<{
    text: string;
    speaker: { name: string; role: string | null; company: string | null } | null;
    time: number | null;
  }>;
  /** Titled investor takeaways. */
  takeaways: Array<{ title: string | null; text: string; time: number | null }>;
}

/** One generated insight with the web sources it cites (wj5Bh). */
export interface GeneratedInsight {
  title: string | null;
  text: string;
  sourceRefs: string[];
  sources: GeneratedSource[];
}

/**
 * Google's generated earnings insights and suggested analyst questions
 * (wj5Bh). Machine-written. Before a report the insights preview the
 * upcoming quarter (analyst expectations); after it they summarise results.
 */
export interface EarningsCallQuestions {
  symbol: string;
  exchange: string | null;
  /** Quarter of Google's earnings card (Iaiw6c): the latest or the upcoming call. */
  fiscalYear: number | null;
  fiscalQuarter: number | null;
  generated: true;
  insights: GeneratedInsight[];
  suggestedQuestions: string[];
}
