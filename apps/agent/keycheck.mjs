/**
 * CoinGecko key wiring check. Prints ONLY: key source (env/file/none),
 * resolved keyed host + plan, HTTP statuses, and response SHAPES.
 * The key value is never read by this script and never printed.
 * Data by CoinGecko API.
 */
import { cg, cgClassicWithStatus, resolveKeyedHost, KEY_MODE, KEY_SOURCE } from '../../packages/coingecko/client.mjs';

console.log('key source:', KEY_SOURCE, '| client mode:', KEY_MODE);

const kh = await resolveKeyedHost();
console.log('keyed host:', kh ? kh.host : 'none', '| plan:', kh ? kh.plan : 'none', '| auth header:', kh ? kh.header : 'none');

// 1) Classic CoinGecko endpoint (keyed host, NOT GeckoTerminal): SOL market row.
const m = await cgClassicWithStatus('/coins/markets?vs_currency=usd&ids=solana');
const row = Array.isArray(m.data) ? m.data[0] : null;
console.log(`classic GET /coins/markets?vs_currency=usd&ids=solana -> HTTP ${m.status}, top-level array len=${Array.isArray(m.data) ? m.data.length : 'n/a'}`);
if (row) {
  console.log('  row keys:', Object.keys(row).join(', '));
  console.log('  field types: id=%s symbol=%s current_price=%s market_cap=%s last_updated=%s',
    typeof row.id, typeof row.symbol, typeof row.current_price, typeof row.market_cap, typeof row.last_updated);
}

// 2) Keyed onchain path through the app client (the radar's data layer).
const trending = await cg.trendingPools(1);
const first = trending?.data?.[0];
console.log(`keyed onchain GET /networks/solana/trending_pools -> data array len=${trending?.data?.length ?? 'n/a'}`);
if (first) {
  console.log('  item keys:', Object.keys(first).join(', '));
  console.log('  attributes keys:', Object.keys(first.attributes || {}).join(', '));
}

console.log('KEYCHECK OK');
