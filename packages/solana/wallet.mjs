import { Keypair, Connection, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEYS_DIR = join(APP_ROOT, '.keys');
const KEY_FILE = join(KEYS_DIR, 'agent-keypair.json');

export const DEVNET_RPC = 'https://api.devnet.solana.com';
export const connection = new Connection(DEVNET_RPC, 'confirmed');

/**
 * Load the agent's DEVNET keypair, generating and persisting a fresh one on
 * first run. The secret lives only in .keys/ (gitignored, chmod 600) and is
 * never printed or logged. Devnet only — this wallet must never hold real funds.
 */
export function loadOrCreateAgentWallet() {
  mkdirSync(KEYS_DIR, { recursive: true });
  if (existsSync(KEY_FILE)) {
    const secret = Uint8Array.from(JSON.parse(readFileSync(KEY_FILE, 'utf8')));
    return Keypair.fromSecretKey(secret);
  }
  const kp = Keypair.generate();
  writeFileSync(KEY_FILE, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  chmodSync(KEY_FILE, 0o600);
  return kp;
}

export async function getBalanceSol(kp) {
  const lamports = await connection.getBalance(kp.publicKey);
  return lamports / LAMPORTS_PER_SOL;
}

/** Request a devnet faucet airdrop. Returns the airdrop tx signature. */
export async function airdrop(kp, sol = 2) {
  const sig = await connection.requestAirdrop(kp.publicKey, sol * LAMPORTS_PER_SOL);
  const bh = await connection.getLatestBlockhash();
  await connection.confirmTransaction({ signature: sig, ...bh }, 'confirmed');
  return sig;
}
