# TailScout — Phase 1 Proof

Project: TailScout (Long Tail — CoinGecko API Hackathon on Solana, AI Agents track)
Local working copy: `~/workspace/long-tail-hackathon/app/`
Status as of 2026-12-02. Items are marked DONE only where live evidence exists on disk.

---

## 1. CoinGecko Analyst API key — WIRED AND VERIFIED (2026-12-02)

- **Key present:** yes. Stored server-side only in `.keys/coingecko-api-key.txt`
  (gitignored, chmod 600). The client also accepts `COINGECKO_API_KEY` from the
  environment, which takes precedence; the file is the fallback when the env
  var is unset. The key value appears in no code, log, document, or screenshot.
- **Resolved tier:** the key authenticates on the **Pro host**
  `https://pro-api.coingecko.com/api/v3` (auth header `x-cg-pro-api-key`),
  confirmed via `/ping` host resolution in `packages/coingecko/client.mjs`.
  Client mode string: `coingecko-key-file`.
- **Endpoints unlocked by the key (verified live, 2026-12-02):**
  - Classic CoinGecko API on the Pro host (e.g. `/coins/markets`, `/global`).
  - Keyed onchain API on the Pro host under `/api/v3/onchain/...` — the
    radar's data layer now runs keyed instead of on the keyless
    GeckoTerminal host.
- **Exercised classic endpoint (real CoinGecko, non-GeckoTerminal):**
  - `GET /coins/markets?vs_currency=usd&ids=solana` → **HTTP 200**
  - Response shape: top-level JSON array, length 1 (the SOL market row).
    Row keys: `id, symbol, name, image, current_price, market_cap,
    market_cap_rank, fully_diluted_valuation, total_volume, high_24h,
    low_24h, price_change_24h, price_change_percentage_24h,
    market_cap_change_24h, market_cap_change_percentage_24h,
    circulating_supply, total_supply, max_supply, ath, ath_change_percentage,
    ath_date, atl, atl_change_percentage, atl_date, roi, last_updated`.
    Field types: `id` string, `symbol` string, `current_price` number,
    `market_cap` number, `last_updated` string (ISO timestamp).
- **Exercised keyed onchain endpoint:**
  - `GET /onchain/networks/solana/trending_pools` (via Pro host) → data
    array length 20 (page 1). Item keys: `id, type, attributes,
    relationships`. Attributes keys: `base_token_price_usd,
    base_token_price_native_currency, quote_token_price_usd,
    quote_token_price_native_currency, base_token_price_quote_token,
    quote_token_price_base_token, address, name, pool_created_at, fdv_usd,
    market_cap_usd, price_change_percentage, transactions, volume_usd,
    reserve_in_usd`.
- Verification script: `apps/agent/keycheck.mjs` (prints source/host/status/
  shapes only — never the key).

## 2. Radar — DONE (keyless capture; data layer now keyed)

- Live snapshot: `snap-2026-12-02T08-46-47-095Z`, captured
  2026-12-02T08:46:47Z from Solana trending + new pools, **40 pools**,
  persisted at `data/snapshots/snapshot-snap-2026-12-02T08-46-47-095Z.json`
  and `data/state/latest-snapshot.json`.
- That capture ran in keyless GeckoTerminal mode (before the key arrived);
  the same code path now resolves to the keyed Pro host (see §1).

## 3. Scoring engine — DONE (8 tokens scored with written reasons)

From snapshot `snap-2026-12-02T08-46-47-095Z`, saved to
`data/state/latest-scores.json` (2026-12-02T08:47:27Z). Scores are
reproducible from the saved snapshot + token-info records.

| Symbol | Score | Notes |
|---|---|---|
| CLAUDIA | 70 | GT 93.25 · mint+freeze revoked · liquidity $628,863 · top-10 holders 20.25% |
| TRUMP | 63 | GT 87.01 · revoked · top-10 holders 88.02% (concentration warning) |
| JOB | 63 | GT 85.45 · revoked · developer holds 1.04% |
| SI | 63 | GT 82.86 · h1 +19.67% · 63% buy-side flow |
| STONK | 59 | GT 73.66 · revoked · 29% buy-side flow |
| USELESS | 57 | GT 59.40 · revoked |
| Warren | 53 | GT 69.09 · authorities unknown · h24 +7626.78% |
| ZEC | 39 | GT 41.30 · mint authority LIVE (supply risk) |

Example full reason string (CLAUDIA, score 70): "GT Score 93.25/100 · mint
authority revoked · freeze authority revoked · honeypot status unknown ·
liquidity $628,863 · price h1 +7.95% · h6 +12.41% · h24 +121.05% · h1 flow
406 buys / 403 sells (50% buy-side) · top-10 holders hold 20.25% of supply".
Hard vetoes implemented per plan (honeypot flag; mint authority live + GT
< 40; liquidity < $5,000 floor) — none of the 8 triggered a veto.

## 4. Agent wallet (Solana devnet) — CREATED, FUNDING BLOCKED

- Wallet: `A795Aw1eqwgM1njKuYnzvWuBXfrY2gwg2iM1EvEiShGb` (devnet only).
  Keypair stored only in `.keys/agent-keypair.json` (gitignored, chmod 600),
  never printed.
- Balance: **0 SOL**.
- **BLOCKER (exact):** the devnet RPC faucet is closed cluster-wide —
  `requestAirdrop` on `api.devnet.solana.com` returns HTTP 410 "The RPC
  faucet is closed on this cluster. Request test SOL at
  https://faucet.solana.com". Two alternate public devnet RPC endpoints
  (`devnet.solana.com`, `solana-devnet.rpc.extrnode.com`) also failed
  (socket hang up). The remaining route is the web faucet at
  faucet.solana.com, which requires a live browser session (GitHub-linked
  web flow) — outside this agent's tooling. **Unblock:** run the web faucet
  for the address above via a browser task, or transfer ~0.05 devnet SOL to
  it from any funded devnet wallet. Memo anchoring needs only ~0.000005 SOL
  per decision.

## 5. Paper portfolio + decision anchoring — CODE COMPLETE, RUN BLOCKED

- `apps/agent/pipeline.mjs` implements the full cycle (radar → exits →
  enrich → score → OPEN/CLOSE/SKIP decisions → Memo anchor → ledger) and
  `apps/agent/agent.mjs` loops it every 60s. Decision records are hashed
  (SHA-256 over canonical JSON) and the memo format is
  `TS1|<TYPE>|<mint>|<score>|<hash>`, verifiable on Solscan (devnet).
- **Not yet run end-to-end:** with 0 SOL the anchor transaction cannot land,
  so no decision has been written to the ledger yet (no `decisions.jsonl`
  exists). This completes as soon as §4 is unblocked.

## 6. Dashboard — SERVER DONE, PAGE + SCREENSHOT PENDING

- `apps/web/server.mjs` (zero-dependency) serves `/api/state` (snapshot,
  scores, decisions, portfolio with equity) on port 8787.
- The mission-control page (`apps/web/index.html`) and its screenshot are
  the remaining Phase-1 items, together with the first anchored decision
  (§5). Every data screen will carry the "Data by CoinGecko API" credit.

---

*Data by CoinGecko API. Solana usage is devnet-only; the agent wallet holds
no real funds. No API key or keypair material appears in this document.*
