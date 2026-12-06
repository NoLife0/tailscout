/**
 * TailScout Risk & Momentum Score — pure function, no I/O.
 * Every score is reproducible from the saved enriched snapshot record.
 *
 * Composite 0–100:
 *   GT Score        0–30
 *   Security        0–20  (mint/freeze authority, honeypot)
 *   Liquidity       0–15  (log scale of pool reserve)
 *   Momentum        0–20  (h1/h6 price change + volume acceleration)
 *   Flow            0–10  (h1 buy/sell ratio)
 *   Holders         0–5   (top-10 concentration, inverted)
 *
 * Hard vetoes (score forced to 0, decision = SKIP):
 *   - honeypot flag = 'yes'
 *   - mint authority live AND GT Score < 40
 *   - liquidity (reserve) below $5,000 floor
 */

export const LIQUIDITY_FLOOR_USD = 5000;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const f2 = (v) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 100) / 100);

export function scoreToken(rec) {
  const reasons = [];
  const vetoes = [];
  const t = rec.token || {};
  const pc = rec.price_change_percentage || {};
  const vol = rec.volume_usd || {};
  const txh1 = rec.transactions?.h1 || {};

  // ---------- Hard vetoes ----------
  if (t.is_honeypot === 'yes') vetoes.push('VETO: honeypot flag set in CoinGecko security data');
  if (t.mint_authority === 'yes' && (t.gt_score ?? 0) < 40)
    vetoes.push(`VETO: mint authority still live with low GT Score (${f2(t.gt_score)}) — supply can be inflated`);
  if ((rec.reserve_usd ?? 0) < LIQUIDITY_FLOOR_USD)
    vetoes.push(`VETO: liquidity $${Math.round(rec.reserve_usd ?? 0)} below $${LIQUIDITY_FLOOR_USD} floor`);

  // ---------- GT Score (0–30) ----------
  let gtPts;
  if (t.gt_score === null || t.gt_score === undefined) {
    gtPts = 8;
    reasons.push('GT Score unavailable — neutral-low trust points');
  } else {
    gtPts = (t.gt_score / 100) * 30;
    reasons.push(`GT Score ${f2(t.gt_score)}/100`);
  }

  // ---------- Security (0–20) ----------
  let secPts = 0;
  if (t.mint_authority === 'no') { secPts += 8; reasons.push('mint authority revoked'); }
  else if (t.mint_authority === 'yes') { reasons.push('mint authority LIVE — supply risk'); }
  else { secPts += 3; reasons.push('mint authority unknown'); }
  if (t.freeze_authority === 'no') { secPts += 7; reasons.push('freeze authority revoked'); }
  else if (t.freeze_authority === 'yes') { reasons.push('freeze authority LIVE — balances can be frozen'); }
  else { secPts += 2; reasons.push('freeze authority unknown'); }
  if (t.is_honeypot === 'no') { secPts += 5; reasons.push('not flagged as honeypot'); }
  else if (t.is_honeypot === 'unknown') { secPts += 2; reasons.push('honeypot status unknown'); }

  // ---------- Liquidity (0–15, log scale $1k→0, $1M→15) ----------
  const liq = rec.reserve_usd ?? 0;
  const liqPts = clamp(((Math.log10(Math.max(liq, 1)) - 3) / 3) * 15, 0, 15);
  reasons.push(`liquidity $${Math.round(liq).toLocaleString('en-US')}`);

  // ---------- Momentum (0–20) ----------
  const h1 = Number(pc.h1 ?? 0);
  const h6 = Number(pc.h6 ?? 0);
  const h24 = Number(pc.h24 ?? 0);
  let momPts = 0;
  momPts += (clamp(h1, -30, 60) / 60) * 10;
  momPts += (clamp(h6, -40, 120) / 120) * 6;
  const vH1 = Number(vol.h1 ?? 0);
  const vH24 = Number(vol.h24 ?? 0);
  const accel = vH24 > 0 ? vH1 / (vH24 / 24) : 0;
  momPts += accel >= 2 ? 4 : accel >= 1 ? 2.5 : accel >= 0.5 ? 1 : 0;
  momPts = clamp(momPts, 0, 20);
  reasons.push(`price h1 ${h1 >= 0 ? '+' : ''}${f2(h1)}% · h6 ${h6 >= 0 ? '+' : ''}${f2(h6)}% · h24 ${h24 >= 0 ? '+' : ''}${f2(h24)}%`);
  if (accel >= 1) reasons.push(`volume accelerating (${f2(accel)}x hourly average)`);

  // ---------- Flow (0–10) ----------
  const buys = Number(txh1.buys ?? 0);
  const sells = Number(txh1.sells ?? 0);
  const buyRatio = buys + sells > 0 ? buys / (buys + sells) : 0.5;
  const flowPts = clamp((buyRatio - 0.3) / 0.4, 0, 1) * 10;
  reasons.push(`h1 flow ${buys} buys / ${sells} sells (${Math.round(buyRatio * 100)}% buy-side)`);

  // ---------- Holders (0–5) ----------
  let holdPts;
  if (t.holders_top10_pct === null || t.holders_top10_pct === undefined) {
    holdPts = 2;
    reasons.push('holder distribution unavailable');
  } else {
    holdPts = clamp((60 - t.holders_top10_pct) / 45, 0, 1) * 5;
    reasons.push(`top-10 holders hold ${f2(t.holders_top10_pct)}% of supply`);
    if (t.holders_top10_pct > 50) reasons.push('WARNING: holder concentration is high');
  }
  if (t.developer_holding_pct !== null && t.developer_holding_pct !== undefined && t.developer_holding_pct > 0)
    reasons.push(`developer holds ${f2(t.developer_holding_pct)}%`);

  const raw = gtPts + secPts + liqPts + momPts + flowPts + holdPts;
  const score = vetoes.length ? 0 : Math.round(clamp(raw, 0, 100));

  return {
    mint: rec.mint,
    symbol: t.symbol || null,
    name: t.name || rec.name || null,
    pool_address: rec.pool_address,
    dex: rec.dex,
    price_usd: rec.price_usd,
    score,
    vetoed: vetoes.length > 0,
    vetoes,
    reasons,
    components: {
      gt: f2(gtPts), security: f2(secPts), liquidity: f2(liqPts),
      momentum: f2(momPts), flow: f2(flowPts), holders: f2(holdPts),
    },
  };
}

/** Position size by score tier (paper USD). 0 = do not open. */
export function sizeForScore(score) {
  if (score >= 80) return 750;
  if (score >= 70) return 500;
  if (score >= 60) return 250;
  return 0;
}
