# TailScout

TailScout is a Solana long-tail spot scout agent: CoinGecko radar → risk/momentum
scoring → paper portfolio → every decision hash anchored on Solana devnet via the
Memo program (Solscan-verifiable).

## Perps Desk (built for the Solana Perps & Prediction Markets Hackathon)

The Perps Desk is a new module (`packages/perps/`) that extends TailScout from
spot scouting to perpetual futures, as a read-only, paper-only agent:

- **Market data** (`packages/perps/marketdata.mjs`): fetches **Phoenix Perps**
  market snapshots — mark price, funding rate, open interest — for SOL, BTC
  and ETH from Phoenix's public REST API
  (`https://perp-api.phoenix.trade`, plain GET requests, no wallet, no keys).
- **Signal engine** (`packages/perps/signals.mjs`): pure functions scoring each
  market 0–100 for a mean-reversion trade against funding/basis crowding, with
  hard vetoes for stale snapshots, missing funding/basis data and absurd basis.
- **Risk engine** (`packages/perps/risk.mjs`): turns a signal into a paper
  position plan under hard caps — $10,000 paper equity, max 1% risk per plan,
  max 5x leverage, max 3 open plans, and a liquidation-price check that must
  sit beyond the stop-loss.
- **Paper ledger** (`packages/perps/ledger.mjs`): plans open paper positions
  marked to live prices; stop-loss / take-profit touches auto-close and book
  realized PnL. No real orders are ever placed.
- **Devnet anchoring**: each plan decision hash is anchored on Solana devnet
  via the existing Memo-program anchor (`packages/solana/anchor.mjs`), giving
  Solscan-verifiable decision records, the same transparency story as spot.
  Anchoring is best-effort: if the devnet faucet is unavailable, the cycle
  still completes and the failure is recorded as `anchor_error`.

### Data notes (Phoenix)

- Funding: Phoenix's funding-overview payload expresses the hourly rate as
  fraction × 10000 (basis points); the desk normalizes it to a decimal
  fraction per hour (cross-checked against `fundingAmountPerUnit / markPrice`
  and the per-symbol rates endpoint).
- Basis: Phoenix exposes no index/oracle price, so `basis_pct` is honestly
  **mark vs orderbook mid** (the snapshot's `oracle_price` field carries the
  book mid; `basis_reference: "orderbook_mid"`). If the orderbook is
  unavailable, basis is null and the signal engine vetoes the market.

### Venue note

Drift Protocol was the first choice for the data source, but Drift's original
program is paused mid-migration (to "Velocity"): its REST hosts are dead and
the published SDK (2.163.0-beta.13) cannot decode its current
PerpMarketAccounts on mainnet or devnet (verified on both). The desk
therefore reads **Phoenix Perps** — a live Solana perps venue with a
documented public REST API — instead.

### Safety

Paper-only. No mainnet transactions, no real funds, no order placement
(Phoenix is read-only here — GET requests only). The only on-chain writes
are devnet Memo anchors from the devnet agent wallet in `.keys/`
(gitignored, never committed).

### How to run

```bash
# Unit tests (pure signal/risk logic)
node --test tests/perps.test.mjs

# Read-only Phoenix data probe (SOL/BTC/ETH snapshots)
node apps/agent/probe-perps.mjs

# One full perps cycle: fetch → snapshot → signals → risk plans → paper
# positions → devnet anchor per plan decision (Solscan links printed)
node apps/agent/perps-once.mjs            # single cycle
node apps/agent/perps-once.mjs --cycles 3 # multiple cycles
```
