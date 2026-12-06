/**
 * TailScout Perps Desk — one full paper-trading cycle runner.
 *
 * Cycle: Phoenix REST fetch → normalized snapshots → signal scoring →
 * risk plans → open paper positions in the perps ledger (marking/closing
 * existing ones first) → every plan decision hash anchored on Solana
 * DEVNET via the Memo program (packages/solana/anchor.mjs), with Solscan
 * links printed. Paper only: no real orders, no mainnet transactions.
 * The only on-chain writes are devnet Memo anchors from the devnet
 * agent wallet in .keys/.
 *
 * Usage: node apps/agent/perps-once.mjs [--cycles N]   (default 1)
 */
import { fetchPerpSnapshots } from '../../packages/perps/marketdata.mjs';
import { scoreAll } from '../../packages/perps/signals.mjs';
import { planFromSignal } from '../../packages/perps/risk.mjs';
import { loadPerpsPortfolio, savePerpsPortfolio, openPlan, markPlans, portfolioSummary } from '../../packages/perps/ledger.mjs';
import { loadOrCreateAgentWallet, getBalanceSol, airdrop } from '../../packages/solana/wallet.mjs';
import { anchorDecision } from '../../packages/solana/anchor.mjs';
import { makeDecision, appendDecision } from '../../packages/shared/ledger.mjs';

const args = process.argv.slice(2);
const cyclesIdx = args.indexOf('--cycles');
const CYCLES = cyclesIdx >= 0 ? Math.max(1, parseInt(args[cyclesIdx + 1], 10) || 1) : 1;

const f2 = (v) => (v === null || v === undefined ? 'n/a' : Math.round(v * 100) / 100);

// ---------- Devnet wallet + anchoring setup ----------
// Anchoring is best-effort: if the faucet/airdrop fails (tried at most
// twice) or an anchor tx fails, the cycle still completes and the
// failure is recorded as anchor_error on the decision record.
const wallet = loadOrCreateAgentWallet();
let balanceSol = await getBalanceSol(wallet).catch(() => null);
let anchorSetupError = null;
if (balanceSol === 0) {
  for (let attempt = 1; attempt <= 2 && balanceSol === 0; attempt++) {
    try {
      await airdrop(wallet, 2);
      balanceSol = await getBalanceSol(wallet).catch(() => null);
    } catch (err) {
      anchorSetupError = `devnet airdrop attempt ${attempt} failed: ${String(err.message || err).slice(0, 160)}`;
    }
  }
}
const anchoringEnabled = balanceSol !== null && balanceSol > 0.001;
console.log(`agent wallet (devnet): ${wallet.publicKey.toBase58()}`);
console.log(`balance: ${balanceSol === null ? 'unknown' : balanceSol + ' SOL'} · anchoring ${anchoringEnabled ? 'ENABLED' : 'DISABLED'}`);
if (!anchoringEnabled && anchorSetupError) console.log(`anchor setup error: ${anchorSetupError}`);

async function finalizePerpDecision(fields) {
  const decision = makeDecision(fields);
  if (anchoringEnabled) {
    try {
      decision.anchor = await anchorDecision(wallet, decision);
    } catch (err) {
      decision.anchor = null;
      decision.anchor_error = String(err.message || err).slice(0, 200);
    }
  } else {
    decision.anchor = null;
    decision.anchor_error = anchorSetupError || 'anchoring disabled: devnet wallet balance too low';
  }
  appendDecision(decision);
  return decision;
}

