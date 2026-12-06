import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIR } from '../coingecko/radar.mjs';
import { decisionHash } from './hash.mjs';

export const DECISIONS_FILE = join(STATE_DIR, 'decisions.jsonl');
export const PORTFOLIO_FILE = join(STATE_DIR, 'portfolio.json');
export const SCORES_FILE = join(STATE_DIR, 'latest-scores.json');

/**
 * Decision record schema (hashed + anchored on Solana devnet):
 * { id, ts, type: OPEN|CLOSE|SKIP, mint, symbol, pool_address, score,
 *   reasons[], vetoes[], price_usd, size_usd?, entry_price_usd?, exit_reason?,
 *   snapshot_id, hash, anchor?: { signature, solscan, memo } }
 */
export function makeDecision(fields) {
  const record = {
    id: 'dec-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    ts: new Date().toISOString(),
    ...fields,
  };
  record.hash = decisionHash(record);
  return record;
}

export function appendDecision(decision) {
  appendFileSync(DECISIONS_FILE, JSON.stringify(decision) + '\n');
}

export function loadDecisions() {
  if (!existsSync(DECISIONS_FILE)) return [];
  return readFileSync(DECISIONS_FILE, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

export function saveScores(scoresDoc) {
  writeFileSync(SCORES_FILE, JSON.stringify(scoresDoc, null, 2));
}

export function loadPortfolio() {
  if (!existsSync(PORTFOLIO_FILE)) {
    return { cash_usd: 10000, starting_cash_usd: 10000, positions: [], realized_pnl_usd: 0, updated_at: null };
  }
  return JSON.parse(readFileSync(PORTFOLIO_FILE, 'utf8'));
}

export function savePortfolio(pf) {
  pf.updated_at = new Date().toISOString();
  writeFileSync(PORTFOLIO_FILE, JSON.stringify(pf, null, 2));
}
