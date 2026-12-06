import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cg } from './client.mjs';

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DATA_DIR = join(APP_ROOT, 'data');
export const SNAPSHOT_DIR = join(DATA_DIR, 'snapshots');
export const STATE_DIR = join(DATA_DIR, 'state');

for (const d of [SNAPSHOT_DIR, STATE_DIR]) mkdirSync(d, { recursive: true });

const num = (v) => (v === null || v === undefined ? null : Number(v));

/** Normalize one GeckoTerminal pool object into TailScout's pool record. */
export function normalizePool(p, source) {
  const a = p.attributes || {};
  const rel = p.relationships || {};
  const mint = (rel.base_token?.data?.id || '').replace(/^solana_/, '');
  const quote = (rel.quote_token?.data?.id || '').replace(/^solana_/, '');
  return {
    source, // 'trending' | 'new'
    pool_address: a.address,
    name: a.name,
    dex: rel.dex?.data?.id || null,
    mint,
    quote_mint: quote,
    price_usd: num(a.base_token_price_usd),
    reserve_usd: num(a.reserve_in_usd),
    fdv_usd: num(a.fdv_usd),
    market_cap_usd: num(a.market_cap_usd),
    pool_created_at: a.pool_created_at || null,
    price_change_percentage: a.price_change_percentage || {},
    volume_usd: a.volume_usd || {},
    transactions: a.transactions || {},
  };
}

/**
 * One radar poll: trending + new pools, deduped by pool address.
 * Persists a timestamped snapshot and updates latest-snapshot.json.
 */
export async function pollRadar() {
  const ts = new Date().toISOString();
  const [trending, fresh] = await Promise.all([cg.trendingPools(1), cg.newPools(1)]);
  const byPool = new Map();
  for (const p of trending.data || []) {
    const rec = normalizePool(p, 'trending');
    if (rec.pool_address) byPool.set(rec.pool_address, rec);
  }
  for (const p of fresh.data || []) {
    const rec = normalizePool(p, 'new');
    if (rec.pool_address && !byPool.has(rec.pool_address)) byPool.set(rec.pool_address, rec);
  }
  const pools = [...byPool.values()];
  const snapshot = {
    snapshot_id: 'snap-' + ts.replace(/[:.]/g, '-'),
    ts,
    source: 'CoinGecko GeckoTerminal API (Solana onchain)',
    api_mode: cg.mode,
    pool_count: pools.length,
    pools,
  };
  const file = join(SNAPSHOT_DIR, `snapshot-${snapshot.snapshot_id}.json`);
  writeFileSync(file, JSON.stringify(snapshot, null, 2));
  writeFileSync(join(STATE_DIR, 'latest-snapshot.json'), JSON.stringify(snapshot, null, 2));
  return { snapshot, file };
}

export function loadLatestSnapshot() {
  const f = join(STATE_DIR, 'latest-snapshot.json');
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, 'utf8'));
}

/** Enrich a pool record with token info (GT Score, security, holders). */
export async function enrichPool(pool) {
  const infoRes = await cg.tokenInfo(pool.mint);
  const info = infoRes?.data?.attributes || {};
  return {
    ...pool,
    token: {
      name: info.name || null,
      symbol: info.symbol || null,
      image_url: info.image_url || null,
      gt_score: info.gt_score ?? null,
      gt_score_details: info.gt_score_details || null,
      gt_verified: info.gt_verified ?? null,
      mint_authority: info.mint_authority ?? null, // 'yes' | 'no' | null
      freeze_authority: info.freeze_authority ?? null,
      is_honeypot: info.is_honeypot ?? null, // 'yes' | 'no' | 'unknown'
      holders_count: info.holders?.count ?? null,
      holders_top10_pct: num(info.holders?.distribution_percentage?.top_10),
      developer_holding_pct: num(info.developer_holding_percentage),
      launchpad_completed: info.launchpad_details?.completed ?? null,
    },
  };
}
