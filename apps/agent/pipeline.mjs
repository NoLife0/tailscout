import { pollRadar, enrichPool } from '../../packages/coingecko/radar.mjs';
import { cg } from '../../packages/coingecko/client.mjs';
import { scoreToken, sizeForScore } from '../../packages/scoring/score.mjs';
import { loadOrCreateAgentWallet, getBalanceSol } from '../../packages/solana/wallet.mjs';
import { anchorDecision } from '../../packages/solana/anchor.mjs';
import {
  makeDecision, appendDecision, loadPortfolio, savePortfolio, saveScores,
} from '../../packages/shared/ledger.mjs';

export const MAX_POSITIONS = 5;
export const STOP_LOSS_PCT = -25;
export const TAKE_PROFIT_PCT = 60;
export const SCORE_COLLAPSE = 35;
export const ENRICH_TOP_N = 8;

const bestPoolByMint = (pools) => {
  const map = new Map();
  for (const p of pools) {
    if (!p.mint) continue;
    const prev = map.get(p.mint);
    if (!prev || (p.reserve_usd ?? 0) > (prev.reserve_usd ?? 0)) map.set(p.mint, p);
  }
  return map;
};

async function finalizeDecision(fields, wallet, doAnchor) {
  const decision = makeDecision(fields);
  if (doAnchor && wallet) {
    try {
      decision.anchor = await anchorDecision(wallet, decision);
    } catch (err) {
      decision.anchor = null;
      decision.anchor_error = String(err.message || err).slice(0, 200);
    }
  }
  appendDecision(decision);
  return decision;
}

/**
 * One full TailScout cycle. Returns a summary object.
 * Data by CoinGecko API.
 */
