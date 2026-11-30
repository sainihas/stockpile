# Google Finance endpoint map

Reverse engineered on 2026-11-30 from logged-out public pages of
`www.google.com/finance` (build `boq_finhub-uiserver_20261118.06_p2`), with
about 230 serial requests spaced at least 1.3 s apart. No cookies, no login, no
CAPTCHA was hit. Field meanings were checked against public numbers (Apple
10-Q/10-K, TipRanks counts, accounting identities) where marked "verified".

Everything below is undocumented and can change with any Google deploy. The
library keeps parsers tolerant: unknown shapes yield empty lists or `null`
fields, never exceptions, and every function names its RPC in its doc comment
so a breakage is easy to trace.

## 1. Transports

### 1.1 FinHubUi batchexecute (current web app)

```
POST https://www.google.com/finance/_/FinHubUi/data/batchexecute?rpcids=<id>[,<id>...]&hl=en
content-type: application/x-www-form-urlencoded;charset=UTF-8
origin: https://www.google.com   referer: https://www.google.com/finance/

f.req=[[["<rpcid>","<args as JSON string>",null,"<call index>"], ...]]
```

- Several calls can share one POST; each response entry echoes the call index.
  A batch fails as a whole (HTTP 400, `["er",...,400,...]`) if any call in it
  is malformed or unknown, so batch only calls you know are valid.
- No `f.sid`, `bl` or XSRF token is needed for the public RPCs.
- `hl` is the UI language. `gl` is accepted but **ignored**: market movers,
  earnings calendar and general news are localised from the caller's IP (our
  captures came from Canada, so movers were TSX names).

Response (`)]}'` prefix, then length-prefixed JSON chunks):

```
)]}'

1234
[["wrb.fr","<rpcid>","<payload JSON string>",null,null,null,"<call index>"]]
57
[["di",51],["af.httprm",50,"-893…",13]]
```

A failed call has `null` payload and a status array at index 5:
`["wrb.fr","BgaIu",null,null,null,[7],"1"]`. Seen statuses: `3` invalid
argument, `5` not found (also per instrument inside list payloads as
`[null,[5]]`), `7` permission denied and `16` unauthenticated (signed-in
features), `13` internal (wrong argument shape on some RPCs).

### 1.2 GoogleFinanceUi batchexecute (previous web app, still live)

`https://www.google.com/finance/_/GoogleFinanceUi/data/batchexecute` still
answers the old ids the library has always used. Their payloads are identical
to the new ids:

| Old id (used by `quote`/`batchQuote`/`financials`/`indices`) | New FinHubUi id |
|---|---|
| `xh8wxf` price | `gCvqoe` |
| `HqGpWd` fundamentals | `JL8oKc` |
| `Pr8h2e` financials | `Pr8h2e` (same id) |
| `Xhdx2e` indices | `hgueg` |

The old endpoint is no longer referenced by Google's JavaScript, so it may be
switched off without notice. The new functions use FinHubUi only.

### 1.3 Pages

`/finance/quote/<SYM>:<EXCH>` (stocks, ETFs `SPY:NYSEARCA`, mutual funds
`VFIAX:MUTF`, indices `.INX:INDEXSP`), `/finance/quote/<BASE>-<QUOTE>`
(currencies `USD-CAD`, crypto `BTC-USD`), `/finance/` (home), `/finance/portfolio`.
`/finance/markets/*`, `/finance/watchlist` and `/finance/search?q=` all render
the home page in the new UI.

Each page inlines its first RPC results as `AF_initDataCallback({key:'ds:N',
data:...})` and lists which RPC fed each key in `AF_dataServiceRequests`:

