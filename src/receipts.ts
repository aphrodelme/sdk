import type { Address, PublicClient } from "viem";
import { aphrodelAttestorAbi, caip2, receiptSigner, type SignedReceipt } from "./shared";

/**
 * Verifies a receipt Aphrodel signed at settlement (x402 `offer-receipt`, EIP-712): the signature recovers to a check
 * signer that `AphrodelAttestor` lists, the network is this chain, and, when `onChain` is set, the named transaction
 * succeeded. Signer authority is read as of now; a signer removed later was removed for the future only.
 */
export async function verifyReceipt(
  publicClient: PublicClient,
  attestor: Address,
  receipt: SignedReceipt,
  opts: { onChain?: boolean; payer?: Address; resourceUrl?: string } = {},
): Promise<{ ok: boolean; reason?: string; signer?: Address }> {
  let signer: Address;
  try {
    signer = await receiptSigner(receipt);
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : "invalid receipt" };
  }
  const chainId = await publicClient.getChainId();
  if (receipt.payload.network !== caip2(chainId)) return { ok: false, reason: `receipt is for ${receipt.payload.network}, not ${caip2(chainId)}`, signer };
  const listed = await publicClient.readContract({ address: attestor, abi: aphrodelAttestorAbi, functionName: "isCheckSigner", args: [signer] });
  if (!listed) return { ok: false, reason: "signer is not an active check signer", signer };
  if (opts.payer && receipt.payload.payer.toLowerCase() !== opts.payer.toLowerCase()) return { ok: false, reason: "receipt names a different payer", signer };
  if (opts.resourceUrl && receipt.payload.resourceUrl !== opts.resourceUrl) return { ok: false, reason: "receipt names a different resource", signer };
  if (opts.onChain) {
    const tx = receipt.payload.transaction;
    if (!/^0x[0-9a-fA-F]{64}$/.test(tx)) return { ok: false, reason: "receipt names no transaction", signer };
    const r = await publicClient.getTransactionReceipt({ hash: tx as `0x${string}` }).catch(() => null);
    if (!r || r.status !== "success") return { ok: false, reason: "the named transaction did not succeed", signer };
  }
  return { ok: true, signer };
}