export async function runCycle({ enrichTop = ENRICH_TOP_N, anchor = true } = {}) {
  const startedAt = new Date().toISOString();
  const { snapshot } = await pollRadar();
  const pf = loadPortfolio();
  const wallet = loadOrCreateAgentWallet();
  const balanceSol = await getBalanceSol(wallet).catch(() => null);
  const doAnchor = anchor && balanceSol !== null && balanceSol > 0.001;

  const decisions = [];
  const poolByMint = bestPoolByMint(snapshot.pools);
  const priceOf = (mint) => poolByMint.get(mint)?.price_usd ?? null;

  // ---------- 1) Exits on open positions ----------
  const scoreByMint = new Map();
  const stillOpen = [];
  for (const pos of pf.positions) {
    let mark = priceOf(pos.mint);
    if (mark === null) {
      try {
        const td = await cg.tokenData(pos.mint);
        mark = Number(td?.data?.attributes?.price_usd ?? NaN) || null;
      } catch { mark = null; }
    }
    if (mark !== null) pos.last_mark_usd = mark;
    const pnlPct = mark !== null && pos.entry_price_usd
      ? ((mark - pos.entry_price_usd) / pos.entry_price_usd) * 100
      : null;
    pos.last_pnl_pct = pnlPct === null ? null : Math.round(pnlPct * 100) / 100;

    let exitReason = null;
    if (pnlPct !== null && pnlPct <= STOP_LOSS_PCT) exitReason = `stop-loss: ${pos.last_pnl_pct}% <= ${STOP_LOSS_PCT}%`;
    else if (pnlPct !== null && pnlPct >= TAKE_PROFIT_PCT) exitReason = `take-profit: +${pos.last_pnl_pct}% >= +${TAKE_PROFIT_PCT}%`;

    if (exitReason && mark !== null) {
      const proceeds = pos.units * mark;
      pf.cash_usd += proceeds;
      pf.realized_pnl_usd += proceeds - pos.size_usd;
      const d = await finalizeDecision({
        type: 'CLOSE', mint: pos.mint, symbol: pos.symbol, pool_address: pos.pool_address,
        score: null, reasons: [exitReason], vetoes: [], price_usd: mark,
        size_usd: Math.round(proceeds * 100) / 100, entry_price_usd: pos.entry_price_usd,
        exit_reason: exitReason, snapshot_id: snapshot.snapshot_id,
      }, wallet, doAnchor);
      decisions.push(d);
    } else {
      stillOpen.push(pos);
    }
  }
  pf.positions = stillOpen;

  // ---------- 2) Rank + enrich candidates ----------
  const candidates = [...poolByMint.values()]
    .sort((a, b) => Number(b.volume_usd?.h1 ?? 0) - Number(a.volume_usd?.h1 ?? 0))
    .slice(0, enrichTop);

  const scored = [];
  for (const pool of candidates) {
    try {
      const enriched = await enrichPool(pool);
      const s = scoreToken(enriched);
      s.snapshot_id = snapshot.snapshot_id;
      scored.push(s);
      scoreByMint.set(s.mint, s);
    } catch (err) {
      scored.push({
        mint: pool.mint, symbol: null, name: pool.name, pool_address: pool.pool_address,
        price_usd: pool.price_usd, score: null, vetoed: false, vetoes: [],
        reasons: [`enrichment failed: ${String(err.message || err).slice(0, 120)}`],
        components: {}, snapshot_id: snapshot.snapshot_id,
      });
    }
  }
  saveScores({ ts: new Date().toISOString(), snapshot_id: snapshot.snapshot_id, scores: scored });

  // ---------- 3) Score-collapse exits for held mints that were re-scored ----------
  const afterCollapse = [];
  for (const pos of pf.positions) {
    const s = scoreByMint.get(pos.mint);
    if (s && s.score !== null && s.score < SCORE_COLLAPSE && pos.last_mark_usd) {
      const proceeds = pos.units * pos.last_mark_usd;
      pf.cash_usd += proceeds;
      pf.realized_pnl_usd += proceeds - pos.size_usd;
      const d = await finalizeDecision({
        type: 'CLOSE', mint: pos.mint, symbol: pos.symbol, pool_address: pos.pool_address,
        score: s.score, reasons: [`score collapsed to ${s.score} (< ${SCORE_COLLAPSE})`, ...s.reasons],
        vetoes: s.vetoes, price_usd: pos.last_mark_usd,
        size_usd: Math.round(proceeds * 100) / 100, entry_price_usd: pos.entry_price_usd,
        exit_reason: 'score-collapse', snapshot_id: snapshot.snapshot_id,
      }, wallet, doAnchor);
      decisions.push(d);
    } else {
      afterCollapse.push(pos);
    }
  }
  pf.positions = afterCollapse;

  // ---------- 4) Entries / skips ----------
  const heldMints = new Set(pf.positions.map((p) => p.mint));
  for (const s of scored) {
    if (s.score === null) continue;
    const pool = poolByMint.get(s.mint);
    const base = {
      mint: s.mint, symbol: s.symbol, pool_address: s.pool_address, score: s.score,
      reasons: s.reasons, vetoes: s.vetoes, price_usd: s.price_usd, snapshot_id: snapshot.snapshot_id,
    };
    if (s.vetoed) {
      decisions.push(await finalizeDecision({ ...base, type: 'SKIP', size_usd: 0 }, wallet, doAnchor));
      continue;
    }
    const size = sizeForScore(s.score);
    if (size === 0) {
      decisions.push(await finalizeDecision(
        { ...base, type: 'SKIP', size_usd: 0, reasons: [`score ${s.score} below 60 entry threshold`, ...s.reasons] },
        wallet, doAnchor));
      continue;
    }
    if (heldMints.has(s.mint)) {
      decisions.push(await finalizeDecision(
        { ...base, type: 'SKIP', size_usd: 0, reasons: [`already holding ${s.symbol || s.mint}`, ...s.reasons] },
        wallet, doAnchor));
      continue;
    }
    if (pf.positions.length >= MAX_POSITIONS) {
      decisions.push(await finalizeDecision(
        { ...base, type: 'SKIP', size_usd: 0, reasons: [`max concurrent positions (${MAX_POSITIONS}) reached`, ...s.reasons] },
        wallet, doAnchor));
      continue;
    }
    if (pf.cash_usd < size) {
      decisions.push(await finalizeDecision(
        { ...base, type: 'SKIP', size_usd: 0, reasons: [`insufficient paper cash for $${size} tier`, ...s.reasons] },
        wallet, doAnchor));
      continue;
    }
    // OPEN
    pf.cash_usd -= size;
    const pos = {
      mint: s.mint, symbol: s.symbol, pool_address: s.pool_address,
      entry_price_usd: s.price_usd, size_usd: size, units: size / s.price_usd,
      opened_at: new Date().toISOString(), entry_score: s.score,
      last_mark_usd: s.price_usd, last_pnl_pct: 0,
    };
    const d = await finalizeDecision({ ...base, type: 'OPEN', size_usd: size }, wallet, doAnchor);
    pos.decision_id = d.id;
    pf.positions.push(pos);
    heldMints.add(s.mint);
    decisions.push(d);
  }

  savePortfolio(pf);
  return {
    started_at: startedAt,
    snapshot_id: snapshot.snapshot_id,
    pools_seen: snapshot.pool_count,
    candidates_scored: scored.length,
    decisions: decisions.map((d) => ({
      type: d.type, symbol: d.symbol, mint: d.mint, score: d.score,
      size_usd: d.size_usd, hash: d.hash, anchor: d.anchor || null,
      anchor_error: d.anchor_error || null,
    })),
    portfolio: {
      cash_usd: Math.round(pf.cash_usd * 100) / 100,
      open_positions: pf.positions.length,
      realized_pnl_usd: Math.round(pf.realized_pnl_usd * 100) / 100,
    },
    agent_wallet: wallet.publicKey.toBase58(),
    agent_balance_sol: balanceSol,
    anchoring_enabled: doAnchor,
  };
}
