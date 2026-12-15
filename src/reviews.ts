import { encodeFunctionData, type Account, type Hex, type PublicClient, type WalletClient } from "viem";
import { isReviewScore, paidReviewProof, PAID_REVIEW_TAG, REPUTATION_REGISTRY, reputationRegistryAbi, type PaidReviews } from "./shared";

/**
 * Paid reviews (release "paid-reviews"): a client that paid an agent leaves an ERC-8004 review from the address that
 * paid (for an Aphrodel agent, its session signer), and Aphrodel's reading counts reviews from paying clients only.
 */

/** The Aphrodel API a paid-review read goes to by default. */
const APHRODEL_API_URL = "https://api.aphrodel.me";

export interface ReviewOptions {
  /** The settlement transaction or the job id the review is about; it goes in tag2 so readers can see what was paid. */
  proof?: Hex;
  /** The endpoint that was paid for, as the registry's `endpoint` field. */
  endpoint?: string;
  /** A document with more detail, and its keccak256, as the registry's `feedbackURI` and `feedbackHash`. */
  feedbackURI?: string;
  feedbackHash?: Hex;
}

const ZERO_HASH = `0x${"0".repeat(64)}` as Hex;

/** Calldata of `giveFeedback` for a 0 to 100 score, tagged as an Aphrodel paid review. */
export function reviewCall(agentId: bigint, score: number, opts: ReviewOptions = {}): Hex {
  if (!isReviewScore(score)) throw new Error("A review score is a whole number from 0 to 100.");
  const tag2 = opts.proof ? paidReviewProof(opts.proof) : "";
  return encodeFunctionData({
    abi: reputationRegistryAbi,
    functionName: "giveFeedback",
    args: [agentId, BigInt(score), 0, PAID_REVIEW_TAG, tag2, opts.endpoint ?? "", opts.feedbackURI ?? "", opts.feedbackHash ?? ZERO_HASH],
  });
}

type Wallet = WalletClient & { account: Account };

/** Sends a review from the wallet that paid. The registry refuses a review from the agent's own owner or operators. */
export async function sendReview(wallet: Wallet, publicClient: PublicClient, agentId: bigint, score: number, opts: ReviewOptions = {}): Promise<Hex> {
  const chainId = await publicClient.getChainId();
  const registry = REPUTATION_REGISTRY[chainId];
  if (!registry) throw new Error(`No ERC-8004 reputation registry is known on chain ${chainId}.`);
  return wallet.sendTransaction({ to: registry, data: reviewCall(agentId, score, opts), account: wallet.account, chain: wallet.chain ?? null });
}

/** Reads an agent's score from paying clients, and from every client, through the Aphrodel API. */
export async function paidReviews(agentId: bigint | number, opts: { api?: string; fetch?: typeof fetch } = {}): Promise<PaidReviews> {
  const f = opts.fetch ?? fetch;
  const r = await f(`${(opts.api ?? APHRODEL_API_URL).replace(/\/+$/, "")}/v1/agents/${agentId}/reviews`, { headers: { accept: "application/json" } });
  if (!r.ok) {
    const body = (await r.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Paid reviews answered ${r.status}.`);
  }
  return (await r.json()) as PaidReviews;
}
