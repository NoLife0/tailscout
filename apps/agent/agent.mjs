/**
 * TailScout agent daemon: radar → score → decide → anchor, every POLL_SECONDS.
 * Run: node apps/agent/agent.mjs
 * Data by CoinGecko API.
 */
import { runCycle } from './pipeline.mjs';

const POLL_SECONDS = Number(process.env.POLL_SECONDS || 60);

async function loop() {
  console.log(`[tailscout] agent starting — poll every ${POLL_SECONDS}s`);
  for (;;) {
    const t0 = Date.now();
    try {
      const summary = await runCycle();
      console.log(
        `[tailscout] ${summary.snapshot_id} pools=${summary.pools_seen} scored=${summary.candidates_scored} ` +
        `decisions=${summary.decisions.length} positions=${summary.portfolio.open_positions} ` +
        `cash=$${summary.portfolio.cash_usd} wallet=${summary.agent_wallet} bal=${summary.agent_balance_sol} SOL`,
      );
    } catch (err) {
      console.error('[tailscout] cycle failed:', err.message || err);
    }
    const elapsed = Date.now() - t0;
    await new Promise((r) => setTimeout(r, Math.max(1000, POLL_SECONDS * 1000 - elapsed)));
  }
}

loop();
