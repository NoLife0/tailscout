/**
 * CoinGecko / GeckoTerminal client.
 *
 * Default mode: FREE keyless GeckoTerminal API (https://api.geckoterminal.com/api/v2).
 * If a CoinGecko API key is available, requests go to the keyed CoinGecko host
 * instead (onchain paths under <host>/onchain). Key sources, in order:
 *   1. COINGECKO_API_KEY environment variable
 *   2. .keys/coingecko-api-key.txt (gitignored, chmod 600, server-side only)
 * The key is NEVER hardcoded, logged, or included in any output.
 *
 * Data by CoinGecko API.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GT_BASE = 'https://api.geckoterminal.com/api/v2';
const PRO_HOST = 'https://pro-api.coingecko.com/api/v3';
const DEMO_HOST = 'https://api.coingecko.com/api/v3';
const KEY_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.keys', 'coingecko-api-key.txt');

function loadApiKey() {
  const fromEnv = (process.env.COINGECKO_API_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };
  try {
    if (existsSync(KEY_FILE)) {
      const fromFile = readFileSync(KEY_FILE, 'utf8').trim();
      if (fromFile) return { key: fromFile, source: 'file' };
    }
  } catch { /* unreadable key file -> keyless mode */ }
  return { key: '', source: 'none' };
}

const { key: apiKey, source: keySource } = loadApiKey();
export const KEY_SOURCE = keySource; // 'env' | 'file' | 'none' — never the key itself
export const KEY_MODE = apiKey
  ? (keySource === 'file' ? 'coingecko-key-file' : 'coingecko-key-env')
  : 'geckoterminal-keyless';

// Keyed host resolution, probed once via /ping and cached. Analyst/Pro keys
// live on pro-api.coingecko.com (header x-cg-pro-api-key); Demo keys on
// api.coingecko.com (header x-cg-demo-api-key). Only HTTP status is observed.
let keyedHostPromise = null;
export function resolveKeyedHost() {
  if (!apiKey) return Promise.resolve(null);
  if (!keyedHostPromise) {
    keyedHostPromise = (async () => {
      try {
        const r = await fetch(PRO_HOST + '/ping', {
          headers: { 'x-cg-pro-api-key': apiKey, Accept: 'application/json' },
        });
        if (r.ok) return { host: PRO_HOST, header: 'x-cg-pro-api-key', plan: 'pro' };
      } catch { /* fall through to demo host */ }
      return { host: DEMO_HOST, header: 'x-cg-demo-api-key', plan: 'demo' };
    })();
  }
  return keyedHostPromise;
}

// Simple serial rate-limit queue: free GT tier is ~30 calls/min; stay polite.
const MIN_INTERVAL_MS = apiKey ? 200 : 2100;
let lastCallAt = 0;
let queue = Promise.resolve();

function schedule(fn) {
  const run = async () => {
    const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastCallAt));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      return await fn();
    } finally {
      lastCallAt = Date.now();
    }
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

async function getJson(path, { retries = 2 } = {}) {
  return schedule(async () => {
    let lastErr;
    let base = GT_BASE;
    const headers = { Accept: 'application/json' };
    if (apiKey) {
      const kh = await resolveKeyedHost();
      base = kh.host + '/onchain';
      headers[kh.header] = apiKey;
    }
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(base + path, { headers });
        if (res.status === 429) {
          await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
          continue;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
        return await res.json();
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
    throw lastErr;
  });
}

export const cg = {
  mode: KEY_MODE,
  trendingPools: (page = 1) => getJson(`/networks/solana/trending_pools?page=${page}`),
  newPools: (page = 1) => getJson(`/networks/solana/new_pools?page=${page}`),
  topPools: (page = 1) => getJson(`/networks/solana/pools?page=${page}`),
  tokenInfo: (mint) => getJson(`/networks/solana/tokens/${mint}/info`),
  tokenData: (mint) => getJson(`/networks/solana/tokens/${mint}`),
  poolOhlcv: (pool, timeframe = 'hour', limit = 24) =>
    getJson(`/networks/solana/pools/${pool}/ohlcv/${timeframe}?limit=${limit}`),
  poolTrades: (pool) => getJson(`/networks/solana/pools/${pool}/trades`),
};

/**
 * Classic CoinGecko API on the keyed host (e.g. /coins/markets, /global,
 * /ping) — NOT the GeckoTerminal host. Returns { status, data }.
 * Throws if no key is configured.
 */
export async function cgClassicWithStatus(path) {
  if (!apiKey) throw new Error('cgClassic requires a CoinGecko API key (none configured)');
  const kh = await resolveKeyedHost();
  return schedule(async () => {
    const res = await fetch(kh.host + path, {
      headers: { [kh.header]: apiKey, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for classic ${path}`);
    return { status: res.status, data: await res.json() };
  });
}

export async function cgClassic(path) {
  const { data } = await cgClassicWithStatus(path);
  return data;
}
