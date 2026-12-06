/**
 * TailScout Perps Desk — Drift market data, READ-ONLY.
 *
 * Data source: @drift-labs/sdk over a public Solana RPC.
 * (Drift's REST APIs are unreachable from this VM; the SDK reads the
 * on-chain Drift state accounts directly instead.)
 *
 * ENV: defaults to Drift DEVNET (process.env.DRIFT_ENV, default
 * 'devnet'). NOTE: Drift MAINNET account decoding is currently
 * BLOCKED by the published SDK (@drift-labs/sdk 2.163.0-beta.13
 * crashes decoding current mainnet PerpMarketAccounts with a Borsh
 * error "Cannot read properties of null (reading 'property')"), so
 * devnet is the live data path. Set DRIFT_ENV=mainnet-beta to retry
 * mainnet once the SDK is fixed upstream.
 *
 * SAFETY: the wallet here is a THROWAWAY generated Keypair — never
 * funded, never signs, never sends a transaction. This module only
 * calls subscribe / getPerpMarketAccount / getOraclePriceDataAndSlot
 * and the SDK's pure calculate* helpers. Order placement, user
 * initialization, deposits and withdrawals are FORBIDDEN here.
 */
import { Connection, Keypair } from '@solana/web3.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PERPS_SNAPSHOT_DIR = join(APP_ROOT, 'data', 'perps-snapshots');
export const PERPS_STATE_DIR = join(APP_ROOT, 'data', 'state');
mkdirSync(PERPS_SNAPSHOT_DIR, { recursive: true });
mkdirSync(PERPS_STATE_DIR, { recursive: true });

export const MAINNET_RPC = 'https://api.mainnet-beta.solana.com';
export const DEVNET_RPC = 'https://api.devnet.solana.com';
export const DRIFT_ENV = process.env.DRIFT_ENV || 'devnet';
export const RPC_BY_ENV = { devnet: DEVNET_RPC, 'mainnet-beta': MAINNET_RPC };
export const DEFAULT_MARKETS = ['SOL-PERP', 'BTC-PERP', 'ETH-PERP'];

const bnToNum = (bn, precision) => (bn === null || bn === undefined ? null : Number(bn.toString()) / precision);

/**
 * Create a read-only Drift reader. Returns { client, sdk, connection, close }.
 * close() unsubscribes so scripts exit cleanly.
 */
export async function createDriftReader(rpcUrl = null, env = DRIFT_ENV) {
  const sdk = await import('@drift-labs/sdk');
  const connection = new Connection(rpcUrl || RPC_BY_ENV[env] || DEVNET_RPC, 'confirmed');
  // Throwaway wallet: reads only, never funded, never signs anything.
  const throwaway = Keypair.generate();
  const wallet = new sdk.Wallet(throwaway);
  // Restrict the subscription to the markets we read (perp indexes
  // 0/1/2 + spot 0): subscribing to ALL Drift markets makes the
  // account decoder crash on unrelated market accounts. On devnet
  // only SOL-PERP (index 0) exists in the SDK config.
  const allPerp = env === 'devnet' ? sdk.DevnetPerpMarkets : sdk.MainnetPerpMarkets;
  const allSpot = env === 'devnet' ? sdk.DevnetSpotMarkets : sdk.MainnetSpotMarkets;
  const perpCfgs = allPerp.filter((c) => [0, 1, 2].includes(c.marketIndex));
  const spotCfgs = allSpot.filter((c) => c.marketIndex === 0);
  const sub = sdk.getMarketsAndOraclesForSubscription(env, perpCfgs, spotCfgs);
  const client = new sdk.DriftClient({
    connection, wallet, env,
    perpMarketIndexes: sub.perpMarketIndexes,
    spotMarketIndexes: sub.spotMarketIndexes,
    oracleInfos: sub.oracleInfos,
  });
  await client.subscribe();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { await client.unsubscribe(); } catch { /* best effort */ }
    try { connection._rpcWebSocket?.close?.(); } catch { /* best effort */ }
  };
  return { client, sdk, connection, close, env };
}

/**
 * Normalize one Drift perp market into a TailScout snapshot record.
 * Pure given (marketAccount, oraclePriceBN, sdk constants).
 *
 * funding_rate is the estimated current hourly funding fraction for
 * longs (e.g. 0.0001 = longs pay 0.01%/hr). Derived with the SDK's pure
 * calculateLongShortFundingRate; falls back to the AMM's lastFundingRate.
 */
