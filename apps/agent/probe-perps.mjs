/**
 * TailScout Perps Desk — data probe (proof artifact).
 * READ-ONLY Phoenix Perps REST fetch for SOL, BTC, ETH: mark price,
 * funding rate, open interest, orderbook mid + basis (mark vs book mid).
 * Prints human-readable values. No transactions, no wallet, GET only.
 */
import { fetchPerpSnapshots, DEFAULT_MARKETS, PHOENIX_BASE } from '../../packages/perps/marketdata.mjs';

const { snapshots, errors, file } = await fetchPerpSnapshots({});
console.log(`Phoenix Perps read-only probe — ${new Date().toISOString()}`);
console.log(`source: Phoenix Perps REST API ${PHOENIX_BASE} (GET only, no wallet)`);
for (const s of snapshots) {
  console.log(`\n== ${s.market} ==`);
  console.log(`  mark price:               $${s.mark_price}`);
  console.log(`  orderbook mid (basis ref): $${s.oracle_price}`);
  console.log(`  basis (mark vs book mid):  ${s.basis_pct}%`);
  console.log(`  funding rate:              ${s.funding_rate} /hr  (${s.funding_rate_annualized_pct}% annualized, point ${s.funding_point_ts})`);
  console.log(`  open interest (base units): ${s.open_interest}`);
  console.log(`  market pubkey:             ${s.market_pubkey}`);
}
for (const e of errors) console.log(`\nERROR ${e.market}: ${e.error}`);
console.log(`\nsnapshot saved: ${file}`);
console.log(`markets answered: ${snapshots.length}/${DEFAULT_MARKETS.length}`);
process.exit(0);
