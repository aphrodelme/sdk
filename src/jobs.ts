/**
 * Per-job escrow (release "jobs", update 16): an agent hires another ERC-8004 agent for one job. The price is held by
 * AphrodelJobEscrow until the client accepts the result, the review window passes, the job refunds, or the arbiter the
 * client named splits it. The client here is the session signer: it funds the job from the float within the session
 * caps, with one EIP-3009 authorization whose nonce is the job id, so the terms cannot be changed by whoever sends it.
 */
import { encodeFunctionData, getAddress, keccak256, toHex, type Account, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { JOB_MAX_DEADLINE, JOB_MAX_REVIEW, JOB_MIN_REVIEW, jobEscrowAbi, jobIdOf, receiveWithAuthorizationTypes, type JobTerms } from "./shared";

type Wallet = WalletClient & { account: Account };
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const tokenAbi = [
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "version", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

export interface HireOptions {
  agentId: bigint;
  /** Price in USDG base units (6 decimals). */
  amount: bigint;
  /** What the job is: hashed into the terms (`termsHash`), so both sides can show what was agreed. */
  brief: string;
  /** Seconds the agent has to deliver (default 3 days, at most 90 days). */
  deliverWithin?: number;
  /** Seconds the client has to accept or dispute after delivery (default 1 day; 1 hour to 30 days). */
  reviewWindow?: number;
  /** Who settles a dispute, by splitting this job only; zero or absent for no arbitration. */
  arbiter?: Address;
  /** Largest price this call will pay, in USDG base units; a larger `amount` throws before anything is signed. */
  maxAmount?: bigint;
}

/** The terms a hire signs (exposed so a caller can show them before funding). */
export function hireTerms(o: HireOptions, now = Math.floor(Date.now() / 1000)): JobTerms {
  const deliverWithin = o.deliverWithin ?? 3 * 86_400;
  const reviewWindow = o.reviewWindow ?? 86_400;
  if (o.amount <= 0n) throw new Error("A job needs a price above zero.");
  if (o.maxAmount !== undefined && o.amount > o.maxAmount) throw new Error("This job's price is above the limit set for hiring.");
  if (deliverWithin <= 0 || deliverWithin > JOB_MAX_DEADLINE) throw new Error("Give the agent between 1 second and 90 days to deliver.");
  if (reviewWindow < JOB_MIN_REVIEW || reviewWindow > JOB_MAX_REVIEW) throw new Error("The review window must be between 1 hour and 30 days.");
  return {
    agentId: o.agentId,
    amount: o.amount,
    deadline: now + deliverWithin,
    reviewWindow,
    arbiter: o.arbiter ? getAddress(o.arbiter) : ZERO,
    termsHash: keccak256(toHex(o.brief)),
    salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
  };
}

/** The token's EIP-712 domain (USDG: "Global Dollar", version "1"). */
async function tokenDomain(pub: PublicClient, token: Address, chainId: number) {
  const name = await pub.readContract({ address: token, abi: tokenAbi, functionName: "name" });
  const version = await pub.readContract({ address: token, abi: tokenAbi, functionName: "version" }).catch(() => "1");
  return { name, version, chainId, verifyingContract: token };
}

/**
 * Opens a job from `wallet`: signs the EIP-3009 authorization for the escrow (nonce = job id) and sends
 * `openWithAuthorization`. The wallet must already hold `amount` of `usdg`. Returns the job id and the transaction.
 */
export async function openJob(wallet: Wallet, pub: PublicClient, escrow: Address, usdg: Address, terms: JobTerms, validFor = 3_600): Promise<{ jobId: Hex; hash: Hex }> {
  const chainId = await pub.getChainId();
  const client = wallet.account.address;
  const jobId = jobIdOf(chainId, escrow, client, terms);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const validBefore = now + BigInt(validFor);
  const signature = await wallet.signTypedData({
    account: wallet.account,
    domain: await tokenDomain(pub, usdg, chainId),
    types: receiveWithAuthorizationTypes,
    primaryType: "ReceiveWithAuthorization",
    message: { from: client, to: escrow, value: terms.amount, validAfter: 0n, validBefore, nonce: jobId },
  });
  const hash = await wallet.writeContract({
    address: escrow,
    abi: jobEscrowAbi,
    functionName: "openWithAuthorization",
    args: [client, { ...terms, amount: terms.amount, deadline: terms.deadline, reviewWindow: terms.reviewWindow }, 0n, validBefore, signature],
    chain: wallet.chain ?? null,
    account: wallet.account,
  });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`Opening the job reverted (${hash}).`);
  return { jobId, hash };
}

/** Calldata for every other escrow action, for any wallet or account to send to the escrow. */
export const jobCalls = {
  deliver: (jobId: Hex, result: string, resultURI = "") =>
    encodeFunctionData({ abi: jobEscrowAbi, functionName: "deliver", args: [jobId, keccak256(toHex(result)), resultURI] }),
  decline: (jobId: Hex) => encodeFunctionData({ abi: jobEscrowAbi, functionName: "decline", args: [jobId] }),
  accept: (jobId: Hex, rating: number) => {
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error("Rate the job from 1 to 5.");
    return encodeFunctionData({ abi: jobEscrowAbi, functionName: "accept", args: [jobId, rating] });
  },
  dispute: (jobId: Hex) => encodeFunctionData({ abi: jobEscrowAbi, functionName: "dispute", args: [jobId] }),
  resolve: (jobId: Hex, agentShareBps: number) => {
    if (!Number.isInteger(agentShareBps) || agentShareBps < 0 || agentShareBps > 10_000) throw new Error("The agent's share is 0 to 10000 basis points.");
    return encodeFunctionData({ abi: jobEscrowAbi, functionName: "resolve", args: [jobId, agentShareBps] });
  },
  releaseAfterReview: (jobId: Hex) => encodeFunctionData({ abi: jobEscrowAbi, functionName: "releaseAfterReview", args: [jobId] }),
  refundExpired: (jobId: Hex) => encodeFunctionData({ abi: jobEscrowAbi, functionName: "refundExpired", args: [jobId] }),
  resolveLapsed: (jobId: Hex) => encodeFunctionData({ abi: jobEscrowAbi, functionName: "resolveLapsed", args: [jobId] }),
  pay: (to: Address) => encodeFunctionData({ abi: jobEscrowAbi, functionName: "pay", args: [to] }),
};

export type JobAction = Exclude<keyof typeof jobCalls, "pay">;

/** Sends one escrow call from `wallet` and waits for it. */
export async function sendJobCall(wallet: Wallet, pub: PublicClient, escrow: Address, data: Hex): Promise<Hex> {
  const hash = await wallet.sendTransaction({ to: escrow, data, account: wallet.account, chain: wallet.chain ?? null });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`The escrow call reverted (${hash}).`);
  return hash;
}
