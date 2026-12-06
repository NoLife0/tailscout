/**
 * TailScout Perps Desk — Phoenix Perps market data, READ-ONLY.
 *
 * Data source: Phoenix Perps public REST API
 * (https://perp-api.phoenix.trade), plain GET requests via fetch.
 * No wallet, no keys, no order placement — reads only.
 *
 * (History: the desk originally targeted Drift Protocol. Drift's
 * original program is paused mid-migration to "Velocity": its REST
 * hosts are dead and the published @drift-labs/sdk 2.163.0-beta.13
 * cannot decode its current PerpMarketAccounts on mainnet or devnet.
 * Phoenix is a live Solana perps venue with a documented public REST
 * API, so the desk reads Phoenix instead. Probe evidence:
 * ~/workspace/solana-perps-hackathon/evidence/data-probe-phoenix.txt
 * in the hackathon workspace; field mapping summarized below.)
 *
 * Field mapping (verified live 2026-12-06):
 *   mark_price    GET /v1/market/{symbol}/mark-price → markPrice.price
 *                 (fallback: latest funding point's markPrice)
 *   funding_rate  GET /v1/funding/overview → latest hourly point.
 *                 UNIT: the payload's fundingRate equals the decimal
 *                 fraction × 10000 (basis points); normalized here to
 *                 a decimal fraction per hour (÷ 10000). Cross-checked
 *                 against fundingAmountPerUnit/markPrice and against
 *                 /v1/funding/{symbol}/rates (fundingRatePercentage/100).
 *   open_interest GET /v1/view/exchange/markets →
 *                 statsSnapshot.openInterestBaseLots / 10^baseLotsDecimals
 *                 (gross base-asset units; informational only)
 *   oracle_price  NO index/oracle price is exposed by any Phoenix
 *                 endpoint probed. This field therefore carries the
 *                 ORDERBOOK MID (GET /v1/view/orderbook/{symbol} → mid,
 *                 = average of best bid/ask) and basis_pct is honestly
 *                 "basis = mark vs book mid", NOT mark vs oracle.
 *                 If the orderbook fetch fails, oracle_price and
 *                 basis_pct are null and signals.mjs vetoes the market
 *                 (missing basis) — that veto is intentional.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PERPS_SNAPSHOT_DIR = join(APP_ROOT, 'data', 'perps-snapshots');
export const PERPS_STATE_DIR = join(APP_ROOT, 'data', 'state');
mkdirSync(PERPS_SNAPSHOT_DIR, { recursive: true });
mkdirSync(PERPS_STATE_DIR, { recursive: true });

export const PHOENIX_BASE = 'https://perp-api.phoenix.trade';
export const DEFAULT_MARKETS = ['SOL', 'BTC', 'ETH'];

const FETCH_TIMEOUT_MS = 30000;

async function getJson(fetchImpl, path) {
  const res = await fetchImpl(PHOENIX_BASE + path, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GET ${path} → HTTP ${res.status}`);
  return res.json();
}

const round = (v, dp) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp);

/**
 * Normalize one Phoenix market into a TailScout snapshot record. Pure.
 *
 * @param {object} parts
 * @param {string} parts.symbol        Phoenix symbol, e.g. 'SOL'
 * @param {number|null} parts.markPrice dedicated mark-price endpoint value
 * @param {object|null} parts.fundingPoint latest funding-overview point
 *        { timestamp (unix s), fundingRate (string, fraction×10000),
 *          markPrice (string), fundingAmountPerUnit (string) }
 * @param {number|null} parts.openInterest gross OI in base-asset units
 * @param {number|null} parts.bookMid  orderbook mid (basis reference; see header)
 * @param {string|null} [parts.marketPubkey]
 */
export function normalizePhoenixMarket({ symbol, markPrice, fundingPoint, openInterest, bookMid, marketPubkey = null }) {
  let mark = typeof markPrice === 'number' && markPrice > 0 ? markPrice : null;
  if (mark === null && fundingPoint && Number(fundingPoint.markPrice) > 0) {
    mark = Number(fundingPoint.markPrice); // hourly fallback, slightly stale
  }

  // fundingRate payload unit = fraction × 10000 (see header) → fraction/hr.
  let fundingRate = null;
  if (fundingPoint && fundingPoint.fundingRate !== null && fundingPoint.fundingRate !== undefined) {
    const f = Number(fundingPoint.fundingRate) / 10000;
    fundingRate = Number.isNaN(f) ? null : f;
  }
  const fundingAnnualizedPct = fundingRate === null ? null : fundingRate * 24 * 365 * 100;

  // basis = mark vs orderbook mid (Phoenix exposes no index/oracle price).
  const basisPct = mark > 0 && bookMid > 0 ? ((mark - bookMid) / bookMid) * 100 : null;

  return {
    market: symbol,
    market_pubkey: marketPubkey,
    mark_price: mark,
    oracle_price: bookMid ?? null, // orderbook mid — basis reference, NOT an oracle price (see header)
    basis_pct: round(basisPct, 4),
    basis_reference: 'orderbook_mid',
    funding_rate: fundingRate,
    funding_rate_annualized_pct: round(fundingAnnualizedPct, 2),
    funding_point_ts: fundingPoint ? new Date(Number(fundingPoint.timestamp) * 1000).toISOString() : null,
    open_interest: openInterest === null || openInterest === undefined ? null : round(openInterest, 4),
    ts: new Date().toISOString(),
  };
}