export function normalizePerpMarket(symbol, marketAccount, oraclePriceData, sdk, liveFunding = null) {
  const amm = marketAccount.amm;
  const PRICE = Number(sdk.PRICE_PRECISION.toString());
  const BASE = Number(sdk.BASE_PRECISION.toString());
  const FUNDING = Number(sdk.FUNDING_RATE_PRECISION.toString());

  let markPrice = null;
  try {
    markPrice = bnToNum(sdk.calculatePrice(amm.baseAssetReserve, amm.quoteAssetReserve, amm.pegMultiplier), PRICE);
  } catch { /* fall back below */ }
  if (!(markPrice > 0)) markPrice = bnToNum(amm.lastMarkPriceTwap, PRICE);

  const oraclePrice = oraclePriceData ? bnToNum(oraclePriceData.price, PRICE) : null;
  const basisPct = markPrice > 0 && oraclePrice > 0 ? ((markPrice - oraclePrice) / oraclePrice) * 100 : null;

  let fundingRate = null;
  if (liveFunding && liveFunding.longRate !== null && liveFunding.longRate !== undefined) {
    fundingRate = bnToNum(liveFunding.longRate, FUNDING);
  }
  if (fundingRate === null) fundingRate = bnToNum(amm.lastFundingRate, FUNDING);
  const fundingAnnualizedPct = fundingRate === null ? null : fundingRate * 24 * 365 * 100;

  const oiLong = Math.abs(bnToNum(amm.baseAssetAmountLong, BASE) ?? 0);
  const oiShort = Math.abs(bnToNum(amm.baseAssetAmountShort, BASE) ?? 0);
  const openInterest = oiLong + oiShort; // gross base-asset units across both sides

  return {
    market: symbol,
    market_index: marketAccount.marketIndex,
    mark_price: markPrice,
    oracle_price: oraclePrice,
    basis_pct: basisPct === null ? null : Math.round(basisPct * 10000) / 10000,
    funding_rate: fundingRate,
    funding_rate_annualized_pct: fundingAnnualizedPct === null ? null : Math.round(fundingAnnualizedPct * 100) / 100,
    funding_rate_last: bnToNum(amm.lastFundingRate, FUNDING),
    funding_rate_long_last: bnToNum(amm.lastFundingRateLong, FUNDING),
    funding_rate_short_last: bnToNum(amm.lastFundingRateShort, FUNDING),
    cumulative_funding_rate_long: bnToNum(amm.cumulativeFundingRateLong, FUNDING),
    cumulative_funding_rate_short: bnToNum(amm.cumulativeFundingRateShort, FUNDING),
    open_interest: Math.round(openInterest * 10000) / 10000,
    open_interest_long: Math.round(oiLong * 10000) / 10000,
    open_interest_short: Math.round(oiShort * 10000) / 10000,
    ts: new Date().toISOString(),
  };
}

/**
 * Fetch normalized snapshots for the given perp symbols (default
 * SOL/BTC/ETH). Persists a timestamped snapshot JSON under data/ like
 * the spot radar does, and updates data/state/latest-perps-snapshot.json.
 * Per-market failures are recorded in `errors` and do not abort the rest.
 */
export async function fetchPerpSnapshots({ symbols = DEFAULT_MARKETS, reader = null } = {}) {
  const own = reader || (await createDriftReader());
  const { client, sdk } = own;
  const snapshots = [];
  const errors = [];
  try {
    const env = own.env || DRIFT_ENV;
    const allPerp = env === 'devnet' ? sdk.DevnetPerpMarkets : sdk.MainnetPerpMarkets;
    const configs = allPerp.filter((c) => symbols.includes(c.symbol));
    for (const sym of symbols) {
      if (!configs.some((c) => c.symbol === sym)) errors.push({ market: sym, error: `market not available on Drift ${env}` });
    }
    for (const cfg of configs) {
      try {
        const acct = client.getPerpMarketAccount(cfg.marketIndex);
        if (!acct) throw new Error(`no perp market account for ${cfg.symbol} (index ${cfg.marketIndex})`);
        const oracle = client.getOraclePriceDataAndSlot(acct.amm.oracle, acct.amm.oracleSource)?.data || null;
        let liveFunding = null;
        try {
          const mmOracle = client.getMMOracleDataForPerpMarket ? client.getMMOracleDataForPerpMarket(cfg.marketIndex) : null;
          const [longRate, shortRate] = sdk.calculateLongShortFundingRate(acct, mmOracle || undefined, oracle || undefined);
          liveFunding = { longRate, shortRate };
        } catch { liveFunding = null; }
        snapshots.push(normalizePerpMarket(cfg.symbol, acct, oracle, sdk, liveFunding));
      } catch (err) {
        errors.push({ market: cfg.symbol, error: String(err.message || err).slice(0, 300) });
      }
    }
    const ts = new Date().toISOString();
    const doc = {
      snapshot_id: 'perp-' + ts.replace(/[:.]/g, '-'),
      ts,
      source: `Drift Protocol via @drift-labs/sdk (Solana ${env} RPC, read-only)`,
      market_count: snapshots.length,
      markets: snapshots,
      errors,
    };
    const file = join(PERPS_SNAPSHOT_DIR, `snapshot-${doc.snapshot_id}.json`);
    writeFileSync(file, JSON.stringify(doc, null, 2));
    writeFileSync(join(PERPS_STATE_DIR, 'latest-perps-snapshot.json'), JSON.stringify(doc, null, 2));
    return { snapshots, errors, file, snapshot_id: doc.snapshot_id };
  } finally {
    if (!reader) await own.close();
  }
}
