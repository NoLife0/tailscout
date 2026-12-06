/**
 * TailScout Perps Desk — signal engine. PURE functions, no I/O.
 *
 * Scores each perp market snapshot 0–100 for a MEAN-REVERSION trade
 * against the crowd:
 *   - Funding extremes: positive funding = longs pay shorts = crowded long
 *     → short signal. Negative funding = crowded short → long signal.
 *   - Basis: mark trading at a premium to the basis reference confirms
 *     long crowding (short signal); discount confirms short crowding
 *     (long signal). Basis reference: on Phoenix (the current data
 *     source) Phoenix exposes no index/oracle price, so basis_pct is
 *     mark vs ORDERBOOK MID and snapshot.oracle_price carries that mid
 *     — see marketdata.mjs header. The scoring logic is unchanged.
 *
 * Momentum is intentionally OMITTED: the normalized snapshot carries no
 * price-history series, so no honest momentum can be derived from the
 * fetched fields. Every signal says so in its reasons.
 *
 * Hard vetoes (score forced to 0, side = 'none'):
 *   - stale snapshot (older than STALE_MS, or missing/invalid ts)
 *   - missing funding data (funding_rate null/undefined/NaN)
 *   - absurd basis (|basis_pct| > ABSURD_BASIS_PCT — data is broken or
 *     the market is dislocated; do not trade into it)
 */

export const STALE_MS = 10 * 60 * 1000;
export const ABSURD_BASIS_PCT = 5;
export const MIN_SIGNAL_SCORE = 35;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const f2 = (v) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 100) / 100);

/**
 * @param {{market:string, mark_price:number, oracle_price:number,
 *          basis_pct:number, funding_rate:number,
 *          funding_rate_annualized_pct:number, open_interest:number,
 *          ts:string}} snap normalized snapshot from marketdata.mjs
 * @param {number} [nowMs] injectable clock for tests
 * @returns {{market:string, side:'long'|'short'|'none', score:number,
 *            reasons:string[], vetoes:string[]}}
 */
export function scoreMarket(snap, nowMs = Date.now()) {
  const reasons = [];
  const vetoes = [];
  const market = snap?.market || 'UNKNOWN';

  // ---------- Hard vetoes ----------
  const tsMs = snap?.ts ? Date.parse(snap.ts) : NaN;
  if (Number.isNaN(tsMs)) vetoes.push('VETO: snapshot timestamp missing or invalid');
  else if (nowMs - tsMs > STALE_MS) vetoes.push(`VETO: stale snapshot (${Math.round((nowMs - tsMs) / 1000)}s old, limit ${STALE_MS / 1000}s)`);
  else if (tsMs - nowMs > 60_000) vetoes.push('VETO: snapshot timestamp is in the future');

  const funding = snap?.funding_rate;
  if (funding === null || funding === undefined || Number.isNaN(Number(funding))) {
    vetoes.push('VETO: missing funding data');
  }
  const basis = snap?.basis_pct;
  if (basis === null || basis === undefined || Number.isNaN(Number(basis))) {
    vetoes.push('VETO: missing basis (mark vs basis reference) data');
  } else if (Math.abs(Number(basis)) > ABSURD_BASIS_PCT) {
    vetoes.push(`VETO: absurd basis ${f2(Number(basis))}% exceeds ±${ABSURD_BASIS_PCT}%`);
  }
  if (snap?.mark_price === null || snap?.mark_price === undefined || !(Number(snap.mark_price) > 0)) {
    vetoes.push('VETO: missing or non-positive mark price');
  }

  reasons.push('momentum omitted: snapshot carries no price-history series to derive it from');

  if (vetoes.length) {
    return { market, side: 'none', score: 0, reasons, vetoes };
  }

  const fundingAnn = snap.funding_rate_annualized_pct !== null && snap.funding_rate_annualized_pct !== undefined
    ? Number(snap.funding_rate_annualized_pct)
    : Number(funding) * 24 * 365 * 100;

  // ---------- Funding extremity (0–60) ----------
  // |annualized funding| 0% → 0 pts, 25% → 30, ≥100% → 60 (log-ish curve via sqrt).
  const absAnn = Math.abs(fundingAnn);
  const fundingPts = clamp(Math.sqrt(absAnn / 100) * 60, 0, 60);
  reasons.push(`funding ${funding >= 0 ? '+' : ''}${(Number(funding) * 100).toFixed(4)}%/hr (${fundingAnn >= 0 ? '+' : ''}${f2(fundingAnn)}% annualized) — ${funding > 0 ? 'longs pay (crowded long)' : funding < 0 ? 'shorts pay (crowded short)' : 'neutral'}`);

  // ---------- Basis confirmation (0–40) ----------
  // |basis| 0% → 0 pts, ≥1% → 40 pts.
  const basisPtsRaw = clamp((Math.abs(Number(basis)) / 1) * 40, 0, 40);
  const fundingSide = funding > 0 ? 'short' : funding < 0 ? 'long' : 'none';
  const basisSide = Number(basis) > 0.02 ? 'short' : Number(basis) < -0.02 ? 'long' : 'none';
  let basisPts = basisPtsRaw;
  if (basisSide !== 'none' && fundingSide !== 'none' && basisSide !== fundingSide) {
    basisPts = basisPtsRaw * 0.25;
    reasons.push(`basis ${f2(Number(basis))}% CONFLICTS with funding side — basis points discounted 75%`);
  } else if (basisSide !== 'none' && basisSide === fundingSide) {
    reasons.push(`basis ${f2(Number(basis))}% confirms funding crowding`);
  } else {
    reasons.push(`basis ${f2(Number(basis))}% — near fair value, no confirmation`);
  }

  const score = Math.round(clamp(fundingPts + basisPts, 0, 100));
  let side = 'none';
  if (fundingSide !== 'none' && score >= MIN_SIGNAL_SCORE) {
    side = fundingSide;
    reasons.push(`mean-reversion ${side} signal: score ${score} ≥ ${MIN_SIGNAL_SCORE}`);
  } else {
    reasons.push(`no trade: score ${score} below ${MIN_SIGNAL_SCORE} threshold or funding neutral`);
  }

  return { market, side, score, reasons, vetoes };
}

export function scoreAll(snapshots, nowMs = Date.now()) {
  return (snapshots || []).map((s) => scoreMarket(s, nowMs));
}