| Page | ds keys -> RPC (args) |
|---|---|
| quote (any instrument) | `hgueg [1]`, `vNewwe [null,[null,1]]`, `gCvqoe [[T],1]`, `Q2T8Ce [T]`, `JL8oKc [[T]]`, `iQvFbd [T]`, `gXxkFd [[sym,exch]]`, `SICF5d [T,4]`, `YTM9q [T]`, `XxQsbd [[T],1]`, `dlNq8b [[T],1,1,1]`, `c2u4wc` x4 (1D/1M, line and OHLC), `gCvqoe [[T]]`, `Pr8h2e [[T],null,1]` (listed only), `kA4MVd [9|2|5,12,[T]]`, `RiQiSd`, `X12h2b`, `stRW5d` |
| home | `hgueg [1]` and `[0]`, `vNewwe`, `RmdyKd [1,0]` and `[3,1]`, `JaAyed [null,null,null,null,250]`, `HacE5d ["market_summary",1]`, `MlXU3e [8]`, `kA4MVd [2,20]`, `YtbmEe [[2,3,1],4,0]`, `RiQiSd`, `X12h2b`, `stRW5d` |
| portfolio (logged out) | `hgueg`, `vNewwe`, `RiQiSd`, `X12h2b`, `stRW5d` |

`T` (instrument) is `[null,[SYM,EXCH]]` for listings and
`[null,null,[BASE,QUOTE]]` for currency and crypto pairs. A bare knowledge-graph
id also works in `gCvqoe`: `[["/m/07zmbvf"]]`.

### 1.4 Finding RPC ids

The main bundle (`.../boq-finhub.FinHubUi.../m=_b,_tp`) contains no RPC
descriptors. They live in lazily loaded modules, fetched by replacing the
module list with the page's `jscontroller`/`jsmodel` ids:
`.../exm=_b,_tp,entitydetailsview/.../m=<ids>`. Descriptors look like
`{Ab:"c2u4wc",Ib:void 0,Fb:!0,Hb:<RequestType>,Gb:<ResponseType>}`.
94 ids were found; only three carry readable service names
(`FinanceHubService/ExecuteResearchQuery`, `FinanceHubService/GetEarningsTranscript`,
`FinanceHubAgentsService/AgentOrchestratorCall`). The rest were identified by
calling them.

## 2. Catalogue

"Lib" names the function in this library (new in this PR unless noted).

### 2.1 Public, mapped

| RPC | Args | What | Lib |
|---|---|---|---|
| `gCvqoe` | `[[T...],1]` | Price snapshots for any instruments (one row per T, `[null,[5]]` if unknown) | `prices`, `resolve` (old `xh8wxf`: `quote`, `batchQuote`) |
| `c2u4wc` | `[[T...],W]` + optional `null x5, 1` for OHLC | Chart series, many instruments per call | `chart`, `charts` |
| `JL8oKc` | `[[T]]` | Profile + key stats | `profile` (old `HqGpWd`: `quote`) |
| `Pr8h2e` | `[[T],null,1]` | Quarterly (112 q) + annual (28 y) statements | `statements` (old form: `financials`) |
| `YTM9q` | `[T]` | Analyst consensus/targets/ratings (TipRanks) | `analystRatings` |
| `XxQsbd` | `[[T],1]` | Earnings history + next quarters with estimates | `earnings` |
| `Iaiw6c` | `[T]` | Latest earnings call: slides PDF, audio, transcript JSON (Quartr) | `earningsDocuments` |
| `Iaiw6c` | `[T,null,null,null,null,true]` | The same plus Google's speaker-attributed transcript | `earningsTranscript` |
| `wKsYyb` | `[T]` | Earnings rows + call files for about 12 quarters | `earningsCalls`, `earningsTranscript` |
| `Xs5i3b` | `[T]` | Generated call highlights (speaker, second) and takeaways | `earningsCallHighlights` |
| `wj5Bh` | `[T]` | Generated earnings insights with web sources; suggested analyst questions | `earningsCallQuestions` |
| `SICF5d` | `[T,4]` | "People also search for" | `related` |
| `K5Y6Xb` | `[T]` | Insider (Form 4) trades, Congress trades and holders | `insiderActivity` |
| `kA4MVd` | `[5,n,[T]]` / `[2,n]` / `[9,n,[T]]` | Instrument news / general news / (empty: likely press releases) | `news` |
| `MlXU3e` | `[n]` | Headline strip | `headlines` |
| `HacE5d` | `["market_summary",1]` | AI market summary with sources | `marketSummary` |
| `YtbmEe` | `[[2,3,1],n,0]` | Gainers, losers, most active (IP country) | `marketMovers` |
| `hgueg` | `[1]` (`[0]` adds SVG sparklines) | Indices by region, FX, crypto, futures | `markets` (old `Xhdx2e`: `indices`) |
| `vNewwe` | `[null,[null,1]]` | US equity sector indices | `sectors` |
| `RmdyKd` | `[1,0]` (`[3,1]` empty) | Earnings calendar (IP country) | `earningsCalendar` |
| `JaAyed` | `[null,null,null,null,n]` | IPO calendar | `ipoCalendar` |
| `DZemZd` | `[]` | Economic calendar (LSEG) | `economicCalendar` |

