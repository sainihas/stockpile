# Bug fixes and their properties

Every commit and PR in the history was read (7 commits, 1 merged PR). Two are bug fixes;
the rest are the initial import, a rename plus a new field (`sector`), and agent/PR policy docs.
Tests live in `test/bug-properties.test.ts`; run with `npm test`.

| Commit / PR | Bug | Property | Red before fix |
|---|---|---|---|
| a7417c6 "Add TSE and OTCMKTS to fallback exchanges" | An unknown ticker that only lists on TSE or OTCMKTS came back `NOT_FOUND` from `quote()` and was silently dropped by `batchQuote()`. | For any symbol not in the built-in map and any home exchange in {NASDAQ, NYSE, NYSEARCA, TSE, OTCMKTS}, `quote(sym)` and `batchQuote([sym])` return the listing on that exchange (fake endpoint, fast-check). | yes: with the parent's `src/exchanges.ts`, fast-check shrinks to `AAA` on `OTCMKTS`. |
| 09d0049 "Add bun export condition for direct TS consumption from GitHub installs" | `dist/` is gitignored, so a GitHub install under Bun (how Orbi's `domains/money` consumes stockpile) had no file behind the package entry point. | `exports["."]` lists `bun` first, its target exists in a checkout without a build, and every other condition points into `dist/`. | yes: with the `bun` condition removed (the parent's `package.json`), the test fails. |
| 5859693 "Rebrand to stockpile, add sector field" | Not a bug fix (rename, new field, docs). `sector` is still covered by I10/I13 in `docs/invariants.md`. | - | n/a |
| af153a6, b432ff9, 0d79aaf (#1), 85b9f2b | Initial import and docs/policy only. | - | n/a |

Summary: 2 fixes, 2 property tests, 2 verified red before the fix.
