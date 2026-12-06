import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreMarket, STALE_MS } from '../packages/perps/signals.mjs';
import { planFromSignal, estimateLiquidationPrice, PAPER_EQUITY_USD, MAX_LEVERAGE } from '../packages/perps/risk.mjs';

const now = Date.parse('2026-12-06T08:00:00.000Z');
const fresh = (over = {}) => ({
  market: 'SOL-PERP', mark_price: 200, oracle_price: 199,
  basis_pct: 0.5, funding_rate: 0.0005, funding_rate_annualized_pct: 0.0005 * 24 * 365 * 100,
  open_interest: 12345, ts: new Date(now).toISOString(), ...over,
});

test('crowded long (positive funding + premium basis) → short signal', () => {
  const s = scoreMarket(fresh(), now);
  assert.equal(s.side, 'short');
  assert.ok(s.score >= 35, `score ${s.score}`);
  assert.deepEqual(s.vetoes, []);
});

test('crowded short (negative funding + discount basis) → long signal', () => {
  const s = scoreMarket(fresh({ funding_rate: -0.0005, funding_rate_annualized_pct: -438, basis_pct: -0.5, mark_price: 198, oracle_price: 199 }), now);
  assert.equal(s.side, 'long');
  assert.ok(s.score >= 35);
});

test('near-zero funding → no trade', () => {
  const s = scoreMarket(fresh({ funding_rate: 0.000001, funding_rate_annualized_pct: 0.876, basis_pct: 0.01 }), now);
  assert.equal(s.side, 'none');
});

test('stale snapshot is vetoed', () => {
  const s = scoreMarket(fresh({ ts: new Date(now - STALE_MS - 1000).toISOString() }), now);
  assert.equal(s.score, 0);
  assert.equal(s.side, 'none');
  assert.ok(s.vetoes.some((v) => v.includes('stale')));
});

test('missing funding data is vetoed', () => {
  const s = scoreMarket(fresh({ funding_rate: null, funding_rate_annualized_pct: null }), now);
  assert.equal(s.score, 0);
  assert.ok(s.vetoes.some((v) => v.includes('funding')));
});

test('absurd basis is vetoed', () => {
  const s = scoreMarket(fresh({ basis_pct: 7.5 }), now);
  assert.equal(s.score, 0);
  assert.ok(s.vetoes.some((v) => v.includes('absurd basis')));
});

test('conflicting basis discounts the score vs confirming basis', () => {
  const confirm = scoreMarket(fresh(), now);
  const conflict = scoreMarket(fresh({ basis_pct: -0.5 }), now);
  assert.ok(conflict.score < confirm.score, `${conflict.score} < ${confirm.score}`);
});

test('plan respects hard caps: risk ≤1% equity, leverage ≤5x', () => {
  const sig = { market: 'SOL-PERP', side: 'short', score: 90, vetoes: [] };
  const plan = planFromSignal(sig, fresh(), { openPlans: 0 });
  assert.equal(plan.vetoed, false);
  assert.ok(plan.risk_usd <= PAPER_EQUITY_USD * 0.01, `risk ${plan.risk_usd}`);
  assert.ok(plan.leverage <= MAX_LEVERAGE);
  assert.ok(plan.notional_usd > 0);
});

test('long plan geometry: SL below entry, TP above, liq beyond SL', () => {
  const sig = { market: 'SOL-PERP', side: 'long', score: 70, vetoes: [] };
  const plan = planFromSignal(sig, fresh(), { openPlans: 0 });
  assert.ok(plan.stop_loss < plan.entry_price);
  assert.ok(plan.take_profit > plan.entry_price);
  assert.ok(plan.est_liquidation_price < plan.stop_loss, `liq ${plan.est_liquidation_price} < SL ${plan.stop_loss}`);
});

test('short plan geometry: SL above entry, TP below, liq beyond SL', () => {
  const sig = { market: 'SOL-PERP', side: 'short', score: 70, vetoes: [] };
  const plan = planFromSignal(sig, fresh(), { openPlans: 0 });
  assert.ok(plan.stop_loss > plan.entry_price);
  assert.ok(plan.take_profit < plan.entry_price);
  assert.ok(plan.est_liquidation_price > plan.stop_loss);
});

test('max open plans veto', () => {
  const sig = { market: 'SOL-PERP', side: 'long', score: 90, vetoes: [] };
  const plan = planFromSignal(sig, fresh(), { openPlans: 3 });
  assert.equal(plan.vetoed, true);
  assert.ok(plan.vetoes.some((v) => v.includes('max open plans')));
});

test('side=none signal is vetoed', () => {
  const plan = planFromSignal({ market: 'SOL-PERP', side: 'none', score: 90, vetoes: [] }, fresh(), {});
  assert.equal(plan.vetoed, true);
});

test('low score signal is vetoed', () => {
  const plan = planFromSignal({ market: 'SOL-PERP', side: 'long', score: 40, vetoes: [] }, fresh(), {});
  assert.equal(plan.vetoed, true);
});

test('liquidation estimate formula: dist = 1/lev − 0.05', () => {
  assert.ok(Math.abs(estimateLiquidationPrice(100, 'long', 5) - 85) < 1e-9);
  assert.ok(Math.abs(estimateLiquidationPrice(100, 'short', 5) - 115) < 1e-9);
  assert.ok(Math.abs(estimateLiquidationPrice(100, 'long', 2) - 55) < 1e-9);
});
