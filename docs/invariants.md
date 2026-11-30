# Implicit invariants

What the code relies on but never states, and what we know about each. Tests are in
`test/*.invariants.test.ts` (fast-check, 200 base runs; `FC_RUNS=5000 npm test` for a deep run).
All network traffic in tests goes to an in-process fake (`test/helpers.ts`) fed with payloads
recorded from two real quote pages (`test/fixtures/`).

Status words: **proven** = exhaustive check over a finite domain, or a structural argument written
here; **tested** = property-tested, no counterexample found (N = cases per `npm test`);
**COUNTEREXAMPLE** = a failing input exists. Counterexample tests are marked `todo`: they run,
fail, and are reported without failing the suite.

Totals: 9 proven (E4, C2, C6 also property-tested), 26 tested, 14 counterexamples, of which 5 are fixed
on `claude/speed-prune` (I5b, I7, I11b, I15b, C4), 7 on `claude/fixes` (C5, C9, C10, C11, C12, I6b,
I12b), 1 on `claude/followups` (C17) and 1 remains open (I15c).

## Exchange map (`src/exchanges.ts`)

| ID | Invariant | Relied on by | Status |
|---|---|---|---|
| E1 | The NASDAQ/NYSE/NYSEARCA/BATS/TSE sets are pairwise disjoint (else the first set silently wins). | `resolveExchange`, the K/T/SHOP comment | proven (exhaustive over every literal, read from source) |
| E2 | Every literal is upper-case and trimmed (else unreachable after `toUpperCase`). | `resolveExchange` | proven (exhaustive) |
| E3 | Every listed symbol resolves to its set in any letter case. | `resolveTicker`, `quote`'s known/unknown split | proven (exhaustive) |
| E4 | `resolveExchange` is total and returns one of the five exchanges or null. | all callers | tested (2,000) + proven structurally (five `Set.has` on `toUpperCase()`) |
| E5 | K, T, SHOP never resolve to TSE. | comment in source | proven (exhaustive) |
| E8 | Entries match Google's listings as checked live on 2026-11-30 (one gCvqoe request per 40 symbols): 69 moved (e.g. NET, SNOW, UBER to NYSE; WMT, UAL to NASDAQ; ARKK, IEFA to a new BATS set), 23 no longer listed by Google removed (SQ, BK, ANSS, …). | `resolveTicker`, the hub's bare-symbol refs | tested (pins a sample of each kind) |
| E6 | `FALLBACK_EXCHANGES` has no duplicates, starts with NASDAQ (the default guess `batchQuote` skips), covers every mapped exchange and ends with BATS (so BATS costs a round only for tickers found nowhere else). | `quote`, `batchQuote` fallbacks, `resolve` | proven (constant) |
| E7 | No symbol listed twice in one set. | hygiene | proven (exhaustive) |

## Parsers (`src/parser.ts`)