### 2.2 Public, documented but not wrapped

| RPC | Args | What | Why not wrapped |
|---|---|---|---|
| `dlNq8b` | `[[T...],1,1,1]` | Watchlist row: open/high/low/price/volume/market cap/sector per instrument | Overlaps `prices` + `profile`; layout in §3.9 |
| `gXxkFd` | `[[sym,exch]]` | 11 unlabelled ratios, e.g. AAPL `0.1742, 0.7352, 0.0906, 8.36, 0.3707, 0.4907, 0.1387, 23.2, 273.25, 120, 0.449` | Meanings not identifiable with confidence |
| `TNo8E` | `[T]` | Peers with snapshot + latest earnings row | Overlaps `related` |
| `G0MEK` | `[[T]]` | ~80 notable price-move days: `[[y,m,d], close, move%, …, [ts]]` | Remaining fields unclear |
| `BS00rc` | `[[T]]` | `[[T, price, [2.57, 3.9, 14.74, 31.71]]]` | Four unlabelled numbers |
| `in0BVc` | `[[T]]` | Sparkline SVG for an instrument | Presentation only |
| `BnM5id` | `[[T]]` | AI "key themes" for an instrument with tags | Generated text |
| `Ax3cwd` | `[T]` | AI stock analysis: score (82), bullet points with source refs | Generated text |
| `VJmbOc` | `[]` | Trending stories with linked news and YouTube videos | Generated text |
| `Zvz1Ne` | `[]` | Suggested research prompts | Generated text |
| `WSMzXb` | `[]` | ~675 most-viewed instruments (`T` list, starts EUR-USD, NVDA, AMZN) | Ids only; feed them to `prices` |
| `yFK2Ee` | `[]` | Prediction-market quotes (Kalshi): `[[null,[id,"KALSHI"]], question, 8, …, [price¢,…], …]` | Out of scope for a stock library; easy to add |

### 2.3 Signed-in only (status 7/16 when logged out)

`BgaIu ByT3Ob CKXtm DVYuac FVj1We GPqp5e I41YDd I8xObf L8hzab MWkmjd PjtYae
QUJXeb RPw6jb UrABre X1SOrb YUgPRe YvisY ZXpObe b1H8cf ewaJ6 iIRIcc kgunyc
mwDpkb pFaJ9e qGH9j qMfYwb qVdUL qtE35c s8w7ge tMrAhb tPPczb wrIkpd xV5BHf
yOy6Gf ySDIzf z8INzc`: portfolios, watchlists, portfolio cash transactions
(`qGH9j`/`z8INzc`/`L8hzab`, labelled "Major purchase", "One-time expense"…),
AI research (`GPqp5e`, `PjtYae`, `ewaJ6` near `ExecuteResearchQuery`), user
settings. `RiQiSd [null,null,25]`, `X12h2b [1]` and `stRW5d []` return `[]`
logged out (user portfolio/watchlist lists).

### 2.4 Not identified

- Empty `[]` for every argument tried (`[]`, `[[T]]`, `[T]`, `["apple"]`,
  `[null,"apple"]`): `FIUB6e KBuyif R1FS4e SWybaf UiF3od dHLwAe h4bZCf jTTdY trMqMc`.
