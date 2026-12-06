# TailScout

TailScout is a Solana long-tail spot scout agent: CoinGecko radar → risk/momentum
scoring → paper portfolio → every decision hash anchored on Solana devnet via the
Memo program (Solscan-verifiable).

## Perps Desk (built for the Solana Perps & Prediction Markets Hackathon)

The Perps Desk is a new module (`packages/perps/`) that extends TailScout from
spot scouting to perpetual futures, as a read-only, paper-only agent:

- **Market data** (`packages/perps/marketdata.mjs`): fetches Drift Protocol perp
  market snapshots — mark price, oracle price, funding rate, open interest —
  for SOL-PERP, BTC-PERP and ETH-PERP via `@drift-labs/sdk`, read-only over a
  public Solana RPC with a throwaway, never-funded wallet.
- **Signal engine** (`packages/perps/signals.mjs`): pure functions scoring each
  market 0–100 for a mean-reversion trade against funding/basis crowding, with
  hard vetoes for stale snapshots, missing funding data and absurd basis.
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

### Data path

The data path is **Drift devnet via the SDK, read-only**
(`DRIFT_ENV` env var, default `devnet`, RPC `https://api.devnet.solana.com`).

**Honest status note:** Drift **mainnet** account decoding is currently
blocked by the published SDK — `@drift-labs/sdk` 2.163.0-beta.13 crashes
decoding current mainnet `PerpMarketAccount`s (Borsh error:
`Cannot read properties of null (reading 'property')`). As of this build the
same decode crash was also observed on devnet during subscription, so live
snapshot values could not yet be captured; the signal, risk and ledger layers
are complete and unit-tested against the normalized snapshot schema, and the
probe/runner use the same SDK read path so they will pick up live data as
soon as an SDK release fixes the account layout decoding.

### Safety

Paper-only. No mainnet transactions, no real funds, no order placement, no
deposits or withdrawals. The only on-chain writes are devnet Memo anchors
from the devnet agent wallet in `.keys/` (gitignored, never committed).

### How to run

```bash
# Unit tests (pure signal/risk/ledger logic)
node --test tests/perps.test.mjs

# Read-only Drift data probe (SOL/BTC/ETH perp snapshots)
node apps/agent/probe-perps.mjs

# One full perps cycle: snapshot → signals → risk plans → paper positions
# → devnet anchor per plan decision. NOTE: apps/agent/perps-once.mjs is
# NOT included in this snapshot — it is the next step once the SDK decode
# issue above is fixed and the probe returns live snapshots.
node apps/agent/perps-once.mjs            # single cycle
node apps/agent/perps-once.mjs --cycles 3 # multiple cycles
```