| ID | Invariant | Relied on by | Status |
|---|---|---|---|
| I1 | `parseRpcCallbacks` never throws; callbacks have string `rpcId`/`index`. | every RPC call | tested (1,000: random strings, JSON, spliced real envelopes) |
| I2 | `parseRpcCallbacks` inverts the batchexecute encoding for any payloads, ids, indexes, order and line split. | `executeRpcBatch` index mapping | tested (400) |
| I3 | `parseRpcResponse` = HqGpWd array payloads of `parseRpcCallbacks`. | public API | tested (200) |
| I4 | `extractXh8wxfPrice` reads every field of a well-formed ticker array exactly. | `quote`, `batchQuote` | tested (200) |
| I5a | `extractXh8wxfPrice` never throws on any JSON. | same | tested (1,000 mutations of the real payload) |
| <a id="i5b"></a>I5b | `extractXh8wxfPrice` returns null or PriceData whose fields have their declared types. | `buildQuote` | **fixed in claude/speed-prune** (was COUNTEREXAMPLE): `[[[["/m/x",[[],"NASDAQ"],"n",0,"USD",[1,0,0]]]]]` gives `symbol: []`; `[1,"x"]` in slot 5 gives `change: "x"`. Impact: only on schema drift; see I7. |
| I6 | `buildQuote` never throws and returns a well-typed Quote (finite numbers) for any fundamentals JSON with valid PriceData. | `quote`, `batchQuote`, page fallback | tested (600; generated numbers kept to \|x\| < 1e15. `round()` overflows to ±Infinity for \|x\| > ~1.8e306, out of scope: no real price is that large) |
| <a id="i6b"></a>I6b | No parser throws on JSON objects with their own `toString`/`valueOf` keys. | `buildQuote`, `extractIndices`, `extractFinancials`, `parseRpcCallbacks` | **fixed in claude/fixes** (was COUNTEREXAMPLE): fundamentals slot 0 = `{"toString":0}` threw `TypeError: Cannot convert object to primitive value` from `str()` (`String(obj)`); `Number(obj)` in `num()` and the `founded` template had the same hole. `str()` now takes strings and finite numbers only, `num()`/`numOrNull()` only primitives; anything else reads as missing. Tested: every fundamentals slot, `hq` and `founded` parts, plus mutations with such objects for buildQuote, extractIndices, extractFinancials (600 each) and a callback index. |
| <a id="i7"></a>I7 | `buildQuote(extractXh8wxfPrice(json))` never throws. | `executeRpcBatch` | **fixed in claude/speed-prune** (was COUNTEREXAMPLE): the I5b input throws `TypeError: ... toUpperCase is not a function`. Impact: inside `batchQuote` the error is swallowed per chunk, so one malformed ticker drops all 40 tickers of its chunk; `quote()` throws a non-`GFinanceError`. |
| I8 | Prices are rounded to 2 dp; the rounding is idempotent. | display, consumers comparing prices | tested (200 + 1,000 doubles with \|x\| < 1e12; above that `x * 100` nears 2^53 and idempotence fails, e.g. -36532544051955.055, out of scope) |
| I9 | Live price data wins over fundamentals for symbol, name, exchange, kgId. | Quote fields | tested (200) |
| I10 | `buildQuoteFromRpc` accepts all three nestings; `sector` read from slot 71. | public API | tested (recorded payload) |
| I11a | `extractFinancials` keeps every quarter with a current period, in order, fields from the documented slots. | `financials` | tested (200) |
| <a id="i11b"></a>I11b | `extractFinancials` never throws on any JSON. | `financials` | **fixed in claude/speed-prune** (was COUNTEREXAMPLE): `[[[[null]]]]` throws `TypeError: Cannot read properties of null`. Impact: schema drift only. |
| I11c | Recorded financials are unique and most-recent first (the CLI's `slice(0, 8)` shows "latest 8" because of this). The library does not sort; it relies on Google's order. | CLI `--financials` | tested (1 recorded payload, 112 quarters) |
| I12a | `extractIndices` never throws; numbers finite. | `indices` | tested (1,000) |
| <a id="i12b"></a>I12b | `extractIndices` symbol, exchange and name are strings. | `indices` | **fixed in claude/fixes** (was COUNTEREXAMPLE): an index entry `["", [true, 1], 5]` gave `symbol: true, exchange: 1, name: 5` (`d[1]?.[0] \|\| ""` kept any truthy value). Non-string fields now read as `""` (as `priceFromTicker` does) and a non-array entry is skipped. tested (1,000 + the fixed repro) |
| I12c | Recorded indices parse to .DJI, .INX, .IXIC, RUT, OSPTX. | README | tested (recorded) |
| I13 | Recorded AAPL and SPY pages parse to the requested ticker with fundamentals; page ds:2 equals the xh8wxf payload. | page fallback in `quote` | tested (2 recorded pages) |
| I14 | Page scrape and xh8wxf RPC give the same Quote for the same ticker data. | `quote` fallback consistency | tested (200) |
| I15a | `parseQuotePage` never throws. | page fallback | tested (600) |
| <a id="i15b"></a>I15b | `parseQuotePage` returns PriceData whose fields have their declared types. | `buildQuote`, public `parseQuotePage` | **fixed in claude/speed-prune** (was COUNTEREXAMPLE): slot 5 `[p, null, …]` gives `change: null`, `[p, "1.5", …]` gives `change: "1.5"` (then `previousClose` NaN). `buildQuote` hides the null case (`?? 0`) but not the string case. |
| <a id="i15c"></a>I15c | `parseQuotePage` time is near-linear in the input. | page fallback | **COUNTEREXAMPLE**: `"AF_initDataCallback({key: 'ds:1', data:[1]"` repeated: 4.2 KB 98 ms, 8.4 KB 971 ms, 44 KB > 2 min (cubic backtracking in the `AF_initDataCallback` regex). Real pages (1.4 MB) parse in 3-9 ms, also with `sideChannel` renamed or the page truncated, so only adversarial input triggers it. |
| I16 | Parser behaviour kept from before the batching PR: finite numeric strings in the price array convert (`"1.5"` -> 1.5), non-numeric values give 0; non-array fundamentals are ignored; Quote keys keep their old order (hq, sector, founded with fundamentals; hq, founded, sector without). | `quote`, `batchQuote`, consumers that serialise quotes | tested (fixed cases) |

## Client (`src/client.ts`)

| ID | Invariant | Relied on by | Status |
|---|---|---|---|
| C1 | `batchQuote` returns one quote per found input, in input order, each from its own callbacks, whatever the response order or line split. | all consumers (Orbi zips results by symbol) | tested (200) |
| C2 | n tickers -> ceil(n/40) requests (and no more for explicit exchanges, see C5), <= 40 tickers each, unique indexes per request, every ticker once, symbols round-trip through the form encoding. | batching | tested (60, up to 130 arbitrary-unicode tickers) + proven structurally (`chunk` steps by 40; `idx++`) |
| C3 | At most 10 requests in flight. | rate-limit safety | tested (900 tickers, 23 requests, jittered latency) |
| <a id="c4"></a>C4 | After a RATE_LIMITED chunk, no new requests start. | rate-limit safety | **fixed in claude/speed-prune** (was COUNTEREXAMPLE): 1,200 tickers, first request 429: `batchQuote` rejects after 1 request, but the other 9 workers keep going and all 30 requests are sent. Impact: up to 29 extra requests into a 429. |
| <a id="c5"></a>C5 | An explicit `{symbol, exchange}` is respected by `batchQuote`. | CLI `SYM:EXCH`, Orbi | **fixed in claude/fixes** (was COUNTEREXAMPLE): `batchQuote([{symbol:"AAA", exchange:"LON"}])` with AAA only on NASDAQ returned the NASDAQ quote, because the fallback check was `resolveExchange(symbol) === null`, not "exchange was guessed" as its comment says. Now only string inputs fall back (since C17 also mapped ones); an explicit exchange that has no data gives no quote (and no fallback requests), as `quote()` gives `NO_DATA`. |
| C6 | `quote(x)`, `quote(lower(x))` and `batchQuote([x])[0]` agree. | consumers | tested (100) + proven structurally (`resolveTicker` upper-cases first) |
| C7 | Known ticker with no RPC data falls back to the page, then (C17) to the other exchanges, else `NO_DATA`. | `quote` | tested |
| C8 | HTTP 429 -> RATE_LIMITED, other non-2xx -> HTTP_ERROR, fetch failure -> NETWORK_ERROR; `batchQuote` swallows non-429 chunk errors. | README error table | tested |
| <a id="c9"></a>C9 | Every error thrown by the public API is a `GFinanceError` (README). | Orbi `instanceof GFinanceError` checks | **fixed in claude/fixes** (was COUNTEREXAMPLE): a body that errored mid-read made `quote`/`financials`/`indices` throw a plain `TypeError`. The body is now read inside `fetchWithTimeout`, which maps the failure to `NETWORK_ERROR`. |
| <a id="c10"></a>C10 | `options.timeout` bounds the request. | README "Request timeout" | **fixed in claude/fixes** (was COUNTEREXAMPLE): the timer was cleared once headers arrived, so a stalled body was never aborted (`indices({timeout: 50})` still pending after 1 s). The timer now covers headers and body; a stall past it is `TIMEOUT`. |
| <a id="c11"></a>C11 | Offline errors report NETWORK_ERROR. | README error table | **fixed in claude/fixes** (was COUNTEREXAMPLE): `quote("ZZZZQ")` (unknown symbol) offline threw `NOT_FOUND`. `NOT_FOUND` now needs every fallback exchange to have answered; otherwise `quote()` throws the first lookup failure (`NETWORK_ERROR` offline). RATE_LIMITED still stops at once; `batchQuote` still skips failed chunks. |
| <a id="c12"></a>C12 | Distinct inputs never share a result slot. | C1 | **fixed in claude/fixes** (was COUNTEREXAMPLE): `{symbol:"A:B", exchange:"C"}` and `{symbol:"A", exchange:"B:C"}` shared key `A:B:C`. The key is now `JSON.stringify([symbol, exchange])`. Impact was none in practice (no real symbol or exchange contains `:`). |
| C13 | `financials`/`indices` send one RPC each and parse the recorded payloads. | public API | tested |
| C14 | Batched fallbacks: every unknown ticker resolves to its first listing in `FALLBACK_EXCHANGES` order, with one round of requests per exchange. The results half also passes against the pre-batching code (300 cases), so batching changed request count, not answers. | `batchQuote` | tested (100) |
| C15 | A non-429 failure of a batched fallback chunk costs only the tickers whose own request fails: the chunk is retried one request per ticker on the same exchange, and a 429 during the retry still stops with RATE_LIMITED. | `batchQuote` | tested (reviewer repros: a ticker that fails every request it is in, HTTP 500, gives `["Zqa Corp"]` as before, not `[]`; one 503 on the NYSE fallback keeps ZQA on NYSE, not TSE) |
| C16 | With tickers whose every request fails, `batchQuote` returns exactly the pre-batching per-ticker answer (a model of the old code; also passes against it). | `batchQuote` | tested (100, up to 90 tickers) |
| <a id="c17"></a>C17 | The built-in map is a guess: a string ticker that is mapped but has no data on its mapped exchange is looked up on the other `FALLBACK_EXCHANGES` like an unmapped one (never re-asking the mapped exchange); an explicit `{symbol, exchange}` still never falls back. Only an answered "no data" counts: see C18. | `quote`, `batchQuote`, Orbi | **fixed in claude/followups** (Orbi report): stale entries (WMT, UAL mapped to NYSE while Google lists NASDAQ) got no quote, because mapped tickers counted as explicit. |
| <a id="c18"></a>C18 | A failed request (non-429 5xx, network error, timeout; swallowed per chunk by `batchQuote`, or a non-404 error page in `quote()`) is an outage, not a moved listing: a mapped ticker whose request failed is not looked up elsewhere. Unmapped tickers keep their fallback. | `batchQuote`, `quote` | tested: 90 mapped tickers in an outage send 3 requests (as main; the first C17 draft sent 376), stalled requests time out together (3, not ~210 serial timeouts), one transient 500 never turns bare SHOP/RY into SHOP:TSE / RY:NYSE, a 503 page is `NO_DATA` with no fallback while a 404 page falls back. |
