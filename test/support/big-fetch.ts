/**
 * Preload for the CLI pipe test (`node --import`): replaces fetch with a fake
 * that answers any batchexecute call with a ~1 MB hgueg payload (the recorded
 * fixture's rows repeated), so `stockpile markets --json` prints far more than
 * a 64 KiB pipe buffer. No network.
 */
import { readFileSync } from "node:fs";

const fixture = JSON.parse(
  readFileSync(new URL("../../../test/fixtures/endpoints/hgueg.json", import.meta.url), "utf8"),
);
export const ROWS_PER_GROUP = 400;
const data = fixture.data;
for (const g of data[0]) {
  const rows = g[1];
  g[1] = Array.from({ length: ROWS_PER_GROUP }, (_, i) => rows[i % rows.length]);
}

globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
  const body = decodeURIComponent(String(init?.body ?? "").slice(6));
  const index = JSON.parse(body)[0][0][3];
  const chunk = JSON.stringify([["wrb.fr", "hgueg", JSON.stringify(data), null, null, null, index]]);
  return new Response(`)]}'\n\n${chunk.length}\n${chunk}\n`, { status: 200 });
}) as typeof fetch;