/**
 * Fetch normalized snapshots for the given symbols (default SOL/BTC/ETH,
 * active crypto markets only). Persists a timestamped snapshot JSON under
 * data/perps-snapshots/ and updates data/state/latest-perps-snapshot.json.
 * Per-market failures are recorded in `errors` and do not abort the rest.
 */
export async function fetchPerpSnapshots({ symbols = DEFAULT_MARKETS, fetchImpl = fetch } = {}) {
  const snapshots = [];
  const errors = [];

  // Shared payloads: markets list (status, OI, pubkey) + funding overview.
  let marketsBySymbol = new Map();
  try {
    const markets = await getJson(fetchImpl, '/v1/view/exchange/markets');
    marketsBySymbol = new Map((markets || []).map((m) => [m.symbol, m]));
  } catch (err) {
    errors.push({ market: '*', error: `markets list: ${String(err.message || err).slice(0, 200)}` });
  }
  let fundingBySymbol = new Map();
  try {
    const overview = await getJson(fetchImpl, '/v1/funding/overview');
    for (const s of overview?.series || []) {
      const pts = s.points || [];
      if (pts.length) fundingBySymbol.set(s.symbol, pts[pts.length - 1]);
    }
  } catch (err) {
    errors.push({ market: '*', error: `funding overview: ${String(err.message || err).slice(0, 200)}` });
  }

  for (const symbol of symbols) {
    try {
      const mkt = marketsBySymbol.get(symbol);
      if (mkt) {
        if (mkt.marketStatus !== 'active') throw new Error(`market ${symbol} status is ${mkt.marketStatus}, not active`);
        if (mkt.metadata?.assetClass && mkt.metadata.assetClass !== 'crypto') {
          throw new Error(`market ${symbol} assetClass is ${mkt.metadata.assetClass}, not crypto — skipped`);
        }
      }
      let markPrice = null;
      try {
        const mp = await getJson(fetchImpl, `/v1/market/${symbol}/mark-price`);
        markPrice = Number(mp?.markPrice?.price) || null;
      } catch { markPrice = null; } // funding-point markPrice is the fallback
      let bookMid = null;
      try {
        const book = await getJson(fetchImpl, `/v1/view/orderbook/${symbol}`);
        bookMid = Number(book?.mid) || null;
        if (bookMid === null) {
          const bid = book?.bids?.[0]?.[0];
          const ask = book?.asks?.[0]?.[0];
          if (bid > 0 && ask > 0) bookMid = (Number(bid) + Number(ask)) / 2;
        }
      } catch { bookMid = null; } // basis stays null → signals veto (intentional)
      let openInterest = null;
      if (mkt?.statsSnapshot?.openInterestBaseLots !== undefined && mkt?.baseLotsDecimals !== undefined) {
        openInterest = Number(mkt.statsSnapshot.openInterestBaseLots) / 10 ** Number(mkt.baseLotsDecimals);
      }
      snapshots.push(normalizePhoenixMarket({
        symbol,
        markPrice,
        fundingPoint: fundingBySymbol.get(symbol) || null,
        openInterest,
        bookMid,
        marketPubkey: mkt?.marketPubkey || null,
      }));
    } catch (err) {
      errors.push({ market: symbol, error: String(err.message || err).slice(0, 300) });
    }
  }

  const ts = new Date().toISOString();
  const doc = {
    snapshot_id: 'perp-' + ts.replace(/[:.]/g, '-'),
    ts,
    source: 'Phoenix Perps REST API (https://perp-api.phoenix.trade, read-only GET)',
    market_count: snapshots.length,
    markets: snapshots,
    errors,
  };
  const file = join(PERPS_SNAPSHOT_DIR, `snapshot-${doc.snapshot_id}.json`);
  writeFileSync(file, JSON.stringify(doc, null, 2));
  writeFileSync(join(PERPS_STATE_DIR, 'latest-perps-snapshot.json'), JSON.stringify(doc, null, 2));
  return { snapshots, errors, file, snapshot_id: doc.snapshot_id };
}
