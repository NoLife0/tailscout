/**
 * TailScout Perps Desk — data probe (proof artifact).
 * READ-ONLY Drift SDK fetch for SOL-PERP, BTC-PERP, ETH-PERP:
 * mark price, oracle price, funding (live estimate + last + cumulative),
 * open interest. Prints human-readable values. No transactions.
 */
import { createDriftReader, fetchPerpSnapshots, DEFAULT_MARKETS, DRIFT_ENV, RPC_BY_ENV } from '../../packages/perps/marketdata.mjs';

const reader = await createDriftReader();
try {
  const { snapshots, errors, file } = await fetchPerpSnapshots({ reader });
  console.log(`Drift read-only probe — ${new Date().toISOString()}`);
  console.log(`source: @drift-labs/sdk over ${RPC_BY_ENV[DRIFT_ENV]} (env ${DRIFT_ENV}, reads only, throwaway wallet)`);
  for (const s of snapshots) {
    console.log(`\n== ${s.market} (index ${s.market_index}) ==`);
    console.log(`  mark price:            $${s.mark_price}`);
    console.log(`  oracle price:          $${s.oracle_price}`);
    console.log(`  basis (mark vs oracle): ${s.basis_pct}%`);
    console.log(`  funding rate (live est, longs): ${s.funding_rate} /hr  (${s.funding_rate_annualized_pct}% annualized)`);
    console.log(`  funding rate last:     ${s.funding_rate_last} /hr (long last ${s.funding_rate_long_last}, short last ${s.funding_rate_short_last})`);
    console.log(`  cumulative funding:    long ${s.cumulative_funding_rate_long} · short ${s.cumulative_funding_rate_short}`);
    console.log(`  open interest (gross base units): ${s.open_interest} (long ${s.open_interest_long} / short ${s.open_interest_short})`);
  }
  for (const e of errors) console.log(`\nERROR ${e.market}: ${e.error}`);
  console.log(`\nsnapshot saved: ${file}`);
  console.log(`markets answered: ${snapshots.length}/${DEFAULT_MARKETS.length}`);
} finally {
  await reader.close();
}
process.exit(0);