- Status 3 for every shape tried: `gW50Cc jh6Pzf zKAP2e BRUjf`; `sGfd0e`
  answers 13 to `["apple",null,10]` (takes a string, shape unknown).
- `JodwH` is `FinanceHubService/GetEarningsTranscript`, a server-streaming
  RPC (request `[T, cursor]`, response tokens `[start, end, text, paragraphId,
  name, role, company]`, cursor, done flags). Over batchexecute it answers
  HTTP 500 / status 13 to `[T,"0"]`, `[T,0]`, `[T]`, with or without `rt=c`.
  `Iaiw6c` with its transcript flag returns the same tokens for the latest
  call, so it is not needed.
- Status 13 / HTTP 500 to `[]`: `UWArxc dfsaGc XB3kn xuuV8d ziPdZc`;
  `Qjk8t` returned HTTP 502.
- `Q2T8Ce [T]`, `iQvFbd [T]` are requested by every quote page but returned
  `[]` for AAPL, SPY, VFIAX, .INX, BTC-USD and USD-CAD (dividends/splits
  history would fit; not confirmed).

**Search/autocomplete:** no logged-out RPC was found. The quote-page search box
is a lazily loaded module not reachable from the page's controllers, and
`/complete/search?client=finance-immersive` now returns web-search suggestions,
not tickers. `resolve(symbol)` covers ticker resolution: it asks `gCvqoe` for
the symbol on every candidate exchange (`FALLBACK_EXCHANGES`: NASDAQ, NYSE,
NYSEARCA, TSE, OTCMKTS, BATS) in one request.

**Dividends/splits history:** not exposed logged out (see `Q2T8Ce`/`iQvFbd`).
The profile has the last ex-dividend date and the dividend yield.

## 3. Response field maps

Index paths are 0-based. `[ts]` is a one-element array of Unix seconds.
Dates are `[y,m,d]`; date-times are `[y,m,d,h,min,s,nanos,[utcOffsetSec]]`.
Some JSPB messages arrive as sparse objects keyed by 1-based field number
(`{"9":124000418700,"11":2.15,"17":"USD","18":[2027,3,31]}` = indices 8, 10,
16, 17), or as an array with a trailing extension object; the parsers
normalise both (`jspb()` in `src/hub-parsers.ts`).

### 3.1 Snapshot row (gCvqoe; embedded in movers, related, hgueg, TNo8E)

`data[0][i][0]` =

| idx | meaning | AAPL | BTC-USD |
|---|---|---|---|
| 0 | knowledge-graph id | `/m/07zmbvf` | `/g/11bvvxp7st` |
| 1 | `[sym, exch]` (null for pairs) | `["AAPL","NASDAQ"]` | `null` |
| 2 | name | `Apple Inc` | `Bitcoin (BTC / USD)` |
| 3 | kind: 0 stock, 1 index, 3 pair, 5 ETF/fund, 8 prediction market | `0` | `3` |
| 4 | currency | `USD` | `null` |
| 5 | `[price, change, change%, …precision]` | `[358.04,-0.5,-0.139,2,2,2]` | |
| 7 | previous close | `358.54` | |
| 8 | brand colour | `#666666` | |
| 9 | country | `US` | |
| 11 | `[updatedAt]` | | |
| 12 | timezone | `America/New_York` | |
| 13 | UTC offset (s) | `-18000` | |
| 15 | pairs: `[base, quote, baseName, quoteName, kg, kg, 1 fx / 2 crypto]` | | `["BTC","USD","Bitcoin",…,2]` |
| 16 | extended-hours `[price, change, change%]` | `[359.03,0.99,0.277]` | |
| 17 / 18 | `[lastTradeTs]` / `[regularCloseTs]` | | |
| 19 | trading session `[[1,[open dt],[close dt]]]` | | |
| 21 | `SYM:EXCH` or `BASE-QUOTE` | `AAPL:NASDAQ` | `BTC-USD` |

### 3.2 Chart (c2u4wc)