// ---------- Cycles ----------
for (let cycle = 1; cycle <= CYCLES; cycle++) {
  console.log(`\n================ Perps Desk cycle ${cycle}/${CYCLES} — ${new Date().toISOString()} ================`);
  const { snapshots, errors, snapshot_id } = await fetchPerpSnapshots({});
  for (const e of errors) console.log(`fetch error ${e.market}: ${e.error}`);

  const pf = loadPerpsPortfolio();
  const { closedNow } = markPlans(pf, snapshots);
  for (const c of closedNow) {
    console.log(`CLOSED ${c.market} ${c.side} — ${c.exit_reason} @ ${c.exit_price} · realized PnL $${c.realized_pnl_usd}`);
  }

  const signals = scoreAll(snapshots);
  const snapByMarket = new Map(snapshots.map((s) => [s.market, s]));
  const heldMarkets = new Set(pf.plans.map((p) => p.market));

  for (const sig of signals) {
    const snap = snapByMarket.get(sig.market);
    console.log(`\n— ${sig.market}: mark $${snap?.mark_price} · funding ${snap?.funding_rate}/hr (${f2(snap?.funding_rate_annualized_pct)}% ann) · basis ${snap?.basis_pct}% (vs book mid) · OI ${snap?.open_interest}`);
    console.log(`  signal: side=${sig.side} score=${sig.score}${sig.vetoes.length ? ' · ' + sig.vetoes.join(' · ') : ''}`);

    if (heldMarkets.has(sig.market) && sig.side !== 'none') {
      const d = await finalizePerpDecision({
        type: 'PERP_SKIP', mint: sig.market, symbol: sig.market, venue: 'phoenix',
        score: sig.score, side: sig.side, reasons: [`already have an open paper position in ${sig.market}`, ...sig.reasons],
        vetoes: [], price_usd: snap?.mark_price ?? null, size_usd: 0, snapshot_id,
      });
      console.log(`  plan: SKIP (position already open) · decision ${d.id}`);
      console.log(`  anchor: ${d.anchor ? d.anchor.solscan : 'FAILED — ' + (d.anchor_error || 'unknown error')}`);
      continue;
    }

    const plan = planFromSignal(sig, snap, { openPlans: pf.plans.length });
    if (plan.vetoed) {
      const d = await finalizePerpDecision({
        type: 'PERP_SKIP', mint: sig.market, symbol: sig.market, venue: 'phoenix',
        score: sig.score, side: sig.side, reasons: sig.reasons, vetoes: plan.vetoes,
        price_usd: snap?.mark_price ?? null, size_usd: 0, snapshot_id,
      });
      console.log(`  plan: VETOED — ${plan.vetoes.join(' · ')}`);
      console.log(`  anchor: ${d.anchor ? d.anchor.solscan : 'FAILED — ' + (d.anchor_error || 'unknown error')}`);
      continue;
    }

    const d = await finalizePerpDecision({
      type: 'PERP_OPEN', mint: plan.market, symbol: plan.market, venue: 'phoenix',
      score: plan.score, side: plan.side, reasons: sig.reasons, vetoes: [],
      price_usd: plan.entry_price, size_usd: plan.notional_usd, snapshot_id,
      leverage: plan.leverage, stop_loss: plan.stop_loss, take_profit: plan.take_profit,
      est_liquidation_price: plan.est_liquidation_price, risk_usd: plan.risk_usd,
    });
    const pos = openPlan(pf, plan, d.id);
    heldMarkets.add(plan.market);
    console.log(`  plan: OPEN ${plan.side} ${plan.market} · notional $${plan.notional_usd} @ ${plan.leverage}x · entry ${plan.entry_price} · SL ${plan.stop_loss} · TP ${plan.take_profit} · est. liq ${plan.est_liquidation_price} · risk $${plan.risk_usd}`);
    console.log(`  position: ${pos.id} · decision ${d.id} · hash ${d.hash}`);
    console.log(`  anchor: ${d.anchor ? d.anchor.solscan : 'FAILED — ' + (d.anchor_error || 'unknown error')}`);
  }

  savePerpsPortfolio(pf);
  const sum = portfolioSummary(pf);
  console.log(`\nportfolio: equity $${sum.equity_usd} · open plans ${sum.open_plans} · closed ${sum.closed_plans} · unrealized $${sum.unrealized_pnl_usd} · realized $${sum.realized_pnl_usd} · total PnL $${sum.total_pnl_usd}`);
}

console.log('\ndone.');
process.exit(0);
