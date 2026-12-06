/**
 * One-time agent wallet setup: create/load the devnet keypair and fund it
 * from the devnet faucet. Prints ONLY the public key and balance.
 */
import { loadOrCreateAgentWallet, getBalanceSol, airdrop } from '../../packages/solana/wallet.mjs';

const kp = loadOrCreateAgentWallet();
console.log('agent wallet (devnet):', kp.publicKey.toBase58());
let bal = await getBalanceSol(kp);
console.log('balance:', bal, 'SOL');
if (bal < 0.5) {
  try {
    const sig = await airdrop(kp, 2);
    console.log('airdrop 2 SOL tx:', sig);
  } catch (err) {
    console.log('airdrop 2 SOL failed:', err.message || err);
    const sig = await airdrop(kp, 1);
    console.log('airdrop 1 SOL tx:', sig);
  }
  bal = await getBalanceSol(kp);
  console.log('balance now:', bal, 'SOL');
}