Window codes (verified by point spacing): `1` 1D (60 s), `2` 5D (1800 s),
`3` 1M (daily), `4` 6M, `5` YTD, `6` 1Y (daily), `7` 5Y (weekly), `8` MAX
(weekly, AAPL from 1986). `9`/`10` -> status 13.

`data[0][i]` = `[[sym,exch] | null, kgId, currency, [[sessionMeta, body…]], null, utcOffset, previousClose, name, intervalSeconds, 0]`

- Line: `[3][0][1]` = points `[[dt], [price, changeFromFirst, changeRatio, …], volume?]`.
- OHLC (arg index 7 = 1): `[3][0][2]` = `[open, close, high, low, "ISO time", volume]`;
  5-minute for 1D, daily for 1M, weekly for 1Y. Mutual funds return none.
- Pairs return `null` at `[0]`, and **unknown instruments are dropped**, so
  positions do not line up with the request once anything is missing.
  `charts()` sends listings in one call (identified by `[0]`) and each pair in
  its own call, all in one POST.

```json
[[[["AAPL","NASDAQ"],"/m/07zmbvf","USD",[[[1,[2026,11,30,9,30,null,null,[-18000]],[2026,11,30,16,null,null,null,[-18000]]],
  [[[2026,11,30,9,30,null,null,[-18000]],[358.79,0.25,0.000697,2,2,5],549015], …]]],
  null,-18000,358.54,"Apple Inc",60,0]]]
```

### 3.3 Profile (JL8oKc = HqGpWd)

`data[0][0]`: 0 kgId, 1 name, 2 description, 3 `[city,state,country,cc,address]`,
4 founded `[y,m,d]`, 5 CEO, 6 employees, 7 market cap, 8 previous close, 9 open,
10 high, 11 low, 12 52w high, 13 52w low, 14 volume, 15 currency, 16 P/E,
17 dividend yield, 18 average volume, 19 EPS, 20 beta, 21 shares outstanding,
23 currency, 24 exchange, 30 Wikipedia URL, 44/45 pair sides
`[code, name, description]`, 70 last ex-dividend date (AAPL 2026-11-12, SPY
2026-09-18), 71 sector, 78 industry.

### 3.4 Financial statements (Pr8h2e)

`data[0][0]` = `[quarterly, annual, null, null, null, kgId, name, [sym,exch]]`;
quarterly row `[year, quarter, values, priorYearValues]`, annual row
`[year, values, priorYearValues]`. `values` has 106 fields (only the first 39
when called with the old args `[[T]]`). Verified against Apple's fiscal Q2 2025
(quarter ending 2025-03-29) unless marked:

