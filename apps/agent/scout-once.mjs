/**
 * One radar poll + enrich + score pass. No portfolio decisions.
 * Used for the Phase-1 first proof and for debugging the scoring engine.
 * Data by CoinGecko API.
 */
import { pollRadar, enrichPool } from '../../packages/coingecko/radar.mjs';
import { scoreToken } from '../../packages/scoring/score.mjs';
import { saveScores } from '../../packages/shared/ledger.mjs';

const { snapshot, file } = await pollRadar();
console.log(`snapshot ${snapshot.snapshot_id} — ${snapshot.pool_count} pools saved to ${file}`);

const byMint = new Map();
for (const p of snapshot.pools) {
  if (!p.mint) continue;
  const prev = byMint.get(p.mint);
  if (!prev || (p.reserve_usd ?? 0) > (prev.reserve_usd ?? 0)) byMint.set(p.mint, p);
}
const candidates = [...byMint.values()]
  .sort((a, b) => Number(b.volume_usd?.h1 ?? 0) - Number(a.volume_usd?.h1 ?? 0))
  .slice(0, 8);

const scores = [];
for (const pool of candidates) {
  const enriched = await enrichPool(pool);
  const s = scoreToken(enriched);
  s.snapshot_id = snapshot.snapshot_id;
  scores.push(s);
  console.log(`${s.symbol || s.mint} — score ${s.score}${s.vetoed ? ' (VETOED)' : ''} :: ${s.reasons.join(' · ')}`);
}
saveScores({ ts: new Date().toISOString(), snapshot_id: snapshot.snapshot_id, scores });
console.log(`saved ${scores.length} scores`);
