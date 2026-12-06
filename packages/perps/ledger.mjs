/**
 * TailScout Perps Desk — paper perps ledger. JSON under data/state/.
 *
 * Open plans are marked to the latest snapshot each cycle; a plan
 * auto-closes when the mark price touches its stop-loss or take-profit,
 * booking realized PnL. No real orders are ever placed — paper only.
 *
 * PnL math (per plan): qty = notional / entry;
 *   long  pnl = qty * (exit - entry)
 *   short pnl = qty * (entry - exit)
 * Funding payments are NOT simulated (documented simplification).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAPER_EQUITY_USD } from './risk.mjs';

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PERPS_STATE_DIR = join(APP_ROOT, 'data', 'state');
export const PERPS_PORTFOLIO_FILE = join(PERPS_STATE_DIR, 'perps-portfolio.json');
mkdirSync(PERPS_STATE_DIR, { recursive: true });

const r2 = (v) => Math.round(v * 100) / 100;

export function loadPerpsPortfolio() {
  if (!existsSync(PERPS_PORTFOLIO_FILE)) {
    return { equity_usd: PAPER_EQUITY_USD, starting_equity_usd: PAPER_EQUITY_USD, plans: [], closed: [], realized_pnl_usd: 0, updated_at: null };
  }
  return JSON.parse(readFileSync(PERPS_PORTFOLIO_FILE, 'utf8'));
}

export function savePerpsPortfolio(pf) {
  pf.updated_at = new Date().toISOString();
  writeFileSync(PERPS_PORTFOLIO_FILE, JSON.stringify(pf, null, 2));
}

export function pnlFor(plan, price) {
  const qty = plan.notional_usd / plan.entry_price;
  return plan.side === 'long' ? qty * (price - plan.entry_price) : qty * (plan.entry_price - price);
}

/** Open a paper plan. Returns the stored position record. */
export function openPlan(pf, plan, decisionId = null) {
  const pos = {
    id: 'perp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    market: plan.market,
    side: plan.side,
    notional_usd: plan.notional_usd,
    leverage: plan.leverage,
    entry_price: plan.entry_price,
    stop_loss: plan.stop_loss,
    take_profit: plan.take_profit,
    est_liquidation_price: plan.est_liquidation_price,
    risk_usd: plan.risk_usd,
    score: plan.score,
    decision_id: decisionId,
    opened_at: new Date().toISOString(),
    last_mark_price: plan.entry_price,
    unrealized_pnl_usd: 0,
  };
  pf.plans.push(pos);
  return pos;
}

/**
 * Mark all open plans to the given snapshots (array or Map by market).
 * Auto-closes on SL/TP touch. Returns { closedNow: [...] }.
 */
export function markPlans(pf, snapshots) {
  const byMarket = snapshots instanceof Map ? snapshots : new Map((snapshots || []).map((s) => [s.market, s]));
  const closedNow = [];
  const stillOpen = [];
  for (const pos of pf.plans) {
    const snap = byMarket.get(pos.market);
    if (!snap || !(snap.mark_price > 0)) { stillOpen.push(pos); continue; }
    const mark = snap.mark_price;
    pos.last_mark_price = mark;
    pos.unrealized_pnl_usd = r2(pnlFor(pos, mark));

    let exitReason = null;
    if (pos.side === 'long') {
      if (mark <= pos.stop_loss) exitReason = 'stop-loss';
      else if (mark >= pos.take_profit) exitReason = 'take-profit';
    } else {
      if (mark >= pos.stop_loss) exitReason = 'stop-loss';
      else if (mark <= pos.take_profit) exitReason = 'take-profit';
    }
    if (exitReason) {
      const exitPrice = exitReason === 'stop-loss' ? pos.stop_loss : pos.take_profit;
      const realized = r2(pnlFor(pos, exitPrice));
      pf.realized_pnl_usd = r2(pf.realized_pnl_usd + realized);
      const closedRec = { ...pos, status: 'closed', exit_price: exitPrice, exit_reason: exitReason, realized_pnl_usd: realized, closed_at: new Date().toISOString(), unrealized_pnl_usd: 0 };
      pf.closed.push(closedRec);
      closedNow.push(closedRec);
    } else {
      stillOpen.push(pos);
    }
  }
  pf.plans = stillOpen;
  return { closedNow };
}

export function portfolioSummary(pf) {
  const unreal = pf.plans.reduce((a, p) => a + (p.unrealized_pnl_usd || 0), 0);
  return {
    equity_usd: pf.equity_usd,
    open_plans: pf.plans.length,
    closed_plans: pf.closed.length,
    unrealized_pnl_usd: r2(unreal),
    realized_pnl_usd: r2(pf.realized_pnl_usd),
    total_pnl_usd: r2(unreal + pf.realized_pnl_usd),
  };
}