| idx | field | AAPL Q2 FY25 |
|---|---|---|
| 0 | revenue | 95,359M |
| 1 | net income | 24,780M |
| 2 | diluted EPS | 1.65 |
| 3 | net profit margin % | 25.99 |
| 4 | operating income | 29,589M |
| 5 | net change in cash | -2,137M |
| 7 | cost of revenue | 50,492M |
| 8 | revenue estimate (consensus) | 94,707M |
| 9 / 10 | EPS / EPS estimate | 1.65 / 1.6256 |
| 11 / 12 | revenue / EPS surprise (ratio) | 0.0069 / 0.0150 |
| 16 / 17 | currency / period end | USD / 2025-03-29 |
| 19 | total costs and expenses | 65,770M |
| 20 | EBITDA | 32,250M |
| 21 | effective tax rate % | 15.46 |
| 22 | cash + short-term investments | 48,498M |
| 23 | total assets | 331,233M |
| 24 | total current assets | 118,674M |
| 25 | total equity | 66,796M |
| 26 | total liabilities | 264,437M |
| 27 | shares outstanding | 14,935.8M |
| 28 / 29 / 30 | cash from operations / investing / financing | 23,952M / 2,917M / -29,006M |
| 31 | free cash flow (Google's levered FCF) | 24,027M |
| 33 / 34 / 35 | ratios, likely return on assets / return on capital / price-to-book (unverified) | 4.47 / 21.91 / 80.21 |
| 36 | total current liabilities | 144,571M |
| 37 | cash and equivalents | 28,162M |
| 38 | operating expense | 15,278M |
| 39 / 40 | R&D / SG&A | 8,550M / 6,728M |
| 43 | other income/expense | -279M |
| 48 / 50 | pretax income / income tax | 29,310M / 4,530M |
| 56 | short-term investments | 20,336M |
| 74 | long-term debt (unverified) | 78,566M |
| 81 | retained earnings (accumulated deficit) | -15,552M |
| 100 | dividends paid (unverified) | -3,758M |
| 103 | capital expenditure | -3,071M |
| 104 / 105 | gross profit / cost of revenue | 44,867M / 50,492M |

The old `financials()` mapped six of these slots wrongly (P/E from idx 3,
gross profit from idx 7, equity from idx 24, FCF from idx 28, both margins from
35/36); #6 corrected it on `main`. `statements()` exposes the full map above,
except that `grossProfit` is `null` when there is no cost of revenue (slots 7
and 105 empty, as for banks): slot 104 then just repeats revenue (JPM Q3 2026:
47,429M in both), and `financials()` reports `null` there too.

### 3.5 Analyst ratings (YTM9q)

`data[0]` summary: 0 name, 1 currency, 2 low target, 3 high, 4 average,
5 upside %, 6 analysts, 7 consensus, 8 buy, 9 hold, 10 sell (buy + hold + sell = analysts, verified).
`data[1][i]` rating: 0 id, 1 analyst, 2 firm, 3 rating, 4 date `MM/DD/YYYY`,
5 TipRanks URL, 7 rank, 8 ranked analysts, 9 success rate, 10 average return %,
16 headline, 17 author, 19 price target (0 = none), 21 currency,
26 ISO timestamp, 27 action (Maintained/Upgraded/…).

### 3.6 Earnings (XxQsbd, RmdyKd)

Row: 0 kgId, 1 `[sym,exch]`, 2 name, 3 fiscal year, 4 fiscal quarter,
9 values (same layout as statements idx 0-17, often sparse), 10 state
(5 past, 2 latest, 4 scheduled, 0 unscheduled), 11 `[reportTs]`.
RmdyKd row: `[[sym,exch], [y,m,d], "Q4 2026 Earnings Announcement", earningsRow, seq]`.

### 3.7 News (kA4MVd, MlXU3e, HacE5d)

kA4MVd `data` = `[[article…], kind]`; article: 0 URL, 1 title, 2 source,
3 thumbnail, 4 published (s), 7 favicon, 9 `[kgIds]`, 10 cluster id, 12/13
thumbnail size, 16 snippet. Kinds: 5 instrument news, 2 general news, 9 empty.

Kind 5 is not purely about the instrument: for `[5,n,[T]]` Google returns n
articles tagged (field 9) with the instrument's kgId, the one `gCvqoe` reports,
interleaved with about seven untagged general market stories (NVDA on
2026-11-30: 19 articles, 12 tagged `/m/07zllzd`, 7 untagged; n=30 gave 23
tagged + 7 untagged). The count tops out near 23 tagged. Other first arguments
(1, 3, 6, 7) return mostly general news, 4 and 0 fail with status 13, and
extra trailing arguments change only the interleaving. `news(instrument)` asks
`gCvqoe` for the kgId in the same POST and keeps the tagged articles; pairs
(BTC-USD) come back tagged `""`, so they keep the whole feed. Because only
tagged articles are kept, a `limit` above about 20 returns fewer articles than
asked (NVDA: 23 at n=30 or 50).

MlXU3e `data[0][i]` = `[title, snippet, [ts], snippet, url, source, favicon, 0, ""]`.
HacE5d `data[0][i]` = `[headline, summary, [[url, title, source, …], …]]`.

### 3.8 Markets

- `YtbmEe` = `[gainers, losers, mostActive]` in the order of arg 0
  (`2` gainers, `3` losers, `1` most active); entries `[[snapshotRow]]`.
  Arg 1 is the count per group.
- `hgueg` = `[[[groupId, [[null, [snapshotRow], label, sparkline?], …]], …]]`;
  groups `6` Americas, `2` Europe, `3` Asia, `9` Latin America, `4` currencies,
  `5` crypto, `7` futures (YM, ES, NQ, GC, CL).
- `vNewwe` = `[["sectors", [kgIds], "Equity sectors", [watchlistRow…]]]`.

### 3.9 Watchlist row (dlNq8b, vNewwe)

0 T, 2 open, 3 kgId, 4 low, 5 high, 6 price, 8 change, 10 change %, 12 currency,
13 `SYM:EXCH`, 14 name, 15 previous close, 16 market cap, 17 volume, 18 sector,
19 snapshot row, 27 currency, 36/37 logo SVG data URIs.

### 3.10 Calendars

- `JaAyed` IPO: 0 id, 1 `[sym,exch]`, 2 name, 3 description, 4 industry,
  6 state, 10 IPO date, 15 filed date, 16 SEC filing URL, 17 currency,
  18 IPO price, 19 current price, 20 return %, 21/22 price range, 23 shares
  offered, 24 deal size (= 18 x 23, verified), 25 market cap, 26 shares
  outstanding, 33 lead underwriters, 34 co-managers, 37 lock-up end,
  38 lock-up days. `data[1..]` are the list's date bounds.
- `DZemZd` economic: 0 id (`lseg-…`), 1 `[scheduledTs]`, 2 `[countries]`,
  3 name, 5 `[periodEndTs]`, 7 actual, 8 forecast, 9 previous,
  21 history `[[ts],[periodTs],null,actual,null,1]`.

### 3.11 Insider activity (K5Y6Xb)

- `[0]` Congress holders: 1 owner, 2 ticker, 3 asset type, 5 year, 9 member,
  14 chamber, 15 party, 16 district.
- `[1]` Congress trades: 1 traded on, 3 type, 4 amount band, 5 disclosed on,
  6 full name, 7 name, 8 chamber, 9 party, 10 district, 11 owner.
- `[4]` insider trades: 2 name, 4 title, 6 rank, 7 signal, 8 transaction code,
  9 date, 10 value, 11 shares, 12 currency, 13 SEC Form 4 URL.
- `[6]`–`[8]` opaque page tokens for the three lists (paging args not found).

### 3.12 Earnings documents (Iaiw6c, wKsYyb)

Call row (`Iaiw6c` `data[0][0]`, `wKsYyb` `data[1][i]`):
`[[sym,exch], fy, fq, transcript, [[[null,null,pdfUrl], type]…],
audioHls, audioHls, audioFile, streamPlaylist, transcriptJson, liveTranscriptJsonl,
internalPath]`; URLs are on `files.quartr.com` with `?ref=R29vZ2xl` ("Google"),
fetched logged-out without cookies. Rows older than about a year have 11
fields (no internal path).

- Document `type`: `3` lives under `conference-calls/` (slide decks; several
  per call for NVDA and MSFT, none for Apple), `2` is the earnings release (PDF
  title `EX-99.1`), `1` and `4` follow the 10-Q and 10-K (4 only in fourth
  quarters). Canadian banks add 6, 8, 10, 11, 12 and 0; not identified.
- `transcript` (index 3) is `null` unless the request sets index 5 to `true`
  (`[T,null,null,null,null,true]`, what the page's call panel sends). Then it
  is `[[ [start, end, text, paragraphId, speakerName, speakerRole,
  speakerCompany], … ]]`, one entry per paragraph, seconds on the same clock
  as Quartr's transcript JSON. The operator is `"Operator"` with empty role
  and company. AAPL Q4 2026: 122 paragraphs, 15 speakers, 64 KB. Only the
  latest call has it: a fiscal year and quarter added at indexes 1-2 or 6-7
  are ignored.
- `wKsYyb` `data` = `[earningsRows, [callRow…]]` where `earningsRows` is the
  `XxQsbd` layout (`[[row…]]`, §3.6), newest first, about 12 quarters (AAPL
  2024 Q1 to 2026 Q4); match rows to call rows by fiscal year/quarter.

**Cold replies.** The first request for an instrument Google has not served
recently answers `[]` for `wKsYyb`, `Iaiw6c`, `Xs5i3b` and `wj5Bh` alike
(MSFT, SHOP and RY on 2026-11-30); the same request a second later returns the
payload. A warm instrument with no calls answers `[[]]` (`wKsYyb`) or `[]`
(SPY). The library asks once more after 1.5 s when it gets the cold `[]`.

**Quartr files** (fetched only from the URLs above, serially):

| File | AAPL Q4 2026 | AAPL Q1 2024 | Layout |
|---|---|---|---|
| `transcriptJson` | 1.14 MB, 1.2 s | 1.05 MB, 1.1 s | `{version, event_id, company_id, transcript: {text, number_of_speakers, paragraphs: [{text, start, end, speaker, sentences: [{text, start, end, words: [{word, punctuated_word, start, end, confidence}]}]}]}}` |
| `liveTranscriptJsonl` | 550 KB, 0.6 s, format 1.6 | 415 KB, 0.7 s, format 1.4 | `{"type":"start",…}`, then one word per line `{"s","e","p":paragraph,"t":word,"S":speaker}`, then `{"type":"end",…}` |

- Both answer 200 directly, gzip-encoded and chunked with no
  `content-length`. The library follows redirects by hand (at most 3, only to
  https `*.quartr.com`) and streams the body under a decompressed cap of 8 MB
  (JSON) or 4 MB (JSONL), failing with `FILE_TOO_LARGE` past it.
- Speakers in both files are numbers only (no names).
- Live format 1.6 adds `{"type":"section","name":"predicted-pre-call"|"predicted-speech"|"predicted-qna","s"|"e":sec}`
  markers. They arrive after the words they cover, so sections are assigned
  by time. The pre-call section holds hold music (with speaker labels) and can
  end after the operator's opening has started.
- Format 1.4 has no markers; music shows up as `[indiscernible]` words with
  the recognised lyrics in `ot` and no speaker, plus some labelled words.
- The live clock starts with the stream (AAPL Q4 2026: speech at 601 s), the
  JSON and Google clocks at the call (Q&A at 1682.5 s in both).
- All checked calls (AAPL, MSFT, NVDA, SHOP, RY; 12 quarters each) have a
  `transcriptJson`; MSFT's three oldest quarters and RY 2025 Q4 have no live file.

### 3.13 Generated call content (Xs5i3b, wj5Bh)

- `Xs5i3b [T]` = `[[sym,exch], [highlight…], [takeaway…]]`; highlight
  `[null, "", text, null, null, speakerName, speakerRole, speakerCompany, second]`,
  takeaway `[null, title, text, null×5, second]`; `second` is on the Google
  transcript clock. Latest call only (no quarter argument); `[[sym,exch]]`
  alone before a company reports (RY on 2026-11-30). About 3.5 KB.
- `wj5Bh [T]` = `[[insight…], [question…]]`; insight
  `[null, title, text, [ref…], [[title, snippet, url, favicon, null, sourceName, ref]…]]`,
  questions are plain strings (2 seen). Before a report the insights preview
  the quarter (RY: "Analyst Q4 Estimates Signal Growth"); after it they
  summarise results. 10-18 KB.
- Both are generated by Google; the library types them `generated: true`.

## 4. Test fixtures

`test/fixtures/endpoints/*.json` hold one trimmed payload per RPC as
`{rpcId, args, note, captured, data}`. Long strings are cut at 200 characters
and lists are shortened; the statement vectors keep all 106 fields.
`test/endpoints.test.ts` serves them through a fake `fetch` that decodes the
real `f.req` body, so the tests also check the request arguments.

`test/fixtures/earnings/` holds the earnings-call payloads (`wKsYyb`, `Iaiw6c`
with and without the transcript flag, `Xs5i3b`, `wj5Bh`) and trimmed Quartr
files (finished JSON for AAPL Q1 2024; live files in formats 1.4 and 1.6, with
the hold music replaced by placeholder words). `test/earnings-calls.test.ts`
serves both through one fake `fetch`.
