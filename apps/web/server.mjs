/**
 * TailScout mission-control dashboard server (zero-dependency).
 * Run: node apps/web/server.mjs  →  http://localhost:8787
 * Data by CoinGecko API.
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLatestSnapshot } from '../../packages/coingecko/radar.mjs';
import { loadDecisions, loadPortfolio, SCORES_FILE } from '../../packages/shared/ledger.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);

function state() {
  const snapshot = loadLatestSnapshot();
  const scoresDoc = existsSync(SCORES_FILE)
    ? JSON.parse(readFileSync(SCORES_FILE, 'utf8'))
    : { ts: null, snapshot_id: null, scores: [] };
  const decisions = loadDecisions();
  const portfolio = loadPortfolio();
  const equity = (portfolio.cash_usd || 0) + (portfolio.positions || [])
    .reduce((sum, p) => sum + (p.units || 0) * (p.last_mark_usd ?? p.entry_price_usd ?? 0), 0);
  return {
    generated_at: new Date().toISOString(),
    snapshot: snapshot
      ? { snapshot_id: snapshot.snapshot_id, ts: snapshot.ts, pool_count: snapshot.pool_count, pools: snapshot.pools.slice(0, 30) }
      : null,
    scores: scoresDoc.scores || [],
    scores_ts: scoresDoc.ts,
    decisions: decisions.slice(-60).reverse(),
    portfolio: { ...portfolio, equity_usd: Math.round(equity * 100) / 100 },
  };
}

const server = createServer((req, res) => {
  if (req.url === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(state()));
    return;
  }
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(readFileSync(join(HERE, 'index.html'), 'utf8'));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
});

server.listen(PORT, () => console.log(`[tailscout] dashboard on http://localhost:${PORT}`));
