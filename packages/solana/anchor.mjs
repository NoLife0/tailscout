import { Transaction, TransactionInstruction, PublicKey, sendAndConfirmTransaction } from '@solana/web3.js';
import { connection } from './wallet.mjs';

export const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

export function solscanTxLink(signature) {
  return `https://solscan.io/tx/${signature}?cluster=devnet`;
}

/**
 * Anchor a decision on Solana devnet: one Memo-program transaction signed by
 * the agent wallet. Memo format: TS1|<TYPE>|<mint>|<score>|<decision-hash>
 * Anyone can verify: recompute the decision hash from the public decision log
 * and match it against the memo on Solscan.
 */
export async function anchorDecision(wallet, decision) {
  const memo = `TS1|${decision.type}|${decision.mint}|${decision.score ?? '-'}|${decision.hash}`;
  const ix = new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [{ pubkey: wallet.publicKey, isSigner: true, isWritable: false }],
    data: Buffer.from(memo, 'utf8'),
  });
  const tx = new Transaction().add(ix);
  const signature = await sendAndConfirmTransaction(connection, tx, [wallet], { commitment: 'confirmed' });
  return { signature, solscan: solscanTxLink(signature), memo };
}
