/**
 * TailScout Perps Desk — risk engine. PURE functions, no I/O.
 *
 * Turns a signal into a paper position plan under hard caps:
 *   - paper equity: $10,000
 *   - max risk per plan: 1% of equity ($100 at full size, scaled by score)
 *   - max leverage: 5x
 *   - max open plans: 3
 *   - liquidation price MUST sit beyond the stop-loss, else veto.
 *
 * Plan geometry (documented simplifications):
 *   - stop-loss distance: 2% of entry; take-profit: 4% of entry (2R).
 *   - notional = risk_usd / stop distance fraction.
 *   - Liquidation estimate (SIMPLIFIED, isolated margin):
 *       liq distance ≈ 1/leverage − maintenance margin (0.05)
 *     This ignores fees, funding accrual and Drift's exact maintenance
 *     margin tiers — it is a conservative planning estimate only, never
 *     an exchange-accurate liquidation price.
 */

export const PAPER_EQUITY_USD = 10000;
export const MAX_RISK_PCT = 1; // % of equity per plan
export const MAX_LEVERAGE = 5;
export const MAX_OPEN_PLANS = 3;
export const STOP_LOSS_PCT = 2;
export const TAKE_PROFIT_PCT = 4;
export const MAINTENANCE_MARGIN = 0.05;
export const MIN_PLAN_SCORE = 50;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r2 = (v) => Math.round(v * 100) / 100;

/** Leverage tier by signal score, capped at MAX_LEVERAGE. */
export function leverageForScore(score) {
  if (score >= 80) return 5;
  if (score >= 65) return 3;
  return 2;
}

/**
 * Simplified isolated-margin liquidation price.
 * liq distance ≈ 1/leverage − MAINTENANCE_MARGIN (see header).
 */
export function estimateLiquidationPrice(entryPrice, side, leverage) {
  const dist = 1 / leverage - MAINTENANCE_MARGIN;
  if (dist <= 0) return null;
  return side === 'long' ? entryPrice * (1 - dist) : entryPrice * (1 + dist);
}

/**
 * @param {{market:string, side:string, score:number, vetoes:string[]}} signal
 * @param {{mark_price:number}} snap snapshot for the same market
 * @param {{equityUsd?:number, openPlans?:number}} [opts]
 * @returns plan object; when vetoed: {market, side:'none', vetoed:true, vetoes}
 */
export function planFromSignal(signal, snap, opts = {}) {
  const equity = opts.equityUsd ?? PAPER_EQUITY_USD;
  const openPlans = opts.openPlans ?? 0;
  const vetoes = [];
  const market = signal?.market || snap?.market || 'UNKNOWN';

  if (!signal || signal.side === 'none' || !signal.side) vetoes.push('VETO: signal has no direction (side=none)');
  if (signal && Array.isArray(signal.vetoes) && signal.vetoes.length) vetoes.push(...signal.vetoes.map((v) => `signal veto: ${v}`));
  if (signal && signal.score < MIN_PLAN_SCORE) vetoes.push(`VETO: score ${signal.score} below plan threshold ${MIN_PLAN_SCORE}`);
  if (openPlans >= MAX_OPEN_PLANS) vetoes.push(`VETO: max open plans (${MAX_OPEN_PLANS}) reached`);
  const entry = Number(snap?.mark_price);
  if (!(entry > 0)) vetoes.push('VETO: no valid entry (mark) price');

  if (vetoes.length) return { market, side: 'none', vetoed: true, vetoes };

  const leverage = Math.min(leverageForScore(signal.score), MAX_LEVERAGE);
  // Risk scales with conviction: 50% of the 1% cap at threshold, 100% at score 100.
  const riskUsd = r2(equity * (MAX_RISK_PCT / 100) * (0.5 + 0.5 * clamp(signal.score, 0, 100) / 100));
  const stopFrac = STOP_LOSS_PCT / 100;
  const notionalUsd = r2(riskUsd / stopFrac);
  // Margin required = notional / leverage must fit inside equity.
  if (notionalUsd / leverage > equity) vetoes.push('VETO: margin required exceeds paper equity');
  if (vetoes.length) return { market, side: 'none', vetoed: true, vetoes };

  const side = signal.side;
  const stopLoss = r2(side === 'long' ? entry * (1 - stopFrac) : entry * (1 + stopFrac));
  const takeProfit = r2(side === 'long' ? entry * (1 + TAKE_PROFIT_PCT / 100) : entry * (1 - TAKE_PROFIT_PCT / 100));
  const liq = estimateLiquidationPrice(entry, side, leverage);
  if (liq === null) return { market, side: 'none', vetoed: true, vetoes: ['VETO: liquidation distance ≤ 0 at this leverage'] };
  const liqBeyondStop = side === 'long' ? liq < stopLoss : liq > stopLoss;
  if (!liqBeyondStop) {
    return { market, side: 'none', vetoed: true, vetoes: [`VETO: liquidation price ${r2(liq)} is not beyond stop-loss ${stopLoss}`] };
  }

  return {
    market,
    side,
    vetoed: false,
    vetoes: [],
    score: signal.score,
    notional_usd: notionalUsd,
    leverage,
    entry_price: r2(entry),
    stop_loss: stopLoss,
    take_profit: takeProfit,
    est_liquidation_price: r2(liq),
    risk_usd: riskUsd,
    margin_usd: r2(notionalUsd / leverage),
  };
}
